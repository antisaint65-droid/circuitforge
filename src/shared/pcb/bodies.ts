import type { ComponentDefinition, ComponentInstance } from '../components/model';
import { footprintRefOf, packageOf } from '../components/packages';
import type { Point } from '../core/geometry';
import { mm } from '../core/units';
import type { ProjectDocument } from '../project/model';
import type { Footprint } from '../shapes/model';
import { boxOf, isInside } from './board';
import { placePoint, pointToSegment } from './copper';
import type { Placement } from './model';
import { describePackage } from './packageShape';

/** The space a placed part takes up, seen from above. */
export interface Body {
  placed: Placement;
  component: ComponentInstance;
  definition: ComponentDefinition;
  footprint: Footprint;
  body: Point[];
  /** `stated`: from the part's own dimensions. `drawn`: from its footprint's drawing. `estimated`: worked out from its pads. */
  basis: 'stated' | 'drawn' | 'estimated';
  /**
   * The room its footprint asks for, when it draws one. `hull` has no inward corners. `exact` is false when
   * the drawing does not close into one shape, and the hull stands in for it.
   */
  courtyard: { outline: Point[]; hull: Point[]; exact: boolean } | null;
}

/** The smallest shape without inward corners that holds every point. */
export function hullOf(points: readonly Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (sorted.length < 3) return sorted;
  const turn = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (list: readonly Point[]) => {
    const out: Point[] = [];
    for (const p of list) {
      while (out.length > 1 && turn(out.at(-2)!, out.at(-1)!, p) <= 0) out.pop();
      out.push(p);
    }
    return out.slice(0, -1);
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

/** How far two shapes without inward corners run into each other. Zero when they only touch. */
export function overlapDepth(a: readonly Point[], b: readonly Point[]): number {
  let least = Number.POSITIVE_INFINITY;
  for (const shape of [a, b]) {
    for (let i = 0; i < shape.length; i++) {
      const [p, q] = [shape[i]!, shape[(i + 1) % shape.length]!];
      const far = Math.hypot(q.x - p.x, q.y - p.y);
      if (far === 0) continue;
      const axis = { x: (q.y - p.y) / far, y: (p.x - q.x) / far };
      const reach = (points: readonly Point[]) => {
        const along = points.map((o) => o.x * axis.x + o.y * axis.y);
        return [Math.min(...along), Math.max(...along)] as const;
      };
      const [[minA, maxA], [minB, maxB]] = [reach(a), reach(b)];
      const depth = Math.min(maxA - minB, maxB - minA);
      if (depth <= 0) return 0;
      least = Math.min(least, depth);
    }
  }
  return Number.isFinite(least) ? least : 0;
}

/** True when any part of the two areas is shared. Both may have inward corners. */
export function areasOverlap(a: readonly Point[], b: readonly Point[]): Point | null {
  const side = (p: Point, q: Point, r: Point) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  for (let i = 0; i < a.length; i++) {
    const [p, q] = [a[i]!, a[(i + 1) % a.length]!];
    for (let j = 0; j < b.length; j++) {
      const [r, s] = [b[j]!, b[(j + 1) % b.length]!];
      const [u, v] = [side(r, s, p), side(r, s, q)];
      if (u * v < 0 && side(p, q, r) * side(p, q, s) < 0) return { x: Math.round(p.x + (u / (u - v)) * (q.x - p.x)), y: Math.round(p.y + (u / (u - v)) * (q.y - p.y)) };
    }
  }
  // Without a crossing, one holds the other, they are the same, or they are apart.
  const within = (points: readonly Point[], area: readonly Point[]) => middlesOf(points).find((m) => isInside(m, area) && !onEdge(m, area));
  return within(a, b) ?? within(b, a) ?? null;
}
const onEdge = (p: Point, area: readonly Point[]) => area.some((a, i) => pointToSegment(p, a, area[(i + 1) % area.length]!) < 10);
/** Spots just inside each corner, so two areas that only share an edge are not taken for overlapping. */
function middlesOf(points: readonly Point[]): Point[] {
  return points.flatMap((b, i) => {
    const [a, c] = [points[(i - 1 + points.length) % points.length]!, points[(i + 1) % points.length]!];
    const unit = (p: Point) => {
      const far = Math.hypot(p.x - b.x, p.y - b.y) || 1;
      return { x: (p.x - b.x) / far, y: (p.y - b.y) / far };
    };
    const [u, v] = [unit(a), unit(c)];
    const spot = { x: b.x + (u.x + v.x) * 1000, y: b.y + (u.y + v.y) * 1000 };
    return isInside(spot, points) ? [spot] : [];
  });
}

const CLOSED = 32;
/** Strokes that meet end to end, as one closed shape. Null when they do not close, or make more than one. */
function closedShape(strokes: readonly Point[][]): Point[] | null {
  const [first, ...rest] = strokes;
  if (!first) return null;
  const meets = (p: Point, q: Point) => Math.hypot(p.x - q.x, p.y - q.y) < 1000;
  if (!rest.length) return first.length > 3 && meets(first[0]!, first.at(-1)!) ? first.slice(0, -1) : null;
  const path = [...first];
  const left = [...rest];
  while (left.length) {
    const end = path.at(-1)!;
    const i = left.findIndex((s) => meets(s[0]!, end) || meets(s.at(-1)!, end));
    if (i < 0) return null;
    const [next] = left.splice(i, 1);
    path.push(...(meets(next![0]!, end) ? next! : [...next!].reverse()).slice(1));
  }
  return meets(path[0]!, path.at(-1)!) ? path.slice(0, -1) : null;
}

function courtyardOf(footprint: Footprint, placed: Placement): Body['courtyard'] {
  const drawn = (footprint.graphics ?? []).filter((g) => g.layer === 'courtyard' && g.kind !== 'text');
  const whole = drawn.flatMap((g): Point[][] => {
    const [a, b] = g.points;
    if (g.kind === 'rect' && a && b) return [[a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }]];
    if (g.kind === 'circle' && a && g.radius) return [Array.from({ length: CLOSED }, (_, i) => ({ x: a.x + g.radius! * Math.cos((i * 2 * Math.PI) / CLOSED), y: a.y + g.radius! * Math.sin((i * 2 * Math.PI) / CLOSED) }))];
    return [];
  });
  const strokes = drawn.filter((g) => g.kind !== 'rect' && g.kind !== 'circle').map((g) => g.points);
  const shape = whole.length === 1 && !strokes.length ? whole[0]! : !whole.length ? closedShape(strokes) : null;
  const place = (points: readonly Point[]) => points.map((p) => placePoint(placed, p));
  const hull = hullOf([...whole.flat(), ...strokes.flat()]);
  if (hull.length < 3) return null;
  if (!shape) return { outline: place(hull), hull: place(hull), exact: false };
  return { outline: place(shape), hull: place(hull), exact: true };
}

export function collectBodies(doc: ProjectDocument): Body[] {
  const components = new Map(doc.components.map((c) => [c.id, c]));
  const definitions = new Map(doc.definitions.map((d) => [d.id, d]));
  const footprints = new Map(doc.shapes.footprints.map((f) => [f.id, f]));
  return doc.pcb.footprints.flatMap((placed): Body[] => {
    const component = components.get(placed.componentId);
    const definition = component && definitions.get(component.definitionId);
    const footprint = definition && footprints.get(footprintRefOf(definition, component) ?? '');
    if (!component || !definition || !footprint) return [];
    const chosen = packageOf(definition, component.packageId);
    const shape = describePackage(definition, chosen, footprint);
    const [w, h] = [shape.width / 2, shape.depth / 2];
    const corners = [[-w, -h], [w, -h], [w, h], [-w, h]].map(([x, y]) => placePoint(placed, { x: mm(shape.x + x!), y: mm(shape.y + y!) }));
    const basis = shape.estimated.includes('outline') ? 'estimated' : chosen?.body ? 'stated' : 'drawn';
    return [{ placed, component, definition, footprint, body: corners, basis, courtyard: courtyardOf(footprint, placed) }];
  });
}
export const middleOf = (points: readonly Point[]): Point => {
  const box = boxOf(points)!;
  return { x: Math.round((box.minX + box.maxX) / 2), y: Math.round((box.minY + box.maxY) / 2) };
};
