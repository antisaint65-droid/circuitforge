import type { ComponentDefinition, ComponentInstance, PartPackage } from '../components/model';
import { shapeRef } from '../components/ownership';
import { pinsByPad } from '../components/packages';
import type { Net } from '../connectivity/model';
import type { Point } from '../core/geometry';
import { mm } from '../core/units';
import { outlineProblem, stackupThickness } from '../pcb/board';
import { placePoint } from '../pcb/copper';
import { type Appearance, COPPER_LAYER_COUNTS, type CopperLayerCount, createLayers, DEFAULT_APPEARANCE, MASK_COLORS, type Pcb, type Placement, type Stackup, type Trace, type Via } from '../pcb/model';
import type { Footprint } from '../shapes/model';
import { convertFootprint } from './footprintImport';
import { ImportStop, type ImportedSchematic, readable, type SchematicOptions } from './schematicImport';
import { Atom, type SExpr } from './sexpr';
import { all, childrenOf, ConversionError, flag, lengthOf, numberOf, one, pointOf, tagOf, textOf, value } from './tree';

/**
 * Turns a KiCad board into placements, copper and an outline, and gives the
 * schematic's parts the exact footprints they have on it. The schematic decides
 * what is connected: copper is given to the net its pads belong to there.
 */
export interface ImportedBoard {
  /** Null when this app cannot hold the board. The reason has been said. */
  pcb: Omit<Pcb, 'designRules'> | null;
  footprints: Footprint[];
}
/** What the board may add to: footprints without a symbol become parts, and their nets come along. */
export type Design = Pick<ImportedSchematic, 'definitions' | 'components' | 'nets' | 'sheets' | 'partByPath' | 'footprintOf' | 'netByName'>;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const COPPER = /^(F|B|In\d+)\.Cu$/;
const swapSide = (name: string) => name.replace(/^([FB])\./, (_, s: string) => (s === 'F' ? 'B.' : 'F.'));

/** How far a chord may lie from its curve before it is worth another corner. */
const CHORD = 5_000;
/** Points along the circle through three points, both ends included. */
export function arcPoints(a: Point, m: Point, b: Point, chord = CHORD): Point[] {
  const d = 2 * (a.x * (m.y - b.y) + m.x * (b.y - a.y) + b.x * (a.y - m.y));
  if (Math.abs(d) < 1) return [a, b];
  const sq = (p: Point) => p.x * p.x + p.y * p.y;
  const c = { x: (sq(a) * (m.y - b.y) + sq(m) * (b.y - a.y) + sq(b) * (a.y - m.y)) / d, y: (sq(a) * (b.x - m.x) + sq(m) * (a.x - b.x) + sq(b) * (m.x - a.x)) / d };
  const radius = Math.hypot(a.x - c.x, a.y - c.y);
  const angle = (p: Point) => Math.atan2(p.y - c.y, p.x - c.x);
  const turn = (from: number, to: number) => (to - from + 4 * Math.PI) % (2 * Math.PI);
  const [start, middle, end] = [angle(a), angle(m), angle(b)];
  const forward = turn(start, middle) <= turn(start, end);
  const sweep = forward ? turn(start, end) : -turn(end, start);
  const step = 2 * Math.acos(Math.max(0.5, 1 - chord / radius));
  const count = Math.min(128, Math.max(1, Math.ceil(Math.abs(sweep) / step)));
  return Array.from({ length: count + 1 }, (_, i) => (i === 0 ? a : i === count ? b : { x: Math.round(c.x + radius * Math.cos(start + (sweep * i) / count)), y: Math.round(c.y + radius * Math.sin(start + (sweep * i) / count)) }));
}
const pointsOf = (node: SExpr[] | undefined, chord?: number): Point[] =>
  childrenOf(node ?? []).flatMap((p) => (tagOf(p) === 'xy' ? [pointOf(p, 'A corner')] : tagOf(p) === 'arc' ? arcPoints(pointOf(one(p, 'start'), 'An arc'), pointOf(one(p, 'mid'), 'An arc'), pointOf(one(p, 'end'), 'An arc'), chord) : []));

export function importBoard(root: SExpr[], design: Design, options: SchematicOptions): ImportedBoard {
  const { newId, say } = options;
  const nodes = childrenOf(root);
  const layerNames = childrenOf(one(root, 'layers') ?? []).map((l) => textOf(l[1]) ?? '').filter((n) => COPPER.test(n));
  const placedNodes = nodes.filter((n) => tagOf(n) === 'footprint' || tagOf(n) === 'module');

  // ── Footprints, and the parts they belong to ──
  const shapes = createShapes(options);
  const byReference = Map.groupBy(design.components, (c) => c.reference);
  const definitions = new Map(design.definitions.map((d) => [d.id, d]));
  const placements: Placement[] = [];
  const shapeOf = new Map<string, Footprint>();
  const extras: { node: SExpr[]; component: ComponentInstance; shape: Footprint }[] = [];
  const padsOf = new Map<string, { number: string; net: string }[]>();
  const twice: string[] = [];
  for (const node of placedNodes) {
    const name = textOf(node[1]) ?? '';
    const reference = referenceOf(node, 'Reference') ?? '';
    const path = value(node, 'path');
    // The path names the symbol for certain. Boards without paths are matched by reference, if only one part has it.
    const same = byReference.get(reference);
    let componentId = path === undefined ? undefined : design.partByPath.get(path);
    if (componentId === undefined && same?.length === 1 && (path === undefined || !shapeOf.has(same[0]!.id))) componentId = same[0]!.id;
    if (componentId !== undefined && shapeOf.has(componentId)) {
      twice.push(reference);
      componentId = undefined;
    }
    const back = value(node, 'layer') === 'B.Cu';
    const at = one(node, 'at');
    const position = pointOf(at, `The position of ${reference}`);
    const angle = at?.[3] === undefined ? 0 : numberOf(at[3], `The angle of ${reference}`);
    const shape = shapes.read(node, name, angle, back, reference);
    if (componentId === undefined) {
      const component: ComponentInstance = { id: newId('cmp'), definitionId: '', reference, value: referenceOf(node, 'Value') ?? '', parameters: {}, doNotPopulate: (one(node, 'attr') ?? []).some((e) => textOf(e) === 'dnp') };
      extras.push({ node, component, shape });
      componentId = component.id;
    }
    shapeOf.set(componentId, shape);
    padsOf.set(componentId, all(node, 'pad').map((p) => ({ number: textOf(p[1]) ?? '', net: netOf(one(p, 'net')) })));
    // KiCad turns a part over top to bottom, and this app side to side: half a turn apart.
    placements.push({ id: newId('plc'), componentId, position, rotation: (((back ? angle + 180 : angle) % 360) + 360) % 360, side: back ? 'back' : 'front', locked: flag(node, 'locked') });
  }
  addExtraParts(design, extras, definitions, options);
  if (extras.length) say('changed', 'Board', `${plural(extras.length, 'footprint')} on the board had no symbol, such as mounting holes and logos. Each became a part that is not drawn: ${extras.slice(0, 6).map((e) => e.component.reference).join(', ')}${extras.length > 6 ? ' and more' : ''}.`);
  if (twice.length) say('changed', 'Board', `${plural(twice.length, 'part')} had a second footprint on the board, which became a part of its own: ${[...new Set(twice)].slice(0, 6).join(', ')}.`);
  givePackages(design, shapeOf, shapes, definitions);
  if (shapes.models.size) say('left_out', '3D models', `${plural(shapes.models.size, 'footprint')} ${shapes.models.size === 1 ? 'names' : 'name'} a 3D model that is not in the project’s files. The 3D Studio draws ${shapes.models.size === 1 ? 'a plain body' : 'plain bodies'} until you attach models in the Component Library.`);

  // ── Which net each piece of copper belongs to ──
  const numbers = new Map(all(root, 'net').map((n) => [textOf(n[1]) ?? '', textOf(n[2]) ?? '']));
  /** Older boards number their nets, newer ones name them. */
  function netOf(node: SExpr[] | undefined): string {
    if (!node) return '';
    const first = node[1];
    if (node[2] !== undefined) return textOf(node[2]) ?? '';
    return first instanceof Atom ? (numbers.get(first.text) ?? '') : (textOf(first) ?? '');
  }
  const nets = matchNets(design, placements, padsOf, definitions, options);

  const refuse = (reason: string): ImportedBoard => {
    say('refused', 'Board', `${reason} The schematic was imported without it. The footprints are kept, so the parts can be placed again.`);
    return { pcb: null, footprints: shapes.used() };
  };
  if (!COPPER_LAYER_COUNTS.includes(layerNames.length as CopperLayerCount)) return refuse(`The board has ${layerNames.length} copper layers. This app holds 2, 4, 6, 8, 10 or 12.`);
  const special = nodes.filter((n) => tagOf(n) === 'via' && n.some((e) => e instanceof Atom && ['blind', 'buried', 'micro'].includes(e.text)));
  if (special.length) return refuse(`The board has ${plural(special.length, 'blind, buried or micro via')}, which this app cannot hold. Treating ${special.length === 1 ? 'it' : 'them'} as ordinary vias would join layers that must stay apart.`);

  const count = layerNames.length as CopperLayerCount;
  const inner = layerNames.filter((n) => n.startsWith('In')).sort((a, b) => Number(a.slice(2, -3)) - Number(b.slice(2, -3)));
  const layerId = (name: string): string | undefined => (name === 'F.Cu' ? 'f-cu' : name === 'B.Cu' ? 'b-cu' : inner.includes(name) ? `in${inner.indexOf(name) + 1}-cu` : undefined);

  // ── Copper ──
  const tracks: Trace[] = [];
  const vias: Via[] = [];
  const left = { loose: 0, copper: 0, silk: 0, keepouts: 0, teardrops: 0, zones: 0 };
  let curved = 0;
  for (const node of nodes) {
    const tag = tagOf(node);
    if (tag === 'segment' || tag === 'arc') {
      const layer = layerId(value(node, 'layer') ?? '');
      const netId = nets.find(netOf(one(node, 'net')));
      if (!layer) continue;
      if (netId === null) {
        left.loose++;
        continue;
      }
      const width = lengthOf(one(node, 'width')?.[1], 'A track width');
      const [start, end] = [pointOf(one(node, 'start'), 'A track'), pointOf(one(node, 'end'), 'A track')];
      const points = tag === 'arc' ? arcPoints(start, pointOf(one(node, 'mid'), 'A track'), end) : [start, end];
      if (tag === 'arc') curved++;
      if (width > 0) points.slice(1).forEach((to, i) => tracks.push({ id: newId('trk'), netId, layerId: layer, width, start: points[i]!, end: to }));
    } else if (tag === 'via') {
      const netId = nets.find(netOf(one(node, 'net')));
      if (netId === null) {
        left.loose++;
        continue;
      }
      vias.push({ id: newId('via'), netId, position: pointOf(one(node, 'at'), 'A via'), diameter: lengthOf(one(node, 'size')?.[1], 'A via size'), drill: lengthOf(one(node, 'drill')?.[1] ?? new Atom('0.3'), 'A via hole') });
    } else if (tag?.startsWith('gr_') || tag === 'dimension' || tag === 'target') {
      const layer = value(node, 'layer') ?? '';
      if (layer === 'Edge.Cuts') continue;
      if (layer.endsWith('.Cu')) left.copper++;
      else left.silk++;
    } else if (['image', 'group', 'generated', 'table', 'barcode'].includes(tag ?? '')) left.silk += tag === 'image' || tag === 'table' || tag === 'barcode' ? 1 : 0;
  }
  const zones: Pcb['zones'] = [];
  for (const node of all(root, 'zone')) {
    const names = [value(node, 'layer'), ...(one(node, 'layers') ?? []).slice(1).map(textOf)].flatMap((n) => (n === undefined ? [] : n === 'F&B.Cu' ? ['F.Cu', 'B.Cu'] : n === '*.Cu' ? layerNames : [n]));
    const layers = names.flatMap((n) => layerId(n) ?? []);
    if (one(node, 'keepout')) {
      left.keepouts++;
      continue;
    }
    if (one(one(node, 'attr') ?? [], 'teardrop')) {
      left.teardrops++;
      continue;
    }
    if (!layers.length) continue;
    const netId = nets.find(netOf(one(node, 'net')) || (value(node, 'net_name') ?? ''));
    if (netId === null) {
      left.loose++;
      continue;
    }
    const outline = pointsOf(one(one(node, 'polygon') ?? [], 'pts'));
    if (outline.length < 3) continue;
    left.zones++;
    for (const layer of layers) zones.push({ id: newId('zon'), netId, layerId: layer, outline });
  }

  // ── The edge ──
  const { outline, inside, open } = readEdge(nodes, placedNodes);
  if (open) say('left_out', 'Board', 'The board edge does not close, so the board has no outline yet. Draw it in the 3D Studio.');
  else if (inside) say('left_out', 'Board', `${plural(inside, 'cut-out')} inside the board ${inside === 1 ? 'was' : 'were'} not imported. The board is drawn whole there.`);

  if (curved) say('changed', 'Board', `${plural(curved, 'curved track')} became short straight pieces, never more than 0.005 mm off the curve.`);
  if (left.zones) say('changed', 'Board', 'Copper areas keep their outline, net and layer. Their fill, gaps, priority and heat relief were not imported.');
  if (left.loose) say('left_out', 'Board', `${plural(left.loose, 'piece')} of copper on no net ${left.loose === 1 ? 'was' : 'were'} not imported.`);
  if (left.copper) say('left_out', 'Board', `${plural(left.copper, 'drawing')} in copper, such as lettering or antennas, ${left.copper === 1 ? 'was' : 'were'} not imported. This board is not complete without ${left.copper === 1 ? 'it' : 'them'}.`);
  if (left.keepouts) say('left_out', 'Board', `${plural(left.keepouts, 'keep-out area')} ${left.keepouts === 1 ? 'was' : 'were'} not imported.`);
  if (left.teardrops) say('left_out', 'Board', 'Teardrops on pads and vias were not imported.');
  if (left.silk) say('left_out', 'Board', `${left.silk === 1 ? 'A text or drawing on the board’s other layers was' : `${left.silk} texts and drawings on the board’s other layers were`} not imported.`);
  if (nets.disagreed) say('changed', 'Board', `${plural(nets.disagreed, 'pad')} ${nets.disagreed === 1 ? 'is' : 'are'} on another net in the board file than in the schematic. The schematic was followed, so look at the copper there.`);

  const general = one(one(root, 'general') ?? [], 'thickness');
  const { stackup, appearance } = readStackup(one(one(root, 'setup') ?? [], 'stackup'), count);
  const stated = general ? lengthOf(general[1], 'The board thickness') : mm(1.6);
  return {
    pcb: {
      layers: createLayers(count),
      thickness: stackup ? stackupThickness(stackup) : Math.min(mm(10), Math.max(mm(0.2), stated)),
      outline,
      footprints: placements,
      tracks,
      vias: vias.filter((v) => v.diameter > 0 && v.drill > 0),
      zones,
      ...(stackup && { stackup }),
      ...(appearance && { appearance }),
    },
    footprints: shapes.used(),
  };
}

/** KiCad 8 writes these as properties, and earlier versions as text on the footprint. */
function referenceOf(node: SExpr[], name: 'Reference' | 'Value'): string | undefined {
  const found = all(node, 'property').find((p) => textOf(p[1]) === name) ?? all(node, 'fp_text').find((t) => textOf(t[1]) === name.toLowerCase());
  return textOf(found?.[2])?.trim();
}

// ── Footprint shapes ──────────────────────────────────────────────────────

function createShapes({ now, newId, say }: SchematicOptions) {
  const known = new Map<string, Footprint>();
  const byName = new Map<string, Footprint>();
  const said = new Set<string>();
  const list: Footprint[] = [];
  const models = new Set<string>();
  return {
    models,
    /** Undoes the turn and the side a footprint has on the board, so that every use of it reads the same. */
    read(node: SExpr[], fullName: string, angle: number, back: boolean, reference: string): Footprint {
      const name = fullName.split(':').at(-1) || reference || 'Footprint';
      const plain = [node[0]!, name, ...node.slice(2).map((child) => straighten(child, angle, back))];
      let footprint: Footprint;
      try {
        footprint = convertFootprint(plain, name, fullName, now, (level, message) => {
          if (message.startsWith('Its 3D model')) return void models.add(name);
          if (!said.has(`${name} ${message}`)) say(level, name, message);
          said.add(`${name} ${message}`);
        }, true);
      } catch (error) {
        if (error instanceof ConversionError) throw new ImportStop(`The footprint of ${reference || name} cannot be read: ${error.message}.`);
        throw error;
      }
      const key = JSON.stringify([name, footprint.pads, footprint.graphics?.filter((g) => g.kind !== 'text'), footprint.maskMargin, footprint.pasteMargin]);
      const before = known.get(key);
      if (before) return before;
      let shown = name;
      for (let i = 2; list.some((f) => f.name === shown); i++) shown = `${name} (${i})`;
      const next = { ...footprint, id: shapeRef(newId('fp'), 1), name: shown };
      known.set(key, next);
      if (!byName.has(fullName)) byName.set(fullName, next);
      list.push(next);
      return next;
    },
    named: (fullName: string) => byName.get(fullName),
    used: () => list,
  };
}

const TURNED = new Set(['pad', 'fp_text', 'property']);
function straighten(child: SExpr, angle: number, back: boolean): SExpr {
  if (!Array.isArray(child)) return child;
  const tag = tagOf(child) ?? '';
  // Pads and texts carry their angle on the board. Everything else is already relative.
  const turns = TURNED.has(tag);
  const visit = (node: SExpr, depth: number): SExpr => {
    if (!Array.isArray(node)) return back && typeof node === 'string' && /^[FB]\.\w+$/.test(node) ? swapSide(node) : node;
    const name = tagOf(node) ?? '';
    if (['at', 'start', 'mid', 'end', 'center', 'xy'].includes(name) && node.length >= 3 && depth > 0) {
      const y = back ? new Atom(String(-Number(textOf(node[2])))) : node[2]!;
      if (name !== 'at') return [node[0]!, node[1]!, y, ...node.slice(3)];
      const own = Number(textOf(node[3]) ?? 0) || 0;
      const relative = turns ? own - angle : own;
      return [node[0]!, node[1]!, y, new Atom(String((((back ? -relative : relative) % 360) + 360) % 360)), ...node.slice(4)];
    }
    // The hole's offset is in the pad's own axes, which turn over with it.
    if (name === 'offset' && back && node.length >= 3) return [node[0]!, node[1]!, new Atom(String(-Number(textOf(node[2])))), ...node.slice(3)];
    return node.map((e) => visit(e, depth + 1));
  };
  if (tag === 'layer' && back) return [child[0]!, 'F.Cu'];
  return tag === 'pad' || tag.startsWith('fp_') || tag === 'property' ? visit(child, 0) : child;
}

// ── Parts ─────────────────────────────────────────────────────────────────

function addExtraParts(design: Design, extras: readonly { node: SExpr[]; component: ComponentInstance; shape: Footprint }[], definitions: Map<string, ComponentDefinition>, { newId, now }: SchematicOptions): void {
  const taken = new Set(design.components.map((c) => c.reference));
  const byShape = new Map<string, ComponentDefinition>();
  for (const { component, shape } of extras) {
    let definition = byShape.get(shape.id);
    const letters = component.reference.replace(/[^A-Za-z].*$/, '').slice(0, 4) || 'X';
    if (!definition) {
      const numbers = [...new Set(shape.pads.map((p) => p.number).filter(Boolean))];
      definition = {
        id: newId('lib'),
        version: 1,
        name: shape.name,
        description: 'On the board only. The schematic has no symbol for it.',
        category: 'other',
        referencePrefix: letters,
        pins: numbers.map((number) => ({ id: `p${number}`, number, name: '', type: 'passive', required: false })),
        source: 'kicad',
        specifications: [],
        provenance: { identity: { basis: 'third_party', document: shape.name, enteredBy: 'KiCad import', enteredAt: now } },
      };
      byShape.set(shape.id, definition);
      definitions.set(definition.id, definition);
      design.definitions.push(definition);
    }
    const base = component.reference.replace(/\*+$/, '');
    let name = base && base === component.reference ? base : '';
    for (let i = 1; !name || taken.has(name); i++) name = `${letters}${i}`;
    taken.add(name);
    design.components.push(Object.assign(component, { definitionId: definition.id, reference: name }));
  }
}

/** Lists on each part the footprints its uses have, and has each use name its own. */
function givePackages(design: Design, shapeOf: ReadonlyMap<string, Footprint>, shapes: { named(name: string): Footprint | undefined }, definitions: ReadonlyMap<string, ComponentDefinition>): void {
  for (const [definitionId, uses] of Map.groupBy(design.components, (c) => c.definitionId)) {
    const definition = definitions.get(definitionId)!;
    const pads = definition.packages?.[0]?.pads;
    const packages: PartPackage[] = [];
    for (const component of uses) {
      const wanted = design.footprintOf.get(component.id);
      const shape = shapeOf.get(component.id) ?? (wanted === undefined ? undefined : shapes.named(wanted));
      const ref = shape?.id ?? wanted;
      if (ref === undefined) continue;
      let found = packages.find((p) => p.footprintRef === ref);
      if (!found) packages.push((found = { id: `pkg${packages.length + 1}`, name: shape?.name ?? wanted!.split(':').at(-1)!, footprintRef: ref, ...(pads && { pads }) }));
      component.packageId = found.id;
    }
    if (!packages.length) continue;
    definition.packages = packages;
    definition.footprintRef = packages[0]!.footprintRef;
    for (const component of uses) if (component.packageId === 'pkg1') delete component.packageId;
  }
}
/** The same, for a schematic that came without a board. */
export const givePackagesByName = (design: Design): void => givePackages(design, new Map(), { named: () => undefined }, new Map(design.definitions.map((d) => [d.id, d])));

// ── Nets ──────────────────────────────────────────────────────────────────

function matchNets(design: Design, placements: readonly Placement[], padsOf: ReadonlyMap<string, { number: string; net: string }[]>, definitions: ReadonlyMap<string, ComponentDefinition>, { newId, netClassId }: SchematicOptions) {
  const netOfPin = new Map(design.nets.flatMap((n) => n.pins.map((p) => [`${p.componentId}/${p.pinId}`, n.id] as const)));
  const components = new Map(design.components.map((c) => [c.id, c]));
  const votes = new Map<string, Map<string, number>>();
  const open: { net: string; componentId: string; pinId: string }[] = [];
  /** Pins the schematic leaves open, although the board names a net for them. Only copper there makes that a net. */
  const alone = new Map<string, { componentId: string; pinId: string }[]>();
  const pins: { net: string; netId: string }[] = [];
  for (const { componentId } of placements) {
    const definition = definitions.get(components.get(componentId)!.definitionId)!;
    const drawn = definition.symbolRef !== undefined;
    const byPad = pinsByPad(definition, definition.packages?.[0]);
    for (const { number, net } of padsOf.get(componentId) ?? []) {
      const pin = byPad.get(number);
      if (!pin || !net) continue;
      const netId = netOfPin.get(`${componentId}/${pin.id}`);
      if (netId !== undefined) {
        const tally = votes.get(net) ?? new Map<string, number>();
        votes.set(net, tally.set(netId, (tally.get(netId) ?? 0) + 1));
        pins.push({ net, netId });
      } else if (!drawn) open.push({ net, componentId, pinId: pin.id });
      else alone.set(net, [...(alone.get(net) ?? []), { componentId, pinId: pin.id }]);
    }
  }
  const matched = new Map<string, string>();
  for (const [net, tally] of votes) matched.set(net, [...tally].sort((a, b) => b[1] - a[1])[0]![0]);
  const taken = new Set(design.nets.map((n) => n.name));
  const byId = new Map(design.nets.map((n) => [n.id, n]));
  const find = (name: string): string | null => {
    if (!name) return null;
    const known = matched.get(name) ?? design.netByName.get(name);
    if (known !== undefined) return known;
    // Copper or parts that only the board knows about.
    const auto = /^(Net-|unconnected-)\(/.test(name);
    let shown = readable(name);
    for (let i = 2, base = shown; taken.has(shown); i++) shown = `${base} (${i})`;
    taken.add(shown);
    const pins = /^unconnected-\(/.test(name) ? [...new Map((alone.get(name) ?? []).map((p) => [`${p.componentId}/${p.pinId}`, p])).values()] : [];
    // A pin with copper on it has a net, so it can no longer be marked as left open.
    const symbols = new Map(design.sheets.flatMap((s) => s.symbols.map((x) => [x.id, x.componentId] as const)));
    if (pins.length) for (const s of design.sheets) if (s.noConnects) s.noConnects = s.noConnects.filter((m) => !pins.some((p) => p.pinId === m.pinId && p.componentId === symbols.get(m.symbolId)));
    const net: Net = { id: newId('net'), name: shown, netClassId, pins, kind: 'unspecified', ...(auto && { autoNamed: true }) };
    design.nets.push(net);
    byId.set(net.id, net);
    matched.set(name, net.id);
    return net.id;
  };
  const added = new Set<string>();
  for (const { net, componentId, pinId } of open) {
    const key = `${componentId}/${pinId}`;
    if (added.has(key)) continue;
    added.add(key);
    byId.get(find(net)!)!.pins.push({ componentId, pinId });
  }
  return { find, disagreed: pins.filter((p) => matched.get(p.net) !== p.netId).length };
}

// ── The edge and the layers ───────────────────────────────────────────────

/** Ends closer than this are one corner. KiCad allows about as much. */
const CLOSE = mm(0.02);
function readEdge(nodes: readonly SExpr[][], footprints: readonly SExpr[][]): { outline: Point[]; inside: number; open: boolean } {
  for (const chord of [CHORD, 4 * CHORD, 20 * CHORD, 100 * CHORD]) {
    const found = loops(nodes, footprints, chord);
    if (found.outline.length <= 500) {
      const problem = found.outline.length ? outlineProblem(found.outline) : null;
      return problem ? { outline: [], inside: 0, open: true } : found;
    }
  }
  return { outline: [], inside: 0, open: true };
}
function loops(nodes: readonly SExpr[][], footprints: readonly SExpr[][], chord: number): { outline: Point[]; inside: number; open: boolean } {
  const closed: Point[][] = [];
  const paths: Point[][] = [];
  const take = (node: SExpr[], place: (p: Point) => Point) => {
    if ((value(node, 'layer') ?? '') !== 'Edge.Cuts') return;
    const at = (name: string) => place(pointOf(one(node, name), 'The board edge'));
    switch (tagOf(node)?.replace(/^(gr|fp)_/, '')) {
      case 'line':
        return void paths.push([at('start'), at('end')]);
      case 'arc':
        return void (one(node, 'mid') && paths.push(arcPoints(at('start'), at('mid'), at('end'), chord)));
      case 'rect': {
        const [a, b] = [pointOf(one(node, 'start'), 'The board edge'), pointOf(one(node, 'end'), 'The board edge')];
        return void closed.push([a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }].map(place));
      }
      case 'circle': {
        const [c, e] = [at('center'), at('end')];
        const opposite = { x: 2 * c.x - e.x, y: 2 * c.y - e.y };
        const side = { x: c.x - (e.y - c.y), y: c.y + (e.x - c.x) };
        const other = { x: 2 * c.x - side.x, y: 2 * c.y - side.y };
        return void closed.push([...arcPoints(e, side, opposite, chord), ...arcPoints(opposite, other, e, chord).slice(1, -1)]);
      }
      case 'poly':
        return void closed.push(pointsOf(one(node, 'pts'), chord).map(place));
      case 'curve': {
        const [p, q, r, s] = pointsOf(one(node, 'pts')).map(place);
        if (!p || !q || !r || !s) return;
        paths.push(Array.from({ length: 17 }, (_, i) => {
          const [t, u] = [i / 16, 1 - i / 16];
          const mix = (a: number, b: number, c: number, d: number) => Math.round(u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d);
          return { x: mix(p.x, q.x, r.x, s.x), y: mix(p.y, q.y, r.y, s.y) };
        }));
      }
    }
  };
  for (const n of nodes) if (tagOf(n)?.startsWith('gr_')) take(n, (p) => p);
  for (const f of footprints) {
    const at = one(f, 'at');
    const spot = { position: pointOf(at, 'A footprint'), rotation: at?.[3] === undefined ? 0 : numberOf(at[3], 'A footprint'), side: 'front' as const };
    for (const n of childrenOf(f)) if (tagOf(n)?.startsWith('fp_')) take(n, (p) => { const q = placePoint(spot, p); return { x: Math.round(q.x), y: Math.round(q.y) }; });
  }
  const near = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y) <= CLOSE;
  let open = false;
  while (paths.length) {
    const path = paths.shift()!;
    for (;;) {
      if (path.length > 2 && near(path[0]!, path.at(-1)!)) {
        closed.push(path.slice(0, -1));
        break;
      }
      const i = paths.findIndex((p) => near(p[0]!, path.at(-1)!) || near(p.at(-1)!, path.at(-1)!));
      if (i < 0) {
        open = true;
        break;
      }
      const [next] = paths.splice(i, 1);
      path.push(...(near(next![0]!, path.at(-1)!) ? next! : [...next!].reverse()).slice(1));
    }
  }
  const area = (loop: readonly Point[]) => Math.abs(loop.reduce((n, a, i) => { const b = loop[(i + 1) % loop.length]!; return n + a.x * b.y - b.x * a.y; }, 0)) / 2;
  const [largest, ...rest] = closed.filter((l) => l.length > 2).sort((a, b) => area(b) - area(a));
  if (!largest) return { outline: [], inside: 0, open: open || false };
  return { outline: straight(largest), inside: rest.length, open: false };
}
/** Drops corners that lie on a straight edge. */
const straight = (loop: readonly Point[]): Point[] =>
  loop.filter((p, i) => {
    const [a, b] = [loop[(i - 1 + loop.length) % loop.length]!, loop[(i + 1) % loop.length]!];
    return Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) > Math.hypot(b.x - a.x, b.y - a.y);
  });

function readStackup(node: SExpr[] | undefined, count: number): { stackup?: Stackup; appearance?: Appearance } {
  if (!node) return {};
  const copper: number[] = [];
  const dielectrics: Stackup['dielectrics'] = [];
  let mask = '';
  for (const layer of all(node, 'layer')) {
    const type = (value(layer, 'type') ?? '').toLowerCase();
    // One insulator can be built from several sheets.
    const thickness = all(layer, 'thickness').reduce((n, t) => n + lengthOf(t[1], 'A layer thickness'), 0);
    if (type === 'copper') copper.push(thickness);
    else if (type === 'core' || type === 'prepreg') dielectrics.push({ kind: type, thickness });
    else if (textOf(layer[1]) === 'F.Mask') mask = (value(layer, 'color') ?? '').toLowerCase();
  }
  const finish = (value(node, 'copper_finish') ?? '').toLowerCase();
  const color = MASK_COLORS.find((c) => c === mask);
  const metal = /enig|gold/.test(finish) ? 'enig' : /lead.?free/.test(finish) ? 'lead_free_hasl' : /hasl|hal/.test(finish) ? 'hasl' : undefined;
  const whole = copper.length === count && dielectrics.length === count - 1 && [...copper, ...dielectrics.map((d) => d.thickness)].every((t) => t > 0);
  const stackup = whole ? { copper, dielectrics } : undefined;
  const total = stackup ? stackupThickness(stackup) : 0;
  return {
    ...(stackup && total >= mm(0.2) && total <= mm(10) && { stackup }),
    ...((color || metal) && { appearance: { ...DEFAULT_APPEARANCE, ...(color && { mask: color }), ...(metal && { finish: metal }) } }),
  };
}
