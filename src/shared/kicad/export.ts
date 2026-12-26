import type { ComponentDefinition, Pin, PinType } from '../components/model';
import { rotate } from '../pcb/copper';
import type { Footprint, Graphic, SymbolShape } from '../shapes/model';
import { Atom, type SExpr, writeSExpr } from './sexpr';
import type { ConversionNote, NoteLevel } from './tree';

/** Writes KiCad 8 files. Whatever KiCad has no place for is listed, not dropped in silence. */
const SYMBOL_VERSION = '20231120';
const FOOTPRINT_VERSION = '20240108';

export const a = (text: string | number) => new Atom(String(text));
export const mmOf = (nm: number) => a(Number((nm / 1e6).toFixed(6)));
export const node = (tag: string, ...rest: SExpr[]): SExpr[] => [a(tag), ...rest];
export const xy = (tag: string, p: { x: number; y: number }, up = false) => node(tag, mmOf(p.x), mmOf(up ? -p.y || 0 : p.y));
export const font = (size = 1_270_000, hide = false) => node('effects', node('font', node('size', mmOf(size), mmOf(size))), ...(hide ? [node('hide', a('yes'))] : []));
export const stroke = (width?: number) => node('stroke', node('width', mmOf(width ?? 0)), node('type', a('default')));

export type Note = (item: string, level: NoteLevel, message: string) => void;
export function collector(): { notes: ConversionNote[]; note: Note } {
  const notes: ConversionNote[] = [];
  return { notes, note: (item, level, message) => void (notes.some((n) => n.item === item && n.message === message) || notes.push({ item, level, message })) };
}

const PIN_WORDS: Partial<Record<PinType, string>> = { open_drain: 'open_collector' };
const ANGLES = { left: 0, bottom: 90, right: 180, top: 270 } as const;

function pinLook(pin: Pin): string {
  return pin.inverted ? (pin.clock ? 'inverted_clock' : 'inverted') : pin.clock ? 'clock' : 'line';
}

function symbolGraphic(g: Graphic): SExpr[] {
  const fill = node('fill', node('type', a(g.fill === 'ink' ? 'outline' : g.fill === 'body' ? 'background' : 'none')));
  const [p1, p2, p3] = g.points;
  switch (g.kind) {
    case 'rect':
      return node('rectangle', xy('start', p1!, true), xy('end', p2!, true), stroke(g.stroke), fill);
    case 'circle':
      return node('circle', xy('center', p1!, true), node('radius', mmOf(g.radius!)), stroke(g.stroke), fill);
    case 'arc':
      return node('arc', xy('start', p1!, true), xy('mid', p2!, true), xy('end', p3!, true), stroke(g.stroke), fill);
    case 'line':
    case 'polyline':
      return node('polyline', node('pts', ...g.points.map((p) => xy('xy', p, true))), stroke(g.stroke), fill);
    case 'text':
      return node('text', g.text ?? '', [...xy('at', p1!, true), a((g.rotation ?? 0) * 10)], font(g.size));
  }
}

export interface ExportedPart {
  definition: ComponentDefinition;
  symbols: readonly SymbolShape[];
}

export function exportSymbolLibrary(parts: readonly ExportedPart[], footprintLibrary: string): { text: string; notes: ConversionNote[] } {
  const { notes, note } = collector();
  const used = new Set<string>();
  const symbols = parts.flatMap(({ definition: d, symbols: [symbol, ...others] }) => {
    if (!symbol) {
      note(d.name, 'left_out', 'It has no symbol, so it is not in this file.');
      return [];
    }
    // KiCad does not allow these characters in a name.
    let name = d.name.replace(/[/:]/g, '_');
    for (let n = 2; used.has(name); n++) name = `${d.name.replace(/[/:]/g, '_')}_${n}`;
    used.add(name);
    if (name !== d.name) note(d.name, 'changed', `Named "${name}" in the file.`);
    if (others.length) note(d.name, 'left_out', `Only its first symbol is in the file. ${others.length} more were not.`);
    if (d.characteristics?.length || d.specifications.length) note(d.name, 'left_out', 'KiCad has no place for ratings and their sources.');
    if (d.provenance) note(d.name, 'left_out', 'KiCad has no place for where the pinout came from.');
    if (d.pins.some((p) => p.type === 'open_drain')) note(d.name, 'changed', 'Open drain pins are written as open collector.');
    if (d.pins.some((p) => p.role || p.voltageRange || p.function || p.direction)) note(d.name, 'left_out', 'KiCad has no place for pin functions, power roles and voltage limits.');
    const [chosen, ...morePackages] = d.packages ?? [];
    if (morePackages.length) note(d.name, 'left_out', `KiCad allows one footprint for each symbol. Only ${chosen!.name} is linked.`);
    if (chosen?.pads) note(d.name, 'left_out', 'The special pin-to-pad mapping was not kept. Pads must match pin numbers in KiCad.');
    if (chosen?.models?.length) note(d.name, 'left_out', '3D models are not in the file.');
    return [writeSymbol(name, d, symbol, footprintLibrary)];
  });
  return { text: `${writeSExpr(node('kicad_symbol_lib', node('version', a(SYMBOL_VERSION)), node('generator', 'circuitforge'), ...symbols))}\n`, notes };
}

export interface SymbolInProject {
  /** With its library, as a schematic names it. */
  fullName: string;
  /** Pads of each pin. KiCad needs a pin for every pad, so a pin with several is written as several. */
  padsOf: (pin: Pin) => readonly string[];
}
export function writeSymbol(name: string, d: ComponentDefinition, symbol: SymbolShape, footprintLibrary: string, inProject?: SymbolInProject): SExpr[] {
  const pins = new Map(d.pins.map((p) => [p.id, p]));
  const field = (key: string, text: string, y: number, hide: boolean) => node('property', key, text, node('at', a(0), a(y), a(0)), font(undefined, hide));
  const top = Number((symbol.height / 2e6 + 2.54).toFixed(2));
  const footprint = d.packages?.[0]?.footprintRef ?? d.footprintRef;
  const footprintName = footprint === undefined ? '' : /@\d+$/.test(footprint) ? `${footprintLibrary}:${kicadFootprintName(d.packages![0]!.name)}` : footprint;
  const units = Math.max(1, ...symbol.pins.map((p) => p.unit), ...(symbol.graphics ?? []).map((g) => g.unit ?? 1));
  // Section 0 is KiCad's "in every section": pins and drawings that name none.
  const section = (unit: number) =>
    node(
      'symbol',
      `${name}_${unit}_1`,
      ...(symbol.graphics ?? []).filter((g) => (g.unit ?? 0) === unit).map(symbolGraphic),
      // On a sheet every pin belongs to the one section it is drawn on, or KiCad would draw it on all of them.
      ...symbol.pins.filter((p) => (!inProject && pins.get(p.pinId)?.unit === undefined && p.unit === 1 ? 0 : p.unit) === unit).flatMap((p) => {
        const pin = pins.get(p.pinId);
        if (!inProject || !pin) return [writePin(pin, p)];
        // KiCad joins a hidden supply pin to a net by its name alone. Shown, it goes where its wire goes.
        const { hidden, ...shown } = pin;
        return inProject.padsOf(pin).map((number, i) => writePin({ ...(pin.type === 'power_in' ? shown : { ...shown, ...(hidden && { hidden }) }), number, ...(i > 0 && { hidden: true, type: 'passive' as const }) }, p));
      }),
    );
  return node(
    'symbol',
    inProject?.fullName ?? name,
    ...(symbol.hidePinNumbers ? [node('pin_numbers', a('hide'))] : []),
    ...(symbol.hidePinNames ? [node('pin_names', a('hide'))] : []),
    node('exclude_from_sim', a('no')),
    node('in_bom', a('yes')),
    node('on_board', a('yes')),
    field('Reference', d.referencePrefix, top, false),
    field('Value', d.fields?.Value ?? d.name, -top, false),
    field('Footprint', footprintName, 0, true),
    field('Datasheet', d.datasheets?.[0]?.url ?? d.datasheets?.[0]?.title ?? d.datasheetUrl ?? '', 0, true),
    field('Description', d.description, 0, true),
    ...(d.tags?.length ? [field('ki_keywords', d.tags.join(' '), 0, true)] : []),
    ...(d.manufacturer ? [field('Manufacturer', d.manufacturer, 0, true)] : []),
    ...(d.partNumber ? [field('MPN', d.partNumber, 0, true)] : []),
    ...Object.entries(d.fields ?? {}).filter(([key]) => key !== 'Value').map(([key, text]) => field(key, text, 0, true)),
    ...Array.from({ length: units + 1 }, (_, unit) => section(unit)),
  );
}

function writePin(pin: Pin | undefined, placed: SymbolShape['pins'][number]): SExpr[] {
  const barred = pin?.active === 'low' && !pin.inverted;
  return node(
    'pin',
    a(pin ? (PIN_WORDS[pin.type] ?? pin.type) : 'unspecified'),
    a(pin ? pinLook(pin) : 'line'),
    [...xy('at', placed.position, true), a(ANGLES[placed.side])],
    node('length', mmOf(placed.length ?? 0)),
    ...(pin?.hidden ? [a('hide')] : []),
    node('name', pin?.name ? (barred ? `~{${pin.name}}` : pin.name) : '~', font()),
    node('number', pin?.number ?? '', font()),
    ...(pin?.alternates ?? []).map((name) => node('alternate', name, a(PIN_WORDS[pin!.type] ?? pin!.type), a('line'))),
  );
}

export const kicadFootprintName = (name: string): string => name.replace(/[/:\\<>"|?*\s]+/g, '_') || 'footprint';

const LAYERS = { silkscreen: 'F.SilkS', fabrication: 'F.Fab', courtyard: 'F.CrtYd' } as const;

export function exportFootprint(footprint: Footprint, name = footprint.name): { fileName: string; text: string; notes: ConversionNote[] } {
  const { notes, note } = collector();
  const clean = kicadFootprintName(name);
  if (footprint.provenance) note(footprint.name, 'left_out', 'KiCad has no place for where the footprint came from.');
  const { drawings, pads } = footprintBody(footprint, note);
  const root = node(
    'footprint',
    clean,
    node('version', a(FOOTPRINT_VERSION)),
    node('generator', 'circuitforge'),
    node('layer', 'F.Cu'),
    ...(footprint.description ? [node('descr', footprint.description)] : []),
    ...(footprint.maskMargin !== undefined ? [node('solder_mask_margin', mmOf(footprint.maskMargin))] : []),
    ...(footprint.pasteMargin !== undefined ? [node('solder_paste_margin', mmOf(footprint.pasteMargin))] : []),
    node('attr', a(footprint.pads.some((p) => p.mount === 'through_hole' && p.plated !== false) ? 'through_hole' : 'smd')),
    node('fp_text', a('reference'), 'REF**', node('at', a(0), a(0)), node('layer', 'F.SilkS'), font(1_000_000)),
    node('fp_text', a('value'), clean, node('at', a(0), a(0)), node('layer', 'F.Fab'), font(1_000_000)),
    ...drawings,
    ...pads,
  );
  return { fileName: `${clean}.kicad_mod`, text: `${writeSExpr(root)}\n`, notes };
}

/** The pads and drawings of a footprint, for a library file or a board. */
export function footprintBody(footprint: Footprint, note: Note): { drawings: SExpr[][]; pads: SExpr[][] } {
  const drawings = (footprint.graphics ?? []).flatMap((g): SExpr[][] => {
    const layer = node('layer', LAYERS[g.layer ?? 'fabrication']);
    const [p1, p2, p3] = g.points;
    // A filled shape with no stated line keeps its exact edge. A bare line needs some width to print.
    const look = [stroke(g.stroke ?? (g.fill ? 0 : 120_000))];
    if (g.stroke === undefined && !g.fill && g.kind !== 'text') note(footprint.name, 'changed', 'Lines with no stated width are written 0.12 mm wide.');
    const fill = node('fill', a(g.fill ? 'solid' : 'none'));
    switch (g.kind) {
      case 'line':
        return [node('fp_line', xy('start', p1!), xy('end', p2!), ...look, layer)];
      case 'rect':
        return [node('fp_rect', xy('start', p1!), xy('end', p2!), ...look, fill, layer)];
      case 'circle':
        return [node('fp_circle', xy('center', p1!), xy('end', { x: p1!.x + g.radius!, y: p1!.y }), ...look, fill, layer)];
      case 'arc':
        return [node('fp_arc', xy('start', p1!), xy('mid', p2!), xy('end', p3!), ...look, layer)];
      case 'polyline': {
        const last = g.points.at(-1)!;
        const closed = g.points.length > 3 && last.x === p1!.x && last.y === p1!.y;
        // KiCad closes every polygon by itself, so an open path has to go out as separate lines.
        if (!closed && !g.fill) return g.points.slice(1).map((end, i) => node('fp_line', xy('start', g.points[i]!), xy('end', end), ...look, layer));
        return [node('fp_poly', node('pts', ...(closed ? g.points.slice(0, -1) : g.points).map((p) => xy('xy', p))), ...look, fill, layer)];
      }
      case 'text':
        return [node('fp_text', a('user'), g.text ?? '', [...xy('at', p1!), a(g.rotation ?? 0)], layer, font(g.size))];
    }
  });
  const pads = footprint.pads.map((pad) => {
    const through = pad.mount === 'through_hole';
    const offset = pad.drillOffset ?? { x: 0, y: 0 };
    const turned = rotate(offset, pad.rotation);
    const hole = { x: Math.round(pad.position.x + turned.x), y: Math.round(pad.position.y + turned.y) };
    const face = pad.side === 'opposite' ? 'B' : 'F';
    const mask = pad.mask ?? pad.copper !== false;
    const paste = pad.paste ?? (!through && pad.copper !== false);
    const on = (kind: string) => (through ? `*.${kind}` : `${face}.${kind}`);
    return node(
      'pad',
      pad.number,
      a(through ? (pad.plated === false ? 'np_thru_hole' : 'thru_hole') : 'smd'),
      a(pad.shape),
      [...xy('at', hole), ...(pad.rotation ? [a(pad.rotation)] : [])],
      node('size', mmOf(pad.width), mmOf(pad.height)),
      ...(through
        ? [
            node(
              'drill',
              ...(pad.drillHeight ? [a('oval'), mmOf(pad.drill!), mmOf(pad.drillHeight)] : [mmOf(pad.drill!)]),
              ...(pad.drillOffset ? [xy('offset', { x: -offset.x || 0, y: -offset.y || 0 })] : []),
            ),
          ]
        : []),
      node('layers', ...(pad.copper === false ? [] : [on('Cu')]), ...(paste ? [on('Paste')] : []), ...(mask ? [on('Mask')] : [])),
      ...(pad.shape === 'roundrect' ? [node('roundrect_rratio', a(pad.cornerRatio ?? 0.25))] : []),
      ...(pad.maskMargin !== undefined ? [node('solder_mask_margin', mmOf(pad.maskMargin))] : []),
      ...(pad.pasteMargin !== undefined ? [node('solder_paste_margin', mmOf(pad.pasteMargin))] : []),
    );
  });
  return { drawings, pads };
}
