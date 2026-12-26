import type { ComponentDefinition, PartPackage } from '@/shared/components/model';
import type { Point } from '@/shared/core/geometry';
import { boxOf } from '@/shared/pcb/board';
import { padOutline } from '@/shared/pcb/copper';
import type { Footprint, Pad } from '@/shared/shapes/model';

/**
 * Works out what kind of body a part has, from its package size and pads. This
 * is a drawing aid. It is never evidence of a real part's shape, so it also
 * records which sizes had to be guessed. Millimetres, in the footprint's own
 * axes: X right, Y down the board.
 */
export type PackageKind =
  | 'chip' // Two metal ends: resistors, ceramic capacitors.
  | 'led_chip'
  | 'gull_wing' // SOIC, QFP, SOT, SOD: bent leads.
  | 'no_lead' // QFN, DFN: pads under the body.
  | 'ball_grid'
  | 'dip'
  | 'header'
  | 'connector'
  | 'axial'
  | 'radial_can'
  | 'radial_disc'
  | 'led_round'
  | 'leaded_block'; // Anything else on pins: TO-92, relays, modules.

export const KIND_NAMES: Record<PackageKind, string> = {
  chip: 'chip with end caps',
  led_chip: 'chip LED',
  gull_wing: 'moulded body with bent leads',
  no_lead: 'moulded body with pads underneath',
  ball_grid: 'body on solder balls',
  dip: 'dual in-line body with pins',
  header: 'pin header',
  connector: 'connector body',
  axial: 'body lying between bent wires',
  radial_can: 'upright can',
  radial_disc: 'upright disc',
  led_round: 'round LED',
  leaded_block: 'body on pins',
};

export interface Lead {
  number: string;
  x: number;
  y: number;
  /** Pad size as it lies on the board, after its own rotation. */
  width: number;
  height: number;
  drill: number | null;
}
export interface PackageShape {
  kind: PackageKind;
  /** Middle of the body. */
  x: number;
  y: number;
  /** Size along X, along Y, and above the board. */
  width: number;
  depth: number;
  height: number;
  /** What was guessed because the part does not say. */
  estimated: readonly ('outline' | 'height')[];
  leads: readonly Lead[];
  look: 'resistor' | 'capacitor' | 'inductor' | 'mould';
  /** Parts with equal keys look the same and are drawn together. */
  key: string;
}

const inMm = (nm: number) => nm / 1e6;
const near = (a: number, b: number) => Math.abs(a - b) < 0.05;
const rowsOf = (values: number[]) => values.reduce<number[]>((rows, v) => (rows.some((r) => near(r, v)) ? rows : [...rows, v]), []);

const isCopper = (pad: Pad) => pad.plated !== false && pad.copper !== false && pad.side !== 'opposite';

function leadOf(pad: Pad): Lead {
  const { points, radius } = padOutline(pad);
  const box = boxOf(points)!;
  return {
    number: pad.number,
    x: inMm((box.minX + box.maxX) / 2),
    y: inMm((box.minY + box.maxY) / 2),
    width: inMm(box.maxX - box.minX + 2 * radius),
    height: inMm(box.maxY - box.minY + 2 * radius),
    drill: pad.mount === 'through_hole' && pad.drill ? inMm(pad.drill) : null,
  };
}

/** The body as the footprint draws it, when it does. */
function drawnBody(footprint: Footprint): { x: number; y: number; width: number; depth: number } | null {
  const points: Point[] = (footprint.graphics ?? []).flatMap((g) => {
    if (g.layer !== 'fabrication' || g.kind === 'text') return [];
    const [c] = g.points;
    return g.kind === 'circle' && c && g.radius ? [{ x: c.x - g.radius, y: c.y - g.radius }, { x: c.x + g.radius, y: c.y + g.radius }] : g.points;
  });
  const box = boxOf(points);
  if (!box || box.maxX - box.minX < 1e5 || box.maxY - box.minY < 1e5) return null;
  return { x: inMm((box.minX + box.maxX) / 2), y: inMm((box.minY + box.maxY) / 2), width: inMm(box.maxX - box.minX), depth: inMm(box.maxY - box.minY) };
}

export function describePackage(definition: ComponentDefinition, chosen: PartPackage | undefined, footprint: Footprint): PackageShape {
  const leads = footprint.pads.filter(isCopper).map(leadOf);
  const pins = leads.some((l) => l.drill !== null);
  const signal = pins ? leads.filter((l) => l.drill !== null) : leads;
  const drawn = drawnBody(footprint);
  const { body } = chosen ?? {};
  const [xs, ys] = [rowsOf(signal.map((l) => l.x)), rowsOf(signal.map((l) => l.y))];
  const span = (values: number[]) => (values.length ? Math.max(...values) - Math.min(...values) : 0);
  const [spanX, spanY] = [span(xs), span(ys)];
  const prefix = definition.referencePrefix;
  const category = definition.categoryId ?? '';
  const isLed = category === 'leds' || (prefix === 'D' && /\bled\b/i.test(definition.name));
  const isConnector = definition.category === 'connector' || category === 'connectors' || /^(J|P|CN)$/.test(prefix);
  const look = prefix === 'R' || category === 'resistors' ? 'resistor' : prefix === 'C' || category === 'capacitors' ? 'capacitor' : prefix === 'L' ? 'inductor' : 'mould';

  // A package states length and width, not which way it lies. The drawing or the pads settle that.
  const [long, short] = body ? [inMm(Math.max(body.length, body.width)), inMm(Math.min(body.length, body.width))] : [0, 0];
  const twoRowsUpright = xs.length === 2 && ys.length > 1;
  const twoRowsLying = ys.length === 2 && xs.length > 1;
  const wide = drawn ? drawn.width >= drawn.depth : signal.length === 2 ? spanX >= spanY : twoRowsUpright && !twoRowsLying ? false : twoRowsLying && !twoRowsUpright ? true : spanX >= spanY;
  const middle = drawn ?? (leads.length ? { x: (Math.min(...signal.map((l) => l.x)) + Math.max(...signal.map((l) => l.x))) / 2, y: (Math.min(...signal.map((l) => l.y)) + Math.max(...signal.map((l) => l.y))) / 2 } : { x: 0, y: 0 });
  const pitch = Math.min(...signal.flatMap((a, i) => signal.slice(i + 1).map((b) => Math.hypot(a.x - b.x, a.y - b.y))), 25);

  let kind: PackageKind;
  let size: { width: number; depth: number };
  const sized = body ? (wide ? { width: long, depth: short } : { width: short, depth: long }) : drawn ? { width: drawn.width, depth: drawn.depth } : null;
  const within = (l: Lead, s: { width: number; depth: number }) => Math.abs(l.x - middle.x) < s.width / 2 && Math.abs(l.y - middle.y) < s.depth / 2;

  if (pins) {
    const regular = (xs.length <= 2 || ys.length <= 2) && pitch >= 1.2 && pitch <= 2.6;
    if (isConnector) kind = regular ? 'header' : 'connector';
    else if (signal.length === 2) {
      const reach = Math.max(spanX, spanY);
      if (isLed) kind = 'led_round';
      else if (look === 'capacitor') kind = sized && near(sized.width, sized.depth) ? 'radial_can' : 'radial_disc';
      else kind = !sized || Math.max(sized.width, sized.depth) < reach - 0.5 ? 'axial' : 'leaded_block';
    } else if (signal.length >= 4 && signal.length % 2 === 0 && (xs.length === 2 || ys.length === 2) && Math.min(xs.length === 2 ? spanX : Infinity, ys.length === 2 ? spanY : Infinity) >= 5) kind = 'dip';
    else kind = 'leaded_block';
    const [w, d] = [spanX, spanY];
    size =
      sized ??
      (kind === 'header' ? { width: w + 2.54, depth: d + 2.54 }
      : kind === 'dip' ? (xs.length === 2 && ys.length !== 2 ? { width: w - 1.2, depth: d + 2.2 } : { width: w + 2.2, depth: d - 1.2 })
      : kind === 'axial' ? (w >= d ? { width: w * 0.6, depth: Math.max(1.5, w * 0.22) } : { width: Math.max(1.5, d * 0.22), depth: d * 0.6 })
      : kind === 'led_round' ? { width: 5, depth: 5 }
      : kind === 'radial_disc' ? (w >= d ? { width: w + 1, depth: 2.5 } : { width: 2.5, depth: d + 1 })
      : { width: w + 2.5, depth: d + 2.5 });
  } else {
    const guess = {
      width: Math.max(0.3, signal.length === 2 && wide ? spanX : ys.length === 1 ? spanX + 1 : spanX > spanY || twoRowsUpright ? spanX * 0.74 : spanX + 0.6),
      depth: Math.max(0.3, signal.length === 2 && !wide ? spanY : xs.length === 1 ? spanY + 1 : twoRowsUpright && !twoRowsLying ? spanY + 1 : spanY * 0.74),
    };
    if (signal.length === 2) {
      const across = Math.max(...signal.map((l) => (wide ? l.height : l.width)));
      if (wide) guess.depth = across * 0.9;
      else guess.width = across * 0.9;
    }
    size = sized ?? guess;
    const round = footprint.pads.filter(isCopper).every((p) => p.shape === 'circle');
    // A pad centred under the body, such as a thermal pad, does not decide the kind.
    const outer = signal.filter((l) => !(near(l.x, middle.x) && near(l.y, middle.y)));
    if (signal.length === 2 && isLed) kind = 'led_chip';
    else if (signal.length === 2 && look !== 'mould') kind = 'chip';
    else if (isConnector) kind = 'connector';
    else if (signal.length >= 4 && round && xs.length > 1 && ys.length > 1 && signal.every((l) => within(l, size))) kind = 'ball_grid';
    else kind = outer.length > 0 && outer.every((l) => within(l, { width: size.width + 0.05, depth: size.depth + 0.05 })) ? 'no_lead' : 'gull_wing';
  }

  const small = Math.min(size.width, size.depth);
  const guessHeight: Record<PackageKind, number> = {
    chip: Math.min(small * (look === 'resistor' ? 0.4 : 0.6), 2.5),
    led_chip: Math.min(small * 0.6, 1.5),
    gull_wing: Math.min(1.75, Math.max(0.9, small * 0.4)),
    no_lead: Math.min(0.9, small * 0.4),
    ball_grid: 1.2,
    dip: 3.9,
    header: 8.5,
    connector: 5,
    axial: small + 0.5,
    radial_can: Math.max(5, small * 1.6),
    radial_disc: Math.max(size.width, size.depth) + 1.5,
    led_round: 8.6,
    leaded_block: Math.max(4, small * 0.9),
  };
  const height = body?.height ? inMm(body.height) : Math.max(0.2, guessHeight[kind]);
  const estimated = [...(sized ? [] : (['outline'] as const)), ...(body?.height ? [] : (['height'] as const))];
  const round = (n: number) => Math.round(n * 1000) / 1000;
  const [width, depth] = [round(size.width), round(size.depth)];
  return { kind, x: round(middle.x), y: round(middle.y), width, depth, height: round(height), estimated, leads, look, key: [footprint.id, footprint.version, kind, look, width, depth, round(height)].join('|') };
}

/** Shown wherever a generated shape is. The wording never suggests a real 3D model. */
export function generatedNote({ kind, estimated }: Pick<PackageShape, 'kind' | 'estimated'>): string {
  const guessed = estimated.length === 2 ? 'its size and height are estimated' : estimated[0] === 'height' ? 'its height is estimated' : estimated[0] === 'outline' ? 'its length and width are estimated' : null;
  return `Generated from package dimensions, drawn as a ${KIND_NAMES[kind]}${guessed ? `; ${guessed}` : ''}. This is not the maker's 3D model.`;
}

const LED_COLORS: readonly [RegExp, string][] = [
  [/\bred\b/i, '#ff2a1a'],
  [/\bgreen\b/i, '#21d35a'],
  [/\bblue\b/i, '#2f7bff'],
  [/\b(yellow|amber)\b/i, '#ffc21a'],
  [/\borange\b/i, '#ff7a1a'],
  [/\bwhite\b/i, '#f6f4ea'],
];
/** The colour named in the part's value or name. Clear when none is. */
export const ledColor = (...words: (string | undefined)[]): string => LED_COLORS.find(([pattern]) => words.some((w) => w && pattern.test(w)))?.[1] ?? '#e8e4d2';
