import type { Pin } from '../components/model';
import type { Point } from '../core/geometry';
import { mm } from '../core/units';
import type { Footprint, Graphic, Pad, SymbolShape } from '../shapes/model';

/** Draws ordinary symbols and footprints from a few numbers, so nobody has to place pads one by one on a phone. */

const GRID = mm(2.54);
type Placed = SymbolShape['pins'][number];

/** Supplies go on top, grounds below, inputs left, outputs right, and the rest is shared out. */
function sideOf(pin: Pin): 'left' | 'right' | 'top' | 'bottom' | null {
  if (pin.role === 'ground') return 'bottom';
  if (pin.role === 'power' || pin.type === 'power_in') return 'top';
  if (pin.type === 'input') return 'left';
  if (['output', 'power_out', 'open_collector', 'open_drain', 'open_emitter', 'tri_state'].includes(pin.type)) return 'right';
  return null;
}

/** A box with every pin on it. Units become separate boxes that share pins with no unit. */
export function makeBoxSymbol(pins: readonly Pin[]): Pick<SymbolShape, 'pins' | 'graphics' | 'width' | 'height'> {
  const units = Math.max(1, ...pins.map((p) => p.unit ?? 1));
  const placed: Placed[] = [];
  const graphics: Graphic[] = [];
  let width = GRID;
  let height = GRID;
  const visible = pins.filter((p) => !p.hidden);
  for (let unit = 1; unit <= units; unit++) {
    const mine = visible.filter((p) => p.unit === unit || (p.unit === undefined && unit === 1));
    const sides = { left: [] as Pin[], right: [] as Pin[], top: [] as Pin[], bottom: [] as Pin[] };
    for (const pin of mine) sides[sideOf(pin) ?? (sides.left.length <= sides.right.length ? 'left' : 'right')].push(pin);
    const across = Math.max(sides.top.length, sides.bottom.length);
    const names = (list: Pin[]) => Math.max(0, ...list.map((p) => p.name.length));
    // Half sizes in grid steps, so every wire end lands on the grid.
    const halfW = Math.max(2, Math.ceil(across / 2) + 1, Math.ceil(((names(sides.left) + names(sides.right)) * 0.42 + 1) / 2));
    const halfH = Math.max(1, Math.ceil((Math.max(sides.left.length, sides.right.length) + 1) / 2));
    const spread = (count: number, i: number) => (i - Math.floor((count - 1) / 2)) * GRID;
    const put = (list: Pin[], side: Placed['side'], at: (i: number) => Point) => list.forEach((pin, i) => placed.push({ pinId: pin.id, unit, position: at(i), side, length: GRID }));
    put(sides.left, 'left', (i) => ({ x: -(halfW + 1) * GRID, y: spread(sides.left.length, i) }));
    put(sides.right, 'right', (i) => ({ x: (halfW + 1) * GRID, y: spread(sides.right.length, i) }));
    put(sides.top, 'top', (i) => ({ x: spread(sides.top.length, i), y: -(halfH + 1) * GRID }));
    put(sides.bottom, 'bottom', (i) => ({ x: spread(sides.bottom.length, i), y: (halfH + 1) * GRID }));
    graphics.push({ kind: 'rect', points: [{ x: -halfW * GRID, y: -halfH * GRID }, { x: halfW * GRID, y: halfH * GRID }], stroke: mm(0.254), fill: 'body', ...(units > 1 && { unit }) });
    width = Math.max(width, 2 * (halfW + 1) * GRID);
    height = Math.max(height, 2 * (halfH + 1) * GRID);
  }
  return { pins: placed, graphics, width, height };
}

export interface FootprintPlan {
  /** `two_pad` chips, `dual_row` such as SOIC and DIP, `quad` such as QFP and QFN, `single_row` headers. */
  layout: 'two_pad' | 'dual_row' | 'quad' | 'single_row';
  mount: Pad['mount'];
  count: number;
  /** Centre to centre along a row. */
  pitch: number;
  /** Centre to centre across the part. */
  span: number;
  /** Pad size along the lead, pointing away from the body. */
  padLength: number;
  /** Pad size along the row. */
  padWidth: number;
  drill?: number;
  /** Size of a pad under the body, for packages that have one. */
  exposed?: { width: number; height: number };
  body?: { length: number; width: number };
}

/** Why a plan cannot be drawn, or null. */
export function planProblem(plan: FootprintPlan): string | null {
  const { layout, count, pitch, span, padLength, padWidth, mount, drill } = plan;
  if (!Number.isInteger(count) || count < 1 || count > 2000) return 'Enter a pin count from 1 to 2000.';
  if (layout === 'two_pad' && count !== 2) return 'This layout has exactly 2 pads.';
  if (layout === 'dual_row' && count % 2) return 'Two rows need an even number of pins.';
  if (layout === 'quad' && count % 4) return 'Four sides need a pin count that divides by 4.';
  if (!(padLength > 0 && padWidth > 0)) return 'Pad sizes must be above zero.';
  if (layout !== 'two_pad' && !(pitch > 0)) return 'Pitch must be above zero.';
  if (layout !== 'single_row' && !(span > 0)) return 'The distance between rows must be above zero.';
  if (mount === 'through_hole' && !(drill && drill > 0 && drill < Math.min(padLength, padWidth))) return 'The hole must be smaller than the pad.';
  return null;
}

/** Pins run anticlockwise from the top left, seen from above, which is the usual numbering. Check it against the drawing. */
export function makeFootprint(plan: FootprintPlan): Pick<Footprint, 'pads' | 'graphics'> {
  const { layout, mount, count, pitch, span, padLength, padWidth, drill, exposed, body } = plan;
  const pads: Pad[] = [];
  const add = (x: number, y: number, upright: boolean, number = String(pads.length + 1), size: [number, number] = [padLength, padWidth]) =>
    pads.push({
      id: `pad${pads.length + 1}`,
      number,
      shape: mount === 'through_hole' ? (pads.length === 0 ? 'rect' : 'circle') : 'rect',
      mount,
      position: { x: Math.round(x), y: Math.round(y) },
      width: upright ? size[1] : size[0],
      height: upright ? size[0] : size[1],
      rotation: 0,
      ...(mount === 'through_hole' && { drill }),
    });
  const along = (n: number, i: number) => (i - (n - 1) / 2) * pitch;
  if (layout === 'two_pad') {
    add(-span / 2, 0, false);
    add(span / 2, 0, false);
  } else if (layout === 'single_row') {
    for (let i = 0; i < count; i++) add(0, along(count, i), false);
  } else if (layout === 'dual_row') {
    const half = count / 2;
    for (let i = 0; i < half; i++) add(-span / 2, along(half, i), false);
    for (let i = half - 1; i >= 0; i--) add(span / 2, along(half, i), false);
  } else {
    const side = count / 4;
    for (let i = 0; i < side; i++) add(-span / 2, along(side, i), false);
    for (let i = 0; i < side; i++) add(along(side, i), span / 2, true);
    for (let i = side - 1; i >= 0; i--) add(span / 2, along(side, i), false);
    for (let i = side - 1; i >= 0; i--) add(along(side, i), -span / 2, true);
  }
  // Round pads need both sizes equal; an uneven one is an oval.
  if (mount === 'through_hole' && padLength !== padWidth) for (const pad of pads) if (pad.shape === 'circle') pad.shape = 'oval';
  if (exposed) pads.push({ id: `pad${pads.length + 1}`, number: String(count + 1), shape: 'rect', mount: 'smd', position: { x: 0, y: 0 }, width: exposed.width, height: exposed.height, rotation: 0 });

  const reach = (axis: 'x' | 'y', size: 'width' | 'height') => Math.max(...pads.map((p) => Math.abs(p.position[axis]) + p[size] / 2));
  // The body's long side follows the rows; on a two-pad chip it runs from pad to pad.
  const [bodyX, bodyY] = body ? (layout === 'two_pad' ? [body.length, body.width] : [body.width, body.length]) : [0, 0];
  const edge = (value: number) => Math.ceil((value + mm(0.25)) / 10_000) * 10_000;
  const [x, y] = [edge(Math.max(reach('x', 'width'), bodyX / 2)), edge(Math.max(reach('y', 'height'), bodyY / 2))];
  const box = (hx: number, hy: number): Point[] => [{ x: -Math.round(hx), y: -Math.round(hy) }, { x: Math.round(hx), y: Math.round(hy) }];
  const first = pads[0]!;
  return {
    pads,
    graphics: [
      { kind: 'rect', points: box(x, y), stroke: mm(0.05), layer: 'courtyard' },
      ...(body ? [{ kind: 'rect' as const, points: box(bodyX / 2, bodyY / 2), stroke: mm(0.1), layer: 'fabrication' as const }] : []),
      ...(count > 2 ? [{ kind: 'circle' as const, points: [{ x: first.position.x - Math.round(first.width / 2) + mm(0.1), y: first.position.y - Math.round(first.height / 2) - mm(0.35) }], radius: mm(0.12), fill: 'ink' as const, layer: 'silkscreen' as const }] : []),
    ],
  };
}
