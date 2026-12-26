import type { PartModel } from '../components/model';
import type { Vector3 } from '../core/geometry';
import { err, ok, type Result } from '../core/result';

/**
 * 3D model files, treated as untrusted. Reading one never follows a link and
 * never runs anything: GLB and GLTF are data, and only triangles are taken out.
 *
 * Board space: X right, Y down the board as seen from above, Z away from it.
 */
export const MAX_MODEL_BYTES = 10 * 1024 * 1024;
const MAX_VERTICES = 3_000_000;

export type ModelFormat = PartModel['format'];

export interface ModelInfo {
  format: ModelFormat;
  triangles: number;
  /** Size in millimetres before the part's own scale, in board space. Null when the file does not say in a readable way. */
  size: Vector3 | null;
  /** Null when it can be previewed here. */
  noPreview: string | null;
}
/** Three corners for each triangle, X Y Z each, in millimetres in board space. */
export interface Mesh {
  corners: Float32Array;
}

interface Gltf {
  asset?: { version?: unknown };
  scene?: unknown;
  scenes?: { nodes?: unknown }[];
  nodes?: { mesh?: unknown; children?: unknown; matrix?: unknown; translation?: unknown; rotation?: unknown; scale?: unknown }[];
  meshes?: { primitives?: { attributes?: { POSITION?: unknown }; indices?: unknown; mode?: unknown }[] }[];
  accessors?: { bufferView?: unknown; byteOffset?: unknown; componentType?: unknown; count?: unknown; type?: unknown; sparse?: unknown }[];
  bufferViews?: { buffer?: unknown; byteOffset?: unknown; byteLength?: unknown; byteStride?: unknown }[];
  buffers?: { uri?: unknown; byteLength?: unknown }[];
  images?: { uri?: unknown }[];
  extensionsRequired?: unknown;
}

class ModelError extends Error {}
const need = (condition: unknown, message: string): void => {
  if (!condition) throw new ModelError(message);
};
const index = (value: unknown, length: number, what: string): number => {
  need(Number.isInteger(value) && (value as number) >= 0 && (value as number) < length, `it refers to a ${what} that is not there`);
  return value as number;
};
const whole = (value: unknown, fallback = 0): number => {
  const n = value ?? fallback;
  need(Number.isSafeInteger(n) && (n as number) >= 0, 'it has a size or position that is not a whole number');
  return n as number;
};

/** Decided by content. The file name only has to agree. */
export function detectModel(data: Uint8Array, name: string): Result<ModelFormat> {
  const start = new TextDecoder().decode(data.subarray(0, 512)).trimStart();
  const found: ModelFormat | null = start.startsWith('glTF') ? 'glb' : start.startsWith('ISO-10303-21;') ? 'step' : start.startsWith('{') ? 'gltf' : null;
  if (!found) return err('This is not a GLB, GLTF or STEP file.');
  const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  const expected = extension === 'stp' ? 'step' : extension;
  if (expected !== found) return err(`The file is named .${extension ?? '(nothing)'} but its content is ${found.toUpperCase()}.`);
  return ok(found);
}

export function inspectModel(data: Uint8Array, name: string): Result<ModelInfo> {
  if (data.byteLength === 0) return err('The file is empty.');
  if (data.byteLength > MAX_MODEL_BYTES) return err(`The file is ${Math.ceil(data.byteLength / 1024 / 1024)} MB. The limit is ${MAX_MODEL_BYTES / 1024 / 1024} MB.`);
  const format = detectModel(data, name);
  if (!format.ok) return format;
  if (format.value === 'step') {
    const tail = new TextDecoder().decode(data.subarray(-2048));
    if (!tail.includes('END-ISO-10303-21;')) return err('The STEP file is cut off before its end.');
    return ok({ format: 'step', triangles: 0, size: null, noPreview: 'STEP files hold exact surfaces, not triangles. Showing one needs a converter, which this version does not have.' });
  }
  try {
    const file = open(data, format.value);
    const packed = compression(file.json);
    if (packed) return ok({ format: format.value, triangles: 0, size: null, noPreview: `The model uses ${packed}, which cannot be shown here.` });
    const { corners } = readMesh(file);
    if (!corners.length) return err('The file has no surfaces in it.');
    return ok({ format: format.value, triangles: corners.length / 9, size: extent(corners), noPreview: null });
  } catch (error) {
    if (error instanceof ModelError) return err(`The model cannot be used: ${error.message}.`);
    return err('The model file is damaged.');
  }
}

/** Triangles for a preview. Call only when someone asks to see the model. */
export function loadMesh(data: Uint8Array, format: ModelFormat): Result<Mesh> {
  if (format === 'step') return err('STEP needs a converter first.');
  try {
    return ok(readMesh(open(data, format)));
  } catch (error) {
    return err(error instanceof ModelError ? `The model cannot be shown: ${error.message}.` : 'The model file is damaged.');
  }
}

function compression(json: Gltf): string | null {
  const required = Array.isArray(json.extensionsRequired) ? json.extensionsRequired.filter((e): e is string => typeof e === 'string') : [];
  const readable = /^(KHR_materials_|KHR_texture_|KHR_lights_|EXT_texture_)/;
  const other = required.filter((e) => !readable.test(e));
  return other.length ? `"${other[0]!.slice(0, 40)}"` : null;
}

interface OpenFile {
  json: Gltf;
  binary: Uint8Array | null;
}

function open(data: Uint8Array, format: 'glb' | 'gltf'): OpenFile {
  let text: string;
  let binary: Uint8Array | null = null;
  if (format === 'gltf') text = new TextDecoder().decode(data);
  else {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    need(data.byteLength >= 20, 'it is too short');
    need(view.getUint32(4, true) === 2, 'only GLB version 2 is supported');
    need(view.getUint32(8, true) <= data.byteLength, 'it is cut off before its end');
    const jsonLength = view.getUint32(12, true);
    need(view.getUint32(16, true) === 0x4e4f534a && 20 + jsonLength <= data.byteLength, 'its description is missing');
    text = new TextDecoder().decode(data.subarray(20, 20 + jsonLength));
    const next = 20 + jsonLength;
    if (next + 8 <= data.byteLength) {
      const length = view.getUint32(next, true);
      need(next + 8 + length <= data.byteLength, 'its data is cut off');
      if (view.getUint32(next + 4, true) === 0x004e4942) binary = data.subarray(next + 8, next + 8 + length);
    }
  }
  let json: Gltf;
  try {
    json = JSON.parse(text) as Gltf;
  } catch {
    throw new ModelError('its description is damaged');
  }
  need(typeof json === 'object' && json !== null && !Array.isArray(json), 'its description is damaged');
  need(typeof json.asset?.version === 'string' && json.asset.version.startsWith('2.'), 'only glTF version 2 is supported');
  for (const item of [...(json.buffers ?? []), ...(json.images ?? [])]) {
    need(item.uri === undefined || (typeof item.uri === 'string' && item.uri.startsWith('data:')), 'it needs other files. Save it as a single GLB file');
  }
  return { json, binary };
}

type Matrix = number[];
const IDENTITY: Matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
/** Column-major, as glTF stores them. */
const multiply = (a: Matrix, b: Matrix): Matrix => Array.from({ length: 16 }, (_, i) => [0, 1, 2, 3].reduce((sum, k) => sum + a[k * 4 + (i % 4)]! * b[Math.floor(i / 4) * 4 + k]!, 0));
const numbers = (value: unknown, count: number, fallback: number[]): number[] => {
  if (value === undefined) return fallback;
  need(Array.isArray(value) && value.length === count && value.every(Number.isFinite), 'it places a shape with damaged numbers');
  return value as number[];
};
function localMatrix(node: NonNullable<Gltf['nodes']>[number]): Matrix {
  if (node.matrix !== undefined) return numbers(node.matrix, 16, IDENTITY);
  const [x, y, z, w] = numbers(node.rotation, 4, [0, 0, 0, 1]) as [number, number, number, number];
  const s = numbers(node.scale, 3, [1, 1, 1]);
  const t = numbers(node.translation, 3, [0, 0, 0]);
  const r = [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)];
  return [r[0]! * s[0]!, r[1]! * s[0]!, r[2]! * s[0]!, 0, r[3]! * s[1]!, r[4]! * s[1]!, r[5]! * s[1]!, 0, r[6]! * s[2]!, r[7]! * s[2]!, r[8]! * s[2]!, 0, t[0]!, t[1]!, t[2]!, 1];
}

const COMPONENT = { 5121: 1, 5123: 2, 5125: 4, 5126: 4 } as const;

function readMesh({ json, binary }: OpenFile): Mesh {
  const { nodes = [], meshes = [], accessors = [], bufferViews = [], buffers = [] } = json;
  need(compression(json) === null, 'it is compressed in a way this version cannot read');
  const opened = new Map<number, Uint8Array>();
  const bufferAt = (i: number): Uint8Array => {
    const known = opened.get(i);
    if (known) return known;
    const { uri } = buffers[i]!;
    let bytes: Uint8Array;
    if (uri === undefined) {
      need(i === 0 && binary, 'its data is missing');
      bytes = binary!;
    } else {
      const comma = (uri as string).indexOf(',');
      need(/;base64$/.test((uri as string).slice(0, comma)), 'its data is stored in an unknown way');
      try {
        bytes = Uint8Array.from(atob((uri as string).slice(comma + 1)), (c) => c.charCodeAt(0));
      } catch {
        throw new ModelError('its data is damaged');
      }
    }
    opened.set(i, bytes);
    return bytes;
  };
  const read = (at: unknown, type: 'VEC3' | 'SCALAR') => {
    const accessor = accessors[index(at, accessors.length, 'list')]!;
    need(accessor.type === type && accessor.sparse === undefined && accessor.bufferView !== undefined, 'it stores shapes in a way this version cannot read');
    const bytesEach = COMPONENT[accessor.componentType as keyof typeof COMPONENT];
    need(bytesEach && (type === 'SCALAR') === (accessor.componentType !== 5126), 'it stores shapes in a way this version cannot read');
    const view = bufferViews[index(accessor.bufferView, bufferViews.length, 'data block')]!;
    const buffer = bufferAt(index(view.buffer, buffers.length, 'data block'));
    const count = whole(accessor.count);
    need(count <= MAX_VERTICES, 'it has too many points');
    const width = type === 'VEC3' ? 3 : 1;
    const stride = whole(view.byteStride) || width * bytesEach!;
    const start = whole(view.byteOffset) + whole(accessor.byteOffset);
    need(count === 0 || start + stride * (count - 1) + width * bytesEach! <= Math.min(buffer.byteLength, whole(view.byteOffset) + whole(view.byteLength)), 'it reads past the end of its data');
    const data = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    const get = (offset: number) => (accessor.componentType === 5126 ? data.getFloat32(offset, true) : bytesEach === 4 ? data.getUint32(offset, true) : bytesEach === 2 ? data.getUint16(offset, true) : data.getUint8(offset));
    return { count, at: (i: number, part = 0) => get(start + i * stride + part * bytesEach!) };
  };

  const out: number[] = [];
  const visiting = new Set<number>();
  const visit = (i: number, parent: Matrix): void => {
    need(!visiting.has(i) && visiting.size < 200, 'its parts contain each other');
    visiting.add(i);
    const node = nodes[i]!;
    const world = multiply(parent, localMatrix(node));
    if (node.mesh !== undefined) {
      for (const primitive of meshes[index(node.mesh, meshes.length, 'shape')]!.primitives ?? []) {
        // 4 is separate triangles, and the default. Lines and points have no surface.
        if ((primitive.mode ?? 4) !== 4) continue;
        const points = read(primitive.attributes?.POSITION, 'VEC3');
        const order = primitive.indices === undefined ? null : read(primitive.indices, 'SCALAR');
        const total = Math.floor((order?.count ?? points.count) / 3) * 3;
        need(out.length / 3 + total <= MAX_VERTICES, 'it has too many triangles');
        for (let k = 0; k < total; k++) {
          const v = order ? index(order.at(k), points.count, 'point') : k;
          const [x, y, z] = [points.at(v, 0), points.at(v, 1), points.at(v, 2)];
          const [wx, wy, wz] = [0, 1, 2].map((r) => world[r]! * x + world[4 + r]! * y + world[8 + r]! * z + world[12 + r]!) as [number, number, number];
          need(Number.isFinite(wx + wy + wz), 'it has points with no position');
          // glTF is in metres with Y up and Z toward the viewer.
          out.push(wx * 1000, wz * 1000, wy * 1000);
        }
      }
    }
    for (const child of (Array.isArray(node.children) ? node.children : []) as unknown[]) visit(index(child, nodes.length, 'part'), world);
    visiting.delete(i);
  };
  const scene = json.scenes?.length ? json.scenes[index(json.scene ?? 0, json.scenes.length, 'scene')]!.nodes : undefined;
  const roots = Array.isArray(scene) ? scene : nodes.map((_, i) => i);
  for (const root of roots as unknown[]) visit(index(root, nodes.length, 'part'), IDENTITY);
  return { corners: Float32Array.from(out) };
}

function extent(corners: Float32Array): Vector3 {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  corners.forEach((v, i) => {
    low[i % 3] = Math.min(low[i % 3]!, v);
    high[i % 3] = Math.max(high[i % 3]!, v);
  });
  return { x: high[0]! - low[0]!, y: high[1]! - low[1]!, z: high[2]! - low[2]! };
}

/** Puts a point of the model where it belongs on the footprint: scale, turn about X, Y and Z, then move. Millimetres. */
export function placer(model: Pick<PartModel, 'scale' | 'rotation' | 'offset'>): (p: Vector3) => Vector3 {
  const turn = (degrees: number) => [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)] as const;
  const [[cx, sx], [cy, sy], [cz, sz]] = [turn(model.rotation.x), turn(model.rotation.y), turn(model.rotation.z)];
  return (p) => {
    let [x, y, z] = [p.x * model.scale.x, p.y * model.scale.y, p.z * model.scale.z];
    [y, z] = [y * cx - z * sx, y * sx + z * cx];
    [x, z] = [x * cy + z * sy, z * cy - x * sy];
    // Counter-clockwise as seen from above, where Y runs down the board: the same sense as pads.
    [x, y] = [x * cz + y * sz, y * cz - x * sz];
    return { x: x + model.offset.x / 1e6, y: y + model.offset.y / 1e6, z: z + model.offset.z / 1e6 };
  };
}

/** Turns another format into GLB. None ships yet; one would run in its own worker through the resource manager. */
export interface ModelConverter {
  readonly from: ModelFormat;
  convert(data: Uint8Array, signal: AbortSignal): Promise<Result<Uint8Array>>;
}
