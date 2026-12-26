import type { ProjectDocument } from '../project/model';
import type { SchematicSheet, Wire, WireEnd } from './model';

/**
 * What the drawing joins, read only from wire ends. Two wires that cross or
 * touch are not looked at here, because nothing here knows where they are.
 */
export const pinKey = (componentId: string, pinId: string) => `pin/${componentId}/${pinId}`;
export const itemKey = (id: string) => `item/${id}`;

/** One electrical point. A pin drawn on two symbols is still one pin, and a port is its label seen from outside. */
export function nodeOf(sheet: SchematicSheet, end: WireEnd): string | null {
  if (end.kind !== 'pin') return itemKey(end.id);
  const placed = sheet.symbols.find((s) => s.id === end.id);
  return placed && end.pinId !== undefined ? pinKey(placed.componentId, end.pinId) : null;
}

export const endsOf = (wire: Wire): WireEnd[] => (wire.from && wire.to ? [wire.from, wire.to] : []);

/** Groups of points joined by wires of one net. Points with no wire are not listed. */
export function wireIslands(doc: ProjectDocument, netId: string): Set<string>[] {
  const islands: Set<string>[] = [];
  for (const sheet of doc.schematic.sheets) {
    for (const wire of sheet.wires) {
      if (wire.netId !== netId) continue;
      const nodes = endsOf(wire).flatMap((e) => nodeOf(sheet, e) ?? []);
      if (!nodes.length) continue;
      const touching = islands.filter((i) => nodes.some((n) => i.has(n)));
      const joined = new Set([...nodes, ...touching.flatMap((i) => [...i])]);
      for (const old of touching) islands.splice(islands.indexOf(old), 1);
      islands.push(joined);
    }
  }
  return islands;
}

/** Wires that say something different from the nets. No edit may leave one behind. */
export function drawingFaults(doc: ProjectDocument): { id: string; message: string }[] {
  const faults: { id: string; message: string }[] = [];
  let netOfPin: Map<string, string> | null = null;
  const netAt = (key: string) => (netOfPin ??= new Map(doc.connectivity.nets.flatMap((n) => n.pins.map((p) => [pinKey(p.componentId, p.pinId), n.id] as const)))).get(key);
  const sheets = new Map(doc.schematic.sheets.map((s) => [s.id, s]));
  for (const sheet of doc.schematic.sheets) {
    if (sheet.parentId !== undefined && !sheets.has(sheet.parentId)) faults.push({ id: sheet.id, message: `Sheet ${sheet.name} belongs to a sheet that does not exist.` });
    const symbols = new Map(sheet.symbols.map((s) => [s.id, s]));
    if (sheet.wires.length) {
      const items = new Map<string, { kind: WireEnd['kind']; netId: string }>([
        ...(sheet.junctions ?? []).map((j) => [j.id, { kind: 'junction' as const, netId: j.netId }] as const),
        ...sheet.labels.map((l) => [l.id, { kind: 'label' as const, netId: l.netId }] as const),
        ...(sheet.powers ?? []).map((p) => [p.id, { kind: 'power' as const, netId: p.netId }] as const),
        ...doc.schematic.sheets.filter((s) => s.parentId === sheet.id).flatMap((s) => s.labels.filter((l) => l.scope === 'sheet').map((l) => [`port ${l.id}`, { kind: 'port' as const, netId: l.netId }] as const)),
      ]);
      for (const wire of sheet.wires) {
        for (const end of endsOf(wire)) {
          if (end.kind === 'pin') {
            const placed = symbols.get(end.id);
            if (!placed || end.pinId === undefined) faults.push({ id: wire.id, message: 'A wire ends at a symbol that is not there.' });
            else if (netAt(pinKey(placed.componentId, end.pinId)) !== wire.netId) faults.push({ id: wire.id, message: 'A wire and the pin it ends at are on different nets.' });
          } else {
            const item = items.get(end.kind === 'port' ? `port ${end.id}` : end.id);
            if (!item || item.kind !== end.kind) faults.push({ id: wire.id, message: `A wire ends at a ${end.kind} that is not there.` });
            else if (item.netId !== wire.netId) faults.push({ id: wire.id, message: `A wire and the ${end.kind} it ends at are on different nets.` });
          }
        }
      }
    }
    for (const mark of sheet.noConnects ?? []) {
      const placed = symbols.get(mark.symbolId);
      if (!placed) faults.push({ id: mark.id, message: 'A no-connect mark is on a symbol that is not there.' });
      else if (netAt(pinKey(placed.componentId, mark.pinId)) !== undefined) faults.push({ id: mark.id, message: 'A pin is marked no-connect but is connected.' });
    }
  }
  return faults;
}

/** Pins somebody marked as left open on purpose. */
export const markedOpen = (doc: Pick<ProjectDocument, 'schematic'>): Set<string> =>
  new Set(doc.schematic.sheets.flatMap((s) => (s.noConnects ?? []).flatMap((m) => {
    const placed = s.symbols.find((x) => x.id === m.symbolId);
    return placed ? [`${placed.componentId}/${m.pinId}`] : [];
  })));

export interface NotDrawn {
  /** Parts with no symbol on any sheet. */
  parts: string[];
  /** Connections that exist but have no wire: nets, with how many of their pins the drawing does not reach. */
  nets: { netId: string; pins: number }[];
}
/** Work the drawing has yet to catch up with. The connections themselves are all still there. */
export function notDrawn(doc: ProjectDocument): NotDrawn {
  const drawn = new Set(doc.schematic.sheets.flatMap((s) => s.symbols.map((x) => x.componentId)));
  const nets = doc.connectivity.nets.flatMap((net) => {
    if (net.pins.length < 2) return [];
    const islands = wireIslands(doc, net.id);
    const wired = new Set(islands.flatMap((i) => [...i]));
    const loose = net.pins.filter((p) => !wired.has(pinKey(p.componentId, p.pinId))).length;
    const named = new Set(doc.schematic.sheets.flatMap((s) => [...s.labels, ...(s.powers ?? [])].filter((x) => x.netId === net.id).map((x) => itemKey(x.id))));
    // Two separate wires of one net need a label each, or the paper drawing would show two nets.
    const unnamed = islands.filter((i) => ![...i].some((n) => named.has(n))).length;
    const apart = islands.length > 1 ? unnamed : 0;
    return loose || apart ? [{ netId: net.id, pins: loose + apart }] : [];
  });
  return { parts: doc.components.filter((c) => !drawn.has(c.id)).map((c) => c.id), nets };
}
