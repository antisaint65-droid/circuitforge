import { footprintRefOf } from '../components/packages';
import { findPin } from '../connectivity/connection';
import type { PinRef } from '../connectivity/model';
import { err, type Result } from '../core/result';
import type { ProjectDocument } from '../project/model';
import { findCopperConflicts } from './copper';
import type { BoardSync } from './model';
import { waitingParts } from './place';

/**
 * Schematic to board. The board always reads the project's own parts and nets,
 * so nothing is copied here. What this works out is what a person has yet to
 * look at: parts to place, what changed since they last looked, and copper that
 * no longer fits the circuit.
 */

export interface PartChange {
  componentId: string;
  reference: string;
  /** What is different, in words. Empty for parts added or removed. */
  changes: string[];
}
export interface NetChange {
  netId: string;
  name: string;
  changes: string[];
}
export interface BoardConflict {
  /** Stable for one version of the design. Accepting a conflict names it. */
  id: string;
  message: string;
  /** Copper this is about, which can be taken off in the same step. */
  copper?: { tracks: string[]; vias: string[]; zones: string[] };
}
export interface BoardComparison {
  /** Null when the board was never updated from the schematic. Earlier changes cannot be listed then. */
  since: { at: number; revision: number } | null;
  parts: { added: PartChange[]; removed: PartChange[]; changed: PartChange[] };
  nets: { added: NetChange[]; removed: NetChange[]; changed: NetChange[] };
  conflicts: BoardConflict[];
  /** Parts that can go on the board now. */
  ready: string[];
  /** Nothing to place, list or decide. */
  settled: boolean;
}

const pinId = (p: PinRef) => `${p.componentId}/${p.pinId}`;

/** What the board has been brought up to date with. */
export const boardSync = (doc: ProjectDocument, at: number): BoardSync => ({
  at,
  revision: doc.revision,
  parts: doc.components.map((c) => {
    const definition = doc.definitions.find((d) => d.id === c.definitionId);
    const footprintRef = definition && footprintRefOf(definition, c);
    return { componentId: c.id, reference: c.reference, value: c.value, definitionId: c.definitionId, ...(footprintRef !== undefined && { footprintRef }) };
  }),
  nets: doc.connectivity.nets.map((n) => ({ netId: n.id, name: n.name, pins: n.pins.map(({ componentId, pinId: pin }) => ({ componentId, pinId: pin })) })),
});

const results = new WeakMap<ProjectDocument, BoardComparison>();
export function compareBoard(doc: ProjectDocument): BoardComparison {
  const cached = Object.isFrozen(doc) ? results.get(doc) : undefined;
  if (cached) return cached;
  const { synced } = doc.pcb;
  const waiting = waitingParts(doc);
  const footprintName = (ref: string | undefined) => (ref === undefined ? 'no footprint' : (doc.shapes.footprints.find((f) => f.id === ref)?.name ?? ref));
  const components = new Map(doc.components.map((c) => [c.id, c]));
  const definitions = new Map(doc.definitions.map((d) => [d.id, d]));
  const before = new Map(synced?.parts.map((p) => [p.componentId, p]));

  const changed: PartChange[] = [];
  const swapped = new Set<string>();
  for (const c of doc.components) {
    const old = before.get(c.id);
    if (!old) continue;
    const definition = definitions.get(c.definitionId);
    const now = definition && footprintRefOf(definition, c);
    const changes = [
      old.reference !== c.reference && `was ${old.reference}`,
      old.value !== c.value && `value ${old.value || 'empty'} is now ${c.value || 'empty'}`,
      old.footprintRef !== now && `footprint ${footprintName(old.footprintRef)} is now ${footprintName(now)}`,
    ].filter((x) => x !== false);
    if (old.footprintRef !== now) swapped.add(c.id);
    if (changes.length) changed.push({ componentId: c.id, reference: c.reference, changes });
  }

  const label = (p: PinRef) => findPin(doc, p)?.label ?? `${before.get(p.componentId)?.reference ?? 'a deleted part'} pin`;
  const oldNets = new Map(synced?.nets.map((n) => [n.netId, n]));
  const nets: BoardComparison['nets'] = { added: [], removed: [], changed: [] };
  if (synced) {
    const current = new Set(doc.connectivity.nets.map((n) => n.id));
    for (const n of doc.connectivity.nets) {
      const old = oldNets.get(n.id);
      if (!old) {
        nets.added.push({ netId: n.id, name: n.name, changes: [] });
        continue;
      }
      const [had, has] = [new Set(old.pins.map(pinId)), new Set(n.pins.map(pinId))];
      const [gained, lost] = [n.pins.filter((p) => !had.has(pinId(p))), old.pins.filter((p) => !has.has(pinId(p)))];
      const changes = [old.name !== n.name && `was ${old.name}`, gained.length > 0 && `joined by ${gained.map(label).join(', ')}`, lost.length > 0 && `left by ${lost.map(label).join(', ')}`].filter((x) => x !== false);
      if (changes.length) nets.changed.push({ netId: n.id, name: n.name, changes });
    }
    for (const old of synced.nets) if (!current.has(old.netId)) nets.removed.push({ netId: old.netId, name: old.name, changes: [] });
  }

  const conflicts: BoardConflict[] = [];
  // Said once. A part that was let through without a footprint is not asked about at every update.
  for (const w of waiting) if (!w.footprint && !before.has(w.component.id)) conflicts.push({ id: `footprint/${w.component.id}`, message: `${w.component.reference} has no footprint, so it cannot go on the board yet.` });
  for (const placed of doc.pcb.footprints) {
    const component = components.get(placed.componentId);
    if (component && placed.locked && swapped.has(component.id)) conflicts.push({ id: `locked/${component.id}`, message: `${component.reference} is locked in place, but its footprint changed under it.` });
  }
  conflicts.push(...strayCopper(doc));

  const added = waiting.filter((w) => w.footprint).map((w) => ({ componentId: w.component.id, reference: w.component.reference, changes: [] }));
  const removed = (synced?.parts ?? []).filter((p) => !components.has(p.componentId)).map((p) => ({ componentId: p.componentId, reference: p.reference, changes: [] }));
  const settled = [added, removed, changed, nets.added, nets.removed, nets.changed, conflicts].every((list) => list.length === 0);
  const result: BoardComparison = {
    since: synced ? { at: synced.at, revision: synced.revision } : null,
    parts: { added, removed, changed },
    nets,
    conflicts,
    ready: waiting.filter((w) => w.footprint && w.definition).map((w) => w.component.id),
    settled,
  };
  if (Object.isFrozen(doc)) results.set(doc, result);
  return result;
}

/** Copper that touches a pad of another net, or belongs to a net that reaches nothing any more. One entry for each net. */
function strayCopper(doc: ProjectDocument): BoardConflict[] {
  const empty = new Set(doc.connectivity.nets.filter((n) => n.pins.length === 0).map((n) => n.id));
  const names = new Map(doc.connectivity.nets.map((n) => [n.id, n.name]));
  const touching = new Map<string, Set<string>>();
  const loose = new Map<string, { tracks: Set<string>; vias: Set<string>; zones: Set<string> }>();
  const note = (netId: string) => {
    const found = loose.get(netId) ?? { tracks: new Set<string>(), vias: new Set<string>(), zones: new Set<string>() };
    loose.set(netId, found);
    return found;
  };
  for (const { a, b, gap } of findCopperConflicts(doc)) {
    if (gap > 1) continue;
    const [copper, pad] = a.kind === 'pad' ? [b, a] : [a, b];
    if (pad.kind !== 'pad' || copper.kind === 'pad' || copper.netId === null) continue;
    note(copper.netId)[copper.kind === 'via' ? 'vias' : 'tracks'].add(copper.id);
    touching.set(copper.netId, (touching.get(copper.netId) ?? new Set()).add(pad.label));
  }
  for (const t of doc.pcb.tracks) if (empty.has(t.netId)) note(t.netId).tracks.add(t.id);
  for (const v of doc.pcb.vias) if (empty.has(v.netId)) note(v.netId).vias.add(v.id);
  for (const z of doc.pcb.zones) if (empty.has(z.netId)) note(z.netId).zones.add(z.id);
  return [...loose].map(([netId, { tracks, vias, zones }]) => {
    const count = [tracks.size && `${tracks.size} track piece${tracks.size === 1 ? '' : 's'}`, vias.size && `${vias.size} via${vias.size === 1 ? '' : 's'}`, zones.size && `${zones.size} copper area${zones.size === 1 ? '' : 's'}`].filter(Boolean).join(', ');
    const pads = [...(touching.get(netId) ?? [])];
    const why = pads.length ? `touches ${pads.slice(0, 4).join(', ')}${pads.length > 4 ? ` and ${pads.length - 4} more` : ''}, which ${pads.length === 1 ? 'is' : 'are'} on another net now` : 'is left on a net with nothing connected to it';
    return { id: `copper/${netId}`, message: `Copper of ${names.get(netId) ?? 'an unknown net'} (${count}) ${why}.`, copper: { tracks: [...tracks], vias: [...vias], zones: [...zones] } };
  });
}

// ── Board to schematic ────────────────────────────────────────────────────

/**
 * Changes a board editor could one day hand back. Each names what it changes by
 * id, so it can go through the same commands and checks as an edit in the
 * schematic. No studio makes these yet.
 */
export type BackAnnotation =
  | { kind: 'reference'; componentId: string; reference: string }
  | { kind: 'package'; componentId: string; packageId: string }
  /** Two pins the part maker states are interchangeable. */
  | { kind: 'pin_swap'; componentId: string; pinIds: readonly [string, string] }
  /** Two identical sections of one part, or of two alike. */
  | { kind: 'section_swap'; first: { componentId: string; unit: number }; second: { componentId: string; unit: number } };

export interface ReverseAnnotation {
  /** What the board asks of the schematic, for a person to look over. It changes nothing. */
  propose(doc: ProjectDocument): Result<BackAnnotation[]>;
}
/** Holds the place. It refuses, rather than answer "nothing to do" without having looked. */
export const reverseAnnotation: ReverseAnnotation = {
  propose: () => err('Taking changes from the board back to the schematic is not built yet.'),
};
