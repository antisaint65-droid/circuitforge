import type { ComponentDefinition, ComponentInstance, PartPackage, Pin } from './model';

/** The package a placed part uses, or the default when it names none. */
export function packageOf(definition: ComponentDefinition, packageId?: string): PartPackage | undefined {
  return packageId === undefined ? definition.packages?.[0] : definition.packages?.find((p) => p.id === packageId);
}

/** Parts saved before packages existed name one footprint directly. */
export const footprintRefOf = (definition: ComponentDefinition, instance?: Pick<ComponentInstance, 'packageId'>): string | undefined =>
  definition.packages?.length ? packageOf(definition, instance?.packageId)?.footprintRef : definition.footprintRef;

export const padNumbersOf = (pin: Pick<Pin, 'id' | 'number'>, chosen?: PartPackage): readonly string[] =>
  chosen?.pads && Object.hasOwn(chosen.pads, pin.id) ? chosen.pads[pin.id]! : [pin.number];

/** Pad number to pin. A stated mapping wins over a matching number. */
export function pinsByPad(definition: ComponentDefinition, chosen?: PartPackage): Map<string, Pin> {
  const found = new Map<string, Pin>();
  const stated = (pin: Pin) => chosen?.pads !== undefined && Object.hasOwn(chosen.pads, pin.id);
  for (const pin of [...definition.pins].sort((a, b) => Number(stated(b)) - Number(stated(a)))) {
    for (const pad of padNumbersOf(pin, chosen)) if (!found.has(pad)) found.set(pad, pin);
  }
  return found;
}

const BY_TYPE: Partial<Record<Pin['type'], 'in' | 'out' | 'both'>> = {
  input: 'in',
  power_in: 'in',
  output: 'out',
  power_out: 'out',
  tri_state: 'out',
  open_collector: 'out',
  open_emitter: 'out',
  open_drain: 'out',
  bidirectional: 'both',
};
/** Which way signals go. Null when nothing says. */
export const pinDirection = (pin: Pick<Pin, 'type' | 'direction'>): 'in' | 'out' | 'both' | null => pin.direction ?? BY_TYPE[pin.type] ?? null;
export const directionFromType = (type: Pin['type']) => BY_TYPE[type] ?? null;

/** Pins firmware can use, with every name they go by. */
export const firmwarePins = (definition: ComponentDefinition) =>
  definition.pins
    .filter((pin) => pin.role === undefined && !['power_in', 'power_out', 'no_connect'].includes(pin.type))
    .map((pin) => ({ pinId: pin.id, number: pin.number, name: pin.name, direction: pinDirection(pin), functions: [pin.name, ...(pin.alternates ?? [])] }));
