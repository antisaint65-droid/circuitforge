import { describe, expect, it } from 'vitest';
import { mm } from '../core/units';
import type { ProjectDocument } from '../project/model';
import { createFromTemplate } from '../project/templates';
import type { Pad } from '../shapes/model';
import { findCopperConflicts, outlineDistance } from './copper';
import { minimumFor } from './designRules';

const p = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
const track = (id: string, netId: string, from: [number, number], to: [number, number], width = 0.25, layerId = 'f-cu') => ({
  id, netId, layerId, width: mm(width), start: p(...from), end: p(...to),
});
const board = (edit: (doc: ProjectDocument) => void) => {
  const doc = createFromTemplate('led-indicator', { name: 'x' });
  edit(doc);
  return doc;
};
const conflicts = (doc: ProjectDocument) => findCopperConflicts(doc).map((c) => ({ ids: [c.a.id, c.b.id].sort(), gap: c.gap }));

describe('distance between outlines', () => {
  const square = [p(0, 0), p(2, 0), p(2, 2), p(0, 2)];
  it('measures edges, corners, crossings and containment', () => {
    expect(outlineDistance(square, [p(5, 1)])).toBe(mm(3));
    expect(outlineDistance([p(5, 6)], square)).toBe(mm(5));
    expect(outlineDistance(square, [p(-1, 1), p(3, 1)])).toBe(0);
    expect(outlineDistance(square, [p(1, 1)])).toBe(0);
    expect(outlineDistance([p(0.5, 0.5), p(1, 0.5), p(1, 1), p(0.5, 1)], square)).toBe(0);
    expect(outlineDistance([p(0, 0), p(4, 0)], [p(0, 3), p(4, 3)])).toBe(mm(3));
    // A round pad has no area once its radius is taken away.
    expect(outlineDistance([p(0, 0), p(0, 0), p(0, 0), p(0, 0)], [p(2, 0), p(2, 0), p(2, 0), p(2, 0)])).toBe(mm(2));
  });
});

describe('tracks and vias', () => {
  it('that cross on one layer are a short', () => {
    const doc = board((d) => d.pcb.tracks.push(track('a', 'n-5v', [0, 0], [4, 0]), track('b', 'n-gnd', [2, -2], [2, 2])));
    expect(conflicts(doc)).toMatchObject([{ ids: ['a', 'b'] }]);
    expect(findCopperConflicts(doc)[0]!.gap).toBeLessThanOrEqual(0);
  });
  it('on different layers, or of the same net, are fine', () => {
    expect(conflicts(board((d) => d.pcb.tracks.push(track('a', 'n-5v', [0, 0], [4, 0]), track('b', 'n-gnd', [2, -2], [2, 2], 0.25, 'b-cu'))))).toEqual([]);
    expect(conflicts(board((d) => d.pcb.tracks.push(track('a', 'n-5v', [0, 0], [4, 0]), track('b', 'n-5v', [2, -2], [2, 2]))))).toEqual([]);
  });
  it('are measured edge to edge, against the strictest limit', () => {
    // Centres 0.45 mm apart, each 0.25 mm wide: a 0.2 mm gap, exactly the net-class limit.
    const at = (y: number, edit = (_: ProjectDocument) => {}) =>
      board((d) => {
        d.pcb.tracks.push(track('a', 'n-5v', [0, 0], [4, 0]), track('b', 'n-gnd', [0, y], [4, y]));
        edit(d);
      });
    expect(conflicts(at(0.45))).toEqual([]);
    expect(conflicts(at(0.44))).toEqual([{ ids: ['a', 'b'], gap: mm(0.19) }]);
    const rule = { id: 'r', createdAt: 0, updatedAt: 0, name: 'Wide gap', kind: 'clearance' as const, minimum: mm(0.5), enabled: true };
    expect(conflicts(at(0.45, (d) => d.designRules.push({ ...rule, scope: 'net', targetId: 'n-gnd' })))).toHaveLength(1);
    expect(conflicts(at(0.45, (d) => d.designRules.push({ ...rule, scope: 'net', targetId: 'n-led' })))).toEqual([]);
    expect(conflicts(at(0.45, (d) => d.designRules.push({ ...rule, scope: 'layer', targetId: 'b-cu' })))).toEqual([]);
    expect(conflicts(at(0.45, (d) => d.designRules.push({ ...rule, scope: 'board', enabled: false })))).toEqual([]);
  });
  it('meet vias on every copper layer', () => {
    const doc = board((d) => {
      d.pcb.vias.push({ id: 'v', netId: 'n-gnd', position: p(2, 0), diameter: mm(0.6), drill: mm(0.3) });
      d.pcb.tracks.push(track('back', 'n-5v', [0, 0], [4, 0], 0.25, 'b-cu'), track('far', 'n-5v', [0, 3], [4, 3]));
    });
    expect(conflicts(doc).map((c) => c.ids)).toEqual([['back', 'v']]);
  });
});

describe('pads', () => {
  const pad = (number: string, x: number, y: number, more: Partial<Pad> = {}): Pad => ({
    id: `pad${number}`, number, shape: 'rect', mount: 'smd', position: p(x, y), width: mm(1), height: mm(1), rotation: 0, ...more,
  });
  /** Places R1 (pad 1 on +5V at the left, pad 2 on LED_A at the right). */
  const placed = (rotation: number, side: 'front' | 'back', edit: (d: ProjectDocument) => void, pads = [pad('1', -2, 0), pad('2', 2, 0)]) =>
    board((d) => {
      d.shapes.footprints.push({ id: 'Resistor_SMD:R_0805_2012Metric', version: 1, name: 'R', source: 'user', pads });
      d.pcb.footprints.push({ id: 'f', componentId: 'r1', position: p(10, 10), rotation, side, locked: false });
      edit(d);
    });
  const probe = (x: number, y: number, layerId = 'f-cu') => (d: ProjectDocument) => d.pcb.tracks.push(track('t', 'n-gnd', [x, y], [x, y], 0.1, layerId));
  const hit = (doc: ProjectDocument) => findCopperConflicts(doc).flatMap((c) => [c.a, c.b]).filter((x) => x.kind === 'pad').map((x) => x.label);

  it('take the net of the pin with their number', () => {
    expect(hit(placed(0, 'front', probe(8, 10)))).toEqual(['R1 pad 1']);
    expect(findCopperConflicts(placed(0, 'front', (d) => d.pcb.tracks.push(track('ok', 'n-5v', [8, 10], [4, 10]))))).toEqual([]);
  });
  it('turn counter-clockwise with their part', () => {
    // Pad 1 starts on the left. A quarter turn counter-clockwise puts it at the bottom, where Y is larger.
    expect(hit(placed(90, 'front', probe(10, 12)))).toEqual(['R1 pad 1']);
    expect(hit(placed(90, 'front', probe(10, 8)))).toEqual(['R1 pad 2']);
  });
  it('are mirrored and on the back layer when the part is on the back', () => {
    expect(hit(placed(0, 'back', probe(12, 10, 'b-cu')))).toEqual(['R1 pad 1']);
    expect(hit(placed(0, 'back', probe(12, 10, 'f-cu')))).toEqual([]);
  });
  it('reach every layer when they have a hole', () => {
    const through = [pad('1', -2, 0, { mount: 'through_hole', drill: mm(0.6) }), pad('2', 2, 0)];
    expect(hit(placed(0, 'front', probe(8, 10, 'b-cu'), through))).toEqual(['R1 pad 1']);
  });
  it('respect their shape', () => {
    const corner = probe(8.45, 10.45);
    expect(findCopperConflicts(placed(0, 'front', corner))[0]!.gap).toBeLessThanOrEqual(0);
    const round = placed(0, 'front', corner, [pad('1', -2, 0, { shape: 'circle' }), pad('2', 2, 0)]);
    expect(findCopperConflicts(round)[0]!.gap).toBeGreaterThan(0);
  });
  it('that are not connected still short to what they touch', () => {
    const doc = placed(0, 'front', (d) => {
      d.connectivity.nets[0]!.pins = d.connectivity.nets[0]!.pins.filter((x) => x.componentId !== 'r1');
      d.pcb.tracks.push(track('t', 'n-5v', [8, 10], [4, 10]));
    });
    expect(hit(doc)).toEqual(['R1 pad 1']);
  });
});

describe('the sweep', () => {
  it('finds the same pairs as comparing everything with everything', () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const nets = ['n-5v', 'n-led', 'n-gnd'];
    const items = Array.from({ length: 120 }, (_, i) => {
      const [x, y] = [random(150) / 10, random(150) / 10];
      return track(`t${i}`, nets[random(3)]!, [x, y], [x + random(60) / 10 - 3, y + random(60) / 10 - 3], 0.2 + random(5) / 10, random(2) ? 'f-cu' : 'b-cu');
    });
    const doc = board((d) => d.pcb.tracks.push(...items));
    const slow: string[] = [];
    items.forEach((a, i) =>
      items.slice(i + 1).forEach((b) => {
        const gap = outlineDistance([a.start, a.end], [b.start, b.end]) - a.width / 2 - b.width / 2;
        if (a.netId !== b.netId && a.layerId === b.layerId && gap < mm(0.2) - 1) slow.push([a.id, b.id].sort().join());
      }),
    );
    expect(slow.length).toBeGreaterThan(50);
    expect(conflicts(doc).map((c) => c.ids.join()).sort()).toEqual(slow.sort());
  });
});

describe('design rules', () => {
  it('can only tighten a limit', () => {
    const doc = board(() => {});
    const target = { netId: 'n-5v', netClass: doc.connectivity.netClasses[0], layerIds: ['f-cu'] };
    const loose = { id: 'r', createdAt: 0, updatedAt: 0, name: 'Loose', kind: 'track_width' as const, minimum: 1, scope: 'board' as const, enabled: true };
    expect(minimumFor('track_width', target, { ...doc, designRules: [loose] })).toBe(mm(0.25));
  });
});
