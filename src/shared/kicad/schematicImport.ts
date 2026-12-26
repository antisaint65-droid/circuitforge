import type { ComponentDefinition, ComponentInstance, Pin } from '../components/model';
import type { Net } from '../connectivity/model';
import type { Point } from '../core/geometry';
import type { Junction, NetLabel, PowerSymbol, SchematicSheet, Wire, WireEnd } from '../schematic/model';
import { shapeRef } from '../components/ownership';
import { pinSpots } from '../schematic/geometry';
import type { SymbolShape } from '../shapes/model';
import { busMembers, type BusMember } from './buses';
import { type SExpr, writeSExpr } from './sexpr';
import { convertSymbol } from './symbolImport';
import { all, childrenOf, ConversionError, type ConversionNote, lengthOf, type NoteLevel, numberOf, one, pointOf, tagOf, textOf, value } from './tree';
import { Joined } from './unionFind';

/**
 * Turns KiCad schematic sheets into parts, nets and drawings.
 *
 * KiCad joins things by where they are drawn, and this app never does. So this
 * is the one place where position becomes connection: once, by KiCad's own
 * rules, and written down as explicit wire ends. Anything that cannot be worked
 * out for certain stops the import.
 */

/** Stops the whole import. The message is shown to the person. */
export class ImportStop extends Error {}

export interface SheetFile {
  path: string;
  root: SExpr[];
}
export const HIERARCHY_LIMITS = { sheets: 500, depth: 30, itemsPerSheet: 100_000 } as const;

/** One use of a sheet file. A file used twice gives two of these. */
interface SheetUse {
  id: string;
  name: string;
  file: SheetFile;
  /** KiCad's own path of ids, which ties board footprints to symbols. */
  idPath: string;
  /** The names down to this sheet, as KiCad puts them in net names. */
  namePath: string;
  parent: SheetUse | null;
  block: SExpr[] | null;
}

export interface ImportedSchematic {
  definitions: ComponentDefinition[];
  symbols: SymbolShape[];
  components: ComponentInstance[];
  nets: Net[];
  sheets: SchematicSheet[];
  /** KiCad's id path of each symbol, to the part it became. */
  partByPath: Map<string, string>;
  /** The footprint each part names, such as "Package_SO:SOIC-8". */
  footprintOf: Map<string, string>;
  /** Parts marked in KiCad as not for the board. */
  offBoard: Set<string>;
  /** KiCad's full net names, to nets. */
  netByName: Map<string, string>;
}

type Say = (level: NoteLevel, item: string, message: string) => void;
export interface SchematicOptions {
  now: number;
  newId: (prefix: string) => string;
  say: Say;
  variables: ReadonlyMap<string, string>;
  busAliases: ReadonlyMap<string, readonly string[]>;
  netClassId: string;
}

const directory = (path: string) => path.split('/').slice(0, -1);
/** Follows a relative path without leaving the files at hand. */
function resolvePath(from: string, to: string): string | null {
  const parts = directory(from);
  for (const part of to.replaceAll('\\', '/').split('/')) {
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}
export function findFile<T extends { path: string }>(files: readonly T[], from: string, wanted: string): T | null {
  const exact = files.find((f) => f.path === resolvePath(from, wanted));
  if (exact) return exact;
  // Files chosen one by one have lost their folders. A name that fits just one of them is enough.
  const name = wanted.replaceAll('\\', '/').split('/').at(-1);
  const named = files.filter((f) => f.path.split('/').at(-1) === name);
  return named.length === 1 ? named[0]! : null;
}

const property = (node: SExpr[], ...names: string[]): string | undefined => {
  for (const name of names) {
    const found = all(node, 'property').find((p) => textOf(p[1]) === name);
    if (found) return textOf(found[2]);
  }
  return undefined;
};
/** KiCad 6 wrote these two in the person's own language, so there they are known by their number. */
const sheetProperty = (node: SExpr[], which: 0 | 1): string | undefined =>
  property(node, ...(which ? ['Sheetfile', 'Sheet file'] : ['Sheetname', 'Sheet name'])) ?? textOf(all(node, 'property').find((p) => value(p, 'id') === String(which))?.[2]);
export const sheetFileOf = (node: SExpr[]): string => sheetProperty(node, 1) ?? '';
const uuidOf = (node: SExpr[]) => value(node, 'uuid') ?? '';

function readHierarchy(files: readonly SheetFile[], root: SheetFile, options: SchematicOptions): SheetUse[] {
  const uses: SheetUse[] = [];
  const names = new Set<string>();
  const unique = (name: string) => {
    let next = name;
    for (let i = 2; names.has(next); i++) next = `${name} (${i})`;
    names.add(next);
    return next;
  };
  const visit = (file: SheetFile, parent: SheetUse | null, block: SExpr[] | null, name: string, depth: number) => {
    if (depth > HIERARCHY_LIMITS.depth) throw new ImportStop('The sheets are nested too deeply.');
    if (uses.length >= HIERARCHY_LIMITS.sheets) throw new ImportStop(`The design has more than ${HIERARCHY_LIMITS.sheets} sheets.`);
    for (let up = parent; up; up = up.parent) if (up.file === file) throw new ImportStop(`Sheet ${name} contains itself.`);
    const use: SheetUse = {
      id: parent ? options.newId('sht') : 'root',
      name: unique(name),
      file,
      idPath: parent ? `${parent.idPath}/${uuidOf(block!)}` : `/${uuidOf(file.root)}`,
      namePath: parent ? `${parent.namePath}${name}/` : '/',
      parent,
      block,
    };
    uses.push(use);
    for (const child of all(file.root, 'sheet')) {
      const childName = sheetProperty(child, 0) || 'Sheet';
      const wanted = sheetFileOf(child);
      const found = findFile(files, file.path, wanted);
      if (!found) throw new ImportStop(`Sheet ${childName} is in the file ${wanted.split(/[\\/]/).at(-1) || '(no name)'}, which was not chosen. Choose every .kicad_sch file of the project, or a zip of its folder.`);
      visit(found, use, child, childName, depth + 1);
    }
  };
  visit(root, null, null, 'Main', 0);
  return uses;
}

const GROUND = /^\/?(gnd|vss|ground|earth|0v)|gnd$/i;
export const isGroundName = (name: string) => GROUND.test(name);

type Element =
  | { kind: 'pin'; symbolId: string; componentId: string; pinId: string }
  | { kind: 'label'; label: NetLabel }
  | { kind: 'power'; power: PowerSymbol }
  | { kind: 'port'; labelId: string };
/** A place where something can join. */
interface Spot {
  at: Point;
  elements: Element[];
  /** Where wire pieces end here: the piece, and which end of it. */
  pieces: number[];
  /** The bus side of an entry is not here, only the wire side. */
  entry: boolean;
  spare?: boolean;
}
interface NameClaim {
  /** Higher wins. The order is KiCad's. */
  rank: number;
  name: string;
}
const RANK = { sheetPin: 2, sheetLabel: 3, local: 4, localPower: 5, power: 6, global: 7 } as const;

/** Slack for rounding: KiCad draws on a grid of 100 nm. */
const SLACK = 100;
function onSegment(a: Point, b: Point, p: Point): boolean {
  if (p.x < Math.min(a.x, b.x) - SLACK || p.x > Math.max(a.x, b.x) + SLACK || p.y < Math.min(a.y, b.y) - SLACK || p.y > Math.max(a.y, b.y) + SLACK) return false;
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  return length > 0 && Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / length <= SLACK;
}
const keyOf = (p: Point) => `${p.x},${p.y}`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function importSchematic(files: readonly SheetFile[], root: SheetFile, options: SchematicOptions): ImportedSchematic {
  const { newId, say } = options;
  const uses = readHierarchy(files, root, options);
  const parts = readParts(uses, options);
  const joined = new Joined();
  /** Names each group of joined things has a claim to. */
  const claims: { key: string; claim: NameClaim }[] = [];
  const kinds: { key: string; kind: 'power' | 'ground' }[] = [];
  const pinKeys: { key: string; componentId: string; pinId: string }[] = [];
  const sheets: SchematicSheet[] = [];
  const later: { sheet: SchematicSheet; marks: { symbolId: string; pin: Pin; componentId: string }[] }[] = [];
  const wiresByKey: { wire: Wire; key: string }[] = [];
  const itemsByKey: { item: { netId: string }; key: string }[] = [];
  const ports = new Map<SheetUse, Map<string, NetLabel>>();
  const counts = { texts: 0, images: 0, flags: 0, classes: 0, areas: 0, orphanPins: [] as string[] };
  // KiCad keeps "/" for the path in a net's name, and writes one typed in a label as {slash}. Older files have either.
  const plain = (text: string) => text.replace(/\$\{([^{}]+)\}/g, (whole, name: string) => options.variables.get(name) ?? whole).trim().replaceAll('/', '{slash}');

  // Labels are read first, because a sheet's block needs the labels inside it.
  const labelsOf = new Map<SheetUse, { node: SExpr[]; text: string; label: NetLabel; members: BusMember[] | null }[]>();
  for (const use of uses) {
    const list = childrenOf(use.file.root).flatMap((node) => {
      const tag = tagOf(node);
      const scope = tag === 'label' ? 'local' : tag === 'global_label' ? 'global' : tag === 'hierarchical_label' ? 'sheet' : null;
      if (!scope) return [];
      const text = plain(textOf(node[1]) ?? '');
      if (!text) throw new ImportStop(`Sheet ${use.name} has a label with no name.`);
      const angle = one(node, 'at')?.[3];
      const rotation = (((angle === undefined ? 0 : numberOf(angle, 'A label angle')) % 360) + 360) % 360;
      return [{ node, text, label: { id: newId('lbl'), netId: '', position: pointOf(one(node, 'at'), 'A label position'), scope, rotation: rotation % 90 ? 0 : rotation } as NetLabel, members: busMembers(text, options.busAliases) }];
    });
    labelsOf.set(use, list);
    const inside = new Map<string, NetLabel>();
    if (use.parent) for (const { text, label } of list) if (label.scope === 'sheet' && !inside.has(text)) inside.set(text, label);
    ports.set(use, inside);
  }

  for (const [number, use] of uses.entries()) {
    const nodes = childrenOf(use.file.root);
    if (nodes.length > HIERARCHY_LIMITS.itemsPerSheet) throw new ImportStop(`Sheet ${use.name} holds too much to read.`);
    const spotKey = (p: Point) => `s${number}@${keyOf(p)}`;
    const busKey = (p: Point) => `b${number}@${keyOf(p)}`;
    const nameKey = (name: string) => `n${number}/${name}`;
    const spots = new Map<string, Spot>();
    const spot = (at: Point): Spot => {
      const key = keyOf(at);
      let found = spots.get(key);
      if (!found) spots.set(key, (found = { at, elements: [], pieces: [], entry: false }));
      return found;
    };
    const pointsOf = (node: SExpr[]) => all(one(node, 'pts') ?? [], 'xy').map((p) => pointOf(p, 'A wire point'));
    const segments = (tag: string) => nodes.filter((n) => tagOf(n) === tag).flatMap((n) => { const p = pointsOf(n); return p.slice(1).flatMap((b, i) => (keyOf(b) === keyOf(p[i]!) ? [] : [{ a: p[i]!, b }])); });
    const [wires, busLines] = [segments('wire'), segments('bus')];
    const junctions = nodes.filter((n) => tagOf(n) === 'junction').map((n) => pointOf(one(n, 'at'), 'A junction'));
    const sheet: SchematicSheet = { id: use.id, name: use.name, symbols: [], wires: [], labels: [], junctions: [], powers: [], noConnects: [], buses: [] };
    if (use.parent) {
      sheet.parentId = use.parent.id;
      const size = one(use.block!, 'size');
      sheet.block = { position: pointOf(one(use.block!, 'at'), 'A sheet position'), width: Math.max(1, lengthOf(size?.[1], 'A sheet size')), height: Math.max(1, lengthOf(size?.[2], 'A sheet size')) };
    }

    /** A name on a sheet is one net there, whatever kind of label says it. */
    const claim = (key: string, text: string, rank: number) => {
      joined.join(key, nameKey(text));
      if (rank >= RANK.power) joined.join(nameKey(text), `g/${text}`);
      claims.push({ key, claim: { rank, name: rank >= RANK.power ? text : use.namePath + text } });
    };

    // ── Parts and power signs ──
    for (const placed of parts.placed.get(use) ?? []) {
      if (placed.kind === 'part') {
        sheet.symbols.push(placed.symbol);
        for (const pin of pinSpots(placed.symbol, placed.shape)) {
          const element: Element = { kind: 'pin', symbolId: placed.symbol.id, componentId: placed.symbol.componentId, pinId: pin.pinId };
          spot(pin.position).elements.push(element);
          const details = placed.definition.pins.find((p) => p.id === pin.pinId);
          // KiCad joins a hidden supply pin to the net of its name, everywhere, without drawing it.
          if (details?.type === 'power_in' && details.hidden && details.name) claim(spotKey(pin.position), details.name, RANK.power);
        }
      } else if (placed.kind === 'power') {
        const { at, name, local, upsideDown } = placed;
        const style = isGroundName(name) ? 'ground' : 'power';
        const power: PowerSymbol = { id: newId('pwr'), netId: '', position: at, rotation: upsideDown ? 180 : 0, style };
        sheet.powers!.push(power);
        itemsByKey.push({ item: power, key: spotKey(at) });
        spot(at).elements.push({ kind: 'power', power });
        claim(spotKey(at), plain(name), local ? RANK.localPower : RANK.power);
        kinds.push({ key: spotKey(at), kind: style });
      } else counts.flags++;
    }

    // ── Buses ──
    for (const { a, b } of busLines) {
      joined.join(busKey(a), busKey(b));
      sheet.buses!.push({ id: newId('bus'), points: [a, b] });
    }
    /** The key of the bus through a point, if there is one. A bus also takes labels and entries part-way along. */
    const busAt = (p: Point): string | null => {
      const line = busLines.find((l) => onSegment(l.a, l.b, p));
      return line ? busKey(line.a) : null;
    };
    for (const p of junctions) {
      const through = busLines.filter((l) => onSegment(l.a, l.b, p));
      for (const l of through) joined.join(busKey(through[0]!.a), busKey(l.a));
    }
    const entries = nodes.filter((n) => tagOf(n) === 'bus_entry').map((n) => {
      const a = pointOf(one(n, 'at'), 'A bus entry');
      const size = pointOf(one(n, 'size'), 'A bus entry');
      return { a, b: { x: a.x + size.x, y: a.y + size.y } };
    });
    for (const { a, b } of entries) {
      sheet.buses!.push({ id: newId('bus'), points: [a, b] });
      const [first, second] = [busAt(a), busAt(b)];
      if (first && second) joined.join(first, second);
      for (const [end, bus] of [[a, first], [b, second]] as const) if (!bus) spot(end).entry = true;
    }

    // ── Labels, and the connections of sheets inside this one ──
    /** What names each bus on this sheet, best name first. */
    const busNames = new Map<string, { rank: number; members: BusMember[]; keyFor: (m: BusMember) => string }[]>();
    const nameBus = (at: Point, rank: number, members: BusMember[], keyFor: (m: BusMember) => string) => {
      const bus = joined.find(busAt(at) ?? busKey(at));
      busNames.set(bus, [...(busNames.get(bus) ?? []), { rank, members, keyFor }]);
    };
    for (const { text, label, members } of labelsOf.get(use)!) {
      const rank = label.scope === 'global' ? RANK.global : label.scope === 'local' ? RANK.local : RANK.sheetLabel;
      if (members) {
        nameBus(label.position, rank, members, (m) => {
          if (rank === RANK.global) joined.join(nameKey(m.name), `g/${m.name}`);
          return nameKey(m.name);
        });
        for (const m of members) claims.push({ key: nameKey(m.name), claim: { rank, name: rank === RANK.global ? m.name : use.namePath + m.name } });
        continue;
      }
      sheet.labels.push(label);
      itemsByKey.push({ item: label, key: spotKey(label.position) });
      spot(label.position).elements.push({ kind: 'label', label });
      claim(spotKey(label.position), text, rank);
    }
    for (const child of uses.filter((u) => u.parent === use)) {
      const [corner, size] = [pointOf(one(child.block!, 'at'), 'A sheet position'), one(child.block!, 'size')];
      const [width, height] = [lengthOf(size?.[1], 'A sheet size'), lengthOf(size?.[2], 'A sheet size')];
      const childNumber = uses.indexOf(child);
      for (const node of all(child.block!, 'pin')) {
        const text = plain(textOf(node[1]) ?? '');
        const at = pointOf(one(node, 'at'), 'A sheet connection');
        const members = busMembers(text, options.busAliases);
        if (members) {
          nameBus(at, RANK.sheetPin, members, (m) => `n${childNumber}/${m.name}`);
          continue;
        }
        joined.join(spotKey(at), `n${childNumber}/${text}`);
        claims.push({ key: spotKey(at), claim: { rank: RANK.sheetPin, name: child.namePath + text } });
        const label = ports.get(child)!.get(text);
        if (!label) {
          counts.orphanPins.push(`${text} on ${child.name}`);
          spot(at);
          continue;
        }
        const near = [
          { side: 'left' as const, far: Math.abs(at.x - corner.x), offset: at.y - corner.y },
          { side: 'right' as const, far: Math.abs(at.x - corner.x - width), offset: at.y - corner.y },
          { side: 'top' as const, far: Math.abs(at.y - corner.y), offset: at.x - corner.x },
          { side: 'bottom' as const, far: Math.abs(at.y - corner.y - height), offset: at.x - corner.x },
        ].sort((a, b) => a.far - b.far)[0]!;
        label.port = { side: near.side, offset: near.offset };
        spot(at).elements.push({ kind: 'port', labelId: label.id });
      }
    }
    // Names of one bus stand for the same nets, paired by place in the row or by name.
    for (const names of busNames.values()) {
      const [best, ...others] = names.sort((a, b) => b.rank - a.rank);
      const byKey = new Map(best!.members.map((m) => [m.key, m]));
      for (const m of best!.members) {
        const key = best!.keyFor(m);
        // A bus with no label of its own goes by the name on the sheet it leads into.
        if (best!.rank === RANK.sheetPin && [...busNames.values()].filter((n) => n.every((x) => x.rank === RANK.sheetPin) && n.some((x) => x.members.some((y) => y.name === m.name))).length === 1) joined.join(key, nameKey(m.name));
      }
      for (const other of others) {
        for (const m of other.members) {
          const partner = byKey.get(m.key);
          if (partner) joined.join(best!.keyFor(partner), other.keyFor(m));
          else other.keyFor(m);
        }
      }
    }

    // ── Wires ──
    // A label or junction part-way along a wire joins it. A pin or another wire's end there does not.
    const cuts = [...junctions, ...labelsOf.get(use)!.filter((l) => !l.members).map((l) => l.label.position)];
    const pieces: { a: Point; b: Point }[] = [];
    const known = new Set<string>();
    for (const { a, b } of wires) {
      const along = cuts.filter((p) => keyOf(p) !== keyOf(a) && keyOf(p) !== keyOf(b) && onSegment(a, b, p));
      const far = (p: Point) => Math.hypot(p.x - a.x, p.y - a.y);
      const stops = [a, ...along.sort((p, q) => far(p) - far(q)), b];
      stops.slice(1).forEach((to, i) => {
        const from = stops[i]!;
        const id = [keyOf(from), keyOf(to)].sort().join('|');
        // The same piece drawn twice is one piece.
        if (keyOf(from) === keyOf(to) || known.has(id)) return;
        known.add(id);
        joined.join(spotKey(from), spotKey(to));
        spot(from).pieces.push(pieces.length);
        spot(to).pieces.push(pieces.length);
        pieces.push({ a: from, b: to });
      });
    }

    // ── Pins ──
    const crosses = new Set(nodes.filter((n) => tagOf(n) === 'no_connect').map((n) => keyOf(pointOf(one(n, 'at'), 'A no-connect mark'))));
    for (const [key, s] of spots) {
      const pins = s.elements.flatMap((e) => (e.kind === 'pin' ? [{ ...e, type: parts.definitionOf.get(e.componentId)!.pins.find((p) => p.id === e.pinId)?.type }] : []));
      // Spare pins of one part, drawn on top of each other and meant to stay open, are not a connection.
      const spare = pins.length === s.elements.length && !s.pieces.length && new Set(pins.map((p) => p.symbolId)).size === 1 && (crosses.has(key) || pins.every((p) => p.type === 'no_connect'));
      if (spare && pins.length > 1) s.spare = true;
      for (const { componentId, pinId } of pins) {
        const own = `p/${componentId}/${pinId}`;
        // A pin drawn on two sections is still one pad.
        if (!s.spare) joined.join(spotKey(s.at), own);
        pinKeys.push({ key: own, componentId, pinId });
      }
    }

    // ── Explicit wire ends ──
    const ends = new Map<string, WireEnd>();
    const endOf = (e: Element): WireEnd => (e.kind === 'pin' ? { kind: 'pin', id: e.symbolId, pinId: e.pinId } : e.kind === 'label' ? { kind: 'label', id: e.label.id } : e.kind === 'power' ? { kind: 'power', id: e.power.id } : { kind: 'port', id: e.labelId });
    const addWire = (from: WireEnd, to: WireEnd, points: Point[], key: string) => {
      const wire: Wire = { id: newId('wir'), netId: '', points, from, to };
      sheet.wires.push(wire);
      wiresByKey.push({ wire, key });
    };
    const addJunction = (at: Point, open: boolean): WireEnd => {
      const junction: Junction = { id: newId('jct'), netId: '', position: at, ...(open && { open }) };
      sheet.junctions!.push(junction);
      itemsByKey.push({ item: junction, key: spotKey(at) });
      return { kind: 'junction', id: junction.id };
    };
    for (const [key, s] of spots) {
      if (s.elements.length) {
        const [hub, ...rest] = s.elements.map(endOf);
        ends.set(key, hub!);
        // Things drawn on the same spot are joined in KiCad. Here a wire of no length says so.
        if (!s.spare) for (const other of rest) addWire(hub!, other, [s.at, s.at], spotKey(s.at));
      } else if (s.pieces.length && (s.pieces.length !== 2 || s.entry)) ends.set(key, addJunction(s.at, s.pieces.length === 1));
    }
    const used = new Set<number>();
    const follow = (startKey: string, first: number) => {
      const points = [spots.get(startKey)!.at];
      let [at, piece] = [startKey, first];
      for (;;) {
        used.add(piece);
        const { a, b } = pieces[piece]!;
        const next = keyOf(a) === at ? b : a;
        points.push(next);
        at = keyOf(next);
        if (ends.has(at)) break;
        piece = spots.get(at)!.pieces.find((p) => p !== piece)!;
      }
      const [from, to] = [ends.get(startKey)!, ends.get(at)!];
      if (at !== startKey) addWire(from, to, points, spotKey(points[0]!));
    };
    for (const key of [...ends.keys()]) for (const piece of spots.get(key)!.pieces) if (!used.has(piece)) follow(key, piece);
    // What is left are closed rings with nothing on them.
    pieces.forEach((piece, i) => {
      if (used.has(i)) return;
      ends.set(keyOf(piece.a), addJunction(piece.a, false));
      ends.set(keyOf(piece.b), addJunction(piece.b, false));
      for (const key of [keyOf(piece.a), keyOf(piece.b)]) for (const p of spots.get(key)!.pieces) if (!used.has(p)) follow(key, p);
    });

    // ── Everything else ──
    const marks = nodes.filter((n) => tagOf(n) === 'no_connect').flatMap((n) => {
      const s = spots.get(keyOf(pointOf(one(n, 'at'), 'A no-connect mark')));
      return (s?.elements ?? []).flatMap((e) => {
        if (e.kind !== 'pin') return [];
        const pin = parts.definitionOf.get(e.componentId)!.pins.find((p) => p.id === e.pinId)!;
        return [{ symbolId: e.symbolId, pin, componentId: e.componentId }];
      });
    });
    const count = (...tags: string[]) => nodes.filter((n) => tags.includes(tagOf(n) ?? '')).length;
    counts.texts += count('text', 'text_box', 'polyline', 'rectangle', 'circle', 'arc', 'bezier', 'table');
    counts.images += count('image');
    counts.classes += count('netclass_flag', 'directive_label');
    counts.areas += count('rule_area');
    sheets.push(sheet);
    later.push({ sheet, marks });
  }

  // ── Nets ──
  const pinsOfNet = new Map<string, Map<string, { componentId: string; pinId: string }>>();
  const drawn = new Set([...wiresByKey, ...itemsByKey].map((i) => joined.find(i.key)));
  const claimed = Map.groupBy(claims, (c) => joined.find(c.key));
  for (const { key, componentId, pinId } of pinKeys) {
    const net = joined.find(key);
    pinsOfNet.set(net, (pinsOfNet.get(net) ?? new Map()).set(`${componentId}/${pinId}`, { componentId, pinId }));
  }
  const kindOf = new Map<string, 'power' | 'ground'>();
  for (const { key, kind } of kinds) {
    const net = joined.find(key);
    // Two supply names on one net happens on purpose. Ground wins, so that no check is fooled.
    if (kindOf.get(net) !== 'ground') kindOf.set(net, kind);
  }
  const nets: Net[] = [];
  const netByName = new Map<string, string>();
  const idOf = new Map<string, string>();
  const referenceOf = new Map(parts.components.map((c) => [c.id, c.reference]));
  const best = (list: readonly NameClaim[]) => [...list].sort((a, b) => b.rank - a.rank || a.name.split('/').length - b.name.split('/').length || (a.name < b.name ? -1 : 1))[0];
  const wanted = [...new Set([...pinsOfNet.keys(), ...drawn])].flatMap((key) => {
    const pins = [...(pinsOfNet.get(key)?.values() ?? [])];
    const name = best((claimed.get(key) ?? []).map((c) => c.claim))?.name;
    // One pin with nothing drawn to it and no name is simply not connected.
    return pins.length > 1 || drawn.has(key) || name !== undefined ? [{ key, pins, name }] : [];
  });
  // The short name where it is the only one, and KiCad's long one where it is not.
  const shortNames = Map.groupBy(wanted.filter((w) => w.name !== undefined), (w) => readable(w.name!).split('/').at(-1)!);
  const taken = new Set<string>();
  for (const { key, pins, name } of wanted) {
    const id = newId('net');
    let shown: string;
    if (name !== undefined) {
      const whole = readable(name);
      const short = name.includes('/') ? whole.split('/').at(-1)! : whole;
      shown = name.startsWith('/') && short && shortNames.get(short)?.length === 1 ? short : whole;
    } else {
      const first = pins.map((p) => `${referenceOf.get(p.componentId)}-Pad${p.pinId.replace(/^p/, '')}`).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))[0];
      shown = first ? `Net-(${first})` : 'Unconnected wire';
    }
    for (let i = 2, base = shown; taken.has(shown); i++) shown = `${base} (${i})`;
    taken.add(shown);
    nets.push({ id, name: shown, netClassId: options.netClassId, pins, kind: kindOf.get(key) ?? 'unspecified', ...(name === undefined && { autoNamed: true }) });
    idOf.set(key, id);
    if (name !== undefined) netByName.set(name, id);
  }
  for (const { wire, key } of wiresByKey) wire.netId = idOf.get(joined.find(key))!;
  for (const { item, key } of itemsByKey) item.netId = idOf.get(joined.find(key))!;

  const connected = new Set(nets.flatMap((n) => n.pins.map((p) => `${p.componentId}/${p.pinId}`)));
  for (const { sheet, marks } of later) {
    const done = new Set<string>();
    for (const { symbolId, pin, componentId } of marks) {
      if (done.has(symbolId + pin.id) || pin.type === 'no_connect' || connected.has(`${componentId}/${pin.id}`)) continue;
      done.add(symbolId + pin.id);
      sheet.noConnects!.push({ id: newId('ncx'), symbolId, pinId: pin.id });
    }
    for (const key of ['junctions', 'powers', 'noConnects', 'buses'] as const) if (!sheet[key]!.length) delete sheet[key];
  }

  if (counts.orphanPins.length) say('changed', 'Sheets', `${plural(counts.orphanPins.length, 'sheet connection')} had no label inside the sheet, so ${counts.orphanPins.length === 1 ? 'it leads' : 'they lead'} nowhere: ${counts.orphanPins.slice(0, 5).join(', ')}.`);
  if (counts.texts) say('left_out', 'Drawing', `${counts.texts === 1 ? 'A note or drawn shape on the sheets was' : `${counts.texts} notes and drawn shapes on the sheets were`} not imported.`);
  if (counts.images) say('left_out', 'Drawing', `${plural(counts.images, 'picture')} on the sheets ${counts.images === 1 ? 'was' : 'were'} not imported.`);
  if (counts.flags) say('left_out', 'Power flags', `${plural(counts.flags, 'power flag')} ${counts.flags === 1 ? 'was' : 'were'} not imported. Checks may ask what drives those nets.`);
  if (counts.classes) say('left_out', 'Net class markers', `${plural(counts.classes, 'net class marker')} on wires ${counts.classes === 1 ? 'was' : 'were'} not imported. Set those nets’ classes yourself.`);
  if (counts.areas) say('left_out', 'Rule areas', `${plural(counts.areas, 'rule area')} ${counts.areas === 1 ? 'was' : 'were'} not imported.`);
  if (sheets.some((s) => s.buses?.length)) say('changed', 'Buses', 'Bus lines are shown but cannot be edited. Every net in them was worked out and is a net of its own.');
  if (kinds.length) say('changed', 'Power signs', 'KiCad does not say which supplies are ground. Names such as GND and VSS were taken as ground, and all others as power.');
  return { definitions: parts.definitions, symbols: parts.symbols, components: parts.components, nets, sheets, partByPath: parts.byPath, footprintOf: parts.footprintOf, offBoard: parts.offBoard, netByName };
}

const ESCAPED: Record<string, string> = { slash: '/', backslash: '\\', lt: '<', gt: '>', colon: ':', dblquote: '"', space: ' ', bar: '|', return: ' ', tab: ' ', brace: '{' };
/** KiCad writes some characters in names as words, and an overbar as ~{…}. */
export const readable = (name: string): string => name.replace(/\{(slash|backslash|lt|gt|colon|dblquote|space|bar|return|tab|brace)\}/g, (_, word: string) => ESCAPED[word]!).replace(/~\{([^{}]*)\}/g, '~$1');

// ── Parts ─────────────────────────────────────────────────────────────────

type Placed =
  | { kind: 'part'; symbol: SchematicSheet['symbols'][number]; shape: SymbolShape; definition: ComponentDefinition }
  | { kind: 'power'; at: Point; name: string; local: boolean; upsideDown: boolean }
  | { kind: 'flag' };

interface Parts {
  definitions: ComponentDefinition[];
  symbols: SymbolShape[];
  components: ComponentInstance[];
  placed: Map<SheetUse, Placed[]>;
  definitionOf: Map<string, ComponentDefinition>;
  byPath: Map<string, string>;
  footprintOf: Map<string, string>;
  offBoard: Set<string>;
}

const STANDARD = new Set(['Reference', 'Value', 'Footprint', 'Datasheet', 'Description', 'Intersheetrefs', 'ki_keywords', 'ki_description', 'ki_fp_filters', 'ki_locked', '__proto__']);

function readParts(uses: readonly SheetUse[], { newId, now, say, variables }: SchematicOptions): Parts {
  const parts: Parts = { definitions: [], symbols: [], components: [], placed: new Map(), definitionOf: new Map(), byPath: new Map(), footprintOf: new Map(), offBoard: new Set() };
  /** One definition for each drawing used, however many files repeat it. */
  const converted = new Map<string, { definition: ComponentDefinition; shape: SymbolShape }>();
  const libraries = new Map<SheetFile, Map<string, SExpr[]>>();
  const oldInstances = new Map<string, { reference?: string; unit?: string; value?: string; footprint?: string }>();
  for (const node of all(one(uses[0]!.file.root, 'symbol_instances') ?? [], 'path')) {
    oldInstances.set(textOf(node[1]) ?? '', { reference: value(node, 'reference'), unit: value(node, 'unit'), value: value(node, 'value'), footprint: value(node, 'footprint') });
  }
  const known = new Map<string, { component: ComponentInstance; units: Map<number, Extract<Placed, { kind: 'part' }>> }>();
  const waiting: { component: ComponentInstance; prefix: string }[] = [];
  const doubled: string[] = [];
  const alternates: string[] = [];
  const unlisted: string[] = [];

  for (const use of uses) {
    const placed: Placed[] = [];
    parts.placed.set(use, placed);
    let library = libraries.get(use.file);
    if (!library) libraries.set(use.file, (library = new Map(all(one(use.file.root, 'lib_symbols') ?? [], 'symbol').map((s) => [textOf(s[1]) ?? '', s]))));
    for (const node of all(use.file.root, 'symbol')) {
      const libraryId = value(node, 'lib_id') ?? '';
      const drawing = library.get(value(node, 'lib_name') ?? libraryId) ?? library.get(libraryId);
      // Boards leave the root sheet out of a path. KiCad 6 did too, and kept every reference in the root file.
      const idPath = `/${[...use.idPath.split('/').slice(2), uuidOf(node)].join('/')}`;
      const old = oldInstances.get(idPath);
      const mine = all(one(node, 'instances') ?? [], 'project').flatMap((p) => all(p, 'path')).find((p) => textOf(p[1]) === use.idPath);
      const reference = (value(mine ?? [], 'reference') ?? old?.reference ?? property(node, 'Reference') ?? '').trim();
      if (!drawing) throw new ImportStop(`${reference || 'A part'} on sheet ${use.name} has no symbol in the file, so its pins are not known. Open the schematic in KiCad, save it, and try again.`);
      const at = one(node, 'at');
      const position = pointOf(at, `The position of ${reference}`);
      const angle = at?.[3] === undefined ? 0 : numberOf(at[3], `The angle of ${reference}`);
      const mirror = value(node, 'mirror');
      // KiCad turns first and mirrors after. Here it is the other way round, so the turn is reversed.
      const rotation = (((mirror === 'x' ? 180 - angle : mirror === 'y' ? -angle : angle) % 360) + 360) % 360;
      const textValue = (value(mine ?? [], 'value') ?? old?.value ?? property(node, 'Value') ?? '').replace(/\$\{([^{}]+)\}/g, (whole, name: string) => variables.get(name) ?? whole);
      const power = one(drawing, 'power');
      if (power) {
        const pins = childrenOf(drawing).filter((s) => tagOf(s) === 'symbol').flatMap((s) => all(s, 'pin'));
        if (!pins.some((p) => textOf(p[1]) === 'power_in')) {
          placed.push({ kind: 'flag' });
          continue;
        }
        const { shape, definition } = convertOnce(drawing, 1, reference);
        // Before KiCad 8 the name of the pin decided the net, whatever the text beside the sign said.
        const old = Number(value(use.file.root, 'version')) < 20231120;
        for (const pin of pinSpots({ id: '', componentId: '', unit: 1, position, rotation, mirrored: mirror !== undefined }, shape)) {
          placed.push({ kind: 'power', at: pin.position, name: (old && definition.pins.find((p) => p.id === pin.pinId)?.name) || textValue.trim(), local: textOf(power[1]) === 'local', upsideDown: rotation === 180 });
        }
        if (!textValue.trim()) throw new ImportStop(`A power sign on sheet ${use.name} has no name.`);
        continue;
      }
      if (reference.startsWith('#')) {
        // Libraries from before power symbols were marked as such: a hidden supply pin, named after its net.
        const { definition, shape } = convertOnce(drawing, 1, reference);
        const supplies = definition.pins.filter((p) => p.type === 'power_in' && p.hidden && p.name);
        if (supplies.length) {
          for (const pin of pinSpots({ id: '', componentId: '', unit: 1, position, rotation, mirrored: mirror !== undefined }, shape)) {
            const supply = supplies.find((p) => p.id === pin.pinId);
            if (supply) placed.push({ kind: 'power', at: pin.position, name: supply.name, local: false, upsideDown: rotation === 180 });
          }
          continue;
        }
        say('left_out', reference, 'Left out: KiCad treats it as a note, not as a part.');
        continue;
      }
      const style = Number(value(node, 'body_style') ?? value(node, 'convert') ?? '1') || 1;
      const { definition, shape } = convertOnce(drawing, style, reference);
      const unit = Number(value(mine ?? [], 'unit') ?? old?.unit ?? value(node, 'unit') ?? '1') || 1;
      if (childrenOf(node).some((c) => tagOf(c) === 'pin' && one(c, 'alternate'))) alternates.push(reference);
      const numbered = /\d$/.test(reference);
      let part = numbered ? known.get(reference) : undefined;
      // One reference is one part, unless the same section of it is there twice.
      if (part?.units.has(unit)) {
        doubled.push(reference);
        part = undefined;
      }
      if (!part) {
        const footprint = (value(mine ?? [], 'footprint') ?? old?.footprint ?? property(node, 'Footprint') ?? '').trim();
        const parameters: Record<string, string> = {};
        for (const p of all(node, 'property')) {
          const [name, text] = [textOf(p[1]) ?? '', textOf(p[2]) ?? ''];
          if (name && text.trim() && text !== '~' && !STANDARD.has(name) && Object.keys(parameters).length < 50) parameters[name] = text;
        }
        const component: ComponentInstance = { id: newId('cmp'), definitionId: definition.id, reference, value: textValue === '~' ? '' : textValue, parameters, doNotPopulate: value(node, 'dnp') === 'yes' };
        part = { component, units: new Map() };
        parts.components.push(component);
        parts.definitionOf.set(component.id, definition);
        if (footprint && footprint !== '~') parts.footprintOf.set(component.id, footprint);
        if (value(node, 'on_board') === 'no') parts.offBoard.add(component.id);
        if (value(node, 'in_bom') === 'no') unlisted.push(reference);
        if (numbered && !known.has(reference)) known.set(reference, part);
        else waiting.push({ component, prefix: reference.replace(/[^A-Za-z]+$/, '') || definition.referencePrefix });
      }
      const symbol: Placed = { kind: 'part', symbol: { id: newId('sym'), componentId: part.component.id, unit, position, rotation, mirrored: mirror !== undefined }, shape, definition };
      part.units.set(unit, symbol);
      parts.byPath.set(idPath, part.component.id);
      placed.push(symbol);
    }
  }

  // Projects brought up from old KiCad versions can draw each section of a part from its own copy of the symbol.
  for (const { component, units } of known.values()) {
    const drawings = [...units.values()];
    if (new Set(drawings.map((d) => d.definition.id)).size < 2) continue;
    const whole = mergeSections(units);
    for (const d of drawings) Object.assign(d, whole);
    component.definitionId = whole.definition.id;
    parts.definitionOf.set(component.id, whole.definition);
  }

  // Every part needs a name of its own here.
  const taken = new Set(known.keys());
  for (const { component, prefix } of waiting) {
    let number = 1;
    while (taken.has(`${prefix}${number}`)) number++;
    component.reference = `${prefix}${number}`;
    taken.add(component.reference);
  }
  const unnumbered = waiting.length - doubled.length;
  if (unnumbered > 0) say('changed', 'References', `${plural(unnumbered, 'part')} had no number yet and ${unnumbered === 1 ? 'was' : 'were'} given one.`);
  if (doubled.length) say('changed', 'References', `These references were used by more than one part, so the later ones were given new numbers: ${[...new Set(doubled)].slice(0, 10).join(', ')}.`);
  if (unlisted.length) say('left_out', 'Parts list', `KiCad leaves ${plural(unlisted.length, 'part')} out of its parts list, such as ${unlisted.slice(0, 5).join(', ')}. This app does not keep that mark.`);
  if (alternates.length) say('left_out', 'Pins', `Alternate pin functions chosen on ${[...new Set(alternates)].slice(0, 10).join(', ')} were not kept. The pins have their usual names.`);
  parts.definitions = [...new Set(parts.components.map((c) => parts.definitionOf.get(c.id)!))];
  const refs = new Set(parts.definitions.map((d) => d.symbolRef));
  parts.symbols = [...converted.values()].map((c) => c.shape).filter((s) => refs.has(s.id));
  return parts;

  /** One symbol whose every section looks the way that section was drawn. */
  function mergeSections(units: ReadonlyMap<number, Extract<Placed, { kind: 'part' }>>): { definition: ComponentDefinition; shape: SymbolShape } {
    const order = [...units].sort(([a], [b]) => a - b);
    const key = order.map(([unit, d]) => `${unit} ${d.definition.id}`).join(' ');
    const before = converted.get(key);
    if (before) return before;
    const first = order[0]![1];
    const pins = new Map(first.definition.pins.map((p) => [p.id, p]));
    for (const [unit, { definition, shape }] of order) {
      const drawnHere = new Set(shape.pins.filter((p) => p.unit === unit).map((p) => p.pinId));
      for (const p of definition.pins) if (!pins.has(p.id) || drawnHere.has(p.id)) pins.set(p.id, p);
    }
    const drawn = new Set(units.keys());
    const graphics = order.flatMap(([unit, { shape }]) => (shape.graphics ?? []).filter((g) => g.unit === undefined || g.unit === unit).map((g) => ({ ...g, unit })));
    const rest = (first.shape.graphics ?? []).filter((g) => g.unit !== undefined && !drawn.has(g.unit));
    const id = shapeRef(newId('sym'), 1);
    const shape: SymbolShape = {
      ...first.shape,
      id,
      pins: [...order.flatMap(([unit, d]) => d.shape.pins.filter((p) => p.unit === unit)), ...first.shape.pins.filter((p) => !drawn.has(p.unit))],
      graphics: [...graphics, ...rest],
    };
    const result = { shape, definition: { ...first.definition, id: newId('lib'), pins: [...pins.values()], symbolRef: id, symbols: [{ ref: id, name: 'KiCad symbol' }] } };
    converted.set(key, result);
    return result;
  }

  function convertOnce(drawing: SExpr[], style: number, reference: string): { definition: ComponentDefinition; shape: SymbolShape } {
    const key = `${style} ${writeSExpr(drawing)}`;
    const before = converted.get(key);
    if (before) return before;
    const whole = textOf(drawing[1]) ?? '';
    const name = whole.split(':').at(-1) || 'Part';
    try {
      const seen = new Set<string>();
      const entry = [drawing[0]!, name, ...drawing.slice(2)];
      const { definition, symbols } = convertSymbol(entry, new Map(), whole, now, (level: ConversionNote['level'], message: string) => {
        if (!seen.has(message)) say(level, name, message);
        seen.add(message);
      }, { style, inProject: true });
      // The library's own idea of a footprint. Each placed part says which one it really uses.
      const { footprintRef: _unused, packages: _also, ...plainDefinition } = definition;
      const pads = definition.packages?.[0]?.pads;
      const result = { definition: { ...plainDefinition, ...(pads && { packages: [{ id: 'pkg1', name: 'Default', pads }] }) }, shape: symbols[0]! };
      converted.set(key, result);
      return result;
    } catch (error) {
      if (error instanceof ConversionError) throw new ImportStop(`The symbol ${name}, used by ${reference || 'a part'}, cannot be read: ${error.message}. Without its pins the connections are not known.`);
      throw error;
    }
  }
}
