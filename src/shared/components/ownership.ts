import type { Connectivity, PinRef } from '../connectivity/model';
import { sameData } from '../core/immutable';
import { err, ok, type Result } from '../core/result';
import type { ComponentDefinition, ComponentInstance, Pin } from './model';

/**
 * Who owns a component definition:
 *
 * - A library owns its published versions, and a published version never changes.
 * - A project owns copies of the versions it uses, one per component id.
 * - A copy changes only through `applyDefinitionUpdate`, on request, after the
 *   effect on connected pins is known. Nothing here runs by itself.
 */

/**
 * A library symbol or footprint is named by its permanent id and its version:
 * `fp-abc@2`. Version 3 is therefore a different shape, and nothing that
 * names version 2 can change by surprise.
 */
export const shapeRef = (base: string, version: number): string => `${base}@${version}`;
export const isLibraryRef = (ref: string | undefined): boolean => ref !== undefined && /@\d+$/.test(ref);
export const shapeBase = (ref: string): string => ref.replace(/@\d+$/, '');

/** Adds a library definition to a project's copies, or keeps the copy already there. */
export function embedDefinition(
  owned: readonly ComponentDefinition[],
  published: ComponentDefinition,
): Result<{ definitions: ComponentDefinition[]; keptVersion: number | null }> {
  const result = embedVersioned(owned, published);
  return result.ok ? ok({ definitions: result.value.items, keptVersion: result.value.keptVersion }) : result;
}

/** The same rule for anything published in versions: definitions, symbols and footprints. */
export function embedVersioned<T extends { id: string; version: number; name: string }>(
  owned: readonly T[],
  published: T,
): Result<{ items: T[]; keptVersion: number | null }> {
  const existing = owned.find((d) => d.id === published.id);
  if (!existing) return ok({ items: [...owned, structuredClone(published)], keptVersion: null });
  if (existing.version === published.version && !sameData(existing, published)) {
    return err(`${published.name} version ${published.version} differs from the copy in this project. A changed part needs a new version number.`);
  }
  return ok({
    items: [...owned],
    keptVersion: existing.version === published.version ? null : existing.version,
  });
}

/** Copies whose content changed while the version number did not. Transactions refuse these. */
export function findSilentChanges<T extends { id: string; version: number }>(before: readonly T[], after: readonly T[]): T[] {
  if (before === after) return [];
  const old = new Map(before.map((d) => [d.id, d]));
  return after.filter((d) => {
    const previous = old.get(d.id);
    return previous !== undefined && previous.version === d.version && !sameData(previous, d);
  });
}

export interface DefinitionUpdatePlan {
  componentId: string;
  fromVersion: number;
  toVersion: number;
  /** Placed parts that would change. */
  affectedInstanceIds: string[];
  /** Pins that keep their id but change number, name or type. Review these against the datasheet. */
  changedPins: { before: Pin; after: Pin }[];
  /** Pins in use that the new version does not have. Each needs an entry in `pinMap`. */
  unmappedPinIds: string[];
}

/** Old pin id to new pin id, for pins the new version renamed. */
export type PinMap = Readonly<Record<string, string>>;

/** Anything about a pin that could change what it may be wired to. */
const samePin = (a: Pin, b: Pin) => (['number', 'name', 'type', 'role', 'active', 'unit', 'voltageRange'] as const).every((key) => sameData(a[key], b[key]));

export function planDefinitionUpdate(
  project: { definitions: readonly ComponentDefinition[]; components: readonly ComponentInstance[]; connectivity: Connectivity },
  published: ComponentDefinition,
  usedPins: readonly PinRef[] = project.connectivity.nets.flatMap((net) => net.pins),
): Result<DefinitionUpdatePlan> {
  const current = project.definitions.find((d) => d.id === published.id);
  if (!current) return err(`This project does not use ${published.name}.`);
  if (published.version === current.version) return err(`This project already has version ${current.version} of ${published.name}.`);
  const affected = new Set(project.components.filter((c) => c.definitionId === current.id).map((c) => c.id));
  const next = new Map(published.pins.map((pin) => [pin.id, pin]));
  const inUse = new Set(usedPins.filter((ref) => affected.has(ref.componentId)).map((ref) => ref.pinId));
  return ok({
    componentId: current.id,
    fromVersion: current.version,
    toVersion: published.version,
    affectedInstanceIds: [...affected],
    changedPins: current.pins.flatMap((before) => {
      const after = next.get(before.id);
      return after && !samePin(before, after) ? [{ before, after }] : [];
    }),
    unmappedPinIds: [...inUse].filter((id) => !next.has(id)),
  });
}

/** Replaces a project's copy and moves connected pins. Refuses to drop a connection. */
export function applyDefinitionUpdate(
  project: { definitions: ComponentDefinition[]; components: ComponentInstance[]; connectivity: Connectivity },
  published: ComponentDefinition,
  pinMap: PinMap = {},
): Result<{ definitions: ComponentDefinition[]; connectivity: Connectivity; movePin: (ref: PinRef) => PinRef }> {
  const plan = planDefinitionUpdate(project, published);
  if (!plan.ok) return plan;
  const available = new Set(published.pins.map((pin) => pin.id));
  const target = (pinId: string) => (Object.hasOwn(pinMap, pinId) ? pinMap[pinId]! : pinId);

  const oldPins = project.definitions.find((d) => d.id === published.id)!.pins;
  const unknown = Object.entries(pinMap).filter(([from, to]) => !oldPins.some((p) => p.id === from) || !available.has(to));
  if (unknown.length) return err(`The pin map names pins that do not exist: ${unknown.map((pair) => pair.join(' to ')).join(', ')}.`);
  const lost = plan.value.unmappedPinIds.filter((id) => !available.has(target(id)));
  if (lost.length) return err(`Connected pins are missing from version ${published.version}: ${lost.join(', ')}. Say where each one goes.`);

  const affected = new Set(plan.value.affectedInstanceIds);
  const stranded = project.components.filter((c) => affected.has(c.id) && c.packageId !== undefined && !published.packages?.some((p) => p.id === c.packageId));
  if (stranded.length) return err(`Version ${published.version} no longer has the package used by ${stranded.map((c) => c.reference).join(', ')}.`);
  const movePin = (ref: PinRef): PinRef => (affected.has(ref.componentId) ? { ...ref, pinId: target(ref.pinId) } : ref);
  const used = project.connectivity.nets.flatMap((net) => net.pins).map(movePin).map((p) => `${p.componentId}/${p.pinId}`);
  if (new Set(used).size !== used.length) return err('The pin map sends two connected pins to the same place.');

  return ok({
    definitions: project.definitions.map((d) => (d.id === published.id ? structuredClone(published) : d)),
    connectivity: {
      ...project.connectivity,
      nets: project.connectivity.nets.map((net) => ({ ...net, pins: net.pins.map(movePin) })),
    },
    movePin,
  });
}
