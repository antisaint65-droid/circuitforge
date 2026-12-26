import type { Point } from '../core/geometry';
import { mm } from '../core/units';
import { countCopperLayers, type Pcb, type Stackup } from './model';

/** The board's own shape: its edge, its size and how its layers stack. Nothing here knows about nets. */

export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
export function boxOf(points: readonly Point[]): Box | null {
  if (!points.length) return null;
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const { x, y } of points) {
    box.minX = Math.min(box.minX, x);
    box.minY = Math.min(box.minY, y);
    box.maxX = Math.max(box.maxX, x);
    box.maxY = Math.max(box.maxY, y);
  }
  return box;
}

export const rectangleOutline = (width: number, height: number, { x, y }: Point = { x: 0, y: 0 }): Point[] => [
  { x, y },
  { x: x + width, y },
  { x: x + width, y: y + height },
  { x, y: y + height },
];
/** True for an upright rectangle, which can be edited by width and height. */
export function isRectangle(outline: readonly Point[]): boolean {
  const box = boxOf(outline);
  if (!box || outline.length !== 4) return false;
  const onCorner = ({ x, y }: Point) => (x === box.minX || x === box.maxX) && (y === box.minY || y === box.maxY);
  return outline.every((p, i) => onCorner(p) && (p.x === outline[(i + 1) % 4]!.x) !== (p.y === outline[(i + 1) % 4]!.y));
}

const signedArea = (points: readonly Point[]) => points.reduce((sum, a, i) => sum + a.x * points[(i + 1) % points.length]!.y - points[(i + 1) % points.length]!.x * a.y, 0) / 2;
const side = (a: Point, b: Point, c: Point) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));

/** Why a shape cannot be a board, or null. */
export function outlineProblem(outline: readonly Point[]): string | null {
  const box = boxOf(outline);
  if (!box || outline.length < 3) return 'A board outline needs at least three corners.';
  if (outline.length > 500) return 'A board outline can have at most 500 corners.';
  const [width, height] = [box.maxX - box.minX, box.maxY - box.minY];
  if (width < mm(1) || height < mm(1)) return 'A board must be at least 1 mm each way.';
  if (width > mm(1000) || height > mm(1000)) return 'A board can be at most 1000 mm each way.';
  for (let i = 0; i < outline.length; i++) {
    for (let j = i + 2; j < outline.length; j++) {
      if (i === 0 && j === outline.length - 1) continue;
      const [a, b, c, d] = [outline[i]!, outline[i + 1]!, outline[j]!, outline[(j + 1) % outline.length]!];
      if (side(a, b, c) !== side(a, b, d) && side(c, d, a) !== side(c, d, b)) return 'The board outline crosses itself.';
    }
  }
  return Math.abs(signedArea(outline)) < mm(1) * mm(1) ? 'A board must be at least 1 mm each way.' : null;
}

export function isInside({ x, y }: Point, outline: readonly Point[]): boolean {
  let inside = false;
  outline.forEach((a, i) => {
    const b = outline[(i + 1) % outline.length]!;
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  });
  return inside;
}

/** The edge as it is cut, with its corners rounded or chamfered. Neighbouring corners never run into each other. */
export function cutOutline({ outline, corners }: Pick<Pcb, 'outline' | 'corners'>, steps = 8): Point[] {
  if (!corners || outline.length < 3) return [...outline];
  const cut = outline.flatMap((corner, i) => {
    const before = outline[(i - 1 + outline.length) % outline.length]!;
    const after = outline[(i + 1) % outline.length]!;
    const [u, v] = [before, after].map((p) => {
      const far = Math.hypot(p.x - corner.x, p.y - corner.y) || 1;
      return { x: (p.x - corner.x) / far, y: (p.y - corner.y) / far, far };
    }) as [Point & { far: number }, Point & { far: number }];
    const half = Math.acos(Math.min(1, Math.max(-1, u.x * v.x + u.y * v.y))) / 2;
    // Nearly straight, or folded back on itself: there is no corner to cut.
    if (half < 0.02 || half > Math.PI / 2 - 0.02) return [corner];
    const reach = Math.min(corners.style === 'rounded' ? corners.size / Math.tan(half) : corners.size, u.far / 2, v.far / 2);
    const at = (d: Point) => ({ x: corner.x + d.x * reach, y: corner.y + d.y * reach });
    if (corners.style === 'chamfered') return [at(u), at(v)];
    const radius = reach * Math.tan(half);
    const middle = Math.hypot(u.x + v.x, u.y + v.y);
    const centre = { x: corner.x + ((u.x + v.x) / middle) * (radius / Math.sin(half)), y: corner.y + ((u.y + v.y) / middle) * (radius / Math.sin(half)) };
    const [from, to] = [at(u), at(v)].map((p) => Math.atan2(p.y - centre.y, p.x - centre.x)) as [number, number];
    let sweep = to - from;
    if (sweep > Math.PI) sweep -= 2 * Math.PI;
    if (sweep < -Math.PI) sweep += 2 * Math.PI;
    return Array.from({ length: steps + 1 }, (_, k) => ({ x: centre.x + radius * Math.cos(from + (sweep * k) / steps), y: centre.y + radius * Math.sin(from + (sweep * k) / steps) }));
  });
  // Two cuts that meet halfway along an edge share a point.
  return cut.filter((p, i) => Math.hypot(p.x - cut.at(i - 1)!.x, p.y - cut.at(i - 1)!.y) > 1);
}

const OUTER_COPPER = mm(0.035);
const INNER_COPPER = mm(0.0175);
export const stackupThickness = (stackup: Stackup): number => stackup.copper.reduce((a, b) => a + b, 0) + stackup.dielectrics.reduce((sum, d) => sum + d.thickness, 0);

/**
 * The board's layers from front to back. `stated` is false when nobody entered
 * thicknesses, or when they no longer match the board. The figures are then an
 * even split for drawing, and must be shown as assumed, never as the real build.
 */
export function stackupOf(pcb: Pcb): Stackup & { stated: boolean } {
  const count = countCopperLayers(pcb);
  const { stackup } = pcb;
  if (stackup && stackup.copper.length === count && stackup.dielectrics.length === count - 1 && stackupThickness(stackup) === pcb.thickness) return { ...stackup, stated: true };
  const copper = Array.from({ length: count }, (_, i) => (i === 0 || i === count - 1 ? OUTER_COPPER : INNER_COPPER));
  const between = Math.max(count - 1, 1);
  const room = Math.max(pcb.thickness - copper.reduce((a, b) => a + b, 0), between);
  const each = Math.floor(room / between);
  return {
    stated: false,
    copper,
    dielectrics: Array.from({ length: count - 1 }, (_, i) => ({
      kind: count > 2 && i % 2 === 0 ? 'prepreg' : 'core',
      thickness: i === 0 ? room - each * (between - 1) : each,
    })),
  };
}
