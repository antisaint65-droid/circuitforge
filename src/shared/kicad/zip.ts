import { err, ok, type Result } from '../core/result';

/**
 * Reads the KiCad files out of a .zip, and nothing else. Everything a zip says
 * about itself is a claim: sizes are counted while unpacking, and one bad entry
 * refuses the whole file. Nothing is ever written to a path.
 */
export const ZIP_LIMITS = {
  /** The file as chosen. */
  packedBytes: 100 * 1024 * 1024,
  entries: 2000,
  /** One unpacked file. */
  fileBytes: 25 * 1024 * 1024,
  /** Everything unpacked, all together. */
  totalBytes: 100 * 1024 * 1024,
  nameLength: 300,
} as const;

export interface ZipFile {
  /** Folders and name, with forward slashes, checked to stay inside the zip. */
  path: string;
  data: Uint8Array;
}

const [END, CENTRAL, LOCAL] = [0x06054b50, 0x02014b50, 0x04034b50];
const mb = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  return c >>> 0;
});
function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Why a name may not be used, or null when it plainly stays inside the zip. */
export function pathProblem(path: string): string | null {
  if (!path || path.length > ZIP_LIMITS.nameLength) return 'a missing or very long name';
  if (/[\u0000-\u001f\u007f]/.test(path)) return 'a name with control characters';
  if (path.includes('\\')) return 'a name with backslashes';
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) return 'a name that points outside the zip';
  if (path.split('/').some((part) => part === '..' || part === '.')) return 'a name that points outside the zip';
  return null;
}

interface Entry {
  path: string;
  method: number;
  packed: number;
  size: number;
  crc: number;
  offset: number;
}

/** `wanted` picks what is unpacked. Every entry is checked either way. */
export async function readZip(bytes: Uint8Array, wanted: (path: string) => boolean): Promise<Result<ZipFile[]>> {
  if (bytes.length > ZIP_LIMITS.packedBytes) return err(`The zip is larger than ${mb(ZIP_LIMITS.packedBytes)}.`);
  const listed = listEntries(bytes);
  if (!listed.ok) return listed;
  const files: ZipFile[] = [];
  let room: number = ZIP_LIMITS.totalBytes;
  for (const entry of listed.value) {
    if (entry.path.endsWith('/') || !wanted(entry.path)) continue;
    const start = dataStart(bytes, entry);
    if (!start.ok) return start;
    const packed = bytes.subarray(start.value, start.value + entry.packed);
    const limit = Math.min(ZIP_LIMITS.fileBytes, room);
    const data = entry.method === 0 ? (packed.length <= limit ? packed.slice() : null) : await inflate(packed, limit);
    if (data === null) return err(limit < ZIP_LIMITS.fileBytes ? `The zip unpacks to more than ${mb(ZIP_LIMITS.totalBytes)}.` : `${entry.path} is larger than ${mb(ZIP_LIMITS.fileBytes)}.`);
    if (data === 'damaged' || data.length !== entry.size || crc32(data) !== entry.crc) return err(`${entry.path} is damaged.`);
    room -= data.length;
    files.push({ path: entry.path, data });
  }
  return ok(files);
}

function listEntries(bytes: Uint8Array): Result<Entry[]> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The end record is last, before a comment of at most 65535 bytes.
  let end = bytes.length - 22;
  const first = Math.max(0, end - 0xffff);
  while (end >= first && view.getUint32(end, true) !== END) end--;
  if (end < first || end < 0) return err('This is not a zip file, or it is damaged.');
  const [disk, count, size, start] = [view.getUint16(end + 4, true), view.getUint16(end + 10, true), view.getUint32(end + 12, true), view.getUint32(end + 16, true)];
  if (count === 0xffff || start === 0xffffffff || size === 0xffffffff) return err('This zip uses the large-file format, which is not supported.');
  if (disk !== 0 || view.getUint16(end + 8, true) !== count) return err('This zip is split into several files, which is not supported.');
  if (count > ZIP_LIMITS.entries) return err(`The zip holds more than ${ZIP_LIMITS.entries} files.`);
  if (start + size > end) return err('The zip is damaged.');

  const entries: Entry[] = [];
  const seen = new Set<string>();
  let at = start;
  let claimed = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || view.getUint32(at, true) !== CENTRAL) return err('The zip is damaged.');
    const [flags, method, crc, packed, unpacked] = [view.getUint16(at + 8, true), view.getUint16(at + 10, true), view.getUint32(at + 16, true), view.getUint32(at + 20, true), view.getUint32(at + 24, true)];
    const [nameLength, extra, comment] = [view.getUint16(at + 28, true), view.getUint16(at + 30, true), view.getUint16(at + 32, true)];
    const [mode, offset] = [view.getUint32(at + 38, true) >>> 16, view.getUint32(at + 42, true)];
    if (at + 46 + nameLength > end) return err('The zip is damaged.');
    const path = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + extra + comment;
    const problem = pathProblem(path.replace(/\/$/, ''));
    if (problem) return err(`The zip was refused: it holds ${problem}.`);
    // Two entries of one name are how a zip shows one thing to a checker and another to a reader.
    if (seen.has(path.toLowerCase())) return err(`The zip was refused: it holds ${path} twice.`);
    seen.add(path.toLowerCase());
    if ((mode & 0o170000) === 0o120000) return err('The zip was refused: it holds a link to another file.');
    if (flags & 1) return err('The zip is protected with a password. Unpack it first.');
    if ([packed, unpacked, offset].includes(0xffffffff)) return err('This zip uses the large-file format, which is not supported.');
    claimed += unpacked;
    entries.push({ path, method, packed, size: unpacked, crc, offset });
  }
  // Checked before anything is unpacked, and counted again while unpacking.
  if (claimed > ZIP_LIMITS.totalBytes * 5) return err(`The zip unpacks to more than ${mb(ZIP_LIMITS.totalBytes * 5)}.`);
  // Entries that share bytes are how a small zip unpacks to an endless one.
  const order = [...entries].sort((a, b) => a.offset - b.offset);
  for (const [i, e] of order.entries()) {
    const next = order[i + 1]?.offset ?? start;
    if (e.offset + 30 + e.packed > next) return err('The zip was refused: files in it overlap.');
  }
  return ok(entries);
}

function dataStart(bytes: Uint8Array, entry: Entry): Result<number> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (![0, 8].includes(entry.method)) return err(`${entry.path} is packed in a way that is not supported.`);
  if (view.getUint32(entry.offset, true) !== LOCAL) return err('The zip is damaged.');
  const [nameLength, extra] = [view.getUint16(entry.offset + 26, true), view.getUint16(entry.offset + 28, true)];
  const name = new TextDecoder().decode(bytes.subarray(entry.offset + 30, entry.offset + 30 + nameLength));
  if (name !== entry.path) return err('The zip was refused: a file in it has two names.');
  const start = entry.offset + 30 + nameLength + extra;
  return start + entry.packed <= bytes.length ? ok(start) : err('The zip is damaged.');
}

/** Stops the moment more than `limit` comes out, whatever the zip said. */
async function inflate(packed: Uint8Array, limit: number): Promise<Uint8Array | null | 'damaged'> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    const reader = new Blob([packed as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return 'damaged';
  }
  const all = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return all;
}

/** A plain zip without compression, for handing over several files as one. */
export function writeZip(files: readonly { path: string; data: Uint8Array }[], now: number): Uint8Array {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  const date = new Date(now);
  const day = ((Math.max(1980, date.getFullYear()) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  let offset = 0;
  const record = (length: number, fill: (view: DataView) => void, name: Uint8Array): Uint8Array => {
    const bytes = new Uint8Array(length + name.length);
    fill(new DataView(bytes.buffer));
    bytes.set(name, length);
    return bytes;
  };
  for (const { path, data } of files) {
    const name = new TextEncoder().encode(path);
    const crc = crc32(data);
    // The same run of fields stands in both records.
    const shared = (view: DataView, at: number) => {
      view.setUint16(at, 20, true);
      view.setUint16(at + 2, 0x800, true); // Names are UTF-8.
      view.setUint16(at + 6, time, true);
      view.setUint16(at + 8, day, true);
      view.setUint32(at + 10, crc, true);
      view.setUint32(at + 14, data.length, true);
      view.setUint32(at + 18, data.length, true);
      view.setUint16(at + 22, name.length, true);
    };
    const local = record(30, (v) => (v.setUint32(0, LOCAL, true), shared(v, 4)), name);
    const from = offset;
    central.push(record(46, (v) => (v.setUint32(0, CENTRAL, true), v.setUint16(4, 20, true), shared(v, 6), v.setUint32(42, from, true)), name));
    parts.push(local, data);
    offset += local.length + data.length;
  }
  const size = central.reduce((n, c) => n + c.length, 0);
  const end = record(22, (v) => (v.setUint32(0, END, true), v.setUint16(8, files.length, true), v.setUint16(10, files.length, true), v.setUint32(12, size, true), v.setUint32(16, offset, true)), new Uint8Array());
  const all = new Uint8Array(offset + size + end.length);
  let at = 0;
  for (const part of [...parts, ...central, end]) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}
