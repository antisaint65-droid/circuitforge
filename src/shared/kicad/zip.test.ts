import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { pathProblem, readZip, writeZip, ZIP_LIMITS } from './zip';

const text = (s: string) => new TextEncoder().encode(s);
const all = () => true;
const problem = async (bytes: Uint8Array, wanted = all) => {
  const result = await readZip(bytes, wanted);
  return result.ok ? 'accepted' : result.error;
};
/** Packs one entry by hand, so that it can lie. */
function crafted(name: string, data: Uint8Array, change: { size?: number; method?: number; flags?: number; mode?: number; packed?: Uint8Array; localName?: string; count?: number } = {}): Uint8Array {
  const plain = writeZip([{ path: name, data }], 0);
  const packed = change.packed ?? data;
  const nameBytes = text(name);
  const local = new Uint8Array(30 + nameBytes.length + packed.length);
  local.set(plain.subarray(0, 30 + nameBytes.length));
  local.set(packed, 30 + nameBytes.length);
  if (change.localName) local.set(text(change.localName), 30);
  const central = plain.slice(30 + nameBytes.length + data.length, plain.length - 22);
  const end = plain.slice(plain.length - 22);
  const view = new DataView(central.buffer);
  view.setUint32(20, packed.length, true);
  view.setUint16(10, change.method ?? 0, true);
  if (change.size !== undefined) view.setUint32(24, change.size, true);
  if (change.flags !== undefined) view.setUint16(8, change.flags, true);
  if (change.mode !== undefined) view.setUint32(38, (change.mode << 16) >>> 0, true);
  const endView = new DataView(end.buffer);
  endView.setUint32(16, local.length, true);
  if (change.count !== undefined) for (const at of [8, 10]) endView.setUint16(at, change.count, true);
  return new Uint8Array([...local, ...central, ...end]);
}

describe('reading a zip', () => {
  it('gives back what was put in, packed or not', async () => {
    const files = [{ path: 'a/one.kicad_sch', data: text('(kicad_sch é)') }, { path: 'two.kicad_pcb', data: text('x') }];
    expect(await readZip(writeZip(files, 1_700_000_000_000), all)).toEqual({ ok: true, value: files });
    const data = text('hello '.repeat(1000));
    const packed = new Uint8Array(deflateRawSync(data));
    expect(await readZip(crafted('a.kicad_sch', data, { packed, method: 8, size: data.length }), all)).toEqual({ ok: true, value: [{ path: 'a.kicad_sch', data }] });
    expect(await readZip(writeZip(files, 0), (p) => p.endsWith('.kicad_pcb'))).toMatchObject({ ok: true, value: [{ path: 'two.kicad_pcb' }] });
  });
  it.each(['../evil.kicad_sch', 'a/../../evil', '/etc/passwd', 'C:/x', 'a\\..\\b', './a', 'a\u0000b', 'x'.repeat(301)])('refuses the whole zip for the name %j', async (name) => {
    expect(pathProblem(name)).not.toBeNull();
    // Even when that entry is not one that would be read.
    expect(await problem(writeZip([{ path: 'good.kicad_sch', data: text('x') }, { path: name, data: text('y') }], 0), () => false)).toMatch(/^The zip was refused/);
  });
  it('stops unpacking at the limit, whatever size the zip states', async () => {
    const bomb = new Uint8Array(deflateRawSync(new Uint8Array(ZIP_LIMITS.fileBytes + 1000)));
    expect(bomb.length).toBeLessThan(100_000);
    for (const size of [10, ZIP_LIMITS.fileBytes + 1000]) expect(await problem(crafted('b.kicad_pcb', text('x'), { packed: bomb, method: 8, size }))).toBe('b.kicad_pcb is larger than 25 MB.');
  });
  it('limits everything together, and the number of files', async () => {
    const big = new Uint8Array(21 * 1024 * 1024);
    expect(await problem(writeZip(Array.from({ length: 4 }, (_, i) => ({ path: `${i}`, data: big })), 0))).toBe('accepted');
    // Five of these fit in the packed limit only when packed.
    const packed = new Uint8Array(deflateRawSync(big));
    const parts = Array.from({ length: 5 }, (_, i) => ({ path: `f${i}`, data: packed }));
    const crc = new DataView(writeZip([{ path: 'f', data: big }], 0).buffer).getUint32(14, true);
    const zip = writeZip(parts, 0);
    const view = new DataView(zip.buffer);
    for (let at = 0; at < zip.length - 4; at++) {
      if (view.getUint32(at, true) !== 0x02014b50) continue;
      view.setUint16(at + 10, 8, true);
      view.setUint32(at + 24, big.length, true);
      view.setUint32(at + 16, crc, true);
    }
    expect(await problem(zip)).toBe('The zip unpacks to more than 100 MB.');
    const many = Array.from({ length: ZIP_LIMITS.entries + 1 }, (_, i) => ({ path: `${i}`, data: text('') }));
    expect(await problem(writeZip(many, 0))).toBe('The zip holds more than 2000 files.');
  });
  it('refuses links, passwords, two names, doubled names and overlapping files', async () => {
    const data = text('data');
    expect(await problem(crafted('a', data, { mode: 0o120777 }))).toContain('a link to another file');
    expect(await problem(crafted('a', data, { flags: 1 }))).toContain('password');
    expect(await problem(crafted('ab', data, { localName: 'xy' }))).toContain('two names');
    expect(await problem(writeZip([{ path: 'A', data }, { path: 'a', data }], 0))).toContain('twice');
    const zip = writeZip([{ path: 'a', data }, { path: 'b', data }], 0);
    const view = new DataView(zip.buffer);
    const second = zip.length - 22 - 47;
    view.setUint32(second + 42, 0, true);
    expect(await problem(zip)).toContain('overlap');
    expect(await problem(crafted('a', data, { method: 12 }))).toContain('not supported');
  });
  it('refuses damage without crashing', async () => {
    const zip = writeZip([{ path: 'a.kicad_sch', data: text('some content here') }], 0);
    expect(await problem(new Uint8Array())).toContain('not a zip');
    expect(await problem(text('PK not really a zip at all, only text'))).toContain('not a zip');
    const flipped = zip.slice();
    flipped[45] = 0;
    expect(await problem(flipped)).toBe('a.kicad_sch is damaged.');
    let state = 7;
    for (let i = 0; i < 2000; i++) {
      const broken = zip.slice(0, 1 + ((state = (state * 48271) % 2147483647) % zip.length));
      broken[(state = (state * 48271) % 2147483647) % broken.length] = state & 255;
      await readZip(broken, all);
      const same = zip.slice();
      same[(state = (state * 48271) % 2147483647) % same.length] = state & 255;
      await readZip(same, all);
    }
  });
});
