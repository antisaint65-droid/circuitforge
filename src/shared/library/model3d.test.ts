import { describe, expect, it } from 'vitest';
import { makeGlb } from '../../../tests/fixtures/library';
import { toBase64 } from './exchange';
import { detectModel, inspectModel, loadMesh, MAX_MODEL_BYTES, placer } from './model3d';

const bytes = (text: string) => new TextEncoder().encode(text);
const why = (data: Uint8Array, name = 'a.glb') => {
  const r = inspectModel(data, name);
  return r.ok ? 'accepted' : r.error;
};
const STEP = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN'));\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n";

describe('3D files', () => {
  it('are measured in millimetres, with up away from the board', () => {
    const info = inspectModel(makeGlb(), 'a.glb');
    if (!info.ok) throw new Error(info.error);
    expect(info.value).toMatchObject({ format: 'glb', triangles: 2, noPreview: null });
    expect([info.value.size!.x, info.value.size!.y, info.value.size!.z].map((v) => Number(v.toFixed(4)))).toEqual([4, 2, 1]);
  });
  it('follow the positions of nested parts', () => {
    const moved = makeGlb((json) => {
      json.nodes = [{ children: [1], translation: [0.01, 0, 0] }, { mesh: 0, scale: [2, 2, 2] }];
    });
    const mesh = loadMesh(moved, 'glb');
    if (!mesh.ok) throw new Error(mesh.error);
    const xs = [...mesh.value.corners].filter((_, i) => i % 3 === 0);
    expect([Math.min(...xs), Math.max(...xs)].map((v) => Number(v.toFixed(3)))).toEqual([10, 18]);
  });
  it('can be GLTF with its data inside', () => {
    const glb = makeGlb();
    const jsonLength = new DataView(glb.buffer).getUint32(12, true);
    const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength)));
    json.buffers[0].uri = `data:application/octet-stream;base64,${toBase64(glb.subarray(28 + jsonLength))}`;
    expect(inspectModel(bytes(JSON.stringify(json)), 'a.gltf')).toMatchObject({ ok: true, value: { triangles: 2 } });
  });
  it('that are STEP are recognised and never pretended to be viewable', () => {
    const info = inspectModel(bytes(STEP), 'a.step');
    expect(info).toMatchObject({ ok: true, value: { format: 'step', size: null, noPreview: expect.stringContaining('converter') } });
    expect(detectModel(bytes(STEP), 'a.stp').ok).toBe(true);
    expect(loadMesh(bytes(STEP), 'step').ok).toBe(false);
    expect(why(bytes(STEP.slice(0, 60)), 'a.step')).toContain('cut off');
  });
  it('with compressed shapes are kept, and say they cannot be shown', () => {
    expect(inspectModel(makeGlb((j) => (j.extensionsRequired = ['KHR_draco_mesh_compression'])), 'a.glb')).toMatchObject({ ok: true, value: { noPreview: expect.stringContaining('KHR_draco') } });
  });
  it('are refused when they are damaged, reach outside themselves, or are not what they say', () => {
    const accessor = (change: object) => makeGlb((j) => Object.assign((j.accessors as object[])[0]!, change));
    for (const [data, reason] of [
      [new Uint8Array(), 'empty'],
      [bytes('<html><script>alert(1)</script>'), 'not a GLB'],
      [makeGlb().subarray(0, 100), 'cut off'],
      [makeGlb((j) => (j.asset = { version: '1.0' })), 'version 2'],
      [makeGlb((j) => (j.buffers = [{ byteLength: 60, uri: 'https://evil.example/x.bin' }])), 'needs other files'],
      [makeGlb((j) => (j.images = [{ uri: '../../secret.png' }])), 'needs other files'],
      [accessor({ count: 1e9 }), 'too many points'],
      [accessor({ count: 400 }), 'past the end'],
      [accessor({ byteOffset: -4 }), 'not a whole number'],
      [accessor({ bufferView: 7 }), 'not there'],
      [accessor({ componentType: 5120 }), 'cannot read'],
      [makeGlb((j) => (j.nodes = [{ mesh: 0, children: [0] }])), 'contain each other'],
      [makeGlb((j) => (j.meshes = [])), 'not there'],
      [makeGlb((j) => (j.nodes = [])), 'not there'],
      [makeGlb(() => {}, [0, 0, 0, Number.NaN, 0, 0, 0, 1, 0, 0, 0, 1]), 'no position'],
    ] as const) expect([reason, why(data)]).toEqual([reason, expect.stringContaining(reason)]);
    expect(why(makeGlb(), 'a.step')).toContain('content is GLB');
    expect(why(new Uint8Array(MAX_MODEL_BYTES + 1))).toContain('limit');
  });
  it('are scaled, turned and moved in that order', () => {
    const put = placer({ scale: { x: 2, y: 1, z: 1 }, rotation: { x: 0, y: 0, z: 90 }, offset: { x: 1e6, y: 0, z: 5e5 } });
    const p = put({ x: 1, y: 0, z: 0 });
    // A quarter turn anticlockwise from above points X up the board, where Y is negative.
    expect([p.x, p.y, p.z].map((v) => Number(v.toFixed(6)))).toEqual([1, -2, 0.5]);
    const tip = placer({ scale: { x: 1, y: 1, z: 1 }, rotation: { x: 90, y: 0, z: 0 }, offset: { x: 0, y: 0, z: 0 } })({ x: 0, y: 1, z: 0 });
    expect(Number(tip.z.toFixed(6))).toBe(1);
  });
});
