import type { ComponentDefinition, ComponentInstance } from '../components/model';
import { err, ok, type Result } from '../core/result';
import type { Connectivity, Net, PinRef } from './model';
import { assessNetMerge, type MergeDiagnostic, type MergeResolution } from './netMerge';

/**
 * Pure operations on connectivity. Studios change nets only through these,
 * which hold one invariant: a pin belongs to at most one net.
 */

const samePin = (a: PinRef, b: PinRef) => a.componentId === b.componentId && a.pinId === b.pinId;

export const findNetOfPin = (c: Connectivity, pin: PinRef): Net | undefined =>
  c.nets.find((net) => net.pins.some((p) => samePin(p, pin)));

/** Connects a pin to a net, moving it off any net it was on. */
export function connectPin(c: Connectivity, netId: string, pin: PinRef): Result<Connectivity> {
  if (!c.nets.some((net) => net.id === netId)) return err(`Net ${netId} does not exist`);
  const detached = disconnectPin(c, pin);
  return ok({
    ...detached,
    nets: detached.nets.map((net) => (net.id === netId ? { ...net, pins: [...net.pins, pin] } : net)),
  });
}

export function disconnectPin(c: Connectivity, pin: PinRef): Connectivity {
  return {
    ...c,
    nets: c.nets.map((net) =>
      net.pins.some((p) => samePin(p, pin)) ? { ...net, pins: net.pins.filter((p) => !samePin(p, pin)) } : net,
    ),
  };
}

export type MergeResult =
  | { ok: true; value: Connectivity; diagnostics: MergeDiagnostic[] }
  | { ok: false; error: string; diagnostics: MergeDiagnostic[] };

/**
 * Moves every pin of `from` onto `into`, then removes `from`, if the two are
 * electrically compatible (see netMerge.ts). A refusal returns the reasons and
 * leaves `c` as it was. Wires and tracks also name nets: to merge nets in a
 * project, use mergeProjectNets, which moves those references too.
 */
export function mergeNets(c: Connectivity, into: string, from: string, resolution: MergeResolution = {}): MergeResult {
  if (into === from && c.nets.some((net) => net.id === into)) return { ok: true, value: c, diagnostics: [] };
  const assessed = assessNetMerge(c, into, from, resolution);
  if (!assessed.ok) {
    const reasons = assessed.diagnostics.filter((d) => d.level !== 'notice').map((d) => d.message);
    return { ok: false, error: reasons.join(' '), diagnostics: assessed.diagnostics };
  }
  return {
    ok: true,
    diagnostics: assessed.diagnostics,
    value: {
      ...c,
      differentialPairs: assessed.differentialPairs,
      nets: c.nets.filter((net) => net.id !== from).map((net) => (net.id === into ? assessed.net : net)),
    },
  };
}

export function removeComponentPins(c: Connectivity, componentId: string): Connectivity {
  return {
    ...c,
    nets: c.nets.map((net) => ({ ...net, pins: net.pins.filter((p) => p.componentId !== componentId) })),
  };
}

export interface NetlistEntry {
  reference: string;
  value: string;
  definitionId: string;
  /** Net name by pad number. Unconnected pads are absent. */
  pads: Record<string, string>;
}

/** The neutral netlist handed to simulators and exporters, so neither reads project internals. */
export function buildNetlist(
  connectivity: Connectivity,
  components: readonly ComponentInstance[],
  definitions: readonly ComponentDefinition[],
): NetlistEntry[] {
  const definitionById = new Map(definitions.map((d) => [d.id, d]));
  const netByPin = new Map(
    connectivity.nets.flatMap((net) => net.pins.map((p) => [`${p.componentId}/${p.pinId}`, net.name] as const)),
  );
  return components.map((component) => {
    const pads: Record<string, string> = {};
    for (const pin of definitionById.get(component.definitionId)?.pins ?? []) {
      const net = netByPin.get(`${component.id}/${pin.id}`);
      if (net !== undefined) pads[pin.number] = net;
    }
    return { reference: component.reference, value: component.value, definitionId: component.definitionId, pads };
  });
}
