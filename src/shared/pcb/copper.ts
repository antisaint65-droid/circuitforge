import { footprintRefOf, packageOf, pinsByPad } from '../components/packages';
import type { Point } from '../core/geometry';
import type { ProjectDocument } from '../project/model';
import type { Pad } from '../shapes/model';
import { limitFor } from './designRules';
import type { Placement } from './model';

/**
 * Finds copper that touches, or nearly touches, copper of another net.
 *
 * This checks placement against connectivity. It never creates connectivity:
 * two pads that overlap are a short to report, not a connection.
 */

/** Every shape is a convex outline grown by a radius: a track is two points and half its width. */
export interface Copper {
  id: string;
  kind: 'track' | 'via' | 'pad';
  label: string;
  /** Copper with equal keys belongs together. An unconnected pad has a key of its own. */
  group: string;
  netId: string | null;
  layerIds: readonly string[];
  outline: Point[];
  radius: number;
  box: { minX: number; maxX: number; minY: number; maxY: number };
}

export interface CopperConflict {
  a: Pick<Copper, 'id' | 'kind' | 'label' | 'netId'>;
  b: Pick<Copper, 'id' | 'kind' | 'label' | 'netId'>;
  /** Nanometres between edges. Zero or less means the copper touches. */
  gap: number;
  required: number;
  /** Who asks for that much, when it is more than the board's or net class's own limit. */
  setBy: string | null;
  /** Halfway between the two, where they are closest. */
  at: Point;
  layerId: string;
}

export function pointToSegment(p: Point, a: Point, b: Point): number {
  const near = nearestOn(p, a, b);
  return Math.hypot(p.x - near.x, p.y - near.y);
}
function nearestOn(p: Point, a: Point, b: Point): Point {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length === 0 ? 0 : Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length));
  return { x: a.x + t * dx, y: a.y + t * dy };
}
const cross = (a: Point, b: Point, c: Point) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
const crosses = (a: Point, b: Point, c: Point, d: Point) =>
  cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0;
function inside(p: Point, outline: readonly Point[]): boolean {
  if (outline.length < 3) return false;
  const sides = outline.map((a, i) => cross(a, outline[(i + 1) % outline.length]!, p));
  // A fully rounded pad shrinks to a point or a line, which has no inside.
  return sides.some((s) => s !== 0) && (sides.every((s) => s >= 0) || sides.every((s) => s <= 0));
}

/** Distance between two convex outlines. Zero when they meet or one contains the other. */
export function outlineDistance(a: readonly Point[], b: readonly Point[]): number {
  if (inside(a[0]!, b) || inside(b[0]!, a)) return 0;
  let nearest = Number.POSITIVE_INFINITY;
  a.forEach((a1, i) => {
    const a2 = a[(i + 1) % a.length]!;
    b.forEach((b1, j) => {
      const b2 = b[(j + 1) % b.length]!;
      if (crosses(a1, a2, b1, b2)) nearest = 0;
      else nearest = Math.min(nearest, pointToSegment(a1, b1, b2), pointToSegment(b1, a1, a2));
    });
  });
  return nearest;
}

/** Halfway between two outlines at their closest. For touching ones, a spot they share. */
export function closestSpot(a: readonly Point[], b: readonly Point[]): Point {
  if (inside(a[0]!, b)) return a[0]!;
  if (inside(b[0]!, a)) return b[0]!;
  let best = { far: Number.POSITIVE_INFINITY, at: a[0]! };
  const offer = (p: Point, q: Point) => {
    const far = Math.hypot(p.x - q.x, p.y - q.y);
    if (far < best.far) best = { far, at: { x: Math.round((p.x + q.x) / 2), y: Math.round((p.y + q.y) / 2) } };
  };
  a.forEach((a1, i) => {
    const a2 = a[(i + 1) % a.length]!;
    b.forEach((b1, j) => {
      const b2 = b[(j + 1) % b.length]!;
      if (crosses(a1, a2, b1, b2)) {
        const t = cross(b1, b2, a1) / (cross(b1, b2, a1) - cross(b1, b2, a2));
        const p = { x: a1.x + t * (a2.x - a1.x), y: a1.y + t * (a2.y - a1.y) };
        offer(p, p);
        return;
      }
      offer(a1, nearestOn(a1, b1, b2));
      offer(b1, nearestOn(b1, a1, a2));
    });
  });
  return best.at;
}

/** Degrees, counter-clockwise on screen, where Y grows down. */
export function rotate({ x, y }: Point, degrees: number): Point {
  const angle = (degrees * Math.PI) / 180;
  return { x: x * Math.cos(angle) + y * Math.sin(angle), y: y * Math.cos(angle) - x * Math.sin(angle) };
}

/** A pad in its footprint's own coordinates: a convex outline grown by a radius. */
export function padOutline(pad: Pad): { points: Point[]; radius: number } {
  const w = pad.width / 2;
  const h = pad.height / 2;
  const cornered = pad.shape === 'rect' || pad.shape === 'roundrect';
  const radius = pad.shape === 'rect' ? 0 : pad.shape === 'roundrect' ? 2 * Math.min(w, h) * (pad.cornerRatio ?? 0) : Math.min(w, h);
  const corners: Point[] = cornered
    ? [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => ({ x: x! * (w - radius), y: y! * (h - radius) }))
    : [{ x: -(w - radius), y: -(h - radius) }, { x: w - radius, y: h - radius }];
  return {
    radius,
    points: corners.map((corner) => {
      const local = rotate(corner, pad.rotation);
      return { x: local.x + pad.position.x, y: local.y + pad.position.y };
    }),
  };
}

/** From a footprint's own coordinates to the board. A part on the back is seen mirrored from the front. */
export function placePoint(placed: Pick<Placement, 'position' | 'rotation' | 'side'>, point: Point): Point {
  const turned = rotate({ x: placed.side === 'back' ? -point.x : point.x, y: point.y }, placed.rotation);
  return { x: turned.x + placed.position.x, y: turned.y + placed.position.y };
}

/** Every track, via and pad on the board. Zones are not included. */
export function collectCopper(doc: ProjectDocument): Copper[] {
  const items: Copper[] = [];
  const add = (item: Omit<Copper, 'box'>) => {
    const xs = item.outline.map((p) => p.x);
    const ys = item.outline.map((p) => p.y);
    items.push({
      ...item,
      box: {
        minX: Math.min(...xs) - item.radius,
        maxX: Math.max(...xs) + item.radius,
        minY: Math.min(...ys) - item.radius,
        maxY: Math.max(...ys) + item.radius,
      },
    });
  };
  const copperLayers = doc.pcb.layers.filter((l) => l.kind === 'copper').map((l) => l.id);
  const netNames = new Map(doc.connectivity.nets.map((n) => [n.id, n.name]));
  const name = (netId: string) => netNames.get(netId) ?? 'unknown net';

  for (const t of doc.pcb.tracks) {
    add({ id: t.id, kind: 'track', label: `a ${name(t.netId)} track`, group: t.netId, netId: t.netId, layerIds: [t.layerId], outline: [t.start, t.end], radius: t.width / 2 });
  }
  for (const v of doc.pcb.vias) {
    add({ id: v.id, kind: 'via', label: `a ${name(v.netId)} via`, group: v.netId, netId: v.netId, layerIds: copperLayers, outline: [v.position], radius: v.diameter / 2 });
  }

  const netOfPin = new Map(doc.connectivity.nets.flatMap((n) => n.pins.map((p) => [`${p.componentId}/${p.pinId}`, n.id] as const)));
  const components = new Map(doc.components.map((c) => [c.id, c]));
  const definitions = new Map(doc.definitions.map((d) => [d.id, d]));
  const footprints = new Map(doc.shapes.footprints.map((f) => [f.id, f]));
  for (const placed of doc.pcb.footprints) {
    const component = components.get(placed.componentId);
    const definition = component && definitions.get(component.definitionId);
    const footprint = definition && footprints.get(footprintRefOf(definition, component) ?? '');
    if (!component || !definition || !footprint) continue;
    const pins = pinsByPad(definition, packageOf(definition, component.packageId));
    const [front, back] = [copperLayers[0], copperLayers.at(-1)];
    for (const pad of footprint.pads) {
      // Bare holes and paste openings carry no copper.
      if (pad.plated === false || pad.copper === false) continue;
      const outer = (placed.side === 'back') !== (pad.side === 'opposite') ? back : front;
      const pin = pins.get(pad.number);
      const netId = (pin && netOfPin.get(`${component.id}/${pin.id}`)) ?? null;
      const { points, radius } = padOutline(pad);
      add({
        id: `${placed.id}/${pad.id}`,
        kind: 'pad',
        label: `${component.reference} pad ${pad.number || '(unnumbered)'}`,
        group: netId ?? `unconnected:${component.id}/${pad.number}`,
        netId,
        layerIds: pad.mount === 'through_hole' ? copperLayers : outer ? [outer] : [],
        outline: points.map((point) => placePoint(placed, point)),
        radius,
      });
    }
  }
  return items;
}

/** A distance this close to its limit counts as meeting it: half a thousandth of a millimetre, as in KiCad, and far finer than any factory. */
export const MET = 500;
const results = new WeakMap<ProjectDocument, CopperConflict[]>();

/** Touching or too-close pairs of different nets, on a shared layer. Zones are not included. */
export function findCopperConflicts(doc: ProjectDocument): CopperConflict[] {
  const cached = Object.isFrozen(doc) ? results.get(doc) : undefined;
  if (cached) return cached;
  const items = collectCopper(doc).sort((a, b) => a.box.minX - b.box.minX);
  const classById = new Map(doc.connectivity.netClasses.map((c) => [c.id, c]));
  const classOfNet = new Map(doc.connectivity.nets.map((n) => [n.id, classById.get(n.netClassId)]));
  const clearance = new Map(
    items.map((item) => [item, limitFor(doc, 'clearance', { netId: item.netId, netClass: item.netId ? classOfNet.get(item.netId) : undefined, layerIds: item.layerIds })!]),
  );
  const reach = items.reduce((most, item) => Math.max(most, clearance.get(item)!.minimum), 0);

  const conflicts: CopperConflict[] = [];
  let near: Copper[] = [];
  for (const b of items) {
    // Sorted by left edge, so anything ending too far to the left is finished with.
    near = near.filter((a) => a.box.maxX + reach >= b.box.minX);
    for (const a of near) {
      if (a.group === b.group || a.box.minY - reach > b.box.maxY || b.box.minY - reach > a.box.maxY) continue;
      const layerId = a.layerIds.find((layer) => b.layerIds.includes(layer));
      if (layerId === undefined) continue;
      const gap = outlineDistance(a.outline, b.outline) - a.radius - b.radius;
      const [one, two] = [clearance.get(a)!, clearance.get(b)!];
      const { minimum: required, setBy } = one.minimum >= two.minimum ? one : two;
      // Pads of one part are spaced by its footprint, so only real contact counts there.
      const samePart = a.kind === 'pad' && b.kind === 'pad' && a.id.split('/')[0] === b.id.split('/')[0];
      // A pad with no connection that meets another pad of its own part is one piece of metal, drawn as two.
      if (samePart && (a.netId === null || b.netId === null)) continue;
      // One nanometre of slack absorbs rounding from rotation.
      if (gap <= 1 || (!samePart && gap < required - MET)) {
        const pick = ({ id, kind, label, netId }: Copper) => ({ id, kind, label, netId });
        conflicts.push({ a: pick(a), b: pick(b), gap: Math.round(gap), required, setBy, at: closestSpot(a.outline, b.outline), layerId });
      }
    }
    near.push(b);
  }
  if (Object.isFrozen(doc)) results.set(doc, conflicts);
  return conflicts;
}
