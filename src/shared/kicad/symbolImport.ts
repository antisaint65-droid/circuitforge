import type { ComponentDefinition, Pin, PinType } from '../components/model';
import { shapeRef } from '../components/ownership';
import type { Provenance } from '../components/provenance';
import type { Point } from '../core/geometry';
import { newId } from '../core/id';
import type { Graphic, SymbolShape } from '../shapes/model';
import type { SExpr } from './sexpr';
import { all, childrenOf, ConversionError, type ConversionNote, flag, lengthOf, type Notes, numberOf, one, pointOf, sizeOf, strokeOf, tagOf, textOf, value } from './tree';

export const PIN_TYPES: Record<string, PinType> = {
  input: 'input', output: 'output', bidirectional: 'bidirectional', tri_state: 'tri_state', passive: 'passive', free: 'free',
  unspecified: 'unspecified', power_in: 'power_in', power_out: 'power_out', open_collector: 'open_collector', open_emitter: 'open_emitter', no_connect: 'no_connect',
  // KiCad 5 names.
  unconnected: 'no_connect', '3state': 'tri_state',
};
/** The way a pin points from its wire end tells which side of the body it is on. */
const SIDES = { 0: 'left', 90: 'bottom', 180: 'right', 270: 'top' } as const;

/** Written by every KiCad version and without meaning for a part. */
const HARMLESS = new Set(['property', 'symbol', 'pin_names', 'pin_numbers', 'extends', 'exclude_from_sim', 'in_bom', 'on_board', 'in_pos_files', 'embedded_fonts', 'power', 'duplicate_pin_numbers_are_jumpers', 'body_styles', 'unit_name']);

/** KiCad symbols have Y growing up; everything here has it growing down. */
const flipped = ({ x, y }: Point): Point => ({ x, y: -y || 0 });

export interface ImportedPart {
  definition: ComponentDefinition;
  symbols: SymbolShape[];
}

export function importSymbolLibrary(root: SExpr[], fileName: string, now: number): { parts: ImportedPart[]; notes: ConversionNote[] } {
  const parts: ImportedPart[] = [];
  const notes: ConversionNote[] = [];
  const entries = all(root, 'symbol');
  const byName = new Map(entries.map((e) => [textOf(e[1]) ?? '', e]));
  for (const entry of entries) {
    const item = textOf(entry[1]) || 'Unnamed symbol';
    const seen = new Set<string>();
    const note: Notes = (level, message) => {
      if (!seen.has(message)) notes.push({ level, item, message });
      seen.add(message);
    };
    try {
      if (one(entry, 'power')) throw new ConversionError('it is a power label, not a part');
      parts.push(convertSymbol(entry, byName, fileName, now, note));
    } catch (error) {
      if (!(error instanceof ConversionError)) throw error;
      note('refused', `Not imported: ${error.message}.`);
    }
  }
  return { parts, notes };
}

/** A derived symbol takes its drawing and pins from its parent, and its own fields win. */
function lineage(entry: SExpr[], byName: ReadonlyMap<string, SExpr[]>): SExpr[][] {
  const chain = [entry];
  for (let at = value(entry, 'extends'); at !== undefined; at = value(chain.at(-1)!, 'extends')) {
    const parent = byName.get(at);
    if (!parent) throw new ConversionError(`it is based on "${at}", which is not in this file`);
    if (chain.includes(parent)) throw new ConversionError('it is based on itself');
    chain.push(parent);
  }
  return chain;
}

export interface SymbolOptions {
  /** Which drawing of the symbol, where it has an alternate one. */
  style?: number;
  /**
   * For a symbol inside a project, where refusing it would lose a part of the circuit. Pins that
   * share a number share a pad, so they become one pin.
   */
  inProject?: boolean;
}
export function convertSymbol(entry: SExpr[], byName: ReadonlyMap<string, SExpr[]>, fileName: string, now: number, note: Notes, { style: wantedStyle = 1, inProject = false }: SymbolOptions = {}): ImportedPart {
  const chain = lineage(entry, byName);
  const drawn = chain.find((e) => one(e, 'symbol')) ?? chain.at(-1)!;
  const fields = new Map<string, string>();
  for (const level of [...chain].reverse()) for (const p of all(level, 'property')) fields.set(textOf(p[1]) ?? '', textOf(p[2]) ?? '');
  const take = (pattern: RegExp): string => {
    for (const [key, text] of fields) {
      if (!pattern.test(key)) continue;
      fields.delete(key);
      if (text.trim() && text.trim() !== '~') return text.trim();
    }
    return '';
  };

  for (const child of childrenOf(drawn)) if (!HARMLESS.has(tagOf(child) ?? '')) note('left_out', `Setting "${tagOf(child)}" is not supported.`);
  if (value(drawn, 'on_board') === 'no') note('left_out', 'It is marked as not for the board. That mark was not kept.');
  if (value(drawn, 'in_bom') === 'no') note('left_out', 'It is marked as not for the parts list. That mark was not kept.');
  if (value(drawn, 'duplicate_pin_numbers_are_jumpers') === 'yes') note('left_out', 'Pins with one number are marked as jumpers. That mark was not kept.');

  const pins = new Map<string, Pin>();
  const placed: SymbolShape['pins'] = [];
  const stacked: Record<string, string[]> = {};
  const graphics: Graphic[] = [];
  const unitNames: string[] = [];
  const name = textOf(entry[1])!;
  const sections = all(drawn, 'symbol').map((section) => {
    const match = /_(\d+)_(\d+)$/.exec(textOf(section[1]) ?? '');
    if (!match) throw new ConversionError('a section of it has no unit number');
    return { section, unit: Number(match[1]), style: Number(match[2]) };
  });
  for (const { section, unit, style } of sections) {
    if (style > 0 && style !== wantedStyle) {
      if (style > 1) note('left_out', 'Its alternate (De Morgan) drawing was not imported.');
      continue;
    }
    const inUnit = unit > 0 ? { unit } : {};
    const label = value(section, 'unit_name');
    if (label && unit > 0) unitNames[unit - 1] = label;
    for (const child of childrenOf(section)) {
      if (tagOf(child) === 'pin') addPin(child, unit);
      else if (tagOf(child) !== 'unit_name') {
        const graphic = readGraphic(child, note);
        if (graphic) graphics.push({ ...graphic, ...inUnit });
      }
    }
  }

  function addPin(node: SExpr[], unit: number): void {
    const type = PIN_TYPES[textOf(node[1]) ?? ''];
    if (!type) throw new ConversionError(`a pin has the unknown type "${textOf(node[1])}"`);
    const writtenNumber = value(node, 'number') ?? '';
    const written = value(node, 'name') ?? '';
    const at = one(node, 'at');
    const angle = at?.[3] === undefined ? 0 : numberOf(at[3], 'A pin angle');
    const side = SIDES[(((angle % 360) + 360) % 360) as keyof typeof SIDES];
    if (!side) throw new ConversionError(`pin ${writtenNumber} is at an angle that is not a right angle`);
    const look = textOf(node[2]) ?? 'line';
    const low = ['inverted', 'inverted_clock', 'input_low', 'clock_low', 'output_low'].includes(look);
    if (['input_low', 'clock_low', 'output_low'].includes(look)) note('changed', 'IEC-style "active low" marks are drawn as inversion circles.');
    if (['edge_clock_high', 'non_logic'].includes(look)) note('left_out', `The "${look}" pin mark was not kept.`);
    // KiCad draws ~{NAME} with a bar over it, which means active low.
    const bar = /^~\{([^{}]*)\}$/.exec(written)?.[1];
    // "[1,3-5]" is one pin that reaches several pads.
    const stack = /^\[(.*)\]$/.exec(writtenNumber)?.[1];
    const pads = stack === undefined ? [writtenNumber] : expandStack(stack);
    const number = pads[0] || (inProject ? `?${pins.size + 1}` : '');
    if (pads.length > 1) {
      stacked[`p${number}`] = pads;
      note('changed', `Pin ${writtenNumber} became pin ${number}, joined to pads ${pads.join(', ')}.`);
    }
    const id = `p${number}`;
    const alternates = all(node, 'alternate').map((a) => textOf(a[1]) ?? '').filter(Boolean);
    const pin: Pin = {
      id,
      number,
      name: bar ?? (written === '~' ? '' : written),
      type,
      required: type !== 'no_connect' && type !== 'free',
      ...(low || bar !== undefined ? { active: 'low' } : {}),
      ...(low && { inverted: true }),
      ...(/clock/.test(look) && { clock: true }),
      ...(flag(node, 'hide') && { hidden: true }),
      ...(alternates.length && { alternates }),
      ...(unit > 0 && { unit }),
    };
    const known = pins.get(number);
    if (!number) throw new ConversionError(`pin "${written}" has no number`);
    if (known) {
      if (known.type !== pin.type || known.name !== pin.name) {
        if (!inProject) throw new ConversionError(`pin number ${number} is used for two different pins`);
        if (!known.name.split(' / ').includes(pin.name)) known.name = `${known.name} / ${pin.name}`;
        note('changed', `Pin number ${number} is drawn as two pins. They share a pad, so they are one pin here.`);
      }
      // One physical pin drawn twice, possibly in several sections.
      if (known.unit !== pin.unit) delete known.unit;
      if (known.hidden && !pin.hidden) delete known.hidden;
    } else {
      pins.set(number, pin);
    }
    // A pin of every section is drawn on each of them.
    const drawnOn = inProject && unit === 0 ? Array.from({ length: Math.max(1, ...sections.map((s) => s.unit)) }, (_, i) => i + 1) : [Math.max(1, unit)];
    for (const on of drawnOn) placed.push({ pinId: id, unit: on, position: flipped(pointOf(at, 'A pin position')), side, length: Math.max(0, lengthOf(one(node, 'length')?.[1], 'A pin length')) });
  }

  const reach = [...placed.map((p) => p.position), ...graphics.flatMap((g) => g.points)];
  const extent = (axis: 'x' | 'y') => Math.max(1, 2 * Math.max(0, ...reach.map((p) => Math.abs(p[axis]))));
  const provenance: Provenance = { basis: 'third_party', document: fileName, enteredBy: 'KiCad import', enteredAt: now };
  const reference = take(/^Reference$/).replace(/[^A-Za-z]/g, '').slice(0, 4);
  if (!reference) note('changed', 'It has no reference letters, so U is used.');
  const footprint = take(/^Footprint$/);
  const datasheet = take(/^Datasheet$/);
  const web = /^https?:\/\//i.test(datasheet);
  if (datasheet && !web) note('changed', `Its datasheet "${datasheet.slice(0, 80)}" is not a web address, so only its name was kept.`);
  const manufacturer = take(/^(manufacturer|mfr|mfg|manf|manufacturer[ _]name)$/i);
  const partNumber = take(/^(mpn|manf#|mfr\.? ?part.*|mfg ?part.*|manufacturer[ _]part.*|part[ _]?number)$/i);
  const description = take(/^(Description|ki_description)$/);
  const tags = take(/^ki_keywords$/).split(/[\s,]+/).filter(Boolean);
  const typed = take(/^Value$/);
  if (typed && typed !== name) fields.set('Value', typed);
  const symbol: SymbolShape = {
    id: shapeRef(newId('sym'), 1),
    version: 1,
    name,
    source: 'kicad',
    width: extent('x'),
    height: extent('y'),
    pins: placed,
    ...(graphics.length && { graphics }),
    ...(unitNames.length && { unitNames: Array.from(unitNames, (n, i) => n ?? `Unit ${i + 1}`) }),
    ...(one(drawn, 'pin_names') && flag(one(drawn, 'pin_names')!, 'hide') && { hidePinNames: true }),
    ...(one(drawn, 'pin_numbers') && flag(one(drawn, 'pin_numbers')!, 'hide') && { hidePinNumbers: true }),
    provenance,
  };
  const extra = [...fields].filter(([key, text]) => key && text.trim() && text.trim() !== '~');
  return {
    symbols: [symbol],
    definition: {
      id: newId('lib'),
      version: 1,
      name,
      description,
      category: 'other',
      referencePrefix: reference || 'U',
      pins: [...pins.values()],
      source: 'kicad',
      specifications: [],
      symbolRef: symbol.id,
      symbols: [{ ref: symbol.id, name: 'KiCad symbol' }],
      ...((footprint || Object.keys(stacked).length > 0) && {
        ...(footprint && { footprintRef: footprint }),
        packages: [
          {
            id: 'pkg1',
            name: footprint.split(':').at(-1) || 'Default',
            ...(footprint && { footprintRef: footprint }),
            ...(Object.keys(stacked).length > 0 && { pads: stacked }),
          },
        ],
      }),
      ...(manufacturer && { manufacturer }),
      ...(partNumber && { partNumber }),
      ...(tags.length && { tags: [...new Set(tags)] }),
      ...(datasheet && { datasheets: [web ? { title: 'Datasheet', url: datasheet } : { title: datasheet }] }),
      ...(extra.length && { fields: Object.fromEntries(extra) }),
      provenance: { identity: provenance, pins: provenance },
    },
  };
}

function expandStack(text: string): string[] {
  return text.split(',').flatMap((part) => {
    const [, prefix, from, to] = /^\s*([A-Za-z]*)(\d+)-(?:[A-Za-z]*)(\d+)\s*$/.exec(part) ?? [];
    if (from === undefined) return part.trim() ? [part.trim()] : [];
    const count = Number(to) - Number(from) + 1;
    if (count < 1 || count > 1000) throw new ConversionError(`the pin range "${part.trim()}" makes no sense`);
    return Array.from({ length: count }, (_, i) => `${prefix}${Number(from) + i}`);
  });
}

function readGraphic(node: SExpr[], note: Notes): Graphic | null {
  const tag = tagOf(node);
  const fill = { outline: 'ink', background: 'body' }[value(one(node, 'fill') ?? [], 'type') ?? ''] as Graphic['fill'];
  if (one(one(node, 'fill') ?? [], 'color') || one(one(node, 'stroke') ?? [], 'color')) note('left_out', 'Custom drawing colours were not kept.');
  const kind = value(one(node, 'stroke') ?? [], 'type');
  if (kind && !['default', 'solid'].includes(kind)) note('changed', 'Dashed lines are drawn solid.');
  const look = { ...strokeOf(node), ...(fill && { fill }) };
  const at = (name: string) => flipped(pointOf(one(node, name), `A ${tag} point`));
  switch (tag) {
    case 'rectangle':
      return { kind: 'rect', points: [at('start'), at('end')], ...look };
    case 'circle':
      return { kind: 'circle', points: [at('center')], radius: sizeOf(one(node, 'radius')?.[1], 'A circle radius'), ...look };
    case 'arc':
      if (!one(node, 'mid')) {
        note('left_out', 'An arc from an older KiCad version was not imported. Save the library again in KiCad 6 or later.');
        return null;
      }
      return { kind: 'arc', points: [at('start'), at('mid'), at('end')], ...look };
    case 'polyline': {
      const points = all(one(node, 'pts') ?? [], 'xy').map((p) => flipped(pointOf(p, 'A line point')));
      return points.length < 2 ? null : { kind: 'polyline', points, ...look };
    }
    case 'text': {
      const text = textOf(node[1]) ?? '';
      const size = one(one(one(node, 'effects') ?? [], 'font') ?? [], 'size');
      // Symbol text angles are in tenths of a degree.
      const angle = one(node, 'at')?.[3];
      return text ? { kind: 'text', points: [at('at')], text, size: size ? sizeOf(size[1], 'A text size') : 1_270_000, ...(angle && { rotation: numberOf(angle, 'A text angle') / 10 }) } : null;
    }
    default:
      note('left_out', `A "${tag}" drawing was not imported.`);
      return null;
  }
}
