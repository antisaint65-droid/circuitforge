import { shapeRef } from '../components/ownership';
import type { Point } from '../core/geometry';
import { newId } from '../core/id';
import { rotate } from '../pcb/copper';
import type { Footprint, Graphic, Pad } from '../shapes/model';
import type { SExpr } from './sexpr';
import { all, childrenOf, ConversionError, type ConversionNote, lengthOf, type Notes, numberOf, one, pointOf, sizeOf, strokeOf, tagOf, textOf, value } from './tree';

const LAYERS: Record<string, NonNullable<Graphic['layer']>> = { 'F.SilkS': 'silkscreen', 'F.Silkscreen': 'silkscreen', 'F.Fab': 'fabrication', 'F.CrtYd': 'courtyard', 'F.Courtyard': 'courtyard' };
const HARMLESS = new Set(['version', 'generator', 'generator_version', 'layer', 'descr', 'tags', 'uuid', 'tstamp', 'tedit', 'attr', 'property', 'embedded_fonts', 'group', 'path', 'at', 'private_layers', 'autoplace_cost90', 'autoplace_cost180', 'sheetname', 'sheetfile', 'locked', 'placed', 'units', 'point', 'component_classes']);
const PAD_HARMLESS = new Set(['at', 'size', 'drill', 'layers', 'roundrect_rratio', 'solder_mask_margin', 'solder_paste_margin', 'uuid', 'tstamp', 'net', 'pinfunction', 'pintype', 'remove_unused_layers', 'keep_end_layers', 'chamfer_ratio', 'chamfer', 'solder_paste_margin_ratio', 'die_length', 'options', 'primitives', 'tenting', 'teardrops']);

export function importFootprint(root: SExpr[], fileName: string, now: number): { footprint: Footprint | null; notes: ConversionNote[] } {
  // KiCad may prefix the library: "Package_SO:SOIC-8".
  const name = (textOf(root[1]) ?? '').split(':').at(-1)!;
  const item = name || fileName;
  const notes: ConversionNote[] = [];
  const seen = new Set<string>();
  const note: Notes = (level, message) => {
    if (!seen.has(message)) notes.push({ level, item, message });
    seen.add(message);
  };
  try {
    if (!name) throw new ConversionError('it has no name');
    return { footprint: convertFootprint(root, name, fileName, now, note), notes };
  } catch (error) {
    if (!(error instanceof ConversionError)) throw error;
    note('refused', `Not imported: ${error.message}.`);
    return { footprint: null, notes };
  }
}

/**
 * Reads one footprint. A library refuses what it cannot carry whole. On a board
 * that is already laid out, `inProject` keeps the pads and says what is missing.
 */
export function convertFootprint(root: SExpr[], name: string, fileName: string, now: number, note: Notes, inProject = false): Footprint {
  const cannot = (reason: string, instead: string) => {
    if (!inProject) throw new ConversionError(reason);
    note('left_out', instead);
  };
  const graphics: Graphic[] = [];
  for (const child of childrenOf(root)) {
    const tag = tagOf(child) ?? '';
    if (tag === 'pad' || HARMLESS.has(tag)) continue;
    if (tag.startsWith('fp_')) {
      if ((value(child, 'layer') ?? textOf(one(child, 'layers')?.[1]) ?? '').endsWith('.Cu')) {
        cannot('it has copper drawn as a graphic, such as an antenna or a joined area', 'Copper drawn as a graphic, such as an antenna, was left out. This board is not complete without it.');
        continue;
      }
      const graphic = readGraphic(child, tag, note);
      if (graphic) graphics.push(graphic);
    } else if (tag === 'model') {
      note('left_out', `Its 3D model "${(textOf(child[1]) ?? '').split(/[\\/]/).at(-1)?.slice(0, 80)}" is only named in the file. Attach the model to the part yourself.`);
    } else if (tag === 'zone') {
      if (!one(child, 'keepout')) cannot('it contains a copper zone, which is not supported', 'A copper area inside it was left out.');
      else note('left_out', 'It has a keep-out area that was not imported. Add that area to your board by hand.');
    } else if (tag === 'net_tie_pad_groups') {
      cannot('it is a net tie, which joins nets in copper', 'It joins nets in copper. Here its pads only touch, and checks will report that.');
    } else if (tag === 'duplicate_pad_numbers_are_jumpers') {
      if (value(root, tag) === 'yes') note('left_out', 'Pads with one number are marked as jumpers. That mark was not kept.');
    } else if (!['solder_mask_margin', 'solder_paste_margin'].includes(tag)) {
      note('left_out', `Setting "${tag}" is not supported.`);
    }
  }
  if (value(root, 'layer') === 'B.Cu') throw new ConversionError('it was saved for the back of the board. Flip it in KiCad first');
  const margin = (tag: string) => (one(root, tag) ? lengthOf(one(root, tag)![1], 'A margin') : undefined);
  const [maskMargin, pasteMargin] = [margin('solder_mask_margin'), margin('solder_paste_margin')];
  const description = value(root, 'descr');
  return {
    id: shapeRef(newId('fp'), 1),
    version: 1,
    name,
    source: 'kicad',
    pads: all(root, 'pad').map((pad, i) => readPad(pad, `pad${i + 1}`, note, inProject)),
    ...(graphics.length && { graphics }),
    ...(description && { description }),
    ...(maskMargin !== undefined && { maskMargin }),
    ...(pasteMargin !== undefined && { pasteMargin }),
    provenance: { basis: 'third_party', document: fileName, enteredBy: 'KiCad import', enteredAt: now },
  };
}

function readPad(node: SExpr[], id: string, note: Notes, inProject: boolean): Pad {
  const number = textOf(node[1]) ?? '';
  const what = number ? `pad ${number}` : 'an unnumbered pad';
  const mount = textOf(node[2]);
  let shape = textOf(node[3]);
  if (inProject && (shape === 'custom' || shape === 'trapezoid')) {
    note('changed', 'Pads with a shape of their own are drawn as plain round or rectangular pads. Their real copper is different.');
    shape = shape === 'custom' && value(one(node, 'options') ?? [], 'anchor') === 'circle' ? 'circle' : 'rect';
  }
  if (shape === 'custom' || shape === 'trapezoid') throw new ConversionError(`${what} has a ${shape} shape, which is not supported. A simpler shape would change its copper`);
  if (shape !== 'circle' && shape !== 'rect' && shape !== 'oval' && shape !== 'roundrect') throw new ConversionError(`${what} has the unknown shape "${shape}"`);
  if (!['smd', 'thru_hole', 'np_thru_hole', 'connect'].includes(mount ?? '')) throw new ConversionError(`${what} has the unknown type "${mount}"`);
  for (const child of childrenOf(node)) {
    const tag = tagOf(child) ?? '';
    if (/^(thermal|zone_connect|clearance)/.test(tag)) note('left_out', "Pads' own clearance and thermal settings were not kept.");
    else if (tag === 'property') note('left_out', 'Pad purposes, such as heatsink or test point, were not kept.');
    else if (!PAD_HARMLESS.has(tag)) note('left_out', `Pad setting "${tag}" is not supported.`);
  }
  if (one(node, 'chamfer')) note('changed', 'Chamfered pad corners were made round.');
  if (one(node, 'solder_paste_margin_ratio')) note('left_out', 'A paste margin given as a percentage was not kept.');

  const layers = (one(node, 'layers') ?? []).slice(1).map((l) => textOf(l) ?? '');
  const has = (kind: string) => layers.some((l) => l.endsWith(`.${kind}`));
  const through = mount === 'thru_hole' || mount === 'np_thru_hole';
  const copper = through || has('Cu');
  const back = !through && layers.length > 0 && layers.every((l) => l.startsWith('B.'));
  const inner = layers.filter((l) => /^In\d+\.Cu$/.test(l));
  if (inner.length && !through) {
    if (!inProject) throw new ConversionError(`${what} is on an inner layer`);
    note('changed', `${what[0]!.toUpperCase()}${what.slice(1)} is on an inner layer. It is drawn on an outer one.`);
  }

  const at = one(node, 'at');
  const rotation = at?.[3] === undefined ? 0 : numberOf(at[3], `The rotation of ${what}`);
  const size = one(node, 'size');
  const drill = one(node, 'drill');
  const sizes = (drill ?? []).slice(1).filter((e) => !Array.isArray(e) && textOf(e) !== 'oval');
  const slot = drill?.some((e) => textOf(e) === 'oval');
  const offset = drill && one(drill, 'offset') ? pointOf(one(drill, 'offset'), `The offset of ${what}`) : { x: 0, y: 0 };
  // KiCad gives the hole's position and shifts the copper; here the copper is placed and the hole is shifted.
  const shift = rotate(offset, rotation);
  const hole = pointOf(at, `The position of ${what}`);
  const position: Point = { x: Math.round(hole.x + shift.x), y: Math.round(hole.y + shift.y) };
  const margin = (tag: string) => (one(node, tag) ? lengthOf(one(node, tag)![1], `A margin of ${what}`) : undefined);
  const [maskMargin, pasteMargin] = [margin('solder_mask_margin'), margin('solder_paste_margin')];
  const drillWidth = sizes.length ? sizeOf(sizes[0], `The hole in ${what}`) : undefined;
  const drillHeight = slot && sizes.length > 1 ? sizeOf(sizes[1], `The slot in ${what}`) : undefined;
  if (through && drillWidth === undefined) throw new ConversionError(`${what} goes through the board but has no hole size`);
  return {
    id,
    number,
    shape,
    mount: through ? 'through_hole' : 'smd',
    position,
    width: sizeOf(size?.[1], `The size of ${what}`),
    height: sizeOf(size?.[2], `The size of ${what}`),
    rotation,
    ...(through && { drill: drillWidth }),
    ...(through && drillHeight !== undefined && drillHeight !== drillWidth && { drillHeight }),
    ...(through && (offset.x || offset.y) && { drillOffset: { x: -offset.x || 0, y: -offset.y || 0 } }),
    ...(mount === 'np_thru_hole' && { plated: false }),
    ...(shape === 'roundrect' && { cornerRatio: one(node, 'roundrect_rratio') ? numberOf(one(node, 'roundrect_rratio')![1], `The corners of ${what}`) : 0.25 }),
    ...(!copper && { copper: false }),
    // Said only when it differs from the usual.
    ...((!has('Mask') || !copper) && { mask: has('Mask') }),
    ...(((!has('Paste') && !through) || !copper) && { paste: has('Paste') }),
    ...(maskMargin !== undefined && { maskMargin }),
    ...(pasteMargin !== undefined && { pasteMargin }),
    ...(back && { side: 'opposite' as const }),
  };
}

function readGraphic(node: SExpr[], tag: string, note: Notes): Graphic | null {
  if (tag === 'fp_text' && ['reference', 'value'].includes(textOf(node[1]) ?? '')) return null;
  const layerName = value(node, 'layer') ?? textOf(one(node, 'layers')?.[1]) ?? '';
  const layer = LAYERS[layerName];
  if (!layer) {
    note('left_out', layerName.endsWith('.Mask') || layerName.endsWith('.Paste') ? `Drawings on ${layerName} were not imported. They change the solder mask or paste.` : `Drawings on layer ${layerName || 'unknown'} were not imported.`);
    return null;
  }
  const filled = one(node, 'fill') !== undefined && !['no', 'none'].includes(textOf(one(node, 'fill')![1]) ?? value(one(node, 'fill')!, 'type') ?? 'yes');
  const look = { layer, ...strokeOf(node), ...(filled && { fill: 'ink' as const }) };
  const at = (name: string) => pointOf(one(node, name), `A drawing point`);
  switch (tag) {
    case 'fp_line':
      return { kind: 'line', points: [at('start'), at('end')], ...look };
    case 'fp_rect':
      return { kind: 'rect', points: [at('start'), at('end')], ...look };
    case 'fp_circle': {
      const [center, edge] = [at('center'), at('end')];
      return { kind: 'circle', points: [center], radius: Math.max(1, Math.round(Math.hypot(edge.x - center.x, edge.y - center.y))), ...look };
    }
    case 'fp_arc': {
      if (one(node, 'mid')) return { kind: 'arc', points: [at('start'), at('mid'), at('end')], ...look };
      // KiCad 5: "start" is the centre, "end" is where the arc begins, and the angle runs clockwise.
      const [center, begin, sweep] = [at('start'), at('end'), numberOf(one(node, 'angle')?.[1], 'An arc angle')];
      const along = (share: number) => {
        const p = rotate({ x: begin.x - center.x, y: begin.y - center.y }, -sweep * share);
        return { x: Math.round(center.x + p.x), y: Math.round(center.y + p.y) };
      };
      return { kind: 'arc', points: [begin, along(0.5), along(1)], ...look };
    }
    case 'fp_poly': {
      const points = all(one(node, 'pts') ?? [], 'xy').map((p) => pointOf(p, 'A drawing point'));
      if (all(one(node, 'pts') ?? [], 'arc').length) note('left_out', 'A curved outline was drawn with straight lines.');
      return points.length < 2 ? null : { kind: 'polyline', points: [...points, points[0]!], ...look };
    }
    case 'fp_text': {
      const text = textOf(node[2]) ?? '';
      // Placeholders such as ${REFERENCE} are filled in by the board, not the footprint.
      if (!text || /^(\$\{.*\}|%[RV])$/.test(text)) return null;
      const size = one(one(one(node, 'effects') ?? [], 'font') ?? [], 'size');
      const angle = one(node, 'at')?.[3];
      return { kind: 'text', points: [at('at')], text, size: size ? sizeOf(size[1], 'A text size') : 1_000_000, layer, ...(angle && textOf(angle) !== 'unlocked' && { rotation: numberOf(angle, 'A text angle') }) };
    }
    default:
      note('left_out', `A "${tag}" drawing was not imported.`);
      return null;
  }
}
