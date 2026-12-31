import { Box3, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, type Object3D, Raycaster, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { mm } from '@/shared/core/units';
import { BUILTIN_PARTS } from '@/shared/library/builtin';
import { type FootprintPlan, makeFootprint } from '@/shared/library/makers';
import { isInside } from '@/shared/pcb/board';
import type { ProjectDocument } from '@/shared/project/model';
import { createFromTemplate } from '@/shared/project/templates';
import type { Footprint } from '@/shared/shapes/model';
import type { ComponentDefinition } from '@/shared/components/model';
import { arcPoints, collectItems } from './boardItems';
import { BoardScene, type BoardView, distanceToFit } from './boardScene';
import { modelMatrix } from './models';
import { buildPackage } from './packageGeometry';
import { describePackage, generatedNote, ledColor } from '@/shared/pcb/packageShape';
import { findRoom, firstOutline, roomOf, waitingParts } from '@/shared/pcb/place';
import { xray } from './state';

const example = createFromTemplate('routed-board', { name: 'x' });
const WHOLE: BoardView = { layers: {}, solo: null, exploded: 0, substrate: 1, parts: 1, airwires: true, unproven: true, netId: null };

const part = (over: Partial<ComponentDefinition>, plan: Partial<FootprintPlan>, body?: [number, number, number?]) => {
  const footprint: Footprint = {
    id: 'fp',
    version: 1,
    name: 'x',
    source: 'user',
    pads: makeFootprint({ layout: 'two_pad', mount: 'smd', count: 2, pitch: mm(1.27), span: mm(5), padLength: mm(1.5), padWidth: mm(0.6), ...plan }).pads,
  };
  const definition: ComponentDefinition = {
    id: 'd', version: 1, name: 'Thing', description: '', category: 'integrated_circuit', referencePrefix: 'U', pins: [], source: 'user', specifications: [], footprintRef: 'fp',
    packages: [{ id: 'p', name: 'x', footprintRef: 'fp', ...(body && { body: { length: mm(body[0]), width: mm(body[1]), ...(body[2] && { height: mm(body[2]) }), provenance: { basis: 'user' as const } } }) }],
    ...over,
  };
  return { definition, footprint, shape: describePackage(definition, definition.packages![0], footprint) };
};
const builtin = (id: string) => BUILTIN_PARTS.findLast((p) => p.definition.id === id)!;
const shapeOf = (id: string) => {
  const { definition, footprints } = builtin(id);
  return describePackage(definition, definition.packages![0], footprints[0]!);
};

describe('generated package shapes', () => {
  it('follow the pads and the kind of part', () => {
    const smd = { layout: 'dual_row', count: 16, span: mm(5.4) } as const;
    const tht = { mount: 'through_hole', padLength: mm(1.6), padWidth: mm(1.6), drill: mm(0.8) } as const;
    const cases: [string, ReturnType<typeof part>][] = [
      ['gull_wing', part({}, smd, [9.9, 3.9, 1.75])],
      ['gull_wing', part({}, { layout: 'quad', count: 32, pitch: mm(0.8), span: mm(8.4) }, [7, 7])],
      ['no_lead', part({}, { layout: 'quad', count: 24, pitch: mm(0.5), span: mm(3.4), padLength: mm(0.6), padWidth: mm(0.25), exposed: { width: mm(2), height: mm(2) } }, [4, 4])],
      ['dip', part({}, { ...tht, layout: 'dual_row', count: 8, pitch: mm(2.54), span: mm(7.62) }, [9.8, 6.35])],
      ['axial', part({ category: 'passive', referencePrefix: 'R' }, { ...tht, span: mm(10.16) }, [6.3, 2.3])],
      ['radial_can', part({ category: 'passive', referencePrefix: 'C' }, { ...tht, span: mm(2.5) }, [6.3, 6.3, 11])],
      ['radial_disc', part({ category: 'passive', referencePrefix: 'C' }, { ...tht, span: mm(5) })],
      ['led_round', part({ categoryId: 'leds', referencePrefix: 'D' }, { ...tht, span: mm(2.54) })],
      ['header', part({ category: 'connector', referencePrefix: 'J' }, { ...tht, layout: 'dual_row', count: 10, pitch: mm(2.54), span: mm(2.54) })],
      ['leaded_block', part({ referencePrefix: 'Q', category: 'semiconductor' }, { ...tht, layout: 'single_row', count: 3, pitch: mm(2.54) })],
    ];
    expect(cases.map(([, p]) => p.shape.kind)).toEqual(cases.map(([kind]) => kind));
  });
  it('keep the stated size and say what was guessed', () => {
    expect(shapeOf('cf-ti-ne555')).toMatchObject({ kind: 'gull_wing', width: 3.98, depth: 5, height: 1.75, estimated: [] });
    expect(shapeOf('cf-led')).toMatchObject({ kind: 'led_chip', width: 2, depth: 1.25, height: 0.7, estimated: [] });
    expect(shapeOf('cf-power-input-2')).toMatchObject({ kind: 'header', height: 8.54, estimated: [] });
    // The capacitor's height depends on its value, so the library does not state one.
    expect(shapeOf('cf-capacitor')).toMatchObject({ kind: 'chip', estimated: ['height'] });
    expect(part({}, {}).shape.estimated).toEqual(['outline', 'height']);
  });
  it('are never described as a real model', () => {
    for (const id of ['cf-ti-ne555', 'cf-capacitor', 'cf-power-input-2']) {
      const note = generatedNote(shapeOf(id));
      expect(note).toMatch(/^Generated from package dimensions/);
      expect(note).toMatch("not the maker's 3D model");
    }
    expect(generatedNote(shapeOf('cf-capacitor'))).toMatch('its height is estimated');
  });
  it('fill the size the package states, and are more than a box', () => {
    for (const id of ['cf-ti-ne555', 'cf-ti-sn74hc00', 'cf-resistor', 'cf-led']) {
      const shape = shapeOf(id);
      const box = new Box3();
      let triangles = 0;
      for (const g of buildPackage(shape, 1).values()) {
        g.computeBoundingBox();
        box.union(g.boundingBox!);
        triangles += g.getAttribute('position').count / 3;
        expect([...g.getAttribute('position').array].every(Number.isFinite)).toBe(true);
      }
      expect(box.max.z).toBeCloseTo(shape.height, 1);
      expect(box.min.z).toBeGreaterThanOrEqual(-0.001);
      expect(triangles).toBeGreaterThan(40);
    }
    // Pins go through the board; a body does not.
    const header = new Box3();
    for (const g of buildPackage(shapeOf('cf-power-input-2'), 0).values()) header.union(new Box3().setFromBufferAttribute(g.getAttribute('position') as never));
    expect([header.min.z, header.max.z]).toEqual([-3, expect.closeTo(8.54, 2)]);
  });
  it('take an LED colour only from words that name one', () => {
    expect(ledColor('Red')).toBe('#ff2a1a');
    expect(ledColor('Reduced', 'LED')).toBe(ledColor(undefined));
  });
});

const find = (scene: BoardScene, test: (o: Object3D) => boolean): Object3D[] => {
  const found: Object3D[] = [];
  scene.root.traverse((o) => test(o) && found.push(o));
  return found;
};
const ready = (doc: ProjectDocument = example, view = WHOLE) => {
  const scene = new BoardScene('full');
  scene.setProject(doc);
  scene.setView(view);
  scene.root.updateMatrixWorld(true);
  return scene;
};
/** Straight down at a point on the board, in millimetres. */
const pickAt = (scene: BoardScene, x: number, y: number, from: 1 | -1 = 1) => {
  scene.root.updateMatrixWorld(true);
  return scene.pick(new Raycaster(new Vector3(x - 20, 15 - y, 100 * from), new Vector3(0, 0, -from)));
};

describe('the board scene', () => {
  it('draws repeated parts and vias once each and places them by number', () => {
    const scene = ready();
    const parts = find(scene, (o) => o instanceof InstancedMesh && o.userData.parts) as InstancedMesh[];
    const chips = parts.filter((o) => (o.userData.parts as string[]).includes('c1'));
    expect(chips.every((o) => o.count === 3)).toBe(true);
    expect(parts.some((o) => (o.userData.parts as string[]).join() === 'r1,r2,r3')).toBe(true);
    // 10 vias of one size on 4 copper layers: 4 shapes, not 40.
    const rings = find(scene, (o) => o instanceof InstancedMesh && !o.userData.parts && o.count === 10);
    expect(rings).toHaveLength(4);
  });
  it('puts parts exactly where the project says, on either side', () => {
    const scene = ready({ ...example, pcb: { ...example.pcb, footprints: example.pcb.footprints.map((f) => (f.componentId === 'r1' ? { ...f, side: 'back' } : f)) } });
    const at = (id: string, up = 0) => {
      const mesh = find(scene, (o) => (o.userData.parts as string[] | undefined)?.includes(id) ?? false)[0] as InstancedMesh;
      const m = new Matrix4();
      mesh.getMatrixAt((mesh.userData.parts as string[]).indexOf(id), m);
      return new Vector3(0, 0, up).applyMatrix4(m.premultiply(mesh.matrixWorld));
    };
    expect(at('u1').toArray()).toEqual([0, 0, expect.closeTo(0.835, 2)]);
    expect(at('r1').toArray()).toEqual([expect.closeTo(8), expect.closeTo(3), expect.closeTo(-0.835, 2)]);
    // Turned over, so its body hangs away from the board instead of standing inside it.
    expect(at('r1', 1).z).toBeLessThan(-1.5);
    expect(at('u1', 1).z).toBeGreaterThan(1.5);
  });
  it('finds the part, track, or hole under a finger, and nothing on bare board', () => {
    const scene = ready();
    expect(pickAt(scene, 20, 15)).toEqual({ kind: 'part', componentId: 'u1' });
    expect(pickAt(scene, 14, 15.635)).toEqual({ kind: 'net', netId: 'n-out' });
    expect(pickAt(scene, 4, 4)).toEqual({ kind: 'hole', holeId: 'hole-1' });
    expect(pickAt(scene, 35, 15)).toBeNull();
    expect(pickAt(scene, 20, 17.9, -1)).toEqual({ kind: 'net', netId: 'n-timing' });
  });
  it('ignores what is hidden', () => {
    const scene = ready(example, { ...WHOLE, parts: 0 });
    expect(pickAt(scene, 20, 15)?.kind).not.toBe('part');
    scene.setView({ ...WHOLE, solo: 'in1-cu' });
    expect(pickAt(scene, 14, 15.635)).toBeNull();
  });
  it('pulls layers apart in order and stretches the vias to match', () => {
    const scene = ready(example, { ...WHOLE, exploded: 1 });
    const heights = ['f-cu', 'in1-cu', 'in2-cu', 'b-cu'].map((id) => (scene as unknown as { levels: { layerId?: string; role: string; object: Object3D }[] }).levels.find((l) => l.layerId === id && l.role === 'copper')!.object.position.z);
    expect(heights).toEqual([...heights].sort((a, b) => b - a));
    const barrels = (scene as unknown as { barrels: Object3D }).barrels;
    expect(barrels.scale.z).toBeGreaterThanOrEqual(heights[0]! - heights[3]!);
    expect(barrels.scale.z).toBeLessThan((heights[0]! - heights[3]!) * 1.1);
    scene.setView(WHOLE);
    expect(barrels.scale.z).toBeCloseTo(1.6);
  });
  it('fades one layer without touching another', () => {
    const scene = ready(example, { ...WHOLE, layers: { 'f-cu': { visible: true, opacity: 0.3 }, 'b-cu': { visible: false, opacity: 1 } } });
    const levels = (scene as unknown as { levels: { layerId?: string; role: string; object: Object3D }[] }).levels;
    const opacity = (id: string) => {
      let seen = -1;
      levels.find((l) => l.layerId === id && l.role === 'copper')!.object.traverse((o) => o instanceof Mesh && (seen = (o.material as MeshStandardMaterial).opacity));
      return seen;
    };
    expect([opacity('f-cu'), opacity('in1-cu')]).toEqual([0.3, 1]);
    expect(levels.find((l) => l.layerId === 'b-cu')!.object.visible).toBe(false);
  });
  it('shows a drag without changing the project, and puts it back', () => {
    const scene = ready();
    const before = JSON.stringify(example);
    scene.select('r3');
    scene.preview({ x: mm(35), y: mm(15) });
    expect(pickAt(scene, 35, 15)).toEqual({ kind: 'part', componentId: 'r3' });
    scene.preview(null);
    expect(pickAt(scene, 35, 15)).toBeNull();
    expect(pickAt(scene, 11, 15.635)).toEqual({ kind: 'part', componentId: 'r3' });
    expect(JSON.stringify(example)).toBe(before);
  });
  it('frees everything it made, and does not grow with use', () => {
    const scene = ready();
    scene.select('u1');
    let start = 0;
    const freed = { made: 0, gone: 0 };
    const watch = () =>
      scene.root.traverse((o) => {
        for (const item of o instanceof Mesh ? [o.geometry, ...[o.material].flat()] : []) {
          if (item.userData.watched) continue;
          item.userData.watched = true;
          freed.made++;
          item.addEventListener('dispose', () => freed.gone++);
        }
      });
    for (let i = 0; i < 12; i++) {
      watch();
      scene.setProject({ ...example, pcb: { ...example.pcb, footprints: example.pcb.footprints.map((f) => ({ ...f, rotation: i * 10 })) } });
      // Turning parts off their tracks adds connections to route, once.
      if (i === 0) start = scene.held;
    }
    watch();
    expect(scene.held).toBe(start);
    scene.dispose();
    expect(scene.held).toBe(0);
    expect(freed.gone).toBe(freed.made);
    expect(freed.made).toBeGreaterThan(50);
  });
  it('copes with an empty project, a board with no outline, and parts with no shape', () => {
    for (const doc of [
      createFromTemplate('blank', { name: 'x' }),
      createFromTemplate('led-indicator', { name: 'x' }),
      { ...example, pcb: { ...example.pcb, outline: [] } },
      { ...example, shapes: { ...example.shapes, footprints: [] } },
      { ...example, pcb: { ...example.pcb, footprints: example.pcb.footprints.map((f) => ({ ...f, position: { x: mm(500), y: mm(-80) } })) } },
    ]) {
      const scene = ready(doc);
      scene.setView({ ...WHOLE, exploded: 0.5, netId: 'n-gnd' });
      scene.dispose();
    }
  });
  it('draws 12 layers and hundreds of parts in few pieces', () => {
    const many = Array.from({ length: 400 }, (_, i) => i);
    const base = example.components.find((c) => c.id === 'r1')!;
    const doc: ProjectDocument = {
      ...example,
      components: many.map((i) => ({ ...base, id: `p${i}`, reference: `R${i}` })),
      connectivity: { ...example.connectivity, nets: example.connectivity.nets.map((n) => ({ ...n, pins: [] })) },
      pcb: { ...example.pcb, footprints: many.map((i) => ({ id: `f${i}`, componentId: `p${i}`, position: { x: mm(1 + (i % 20) * 2), y: mm(1 + Math.floor(i / 20) * 1.4) }, rotation: 0, side: 'front', locked: false })) },
    };
    const scene = ready(doc);
    expect(find(scene, (o) => o instanceof Mesh).length).toBeLessThan(70);
  });
});

describe('fitting the camera', () => {
  it('keeps every corner in view from any side and in any shape of screen', () => {
    const size = { width: 90, depth: 30, height: 12 };
    for (const aspect of [0.5, 1, 2.2]) {
      for (const from of [new Vector3(0, -0.0005, 1), new Vector3(0.6, -1, 0.9), new Vector3(0, -1, 0.1), new Vector3(0, -0.0005, -1)]) {
        const far = distanceToFit(from, size, 32, aspect);
        const half = Math.tan((32 * Math.PI) / 360);
        const n = from.clone().normalize();
        for (const [x, y, z] of [[45, 15, 6], [-45, 15, 6], [45, -15, -6]] as const) {
          const p = new Vector3(x, y, z);
          const depth = far - p.dot(n);
          const across = p.clone().addScaledVector(n, -p.dot(n)).length();
          expect(across).toBeLessThan(depth * half * Math.max(1, aspect) * Math.SQRT2);
        }
      }
    }
  });
});

describe('library models', () => {
  const model = (over = {}) => ({ scale: { x: 1, y: 1, z: 1 }, rotation: { x: 0, y: 0, z: 0 }, offset: { x: 0, y: 0, z: 0 }, ...over });
  it('stand upright: metres with Y up become millimetres with Z away from the board', () => {
    const up = new Vector3(0, 0.001, 0).applyMatrix4(modelMatrix(model()));
    expect(up.toArray().map((v) => Math.round(v * 1e6) / 1e6)).toEqual([0, 0, 1]);
    expect(modelMatrix(model()).determinant()).toBeGreaterThan(0);
  });
  it('turn and move the way the library preview does', () => {
    // Counter-clockwise from above, and an offset whose Y runs down the board.
    const at = new Vector3(0.001, 0, 0).applyMatrix4(modelMatrix(model({ rotation: { x: 0, y: 0, z: 90 }, offset: { x: mm(2), y: mm(3), z: mm(1) } })));
    expect(at.toArray().map((v) => Math.round(v * 1e6) / 1e6)).toEqual([2, -2, 1]);
  });
});

describe('finding a place', () => {
  const room = (id: string) => roomOf(builtin(id).definition, builtin(id).footprints[0]!);
  it('puts new parts on empty board, clear of others and of each other', () => {
    const spots = findRoom(example, [room('cf-ti-ne555'), room('cf-led'), room('cf-led')]);
    expect(new Set(spots.map((p) => `${p.x},${p.y}`)).size).toBe(3);
    for (const p of spots) {
      expect(isInside(p, example.pcb.outline)).toBe(true);
      expect(pickAt(ready(), p.x / 1e6, p.y / 1e6)?.kind ?? 'empty').not.toBe('part');
    }
  });
  it('puts them beside the board when it is full or not drawn', () => {
    const tiny = { ...example, pcb: { ...example.pcb, outline: [{ x: 0, y: 0 }, { x: mm(2), y: 0 }, { x: mm(2), y: mm(2) }, { x: 0, y: mm(2) }] } };
    expect(isInside(findRoom(tiny, [room('cf-ti-ne555')])[0]!, tiny.pcb.outline)).toBe(false);
    expect(findRoom(createFromTemplate('blank', { name: 'x' }), [room('cf-led')])).toHaveLength(1);
  });
  it('draws a first board around whatever is placed', () => {
    const outline = firstOutline({ ...example, pcb: { ...example.pcb, outline: [] } });
    expect(example.pcb.footprints.every((f) => isInside(f.position, outline))).toBe(true);
  });
  it('lists parts that are waiting, and which cannot be placed yet', () => {
    expect(waitingParts(example)).toEqual([]);
    expect(waitingParts(createFromTemplate('led-indicator', { name: 'x' })).map((w) => [w.component.reference, w.footprint])).toEqual([['J1', null], ['R1', null], ['D1', null]]);
  });
});

describe('small pieces', () => {
  it('finds each pad once, with its net and side', () => {
    const { pads, parts, shapeless } = collectItems(example);
    expect([parts.length, shapeless.length, pads.length]).toEqual([9, 0, 24]);
    expect(pads.filter((p) => p.hole).map((p) => p.part.component.reference)).toEqual(['J1', 'J1']);
    expect(pads.every((p) => p.side === 'front')).toBe(true);
  });
  it('draws arcs through all three points, whichever way they turn', () => {
    for (const [a, b, c] of [[{ x: 100, y: 0 }, { x: 0, y: 100 }, { x: -100, y: 0 }], [{ x: -100, y: 0 }, { x: 0, y: 100 }, { x: 100, y: 0 }]] as const) {
      const points = arcPoints(a, b, c, 24);
      for (const p of [a, b, c]) expect(Math.min(...points.map((q) => Math.hypot(q.x - p.x, q.y - p.y)))).toBeLessThan(0.01);
      expect(Math.min(...points.map((p) => p.y))).toBeGreaterThan(-0.01);
    }
  });
  it('keeps the front copper solid in X-ray and thins what covers it', () => {
    const { layers, substrate, parts } = xray(example.pcb.layers);
    expect(layers['f-cu']).toBeUndefined();
    expect([layers['in1-cu']!.opacity, layers['f-mask']!.opacity, substrate, parts].every((o) => o < 0.5)).toBe(true);
  });
});
