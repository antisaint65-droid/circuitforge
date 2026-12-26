import { beforeEach, describe, expect, it } from 'vitest';
import { KICAD_FOOTPRINT, KICAD_SYMBOLS, makeGlb } from '../../../tests/fixtures/library';
import type { Pin } from '../components/model';
import type { Provenance } from '../components/provenance';
import { mm } from '../core/units';
import type { StorageDriver } from '../persistence/driver';
import { createMemoryDriver } from '../persistence/memoryDriver';
import type { Footprint } from '../shapes/model';
import { IMPORT_LIMITS, type ImportFile, readLibraryFiles, toBase64 } from './exchange';
import { type ComponentLibrary, createComponentLibrary } from './library';
import { makeBoxSymbol, makeFootprint } from './makers';
import type { PartDraft } from './model';
import { createLibraryRepository } from './repository';

const must = <T>(r: { ok: true; value: T } | { ok: false; error: unknown }): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.value;
};
const why = (r: { ok: true; value: unknown } | { ok: false; error: unknown }) => (r.ok ? 'accepted' : String(r.error));

let driver: StorageDriver;
let library: ComponentLibrary;
let clock: number;
const openLibrary = async (d = driver) => {
  const made = createComponentLibrary(createLibraryRepository(d, () => clock), async (files) => readLibraryFiles(files, clock), () => clock);
  await made.start();
  return made;
};
beforeEach(async () => {
  clock = 1000;
  driver = createMemoryDriver();
  library = await openLibrary();
});

const USER: Provenance = { basis: 'user', enteredBy: 'Shaun' };
const PINS: Pin[] = [
  { id: 'p1', number: '1', name: 'IN', type: 'input', required: true },
  { id: 'p2', number: '2', name: 'GND', type: 'power_in', required: true, role: 'ground' },
  { id: 'p3', number: '3', name: 'OUT', type: 'output', required: true },
  { id: 'p4', number: '4', name: 'VCC', type: 'power_in', required: true, role: 'power' },
];
const four = (id = 'fp-four@1'): Footprint => ({ id, version: 1, name: 'SO-4', source: 'user', provenance: USER, ...makeFootprint({ layout: 'dual_row', mount: 'smd', count: 4, pitch: mm(1.27), span: mm(5), padLength: mm(1.5), padWidth: mm(0.6) }) });
const fill = (draft: PartDraft, name = 'Buffer'): PartDraft => ({
  ...draft,
  definition: {
    ...draft.definition, name, description: 'Test buffer', categoryId: 'logic-timing', manufacturer: 'Acme', partNumber: 'AB-1', pins: PINS, provenance: { pins: USER },
    symbols: [{ ref: 'sym-four@1', name: 'Box' }],
    packages: [{ id: 'so4', name: 'SO-4', footprintRef: 'fp-four@1' }],
    characteristics: [{ property: 'supply_voltage', limit: 'recommended', unit: 'V', min: 2, max: 6, provenance: USER }],
  },
  symbols: [{ id: 'sym-four@1', version: 1, name: 'Box', source: 'user', ...makeBoxSymbol(PINS) }],
  footprints: [four()],
});
const make = async (name?: string) => {
  const draft = (await library.draft(must(await library.startDraft())))!;
  return must(await library.publish(fill(draft, name), ''));
};
const edit = async (id: string, change: (draft: PartDraft) => PartDraft, note = 'Edited') => {
  const draft = (await library.draft(must(await library.startDraft({ id, as: 'edit' }))))!;
  return library.publish(change(draft), note);
};

describe('making a part', () => {
  it('stores it with its symbol and footprint, and finds it again', async () => {
    const { id, version } = await make();
    expect(version).toBe(1);
    const reopened = await openLibrary();
    const bundle = (await reopened.bundle(id))!;
    expect(bundle.definition).toMatchObject({ name: 'Buffer', version: 1, category: 'integrated_circuit', source: 'user', symbolRef: 'sym-four@1', footprintRef: 'fp-four@1' });
    expect([bundle.symbols.length, bundle.footprints[0]!.pads.length]).toEqual([1, 4]);
    expect(reopened.search('ab-1').matches.map((p) => p.id)).toEqual([id]);
    expect(reopened.store.getState().drafts).toEqual([]);
  });
  it('is refused while the checks find errors, and stores nothing', async () => {
    const draft = fill((await library.draft(must(await library.startDraft())))!);
    draft.definition.pins = [...PINS, { ...PINS[0]!, id: 'p5' }];
    expect(why(await library.publish(draft, ''))).toContain('Fix the errors');
    expect(library.search('buffer').matches).toEqual([]);
  });
  it('refuses data that does not fit the model', async () => {
    const draft = fill((await library.draft(must(await library.startDraft())))!);
    (draft.definition as unknown as { surprise: number }).surprise = 1;
    expect(why(await library.saveDraft(draft))).toContain('surprise');
  });
  it('answers with frozen data', async () => {
    const { id } = await make();
    const bundle = (await library.bundle(id))!;
    expect(() => ((bundle.definition as { name: string }).name = 'x')).toThrow();
  });
  it('has no limit on how many', async () => {
    const text = JSON.stringify({ kind: 'circuitforge-library', formatVersion: 1, parts: Array.from({ length: 1500 }, (_, i) => ({ definition: { id: `lib-many-${i}`, version: 1, name: `Many ${i}`, description: '', category: 'other', referencePrefix: 'U', pins: [], source: 'user', specifications: [] }, symbols: [], footprints: [] })) });
    const plan = await library.planImport([{ name: 'many.cflib.json', text }]);
    must(await library.acceptImport(plan, new Set(plan.parts.map((p) => p.key))));
    expect(library.search('many').matches).toHaveLength(1500);
  });
});

describe('drafts', () => {
  it('are kept as they are edited, through closing the app', async () => {
    const id = must(await library.startDraft());
    must(await library.saveDraft(fill((await library.draft(id))!, 'Half done')));
    const reopened = await openLibrary();
    expect(reopened.store.getState().drafts).toMatchObject([{ id, name: 'Half done' }]);
    expect((await reopened.draft(id))!.definition.pins).toHaveLength(4);
    must(await reopened.discardDraft(id));
    expect((await openLibrary()).store.getState().drafts).toEqual([]);
  });
  it('survive a publish that storage refuses', async () => {
    let full = false;
    const flaky: StorageDriver = { ...driver, transaction: (stores, mode, work) => (full && mode === 'write' ? Promise.reject(new Error('QuotaExceededError')) : driver.transaction(stores, mode, work)) };
    library = await openLibrary(flaky);
    const id = must(await library.startDraft());
    const draft = must(await library.saveDraft(fill((await library.draft(id))!)));
    full = true;
    expect(why(await library.publish(draft, ''))).toContain('could not be saved');
    full = false;
    expect(await library.draft(id)).toEqual(draft);
    expect(library.search('buffer').matches).toEqual([]);
  });
});

describe('versions', () => {
  it('are added, and older ones never change', async () => {
    const { id } = await make();
    const first = (await library.bundle(id))!;
    clock = 2000;
    expect(must(await edit(id, (d) => ({ ...d, definition: { ...d.definition, description: 'Better' } }), 'New words')).version).toBe(2);
    expect((await library.bundle(id, 1))!).toEqual(first);
    expect((await library.versions(id)).map((v) => [v.definition.version, v.note, v.publishedAt])).toEqual([[1, 'First version', 1000], [2, 'New words', 2000]]);
    expect(library.search('buffer').matches.map((p) => p.version)).toEqual([2]);
  });
  it('are not made when nothing changed', async () => {
    const { id } = await make();
    expect(why(await edit(id, (d) => d))).toContain('Nothing has changed');
  });
  it('give an edited footprint a version of its own, and leave other parts on the old one', async () => {
    const { id } = await make();
    const other = (await library.draft(must(await library.startDraft({ id, as: 'copy' }))))!;
    const copy = must(await library.publish({ ...other, definition: { ...other.definition, partNumber: 'AB-2' } }, ''));
    must(await edit(id, (d) => ({ ...d, footprints: d.footprints.map((f) => ({ ...f, pads: f.pads.map((p) => ({ ...p, width: mm(2) })) })) })));
    expect((await library.bundle(id))!.definition.footprintRef).toBe('fp-four@2');
    expect((await library.bundle(id))!.footprints[0]!.pads[0]!.width).toBe(mm(2));
    expect((await library.bundle(copy.id))!.definition.footprintRef).toBe('fp-four@1');
    expect((await library.bundle(copy.id))!.footprints[0]!.pads[0]!.width).toBe(mm(1.5));
    expect((await library.bundle(id))!.symbols[0]!.id).toBe('sym-four@1');
  });
  it('are refused when another tab published first, and the draft stays', async () => {
    const { id } = await make();
    const mine = (await library.draft(must(await library.startDraft({ id, as: 'edit' }))))!;
    const otherTab = await openLibrary();
    const theirs = (await otherTab.draft(must(await otherTab.startDraft({ id, as: 'edit' }))))!;
    must(await otherTab.publish({ ...theirs, definition: { ...theirs.definition, description: 'Theirs' } }, ''));
    expect(why(await library.publish({ ...mine, definition: { ...mine.definition, description: 'Mine' } }, ''))).toContain('another tab');
    expect((await library.bundle(id, 2))!.definition.description).toBe('Theirs');
    expect(await library.draft(mine.id)).not.toBeNull();
  });
});

describe('built-in parts', () => {
  it('cannot be edited or deleted, only copied', async () => {
    expect(why(await library.startDraft({ id: 'cf-ti-ne555', as: 'edit' }))).toContain('own copy');
    expect(why(await library.remove('cf-ti-ne555'))).toContain('cannot be deleted');
    const draft = (await library.draft(must(await library.startDraft({ id: 'cf-ti-ne555', as: 'copy' }))))!;
    const { id } = must(await library.publish(draft, ''));
    expect(id).not.toBe('cf-ti-ne555');
    expect((await library.versions(id))[0]!.copiedFrom).toEqual({ id: 'cf-ti-ne555', version: 1 });
    // Unchanged shapes are shared, not copied.
    expect((await library.bundle(id))!.definition.footprintRef).toBe('cf-fp-ti-d0008a@1');
  });
  it('do not lend their name to a shape someone changed', async () => {
    const draft = (await library.draft(must(await library.startDraft({ id: 'cf-ti-ne555', as: 'copy' }))))!;
    draft.footprints[0]!.pads[0]!.width = mm(2);
    const { id } = must(await library.publish(draft, ''));
    const bundle = (await library.bundle(id))!;
    expect(bundle.definition.footprintRef).toMatch(/^fp[a-z0-9]+@1$/);
    expect(bundle.definition.packages![0]!.footprintRef).toBe(bundle.definition.footprintRef);
    expect(bundle.footprints[0]).toMatchObject({ source: 'user', pads: expect.arrayContaining([expect.objectContaining({ width: mm(2) })]) });
    expect((await library.bundle('cf-ti-ne555'))!.footprints[0]!.pads[0]!.width).toBe(mm(1.55));
  });
});

describe('deleting', () => {
  it('removes every version and what only that part used', async () => {
    const { id } = await make();
    must(await edit(id, (d) => ({ ...d, definition: { ...d.definition, description: 'Two' } })));
    must(await library.remove(id));
    const reopened = await openLibrary();
    expect([await reopened.bundle(id), reopened.search('buffer').matches.length, reopened.store.getState().shapes.filter((s) => s.source === 'user').length]).toEqual([null, 0, 0]);
  });
  it('keeps shapes another part or draft still uses', async () => {
    const { id } = await make();
    const draft = must(await library.startDraft({ id, as: 'copy' }));
    must(await library.remove(id));
    // Read back from storage, since publishing the copy would quietly write a lost shape again.
    expect((await createLibraryRepository(driver).shapes(['sym-four@1'], ['fp-four@1'])).footprints).toHaveLength(1);
    expect(why(await library.removeShape('footprint', 'fp-four'))).toContain('uses this');
    must(await library.publish((await library.draft(draft))!, ''));
    expect(library.search('copy').matches).toHaveLength(1);
  });
  it('is refused when a version cannot be read, because it may still name shapes', async () => {
    const { id } = await make();
    await driver.transaction(['library'], 'write', (tx) => tx.put('library', `component/${id}/000009`, { from: 'a newer app' }));
    expect(why(await library.remove(id))).toContain('cannot read');
    expect(await library.bundle(id)).not.toBeNull();
  });
  it('keeps a 3D file that a project still names', async () => {
    const { sha256 } = must(await library.addModel('body.glb', makeGlb()));
    const withModel = (d: PartDraft): PartDraft => ({ ...d, definition: { ...d.definition, packages: [{ ...d.definition.packages![0]!, models: [{ id: 'm', name: 'Body', format: 'glb', sha256, offset: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 }, accuracy: 'unknown', provenance: USER }] }] } });
    const { id } = await make();
    must(await edit(id, withModel));
    const definition = (await library.bundle(id))!.definition;
    await driver.transaction(['projects'], 'write', (tx) => tx.put('projects', 'prj', { definitions: [definition] }));
    must(await library.remove(id));
    expect(await library.model(sha256)).not.toBeNull();
    await driver.transaction(['projects'], 'write', (tx) => tx.delete('projects', 'prj'));
    const again = await make();
    must(await edit(again.id, withModel));
    must(await library.remove(again.id));
    expect(await library.model(sha256)).toBeNull();
  });
});

describe('categories', () => {
  it('can be added inside others, and take their kind', async () => {
    const id = must(await library.addCategory({ name: 'Hall sensors', prefix: 'U', parentId: 'sensors' }));
    const draft = fill((await library.draft(must(await library.startDraft())))!);
    draft.definition.categoryId = id;
    const part = must(await library.publish(draft, ''));
    expect((await library.bundle(part.id))!.definition.category).toBe('integrated_circuit');
    expect(library.search('', { categoryId: 'sensors' }).matches.map((p) => p.id)).toEqual([part.id]);
    expect(why(await library.removeCategory(id))).toContain('in use');
    expect(why(await library.addCategory({ name: 'hall SENSORS', prefix: 'U' }))).toContain('already');
    expect(why(await library.addCategory({ name: ' ', prefix: 'U' }))).toContain('needs a name');
  });
});

describe('import and export', () => {
  const file = (name: string, text: string): ImportFile => ({ name, text });
  const all = (plan: Awaited<ReturnType<ComponentLibrary['planImport']>>) => new Set([...plan.parts, ...plan.footprints].map((x) => x.key));

  it('stores nothing until it is accepted, then everything chosen', async () => {
    const plan = await library.planImport([file('gates.kicad_sym', KICAD_SYMBOLS), file('SOIC-14.kicad_mod', KICAD_FOOTPRINT)]);
    expect(library.search('hc00', { sources: ['kicad'] }).matches).toEqual([]);
    expect(plan.parts.map((p) => [p.bundle.definition.name, p.status])).toEqual([['HC00', 'new'], ['HCT00', 'new'], ['TAB', 'new']]);
    must(await library.acceptImport(plan, all(plan)));
    const again = await library.planImport([file('gates.kicad_sym', KICAD_SYMBOLS)]);
    must(await library.acceptImport(again, new Set(['part-0']), 'logic-timing'));
    expect(library.search('hc00', { categoryId: 'logic-timing', sources: ['kicad'] }).matches).toHaveLength(1);
    const [match] = library.search('hc00', { sources: ['kicad'] }).matches;
    const bundle = (await library.bundle(match!.id))!;
    // The symbol named "Package_SO:SOIC-14", and that footprint came along.
    expect(bundle.definition.packages![0]!.footprintRef).toBe(bundle.footprints[0]!.id);
    expect(library.check(bundle).counts.error).toBe(0);
    // Both parts share the one footprint.
    expect(library.store.getState().shapes.filter((s) => s.kind === 'footprint' && s.source === 'kicad')).toHaveLength(1);
  });
  it('fits a footprint imported earlier', async () => {
    const first = await library.planImport([file('SOIC-14.kicad_mod', KICAD_FOOTPRINT)]);
    must(await library.acceptImport(first, all(first)));
    const plan = await library.planImport([file('gates.kicad_sym', KICAD_SYMBOLS)]);
    expect(plan.parts[0]!.bundle.footprints).toHaveLength(1);
  });
  it('points out parts that may already be here', async () => {
    const plan = await library.planImport([file('gates.kicad_sym', KICAD_SYMBOLS)]);
    must(await library.acceptImport(plan, all(plan)));
    const again = await library.planImport([file('gates.kicad_sym', KICAD_SYMBOLS)]);
    expect(again.parts[0]!.duplicates[0]).toMatchObject({ kind: 'same_number', reason: 'Same part number from Texas Instruments.' });
  });
  it('brings a CircuitForge library back whole', async () => {
    const { sha256 } = must(await library.addModel('body.glb', makeGlb()));
    const category = must(await library.addCategory({ name: 'Odd things', prefix: 'X' }));
    const { id } = await make();
    must(await edit(id, (d) => ({ ...d, definition: { ...d.definition, categoryId: category, packages: [{ ...d.definition.packages![0]!, models: [{ id: 'm', name: 'Body', format: 'glb', sha256, offset: { x: 1, y: 2, z: 3 }, rotation: { x: 0, y: 0, z: 90 }, scale: { x: 1, y: 1, z: 1 }, accuracy: 'approximate', provenance: USER }] }] } })));
    const { text } = await library.exportParts([id]);

    const same = await library.planImport([file('mine.cflib.json', text)]);
    expect(same.parts.map((p) => p.status)).toEqual(['same']);

    driver = createMemoryDriver();
    const before = (await library.bundle(id))!;
    library = await openLibrary();
    const plan = await library.planImport([file('mine.cflib.json', text)]);
    must(await library.acceptImport(plan, all(plan)));
    const after = (await library.bundle(id))!;
    expect(after.definition).toEqual({ ...before.definition, source: 'imported' });
    expect(after.footprints).toEqual(before.footprints.map((f) => ({ ...f, source: 'imported' })));
    expect(library.store.getState().categories.find((c) => c.id === category)).toMatchObject({ name: 'Odd things', source: 'imported' });
    expect([...(await library.model(sha256))!.data]).toEqual([...makeGlb()]);
  });
  it('never lets a file replace a part or claim to have been verified here', async () => {
    const { id } = await make();
    const verified: Provenance = { basis: 'manufacturer', document: 'DS1', location: 'p. 1', check: { by: 'Someone', at: 1, method: 'person', where: 'here' } };
    must(await edit(id, (d) => ({ ...d, definition: { ...d.definition, provenance: { pins: verified }, characteristics: [], packages: [{ id: 'so4', name: 'SO-4', footprintRef: 'fp-four@1' }] } })));
    expect(library.search('buffer').matches[0]!.trust).toEqual({ total: 1, verified: 1, weakest: 'verified' });
    const data = JSON.parse((await library.exportParts([id])).text);
    data.parts[0].definition.name = 'Impostor';
    data.parts[0].footprints[0].pads[0].width = mm(1.6);
    const plan = await library.planImport([file('x.json', JSON.stringify(data))]);
    must(await library.acceptImport(plan, all(plan)));
    expect((await library.bundle(id))!.definition.name).toBe('Buffer');
    const [impostor] = library.search('impostor').matches;
    expect(impostor!.id).not.toBe(id);
    expect(impostor!.trust).toEqual({ total: 1, verified: 0, weakest: 'claimed_verified' });
    expect((await library.bundle(id))!.footprints[0]!.pads[0]!.width).toBe(mm(1.5));
    expect((await library.bundle(impostor!.id))!.footprints[0]!.pads[0]!.width).toBe(mm(1.6));
  });
  it('keeps two different shapes apart when a file gives them one id', async () => {
    const { id } = await make();
    const data = JSON.parse((await library.exportParts([id])).text);
    const twin = structuredClone(data.parts[0]);
    twin.definition.id = 'lib-twin';
    twin.definition.name = 'Twin';
    twin.footprints[0].pads[0].width = mm(1.7);
    data.parts.push(twin);
    driver = createMemoryDriver();
    library = await openLibrary();
    const plan = await library.planImport([file('x.json', JSON.stringify(data))]);
    must(await library.acceptImport(plan, all(plan)));
    const width = async (name: string) => (await library.bundle(library.search(name).matches[0]!.id))!.footprints[0]!.pads[0]!.width;
    expect([await width('buffer'), await width('twin')]).toEqual([mm(1.5), mm(1.7)]);
  });
  it('refuses files that are damaged, hostile or of the wrong kind, and says why', async () => {
    const make = (parts: unknown[], more = {}) => JSON.stringify({ kind: 'circuitforge-library', formatVersion: 1, parts, ...more });
    const good = { id: 'lib-ok1', version: 1, name: 'Fine', description: '', category: 'other', referencePrefix: 'U', pins: [], source: 'user', specifications: [] };
    const before = library.store.getState().components;
    for (const [name, text, reason] of [
      ['a.kicad_sym', '(kicad_symbol_lib (symbol "A"', 'ends before its last bracket'],
      ['a.kicad_sym', '('.repeat(600), 'nested too deeply'],
      ['a.kicad_sym', '(kicad_pcb (version 1))', 'KiCad board, not a library'],
      ['a.kicad_sym', 'EESchema-LIBRARY Version 2.4', 'KiCad 5 library'],
      ['a.json', '{', 'not a CircuitForge library'],
      ['a.json', '{"kind":"circuitforge-project"}', 'not a CircuitForge library'],
      ['a.json', make([], { formatVersion: 9 }), 'newer version'],
      ['a.json', make([{ definition: { ...good, name: 5 } }]), 'expected text'],
      ['a.json', make([{ definition: { ...good, onload: 'alert(1)' } }]), 'not a field this version knows'],
      ['a.json', make([null]), 'Damaged'],
      ['a.exe', 'MZ', 'can be imported'],
      ['../../etc/passwd', 'root', 'can be imported'],
      ['a.json', make([], { models: [{ sha256: '../x', name: 'a', base64: '' }] }), 'left out'],
      ['a.json', make([], { models: [{ sha256: 'a'.repeat(64), name: 'a.glb', base64: 'Z2xURg==' }] }), ''],
    ] as const) {
      const plan = await library.planImport([file(name, text)]);
      expect([name, reason, plan.parts.length, plan.notes.some((n) => n.message.includes(reason)), plan.notes.every((n) => !n.item.includes('/'))]).toEqual([name, reason, 0, true, true]);
      expect((await library.acceptImport(plan, all(plan))).ok).toBe(false);
    }
    expect(library.store.getState().components).toEqual(before);
  });
  it('refuses a file that is too large, and a 3D file that is not the one it claims', async () => {
    const large = await library.planImport([file('big.json', ' '.repeat(IMPORT_LIMITS.fileBytes + 1))]);
    expect(large.notes).toEqual([{ level: 'refused', item: 'big.json', message: 'Larger than 25 MB.' }]);
    const swapped = JSON.stringify({ kind: 'circuitforge-library', formatVersion: 1, models: [{ sha256: 'a'.repeat(64), name: 'body.glb', base64: toBase64(makeGlb()) }] });
    const plan = await library.planImport([file('x.json', swapped)]);
    expect([plan.models, plan.notes.map((n) => n.message)]).toEqual([[], ['The 3D file does not match its fingerprint, so it was left out.']]);
  });
  it('will not add a part that has errors, even when asked to', async () => {
    const { id } = await make();
    const data = JSON.parse((await library.exportParts([id])).text);
    data.parts[0].definition.id = 'lib-bad1';
    data.parts[0].definition.datasheets = [{ title: 'x', url: 'javascript:alert(1)' }];
    const plan = await library.planImport([file('x.json', JSON.stringify(data))]);
    expect(plan.parts[0]!.status).toBe('refused');
    expect((await library.acceptImport(plan, all(plan))).ok).toBe(false);
  });
  it('leaves the library as it was when storage fails half way', async () => {
    const { id } = await make();
    let writes = -1;
    const flaky: StorageDriver = {
      ...driver,
      transaction: (stores, mode, work) =>
        driver.transaction(stores, mode, (tx) => work({ ...tx, put: async (store, key, value) => { if (writes-- === 0) throw new Error('QuotaExceededError'); await tx.put(store, key, value); } })),
    };
    library = await openLibrary(flaky);
    const plan = await library.planImport([file('gates.kicad_sym', KICAD_SYMBOLS)]);
    writes = 4;
    expect(why(await library.acceptImport(plan, all(plan)))).toContain('could not be saved');
    const reopened = await openLibrary();
    expect(reopened.store.getState().components.filter((c) => c.source !== 'builtin').map((c) => c.id)).toEqual([id]);
    expect(reopened.store.getState()).toMatchObject({ status: 'ready', unreadable: 0 });
  });
});

describe('damaged storage', () => {
  it('is counted and left alone, and the rest still opens', async () => {
    const { id } = await make();
    await driver.transaction(['library_index', 'library'], 'write', async (tx) => {
      await tx.put('library_index', 'component/broken', { id: 'broken' });
      await tx.put('library', 'category/bad', 7);
    });
    const reopened = await openLibrary();
    expect(reopened.store.getState()).toMatchObject({ status: 'ready', unreadable: 2 });
    expect(reopened.search('buffer').matches.map((p) => p.id)).toEqual([id]);
  });
});
