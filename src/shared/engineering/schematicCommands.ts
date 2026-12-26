import { assessConnection, type ConnectionDecision, findPin } from '../connectivity/connection';
import type { Net, NetKind, PinRef } from '../connectivity/model';
import type { MergeResolution } from '../connectivity/netMerge';
import { connectPin, disconnectPin, findNetOfPin } from '../connectivity/operations';
import type { Point } from '../core/geometry';
import { mm } from '../core/units';
import { mergeProjectNets } from '../project/commands';
import type { DesignSlice } from '../project/model';
import type { Transaction } from '../project/transaction';
import { endSpot, nearestOnWire, refit, route, sheetIndex, snap, tidy, unitCount } from '../schematic/geometry';
import { endsOf, itemKey, nodeOf, pinKey, wireIslands } from '../schematic/graph';
import type { Junction, NetLabel, PowerSymbol, SchematicSheet, Wire, WireEnd } from '../schematic/model';
import type { CommandContext, CommandReport } from './commands';

/** Something a wire may be joined to. `wire` joins part-way along another wire, with a dot there. */
export type WireTarget = WireEnd | { kind: 'wire'; id: string; at: Point };
/** Where a part's symbol goes on a sheet. Without a unit: the first one not drawn yet. */
export interface SymbolSpot {
  sheetId: string;
  position: Point;
  unit?: number;
  rotation?: number;
  mirrored?: boolean;
}
/** Answers to the questions a join can raise. `keep` names the net whose name survives when two named nets meet. */
export interface JoinAnswers {
  approve?: ConnectionDecision[];
  resolution?: MergeResolution;
  keep?: string;
}

export interface SchematicPayloads {
  'symbol.place': { componentId: string } & SymbolSpot;
  /** Takes the drawing of a part away. The part and its connections stay. */
  'symbol.remove': { sheetId: string; symbolId: string };
  /** Turns or mirrors a symbol, power sign or label. */
  'symbol.turn': { sheetId: string; id: string; rotation?: number; mirrored?: boolean };
  /** Moves symbols, labels, power signs, junctions and sheet blocks. Their wires follow. */
  'drawing.move': { sheetId: string; ids: string[]; by: Point };
  /** Joins two things. Connects pins, makes or merges nets as needed, and asks before anything doubtful. */
  'wire.add': { sheetId: string; from: WireTarget; to: WireTarget; via?: Point[] } & JoinAnswers;
  /** Takes away wires, labels, power signs, junctions, no-connect marks or bus lines, and parts the nets they held together. */
  'drawing.remove': { sheetId: string; ids: string[] };
  /** Names a net. `on` joins the label to a pin or a wire. */
  'label.add': { sheetId: string; name: string; position: Point; scope?: NetLabel['scope']; rotation?: number; on?: WireTarget } & JoinAnswers;
  'power.add': { sheetId: string; name: string; style: PowerSymbol['style']; position: Point; rotation?: number; on?: WireTarget } & JoinAnswers;
  'no_connect.add': { sheetId: string; symbolId: string; pinId: string };
  /** With `parentId`, the new sheet also gets a block on that sheet. */
  'sheet.add': { name: string; parentId?: string; position?: Point };
  'sheet.update': { sheetId: string; name: string };
  /** Parts drawn on it stay in the project, connected as they were, and are listed as not drawn. */
  'sheet.remove': { sheetId: string };
}

interface Handler<P> {
  label: string;
  authority: DesignSlice;
  run(tx: Transaction, payload: P, report: CommandReport, context: CommandContext): void;
}

const sheetOf = (tx: Transaction, id: string): SchematicSheet => tx.project.schematic.sheets.find((s) => s.id === id) ?? tx.abort('That sheet does not exist.');
const editSheet = (tx: Transaction, id: string, change: (sheet: SchematicSheet) => SchematicSheet): void =>
  tx.update('schematic', (s) => ({ ...s, sheets: s.sheets.map((sheet) => (sheet.id === id ? change(sheet) : sheet)) }));
const wholeTurn = (degrees: number) => ((degrees % 360) + 360) % 360;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const netNamed = (tx: Transaction, id: string) => tx.project.connectivity.nets.find((n) => n.id === id);
const without = <T extends { id: string }>(items: T[] | undefined, ids: ReadonlySet<string>): T[] => (items ?? []).filter((i) => !ids.has(i.id));
/** An optional list is only written once there is something in it. */
const listed = <K extends 'junctions' | 'powers' | 'noConnects' | 'buses'>(sheet: SchematicSheet, key: K, items: NonNullable<SchematicSheet[K]>): SchematicSheet => {
  if (sheet[key] === undefined && items.length === 0) return sheet;
  return { ...sheet, [key]: items };
};

/** A turn a person could draw by hand. Anything else would put pins off the grid. */
function quarter(tx: Transaction, rotation: number): number {
  const turn = wholeTurn(rotation);
  return turn % 90 === 0 ? turn : tx.abort('Symbols turn in steps of 90°.');
}

export function drawSymbol(tx: Transaction, componentId: string, spot: SymbolSpot, newId: CommandContext['newId']): string {
  const component = tx.project.components.find((c) => c.id === componentId) ?? tx.abort('That part does not exist.');
  sheetOf(tx, spot.sheetId);
  const shape = sheetIndex(tx.project).shape(componentId) ?? tx.abort(`${component.reference} has no definition to draw.`);
  const units = unitCount(shape);
  const drawn = new Set(tx.project.schematic.sheets.flatMap((s) => s.symbols.filter((x) => x.componentId === componentId).map((x) => x.unit)));
  const unit = spot.unit ?? Array.from({ length: units }, (_, i) => i + 1).find((u) => !drawn.has(u)) ?? tx.abort(`${component.reference} is already drawn.`);
  if (unit > units) return tx.abort(`${component.reference} has only ${plural(units, 'section')}.`);
  if (drawn.has(unit)) return tx.abort(units > 1 ? `Section ${unit} of ${component.reference} is already drawn.` : `${component.reference} is already drawn.`);
  const id = newId('sym');
  editSheet(tx, spot.sheetId, (s) => ({ ...s, symbols: [...s.symbols, { id, componentId, unit, position: snap(spot.position), rotation: quarter(tx, spot.rotation ?? 0), mirrored: spot.mirrored ?? false }] }));
  return id;
}

/** Redraws wires whose ends may have moved. A wire whose end can no longer be found on the drawing is dropped; its net is not touched. */
export function refitWires(tx: Transaction, only?: ReadonlySet<string>): void {
  const doc = tx.project;
  const sheets = doc.schematic.sheets.map((sheet) => {
    let changed = false;
    const wires = sheet.wires.flatMap((wire): Wire[] => {
      if (!wire.from || !wire.to || (only && !only.has(wire.from.id) && !only.has(wire.to.id))) return [wire];
      const [from, to] = [endSpot(doc, sheet, wire.from), endSpot(doc, sheet, wire.to)];
      if (!from || !to) {
        changed = true;
        return [];
      }
      const points = refit(wire, from, to);
      if (points === wire.points) return [wire];
      changed = true;
      return [{ ...wire, points }];
    });
    return changed ? { ...sheet, wires } : sheet;
  });
  if (sheets.some((s, i) => s !== doc.schematic.sheets[i])) tx.update('schematic', (s) => ({ ...s, sheets }));
}

// ── Nets ──────────────────────────────────────────────────────────────────

function freshNetName(nets: readonly Net[]): string {
  const taken = new Set(nets.map((n) => n.name));
  let number = 1;
  while (taken.has(`N${number}`)) number++;
  return `N${number}`;
}
function makeNet(tx: Transaction, newId: CommandContext['newId'], like?: Net, name?: string, kind: NetKind = 'unspecified'): string {
  const { nets, netClasses } = tx.project.connectivity;
  const id = newId('net');
  const net: Net = { id, name: name ?? freshNetName(nets), netClassId: like?.netClassId ?? netClasses[0]?.id ?? tx.abort('This project has no net class.'), kind, pins: [], ...(name === undefined && { autoNamed: true }) };
  tx.update('connectivity', (c) => ({ ...c, nets: [...c.nets, net] }));
  return id;
}

/** A net by name, made if there is none. A supply sign also says what the net is for. */
function netByName(tx: Transaction, name: string, newId: CommandContext['newId'], kind?: 'power' | 'ground'): string {
  const clean = name.trim() || tx.abort('A net needs a name.');
  const found = tx.project.connectivity.nets.find((n) => n.name === clean);
  if (!found) return makeNet(tx, newId, undefined, clean, kind);
  if (kind && found.kind !== kind) {
    if (found.kind === 'power' || found.kind === 'ground') return tx.abort(`${clean} is a ${found.kind} net, so it cannot take a ${kind} sign.`);
    tx.update('connectivity', (c) => ({ ...c, nets: c.nets.map((n) => (n.id === found.id ? { ...n, kind } : n)) }));
  }
  // Someone has now chosen this name.
  if (found.autoNamed) tx.update('connectivity', (c) => ({ ...c, nets: c.nets.map((n) => (n.id === found.id ? named(n) : n)) }));
  return found.id;
}
const named = ({ autoNamed: _made, ...net }: Net): Net => net;

function connectChecked(tx: Transaction, netId: string, pin: PinRef, approve: readonly ConnectionDecision[], report: CommandReport): void {
  const problems = assessConnection(tx.project, netId, pin, approve);
  report.diagnostics.push(...problems);
  if (problems.length) return tx.abort(problems.map((p) => p.message).join(' '));
  if (isMarkedOpen(tx, pin)) return tx.abort(`${findPin(tx.project, pin)?.label} is marked no-connect. Take the mark off first.`);
  if (findNetOfPin(tx.project.connectivity, pin)?.id === netId) return;
  tx.update('connectivity', (c) => {
    const next = connectPin(c, netId, pin);
    return next.ok ? next.value : tx.abort(next.error);
  });
}
const isMarkedOpen = (tx: Transaction, pin: PinRef): boolean =>
  tx.project.schematic.sheets.some((s) => (s.noConnects ?? []).some((m) => m.pinId === pin.pinId && s.symbols.some((x) => x.id === m.symbolId && x.componentId === pin.componentId)));

/** Makes two points one net, and returns it. */
function join(tx: Transaction, a: Node, b: Node, answers: JoinAnswers, report: CommandReport, newId: CommandContext['newId']): string {
  const { approve = [], resolution, keep } = answers;
  const [netA, netB] = [a, b].map((n) => (n.pin ? findNetOfPin(tx.project.connectivity, n.pin)?.id : n.netId));
  let netId: string;
  if (netA && netB && netA !== netB) {
    const [first, second] = [netNamed(tx, netA)!, netNamed(tx, netB)!];
    let [into, from] = [first, second];
    if (first.autoNamed && !second.autoNamed) [into, from] = [second, first];
    else if (!first.autoNamed && !second.autoNamed) {
      if (keep === second.id) [into, from] = [second, first];
      if (!approve.includes('merge')) {
        const message = `${first.name} and ${second.name} are two different nets. This joins them into one, everywhere.`;
        report.diagnostics.push({ code: 'joins-two-nets', level: 'needs_decision', message, decision: 'merge', netIds: [first.id, second.id] });
        return tx.abort(message);
      }
    }
    // The pins must suit each other too, not only the nets.
    const problems = from.pins.flatMap((pin) => assessConnection(tx.project, into.id, pin, ['move', ...approve]));
    report.diagnostics.push(...problems);
    if (problems.length) return tx.abort([...new Set(problems.map((p) => p.message))].join(' '));
    mergeProjectNets(into.id, from.id, resolution, (found) => {
      report.diagnostics.push(...found);
      report.notices.push(...found.filter((d) => d.level === 'notice' && d.code !== 'name-retired').map((d) => d.message));
    }).run(tx);
    netId = into.id;
  } else netId = netA ?? netB ?? makeNet(tx, newId);
  for (const node of [a, b]) if (node.pin) connectChecked(tx, netId, node.pin, approve, report);
  return netId;
}

interface Node {
  end: WireEnd;
  pin?: PinRef;
  netId?: string;
  label: string;
}
/** Finds what a wire is to be joined to, putting a junction on a wire that is joined part-way. */
function resolveTarget(tx: Transaction, sheetId: string, target: WireTarget, newId: CommandContext['newId']): Node {
  const sheet = sheetOf(tx, sheetId);
  if (target.kind === 'pin') {
    const placed = sheet.symbols.find((s) => s.id === target.id);
    const pin = placed && target.pinId !== undefined ? { componentId: placed.componentId, pinId: target.pinId } : tx.abort('That pin is not on this sheet.');
    const found = findPin(tx.project, pin);
    if (!found || !endSpot(tx.project, sheet, { kind: 'pin', id: target.id, pinId: target.pinId })) return tx.abort('That pin is not on this sheet.');
    return { end: { kind: 'pin', id: target.id, pinId: pin.pinId }, pin, label: found.label };
  }
  if (target.kind === 'wire') {
    const wire = sheet.wires.find((w) => w.id === target.id && w.from && w.to) ?? tx.abort('That wire does not exist.');
    const { at } = nearestOnWire(wire.points, target.at);
    const id = newId('jct');
    splitWire(tx, sheetId, wire, at, { kind: 'junction', id }, newId);
    editSheet(tx, sheetId, (s) => listed(s, 'junctions', [...(s.junctions ?? []), { id, netId: wire.netId, position: at }]));
    return { end: { kind: 'junction', id }, netId: wire.netId, label: netNamed(tx, wire.netId)?.name ?? 'wire' };
  }
  const list: { id: string; netId: string }[] = target.kind === 'junction' ? (sheet.junctions ?? []) : target.kind === 'power' ? (sheet.powers ?? []) : target.kind === 'label' ? sheet.labels : tx.project.schematic.sheets.filter((s) => s.parentId === sheetId).flatMap((s) => s.labels.filter((l) => l.scope === 'sheet'));
  const item = list.find((i) => i.id === target.id) ?? tx.abort(`That ${target.kind} is not on this sheet.`);
  return { end: { kind: target.kind, id: item.id }, netId: item.netId, label: netNamed(tx, item.netId)?.name ?? target.kind };
}

/** Cuts a wire in two at a point, with both halves joined to `middle`. */
function splitWire(tx: Transaction, sheetId: string, wire: Wire, at: Point, middle: WireEnd, newId: CommandContext['newId']): void {
  const { leg } = nearestOnWire(wire.points, at);
  const first: Wire = { ...wire, points: tidy([...wire.points.slice(0, leg + 1), at]), to: middle };
  const second: Wire = { ...wire, id: newId('wir'), points: tidy([at, ...wire.points.slice(leg + 1)]), from: middle };
  editSheet(tx, sheetId, (s) => ({ ...s, wires: s.wires.flatMap((w) => (w.id === wire.id ? [first, second] : [w])) }));
}

function addWire(tx: Transaction, sheetId: string, a: Node, b: Node, via: readonly Point[], netId: string, newId: CommandContext['newId']): string {
  const sheet = sheetOf(tx, sheetId);
  const [from, to] = [endSpot(tx.project, sheet, a.end)!, endSpot(tx.project, sheet, b.end)!];
  const id = newId('wir');
  editSheet(tx, sheetId, (s) => ({
    ...s,
    wires: [...s.wires, { id, netId, points: route(from, to, via.map((p) => snap(p))), from: a.end, to: b.end }],
    // A loose end that now has a second wire is an ordinary joint.
    ...(s.junctions && { junctions: s.junctions.map((j) => (j.open && [a.end.id, b.end.id].includes(j.id) ? { id: j.id, netId: j.netId, position: j.position } : j)) }),
  }));
  return id;
}

// ── Taking wires away ─────────────────────────────────────────────────────

/** Junctions that no longer join anything go; ones with two wires left become a plain bend. */
function tidyJunctions(tx: Transaction, sheetId: string): void {
  for (;;) {
    const sheet = sheetOf(tx, sheetId);
    const uses = new Map<string, Wire[]>();
    for (const w of sheet.wires) for (const e of endsOf(w)) if (e.kind === 'junction') uses.set(e.id, [...(uses.get(e.id) ?? []), w]);
    const dead = (sheet.junctions ?? []).find((j) => {
      const wires = uses.get(j.id) ?? [];
      return wires.length === 0 || (wires.length === 2 && !j.open && wires[0] !== wires[1]);
    });
    if (!dead) return;
    const wires = uses.get(dead.id) ?? [];
    editSheet(tx, sheetId, (s) => {
      const rest = listed(s, 'junctions', (s.junctions ?? []).filter((j) => j.id !== dead.id));
      if (wires.length !== 2) return rest;
      const [one, two] = wires as [Wire, Wire];
      const away = (w: Wire): { points: Point[]; end: WireEnd } => (w.from!.id === dead.id && w.from!.kind === 'junction' ? { points: w.points, end: w.to! } : { points: [...w.points].reverse(), end: w.from! });
      const [p, q] = [away(one), away(two)];
      const joined: Wire = { id: one.id, netId: one.netId, points: tidy([...[...p.points].reverse(), ...q.points.slice(1)]), from: p.end, to: q.end };
      return { ...rest, wires: rest.wires.flatMap((w) => (w.id === one.id ? [joined] : w.id === two.id ? [] : [w])) };
    });
  }
}

/** Points a wire leads from to a label or power sign. Asked before a change, to know what was joined by name. */
function namedPoints(tx: Transaction, netId: string): Set<string> {
  const signs = new Set(tx.project.schematic.sheets.flatMap((s) => [...s.labels, ...(s.powers ?? [])].filter((i) => i.netId === netId).map((i) => itemKey(i.id))));
  return new Set([...signs, ...wireIslands(tx.project, netId).filter((i) => [...i].some((n) => signs.has(n))).flatMap((i) => [...i])]);
}

/**
 * Works out what a net becomes once wires or names are gone. `loosened` are the
 * points they ended at, and `wasNamed` the points a name reached before. The
 * side with a name keeps the net, or else the larger one. Pins that were
 * connected without ever being drawn stay where they are.
 */
function unjoin(tx: Transaction, netId: string, loosened: ReadonlySet<string>, wasNamed: ReadonlySet<string>, report: CommandReport, newId: CommandContext['newId']): void {
  const net = netNamed(tx, netId);
  if (!net) return;
  const doc = tx.project;
  const pins = new Map(net.pins.map((p) => [pinKey(p.componentId, p.pinId), p]));
  const items = new Map(
    doc.schematic.sheets.flatMap((s) => [
      ...s.labels.filter((l) => l.netId === netId).map((l) => [itemKey(l.id), true] as const),
      ...(s.powers ?? []).filter((p) => p.netId === netId).map((p) => [itemKey(p.id), true] as const),
      ...(s.junctions ?? []).filter((j) => j.netId === netId).map((j) => [itemKey(j.id), false] as const),
    ]),
  );
  const islands = wireIslands(doc, netId);
  const wired = new Set(islands.flatMap((i) => [...i]));
  for (const node of loosened) if (!wired.has(node) && (pins.has(node) || items.has(node))) islands.push(new Set([node]));
  const touched = islands.filter((i) => [...i].some((n) => loosened.has(n)));
  const hasName = (i: Set<string>) => [...i].some((n) => items.get(n) === true);
  const pinsOf = (i: Set<string>) => [...i].flatMap((n) => pins.get(n) ?? []);
  // A name somewhere else on the drawing holds the net, for whatever it still reaches.
  const heldElsewhere = [...items].some(([n, isName]) => isName && !touched.some((i) => i.has(n)));
  const cutOff = heldElsewhere && [...loosened].some((n) => wasNamed.has(n));
  if (touched.length > 1 || (cutOff && touched.length === 1 && !hasName(touched[0]!))) {
    const keepers = touched.filter(hasName);
    if (!keepers.length && !cutOff) keepers.push([...touched].sort((x, y) => pinsOf(y).length - pinsOf(x).length || y.size - x.size)[0]!);
    for (const island of touched) {
      if (keepers.includes(island)) continue;
      const leaving = pinsOf(island);
      const isWired = [...island].some((n) => wired.has(n));
      if (!isWired) {
        for (const pin of leaving) tx.update('connectivity', (c) => disconnectPin(c, pin));
        if (leaving.length && !net.autoNamed) report.notices.push(`${leaving.map((p) => findPin(tx.project, p)?.label).join(', ')} is no longer on ${net.name}.`);
        continue;
      }
      const other = makeNet(tx, newId, net);
      const gone = new Set(leaving.map((p) => pinKey(p.componentId, p.pinId)));
      tx.update('connectivity', (c) => ({ ...c, nets: c.nets.map((n) => (n.id === netId ? { ...n, pins: n.pins.filter((p) => !gone.has(pinKey(p.componentId, p.pinId))) } : n.id === other ? { ...n, pins: leaving } : n)) }));
      const move = <T extends { id: string; netId: string }>(list: T[]): T[] => list.map((i) => (i.netId === netId && island.has(itemKey(i.id)) ? { ...i, netId: other } : i));
      tx.update('schematic', (s) => ({
        ...s,
        sheets: s.sheets.map((sheet) => ({
          ...sheet,
          labels: move(sheet.labels),
          ...(sheet.junctions && { junctions: move(sheet.junctions) }),
          ...(sheet.powers && { powers: move(sheet.powers) }),
          wires: sheet.wires.map((w) => (w.netId === netId && w.from && island.has(nodeOf(sheet, w.from) ?? '') ? { ...w, netId: other } : w)),
        })),
      }));
      if (!net.autoNamed) report.notices.push(`${leaving.map((p) => findPin(tx.project, p)?.label).join(', ') || 'Part of the drawing'} left ${net.name} for a net of its own.`);
    }
  }
  // The last pin of the net, with nothing leading from it any more.
  const [last, ...more] = netNamed(tx, netId)?.pins ?? [];
  if (last && !more.length && !wired.size && loosened.has(pinKey(last.componentId, last.pinId))) tx.update('connectivity', (c) => disconnectPin(c, last));
  dropEmptyNet(tx, netId);
}

/** A net with nothing on it is of no use to anyone, unless somebody gave it settings of its own. */
function dropEmptyNet(tx: Transaction, netId: string): void {
  const doc = tx.project;
  const net = netNamed(tx, netId);
  if (!net || net.pins.length > (net.autoNamed ? 1 : 0)) return;
  if (net.nominalVoltage !== undefined || net.voltageRange || net.domainId !== undefined || net.netClassId !== doc.connectivity.netClasses[0]?.id) return;
  const uses = (list: readonly { netId: string }[] | undefined) => (list ?? []).some((i) => i.netId === netId);
  const used =
    doc.schematic.sheets.some((s) => uses(s.wires) || uses(s.labels) || uses(s.junctions) || uses(s.powers)) ||
    uses(doc.pcb.tracks) || uses(doc.pcb.vias) || uses(doc.pcb.zones) ||
    doc.simulation.setups.some((s) => uses(s.probes)) ||
    doc.faults.some((f) => f.netIds.includes(netId)) ||
    doc.designRules.some((r) => r.scope === 'net' && r.targetId === netId) ||
    doc.connectivity.differentialPairs.some((p) => p.positiveNetId === netId || p.negativeNetId === netId);
  if (!used) tx.update('connectivity', (c) => ({ ...c, nets: c.nets.filter((n) => n.id !== netId) }));
}

/** Removes wires, and parts the nets they held together. */
function cutWires(tx: Transaction, ids: ReadonlySet<string>, report: CommandReport, newId: CommandContext['newId']): void {
  const loosened = new Map<string, Set<string>>();
  const named = new Map<string, Set<string>>();
  const sheets = new Set<string>();
  for (const sheet of tx.project.schematic.sheets) {
    for (const wire of sheet.wires) {
      if (!ids.has(wire.id)) continue;
      sheets.add(sheet.id);
      if (!named.has(wire.netId)) named.set(wire.netId, namedPoints(tx, wire.netId));
      const nodes = loosened.get(wire.netId) ?? new Set<string>();
      for (const e of endsOf(wire)) nodes.add(nodeOf(sheet, e) ?? '');
      loosened.set(wire.netId, nodes);
    }
  }
  for (const id of sheets) editSheet(tx, id, (s) => ({ ...s, wires: s.wires.filter((w) => !ids.has(w.id)) }));
  for (const [netId, nodes] of loosened) unjoin(tx, netId, nodes, named.get(netId)!, report, newId);
  for (const id of sheets) tidyJunctions(tx, id);
}

/** Takes a pin off its wires: a wire of its own goes, and wires that met at the pin stay joined to each other. */
export function freePin(tx: Transaction, pin: PinRef, report: CommandReport, newId: CommandContext['newId']): void {
  const net = findNetOfPin(tx.project.connectivity, pin);
  const single = new Set<string>();
  for (const sheet of tx.project.schematic.sheets) {
    for (const placed of sheet.symbols.filter((s) => s.componentId === pin.componentId)) {
      const here = (e: WireEnd | undefined) => e?.kind === 'pin' && e.id === placed.id && e.pinId === pin.pinId;
      const wires = sheet.wires.filter((w) => here(w.from) || here(w.to));
      if (wires.length === 1) single.add(wires[0]!.id);
      if (wires.length < 2) continue;
      const id = newId('jct');
      const at = here(wires[0]!.from) ? wires[0]!.points[0]! : wires[0]!.points.at(-1)!;
      const swap = (e: WireEnd | undefined): WireEnd | undefined => (here(e) ? { kind: 'junction', id } : e);
      editSheet(tx, sheet.id, (s) =>
        listed({ ...s, wires: s.wires.map((w) => (wires.includes(w) ? { ...w, from: swap(w.from), to: swap(w.to) } : w)) }, 'junctions', [...(s.junctions ?? []), { id, netId: wires[0]!.netId, position: at } satisfies Junction]),
      );
      tidyJunctions(tx, sheet.id);
    }
  }
  if (single.size) cutWires(tx, single, report, newId);
  if (net) {
    tx.update('connectivity', (c) => disconnectPin(c, pin));
    if (net.autoNamed) dropEmptyNet(tx, net.id);
  }
}

/** Everything the drawing holds of a part, before the part itself goes. */
export function eraseComponent(tx: Transaction, componentId: string, report: CommandReport, newId: CommandContext['newId']): void {
  const pins = tx.project.connectivity.nets.flatMap((n) => n.pins.filter((p) => p.componentId === componentId));
  for (const pin of pins) freePin(tx, pin, report, newId);
  tx.update('schematic', (s) => ({
    ...s,
    sheets: s.sheets.map((sheet) => {
      const gone = new Set(sheet.symbols.filter((x) => x.componentId === componentId).map((x) => x.id));
      if (!gone.size) return sheet;
      return listed({ ...sheet, symbols: sheet.symbols.filter((x) => !gone.has(x.id)) }, 'noConnects', (sheet.noConnects ?? []).filter((m) => !gone.has(m.symbolId)));
    }),
  }));
}

/** Follows a part to another version: pins may have new ids, and its symbol a new shape. */
export function redrawDefinition(tx: Transaction, definitionId: string, movePin: (pinId: string) => string): void {
  const mine = new Set(tx.project.components.filter((c) => c.definitionId === definitionId).map((c) => c.id));
  const touched = new Set<string>();
  tx.update('schematic', (s) => ({
    ...s,
    sheets: s.sheets.map((sheet) => {
      const symbols = new Set(sheet.symbols.filter((x) => mine.has(x.componentId)).map((x) => x.id));
      if (!symbols.size) return sheet;
      for (const id of symbols) touched.add(id);
      const move = (e: WireEnd | undefined): WireEnd | undefined => (e?.kind === 'pin' && symbols.has(e.id) && e.pinId !== undefined ? { ...e, pinId: movePin(e.pinId) } : e);
      return listed(
        { ...sheet, wires: sheet.wires.map((w) => (w.from && w.to ? { ...w, from: move(w.from), to: move(w.to) } : w)) },
        'noConnects',
        (sheet.noConnects ?? []).map((m) => (symbols.has(m.symbolId) ? { ...m, pinId: movePin(m.pinId) } : m)),
      );
    }),
  }));
  if (touched.size) refitWires(tx, touched);
}

function checkPort(sheet: SchematicSheet): NonNullable<NetLabel['port']> {
  const taken = sheet.labels.flatMap((l) => (l.port ? [`${l.port.side}/${l.port.offset}`] : []));
  for (let i = 0; ; i++) {
    const port = { side: i % 2 ? ('right' as const) : ('left' as const), offset: mm(2.54) * (Math.floor(i / 2) + 1) };
    if (!taken.includes(`${port.side}/${port.offset}`)) return port;
  }
}
const BLOCK = { width: mm(25.4), height: mm(12.7) };

/** Adds a label or power sign and, when asked, joins it to a pin or into a wire. */
function placeSign(tx: Transaction, sheetId: string, item: Node, put: (netId: string, position: Point) => void, position: Point, on: WireTarget | undefined, answers: JoinAnswers, report: CommandReport, newId: CommandContext['newId']): void {
  if (!on) return put(item.netId!, snap(position));
  if (on.kind === 'wire') {
    // The sign itself becomes the point where the two halves of the wire meet.
    const wire = sheetOf(tx, sheetId).wires.find((w) => w.id === on.id && w.from && w.to) ?? tx.abort('That wire does not exist.');
    const { at } = nearestOnWire(wire.points, on.at);
    const netId = join(tx, { end: item.end, netId: wire.netId, label: '' }, item, answers, report, newId);
    put(netId, at);
    splitWire(tx, sheetId, sheetOf(tx, sheetId).wires.find((w) => w.id === on.id)!, at, item.end, newId);
    return;
  }
  const target = resolveTarget(tx, sheetId, on, newId);
  const netId = join(tx, target, item, answers, report, newId);
  put(netId, snap(position));
  addWire(tx, sheetId, target, item, [], netId, newId);
}

export const SCHEMATIC_COMMANDS: { readonly [T in keyof SchematicPayloads]: Handler<SchematicPayloads[T]> } = {
  'symbol.place': {
    label: 'Draw part',
    authority: 'schematic',
    run(tx, { componentId, ...spot }, report, { newId }) {
      report.createdId = drawSymbol(tx, componentId, spot, newId);
      report.detail = `${tx.project.components.find((c) => c.id === componentId)!.reference} on ${sheetOf(tx, spot.sheetId).name}`;
    },
  },
  'symbol.remove': {
    label: 'Take part off drawing',
    authority: 'schematic',
    run(tx, { sheetId, symbolId }, report) {
      const sheet = sheetOf(tx, sheetId);
      const placed = sheet.symbols.find((s) => s.id === symbolId) ?? tx.abort('That symbol is not on this sheet.');
      const reference = tx.project.components.find((c) => c.id === placed.componentId)?.reference ?? 'Part';
      // Undrawn, not disconnected: the nets keep every pin, and the studio lists what is no longer drawn.
      const attached = sheet.wires.filter((w) => endsOf(w).some((e) => e.kind === 'pin' && e.id === symbolId));
      editSheet(tx, sheetId, (s) => listed({ ...s, symbols: s.symbols.filter((x) => x.id !== symbolId), wires: s.wires.filter((w) => !attached.includes(w)) }, 'noConnects', (s.noConnects ?? []).filter((m) => m.symbolId !== symbolId)));
      tidyJunctions(tx, sheetId);
      if (attached.length) report.notices.push(`${reference} keeps its connections, but ${plural(attached.length, 'wire')} to it ${attached.length === 1 ? 'is' : 'are'} no longer drawn.`);
      report.detail = `${reference}, from ${sheet.name}`;
    },
  },
  'symbol.turn': {
    label: 'Turn symbol',
    authority: 'schematic',
    run(tx, { sheetId, id, rotation, mirrored }, report) {
      const sheet = sheetOf(tx, sheetId);
      const turn = rotation === undefined ? undefined : quarter(tx, rotation);
      const placed = sheet.symbols.find((s) => s.id === id);
      if (placed) {
        editSheet(tx, sheetId, (s) => ({ ...s, symbols: s.symbols.map((x) => (x.id === id ? { ...x, rotation: turn ?? x.rotation, mirrored: mirrored ?? x.mirrored } : x)) }));
        report.detail = tx.project.components.find((c) => c.id === placed.componentId)?.reference ?? null;
      } else if (sheet.powers?.some((p) => p.id === id)) editSheet(tx, sheetId, (s) => ({ ...s, powers: s.powers!.map((p) => (p.id === id ? { ...p, rotation: turn ?? p.rotation } : p)) }));
      else if (sheet.labels.some((l) => l.id === id)) editSheet(tx, sheetId, (s) => ({ ...s, labels: s.labels.map((l) => (l.id === id ? { ...l, rotation: turn ?? l.rotation ?? 0 } : l)) }));
      else return tx.abort('That is not on this sheet.');
      refitWires(tx, new Set([id]));
    },
  },
  'drawing.move': {
    label: 'Move on drawing',
    authority: 'schematic',
    run(tx, { sheetId, ids, by }, report) {
      if (by.x === 0 && by.y === 0) return;
      const wanted = new Set(ids);
      const to = <T extends { id: string; position: Point }>(item: T): T => (wanted.has(item.id) ? { ...item, position: { x: item.position.x + by.x, y: item.position.y + by.y } } : item);
      const sheet = sheetOf(tx, sheetId);
      const blocks = tx.project.schematic.sheets.filter((s) => s.parentId === sheetId && wanted.has(s.id));
      const symbols = sheet.symbols.filter((s) => wanted.has(s.id));
      const others = [...sheet.labels, ...(sheet.powers ?? []), ...(sheet.junctions ?? [])].filter((i) => wanted.has(i.id));
      if (symbols.length + others.length + blocks.length !== wanted.size) return tx.abort('Something to be moved is not on this sheet.');
      editSheet(tx, sheetId, (s) => ({
        ...s,
        symbols: s.symbols.map(to),
        labels: s.labels.map(to),
        ...(s.powers && { powers: s.powers.map(to) }),
        ...(s.junctions && { junctions: s.junctions.map(to) }),
      }));
      for (const b of blocks) editSheet(tx, b.id, (s) => ({ ...s, block: { ...s.block!, position: { x: s.block!.position.x + by.x, y: s.block!.position.y + by.y } } }));
      refitWires(tx, new Set([...wanted, ...blocks.flatMap((b) => b.labels.map((l) => l.id))]));
      const names = symbols.map((s) => tx.project.components.find((c) => c.id === s.componentId)?.reference);
      report.detail = [names.slice(0, 5).join(', ') + (names.length > 5 ? ` and ${names.length - 5} more` : ''), blocks.map((b) => `sheet ${b.name}`).join(', '), others.length && plural(others.length, 'other mark')].filter(Boolean).join(', ');
    },
  },
  'wire.add': {
    label: 'Draw wire',
    authority: 'connectivity',
    run(tx, { sheetId, from, to, via = [], ...answers }, report, { newId }) {
      const a = resolveTarget(tx, sheetId, from, newId);
      const b = resolveTarget(tx, sheetId, to, newId);
      const [one, two] = [a, b].map((n) => (n.pin ? pinKey(n.pin.componentId, n.pin.pinId) : itemKey(n.end.id)));
      if (one === two) return tx.abort('A wire needs two different ends.');
      const sheet = sheetOf(tx, sheetId);
      if (sheet.wires.some((w) => endsOf(w).length === 2 && [nodeOf(sheet, w.from!), nodeOf(sheet, w.to!)].sort().join() === [one, two].sort().join())) return tx.abort('Those two are already joined by a wire.');
      const netId = join(tx, a, b, answers, report, newId);
      report.createdId = addWire(tx, sheetId, a, b, via, netId, newId);
      report.detail = `${a.label} to ${b.label}, ${netNamed(tx, netId)?.name}`;
    },
  },
  'drawing.remove': {
    label: 'Delete from drawing',
    authority: 'connectivity',
    run(tx, { sheetId, ids }, report, { newId }) {
      const wanted = new Set(ids);
      const sheet = sheetOf(tx, sheetId);
      const signs = [...sheet.labels.filter((l) => wanted.has(l.id)), ...(sheet.powers ?? []).filter((p) => wanted.has(p.id))];
      const names = [...new Set([...signs, ...sheet.wires.filter((w) => wanted.has(w.id))].map((i) => netNamed(tx, i.netId)?.name))].filter(Boolean);
      const known = [...sheet.wires, ...sheet.labels, ...(sheet.powers ?? []), ...(sheet.junctions ?? []), ...(sheet.noConnects ?? []), ...(sheet.buses ?? [])].filter((i) => wanted.has(i.id)).length;
      if (known !== wanted.size) return tx.abort('Something to be deleted is not on this sheet.');
      // A sign in the middle of a wire leaves the wire whole. One at the end takes its wire along.
      const wires = new Set(sheet.wires.filter((w) => wanted.has(w.id)).map((w) => w.id));
      const nodes = new Map<string, Set<string>>();
      const loosen = (netId: string, keys: string[]) => nodes.set(netId, new Set([...(nodes.get(netId) ?? []), ...keys]));
      const wasNamed = new Map<string, Set<string>>();
      for (const { netId } of [...signs, ...(sheet.junctions ?? []), ...sheet.wires]) if (!wasNamed.has(netId)) wasNamed.set(netId, namedPoints(tx, netId));
      for (const item of [...signs, ...(sheet.junctions ?? []).filter((j) => wanted.has(j.id))]) {
        const parent = sheet.parentId;
        const outside = parent === undefined ? [] : sheetOf(tx, parent).wires.filter((w) => endsOf(w).some((e) => e.kind === 'port' && e.id === item.id));
        for (const w of outside) wires.add(w.id);
        const attached = sheet.wires.filter((w) => endsOf(w).some((e) => e.kind !== 'pin' && e.kind !== 'port' && e.id === item.id));
        const isJunction = sheet.junctions?.some((j) => j.id === item.id) ?? false;
        if (attached.length < 2 || isJunction) for (const w of attached) wires.add(w.id);
        else {
          const id = newId('jct');
          const swap = (e: WireEnd | undefined): WireEnd | undefined => (e && e.kind !== 'pin' && e.kind !== 'port' && e.id === item.id ? { kind: 'junction', id } : e);
          editSheet(tx, sheetId, (s) => listed({ ...s, wires: s.wires.map((w) => (w.from && w.to ? { ...w, from: swap(w.from), to: swap(w.to) } : w)) }, 'junctions', [...(s.junctions ?? []), { id, netId: item.netId, position: item.position }]));
          loosen(item.netId, [itemKey(id)]);
          wasNamed.get(item.netId)!.add(itemKey(id));
        }
        if (!nodes.has(item.netId)) loosen(item.netId, []);
      }
      // Signs first: a net whose only name is going must not be kept for that name.
      const dangling = new Set([...wires]);
      for (const s of tx.project.schematic.sheets) for (const w of s.wires) if (dangling.has(w.id)) loosen(w.netId, endsOf(w).flatMap((e) => nodeOf(s, e) ?? []));
      tx.update('schematic', (s) => ({ ...s, sheets: s.sheets.map((x) => (x.wires.some((w) => dangling.has(w.id)) ? { ...x, wires: x.wires.filter((w) => !dangling.has(w.id)) } : x)) }));
      editSheet(tx, sheetId, (s) => listed(listed(listed(listed({ ...s, labels: without(s.labels, wanted) }, 'powers', without(s.powers, wanted)), 'junctions', without(s.junctions, wanted)), 'noConnects', without(s.noConnects, wanted)), 'buses', without(s.buses, wanted)));
      for (const [netId, loose] of nodes) unjoin(tx, netId, loose, wasNamed.get(netId) ?? new Set(), report, newId);
      for (const s of tx.project.schematic.sheets) tidyJunctions(tx, s.id);
      for (const netId of nodes.keys()) dropEmptyNet(tx, netId);
      report.detail = names.slice(0, 4).join(', ') || plural(wanted.size, 'mark');
    },
  },
  'label.add': {
    label: 'Add net label',
    authority: 'connectivity',
    run(tx, { sheetId, name, position, scope = 'local', rotation, on, ...answers }, report, { newId }) {
      const sheet = sheetOf(tx, sheetId);
      if (scope === 'sheet' && sheet.parentId === undefined) return tx.abort('Only a sheet inside another sheet can have a sheet connection.');
      const netId = netByName(tx, name, newId);
      const id = newId('lbl');
      placeSign(
        tx, sheetId, { end: { kind: 'label', id }, netId, label: name },
        (net, at) => editSheet(tx, sheetId, (s) => ({ ...s, labels: [...s.labels, { id, netId: net, position: at, scope, ...(rotation !== undefined && { rotation: quarter(tx, rotation) }), ...(scope === 'sheet' && { port: checkPort(s) }) }] })),
        position, on, answers, report, newId,
      );
      if (scope === 'sheet') {
        // The block grows to fit its connections.
        const need = Math.max(...sheetOf(tx, sheetId).labels.map((l) => l.port?.offset ?? 0)) + mm(2.54);
        editSheet(tx, sheetId, (s) => (s.block && s.block.height < need ? { ...s, block: { ...s.block, height: need } } : s));
      }
      report.createdId = id;
      report.detail = name.trim();
    },
  },
  'power.add': {
    label: 'Add power sign',
    authority: 'connectivity',
    run(tx, { sheetId, name, style, position, rotation = 0, on, ...answers }, report, { newId }) {
      sheetOf(tx, sheetId);
      const netId = netByName(tx, name, newId, style);
      const id = newId('pwr');
      placeSign(
        tx, sheetId, { end: { kind: 'power', id }, netId, label: name },
        (net, at) => editSheet(tx, sheetId, (s) => ({ ...s, powers: [...(s.powers ?? []), { id, netId: net, position: at, rotation: quarter(tx, rotation), style }] })),
        position, on, answers, report, newId,
      );
      report.createdId = id;
      report.detail = name.trim();
    },
  },
  'no_connect.add': {
    label: 'Mark pin as not connected',
    authority: 'connectivity',
    run(tx, { sheetId, symbolId, pinId }, report, { newId }) {
      const node = resolveTarget(tx, sheetId, { kind: 'pin', id: symbolId, pinId }, newId);
      const net = findNetOfPin(tx.project.connectivity, node.pin!);
      if (net) return tx.abort(`${node.label} is connected to ${net.name}. Take its wire away first.`);
      if (isMarkedOpen(tx, node.pin!)) return tx.abort(`${node.label} is already marked.`);
      const id = newId('ncx');
      editSheet(tx, sheetId, (s) => ({ ...s, noConnects: [...(s.noConnects ?? []), { id, symbolId, pinId }] }));
      report.createdId = id;
      report.detail = node.label;
    },
  },
  'sheet.add': {
    label: 'Add sheet',
    authority: 'schematic',
    run(tx, { name, parentId, position }, report, { newId }) {
      const clean = name.trim() || tx.abort('A sheet needs a name.');
      const { sheets } = tx.project.schematic;
      if (sheets.some((s) => s.name === clean)) return tx.abort(`There is already a sheet called ${clean}.`);
      if (sheets.length >= 200) return tx.abort('A project can have at most 200 sheets.');
      if (parentId !== undefined) sheetOf(tx, parentId);
      const id = newId('sht');
      tx.update('schematic', (s) => ({ ...s, sheets: [...s.sheets, { id, name: clean, symbols: [], wires: [], labels: [], ...(parentId !== undefined && { parentId, block: { position: snap(position ?? { x: 0, y: 0 }), ...BLOCK } }) }] }));
      report.createdId = id;
      report.detail = clean;
    },
  },
  'sheet.update': {
    label: 'Rename sheet',
    authority: 'schematic',
    run(tx, { sheetId, name }, report) {
      const clean = name.trim() || tx.abort('A sheet needs a name.');
      const old = sheetOf(tx, sheetId).name;
      if (old === clean) return;
      if (tx.project.schematic.sheets.some((s) => s.name === clean)) return tx.abort(`There is already a sheet called ${clean}.`);
      editSheet(tx, sheetId, (s) => ({ ...s, name: clean }));
      report.detail = `${old} to ${clean}`;
    },
  },
  'sheet.remove': {
    label: 'Delete sheet',
    authority: 'schematic',
    run(tx, { sheetId }, report) {
      const sheet = sheetOf(tx, sheetId);
      const { sheets } = tx.project.schematic;
      if (sheets.length === 1) return tx.abort('A project keeps at least one sheet.');
      if (sheets.some((s) => s.parentId === sheetId)) return tx.abort(`${sheet.name} has sheets inside it. Delete those first.`);
      const ports = new Set(sheet.labels.map((l) => l.id));
      tx.update('schematic', (s) => ({ ...s, sheets: s.sheets.filter((x) => x.id !== sheetId).map((x) => (x.id === sheet.parentId ? { ...x, wires: x.wires.filter((w) => !endsOf(w).some((e) => e.kind === 'port' && ports.has(e.id))) } : x)) }));
      if (sheet.parentId) tidyJunctions(tx, sheet.parentId);
      const parts = new Set(sheet.symbols.map((s) => s.componentId)).size;
      if (parts) report.notices.push(`${plural(parts, 'part')} drawn on it ${parts === 1 ? 'is' : 'are'} still in the project, connected as before.`);
      report.detail = sheet.name;
    },
  },
};
