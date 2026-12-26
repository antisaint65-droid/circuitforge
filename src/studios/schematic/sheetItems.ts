import type { Point } from '@/shared/core/geometry';
import { mm } from '@/shared/core/units';
import type { WireTarget } from '@/shared/engineering/schematicCommands';
import type { ProjectDocument } from '@/shared/project/model';
import { type Box, boxOf } from '@/shared/pcb/board';
import { nearestOnWire, pinSpots, portSpots, sheetIndex, snap, turnedShape } from '@/shared/schematic/geometry';
import type { NetLabel, PowerSymbol, SchematicSheet, WireEnd } from '@/shared/schematic/model';
import { symbolBox } from '@/shared/ui/drawings';

/** Where everything on a sheet is, and what a finger landed on. */

export type ThingKind = 'symbol' | 'label' | 'power' | 'junction' | 'wire' | 'block' | 'bus';
export interface Thing {
  kind: ThingKind;
  id: string;
}
/** A place a wire can be joined to. */
export interface Joint {
  end: WireEnd;
  position: Point;
  out?: Point;
  netId: string | null;
}

export function jointsOn(doc: ProjectDocument, sheet: SchematicSheet): Joint[] {
  const nets = new Map(doc.connectivity.nets.flatMap((n) => n.pins.map((p) => [`${p.componentId}/${p.pinId}`, n.id] as const)));
  const index = sheetIndex(doc);
  return [
    ...sheet.symbols.flatMap((s) => {
      const shape = index.shape(s.componentId);
      return shape ? pinSpots(s, shape).map((p) => ({ end: { kind: 'pin' as const, id: s.id, pinId: p.pinId }, position: p.position, out: p.out, netId: nets.get(`${s.componentId}/${p.pinId}`) ?? null })) : [];
    }),
    ...(sheet.junctions ?? []).map((j) => ({ end: { kind: 'junction' as const, id: j.id }, position: j.position, netId: j.netId })),
    ...sheet.labels.map((l) => ({ end: { kind: 'label' as const, id: l.id }, position: l.position, netId: l.netId })),
    ...(sheet.powers ?? []).map((p) => ({ end: { kind: 'power' as const, id: p.id }, position: p.position, netId: p.netId })),
    ...doc.schematic.sheets.filter((s) => s.parentId === sheet.id).flatMap((s) => portSpots(s).map((p) => ({ end: { kind: 'port' as const, id: p.id }, position: p.position, out: { x: p.side === 'right' ? 1 : -1, y: 0 }, netId: p.netId }))),
  ];
}

const LETTER = mm(0.78);
/** Which way a label's text runs from its point. */
export const LABEL_WAY: Record<number, Point> = { 0: { x: 1, y: 0 }, 90: { x: 0, y: -1 }, 180: { x: -1, y: 0 }, 270: { x: 0, y: 1 } };
export function labelBox(label: Pick<NetLabel, 'position' | 'rotation'>, name: string): Box {
  const way = LABEL_WAY[label.rotation ?? 0] ?? LABEL_WAY[0]!;
  const long = LETTER * Math.max(2, name.length + 1);
  const end = { x: label.position.x + way.x * long, y: label.position.y + way.y * long };
  const thick = mm(1);
  return { minX: Math.min(label.position.x, end.x) - (way.x ? 0 : thick), maxX: Math.max(label.position.x, end.x) + (way.x ? 0 : thick), minY: Math.min(label.position.y, end.y) - (way.y ? 0 : thick), maxY: Math.max(label.position.y, end.y) + (way.y ? 0 : thick) };
}
export function powerBox(power: PowerSymbol, name: string): Box {
  const half = Math.max(mm(1.5), (LETTER * name.length) / 2);
  const up = (power.style === 'power') === (power.rotation < 180) ? -1 : 1;
  const [near, far] = [power.position.y, power.position.y + up * mm(4.4)];
  return { minX: power.position.x - half, maxX: power.position.x + half, minY: Math.min(near, far), maxY: Math.max(near, far) };
}

const moved = (b: { x: number; y: number; w: number; h: number }, p: Point): Box => ({ minX: p.x + mm(b.x), minY: p.y + mm(b.y), maxX: p.x + mm(b.x + b.w), maxY: p.y + mm(b.y + b.h) });

export interface Placed extends Thing {
  box: Box;
}
/** Everything with an outline. Wires are found by distance instead. */
export function boxesOn(doc: ProjectDocument, sheet: SchematicSheet): Placed[] {
  const index = sheetIndex(doc);
  const names = new Map(doc.connectivity.nets.map((n) => [n.id, n.name]));
  return [
    ...sheet.labels.map((l) => ({ kind: 'label' as const, id: l.id, box: labelBox(l, names.get(l.netId) ?? '') })),
    ...(sheet.powers ?? []).map((p) => ({ kind: 'power' as const, id: p.id, box: powerBox(p, names.get(p.netId) ?? '') })),
    ...sheet.symbols.flatMap((s) => {
      const shape = index.shape(s.componentId);
      return shape ? [{ kind: 'symbol' as const, id: s.id, box: moved(symbolBox(turnedShape(shape, s), s.unit), s.position) }] : [];
    }),
    ...doc.schematic.sheets.flatMap((s) => (s.parentId === sheet.id && s.block ? [{ kind: 'block' as const, id: s.id, box: { minX: s.block.position.x, minY: s.block.position.y, maxX: s.block.position.x + s.block.width, maxY: s.block.position.y + s.block.height } }] : [])),
  ];
}

/** The box round the whole drawing, or null when the sheet is empty. */
export function extentOf(doc: ProjectDocument, sheet: SchematicSheet): Box | null {
  const points = [...boxesOn(doc, sheet).flatMap(({ box }) => [{ x: box.minX, y: box.minY }, { x: box.maxX, y: box.maxY }]), ...sheet.wires.flatMap((w) => w.points), ...(sheet.buses ?? []).flatMap((b) => b.points), ...(sheet.junctions ?? []).map((j) => j.position)];
  return points.length ? boxOf(points) : null;
}

const apart = (b: Box, p: Point) => Math.hypot(Math.max(b.minX - p.x, 0, p.x - b.maxX), Math.max(b.minY - p.y, 0, p.y - b.maxY));

/** What a tap meant to join a wire to: the nearest joint, or else a wire part-way along. */
export function targetAt(sheet: SchematicSheet, joints: readonly Joint[], p: Point, reach: number): { target: WireTarget; position: Point; out?: Point; netId: string | null } | null {
  const near = joints.map((j) => ({ j, far: Math.hypot(j.position.x - p.x, j.position.y - p.y) })).filter((n) => n.far <= reach).sort((a, b) => a.far - b.far)[0]?.j;
  if (near) return { target: near.end, position: near.position, out: near.out, netId: near.netId };
  const wire = nearestWire(sheet, p, reach);
  if (!wire) return null;
  const at = nearestOnWire(wire.points, snap(p)).at;
  return { target: { kind: 'wire', id: wire.id, at }, position: at, netId: wire.netId };
}
function nearestWire(sheet: SchematicSheet, p: Point, reach: number) {
  let best: { wire: SchematicSheet['wires'][number]; far: number } | null = null;
  for (const wire of sheet.wires) {
    const { far } = nearestOnWire(wire.points, p);
    if (far <= reach && far < (best?.far ?? Infinity)) best = { wire, far };
  }
  return best?.wire ?? null;
}

/** What a tap selects. Small things win over the large ones they lie on. */
export function thingAt(sheet: SchematicSheet, boxes: readonly Placed[], p: Point, reach: number): Thing | null {
  const area = (b: Box) => (b.maxX - b.minX) * (b.maxY - b.minY);
  const inside = boxes.filter((b) => b.kind !== 'block' && apart(b.box, p) === 0).sort((a, b) => area(a.box) - area(b.box))[0];
  if (inside) return { kind: inside.kind, id: inside.id };
  const wire = nearestWire(sheet, p, reach);
  const junction = (sheet.junctions ?? []).find((j) => Math.hypot(j.position.x - p.x, j.position.y - p.y) <= reach / 3);
  if (junction) return { kind: 'junction', id: junction.id };
  const close = boxes.map((b) => ({ b, far: apart(b.box, p) })).filter((n) => n.b.kind !== 'block' && n.far <= reach).sort((a, b) => a.far - b.far)[0];
  if (wire && (!close || nearestOnWire(wire.points, p).far <= close.far)) return { kind: 'wire', id: wire.id };
  if (close) return { kind: close.b.kind, id: close.b.id };
  const bus = (sheet.buses ?? []).find((b) => nearestOnWire(b.points, p).far <= reach);
  const block = boxes.find((b) => b.kind === 'block' && apart(b.box, p) === 0);
  return block ? { kind: 'block', id: block.id } : bus ? { kind: 'bus', id: bus.id } : null;
}

export function kindOf(doc: ProjectDocument, sheet: SchematicSheet, id: string): ThingKind | null {
  if (sheet.symbols.some((s) => s.id === id)) return 'symbol';
  if (sheet.wires.some((w) => w.id === id)) return 'wire';
  if (sheet.labels.some((l) => l.id === id)) return 'label';
  if (sheet.powers?.some((p) => p.id === id)) return 'power';
  if (sheet.junctions?.some((j) => j.id === id)) return 'junction';
  if (sheet.buses?.some((b) => b.id === id)) return 'bus';
  return doc.schematic.sheets.some((s) => s.id === id && s.parentId === sheet.id && s.block) ? 'block' : null;
}

/** Free paper for something `size` across, as near to `wanted` as there is. It avoids what is drawn and judges nothing. */
export function freeSpot(taken: readonly Box[], size: Box, wanted: Point): Point {
  const gap = mm(2.54);
  const step = mm(5.08);
  const from = snap(wanted, mm(2.54));
  const clear = (p: Point) => !taken.some((t) => p.x + size.minX < t.maxX + gap && p.x + size.maxX > t.minX - gap && p.y + size.minY < t.maxY + gap && p.y + size.maxY > t.minY - gap);
  for (let ring = 0; ring < 80; ring++) {
    const spots: Point[] = [];
    for (let i = -ring; i <= ring; i++) for (const [x, y] of ring ? [[i, -ring], [i, ring], [-ring, i], [ring, i]] : [[0, 0]]) spots.push({ x: from.x + x! * step, y: from.y + y! * step });
    const found = spots.sort((a, b) => Math.hypot(a.x - from.x, a.y - from.y) - Math.hypot(b.x - from.x, b.y - from.y)).find(clear);
    if (found) return found;
  }
  return { x: Math.max(...taken.map((t) => t.maxX)) + gap * 2 - size.minX, y: from.y };
}
export const wiresBoxes = (sheet: SchematicSheet): Box[] => sheet.wires.flatMap((w) => w.points.slice(1).map((p, i) => boxOf([w.points[i]!, p])!));

/** Where a label or power sign goes when it is asked for at a joint: a short wire away, the way the pin faces. */
export function signSpot(joint: { position: Point; out?: Point }, kind: 'label' | PowerSymbol['style']): { position: Point; rotation: number } {
  const out = joint.out ?? { x: 0, y: kind === 'power' ? -1 : 1 };
  const step = mm(1.27);
  const far = (n: number) => ({ x: joint.position.x + out.x * n * step, y: joint.position.y + out.y * n * step });
  if (kind === 'label') return { position: far(3), rotation: out.x < 0 ? 180 : out.y < 0 ? 90 : out.y > 0 ? 270 : 0 };
  const up = kind === 'power' ? -1 : 1;
  if (out.x) return { position: { x: far(2).x, y: joint.position.y + up * 2 * step }, rotation: 0 };
  // A supply sign under a pin hangs upside down rather than running back through the part.
  return { position: far(2), rotation: out.y === up ? 0 : 180 };
}
