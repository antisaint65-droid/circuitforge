import type { ComponentDefinition, ComponentInstance, Pin } from '../components/model';
import type { Connectivity, PinRef } from './model';
import { findNetOfPin } from './operations';

/**
 * Decides whether a pin may join a net. Position plays no part: nothing here
 * can see a schematic or a board, so parts that touch are still not connected.
 */

export type ConnectionDecision = 'move' | 'second_driver' | 'voltage' | 'merge';

export interface ConnectionDiagnostic {
  code:
    | 'net-missing'
    | 'pin-missing'
    | 'no-connect-pin'
    | 'power-ground-short'
    | 'already-connected-elsewhere'
    | 'second-driver'
    | 'voltage-outside-pin-limits'
    | 'joins-two-nets';
  /** `blocking` cannot be approved. `needs_decision` proceeds once `decision` is approved. */
  level: 'blocking' | 'needs_decision';
  message: string;
  decision?: ConnectionDecision;
  /** For `joins-two-nets`: either name may be kept. */
  netIds?: string[];
}

export interface ConnectionContext {
  connectivity: Connectivity;
  components: readonly ComponentInstance[];
  definitions: readonly ComponentDefinition[];
}

const drives = (pin: Pin) => pin.type === 'output' || pin.type === 'power_out';

/** By id, made once for each list. Only for a frozen one: any other could change under it. The first of two with one id wins, as in a search. */
const byId = new WeakMap<readonly { id: string }[], Map<string, { id: string }>>();
function withId<T extends { id: string }>(list: readonly T[], id: string | undefined): T | undefined {
  if (id === undefined) return undefined;
  if (!Object.isFrozen(list)) return list.find((item) => item.id === id);
  let index = byId.get(list) as Map<string, T> | undefined;
  if (!index) {
    index = new Map();
    for (const item of list) if (!index.has(item.id)) index.set(item.id, item);
    byId.set(list, index);
  }
  return index.get(id);
}

export function findPin(context: Omit<ConnectionContext, 'connectivity'>, ref: PinRef): { label: string; pin: Pin } | null {
  const component = withId(context.components, ref.componentId);
  const pin = withId(context.definitions, component?.definitionId)?.pins.find((p) => p.id === ref.pinId);
  return component && pin ? { label: `${component.reference} pin ${pin.number}`, pin } : null;
}

export function assessConnection(
  context: ConnectionContext,
  netId: string,
  ref: PinRef,
  approved: readonly ConnectionDecision[] = [],
): ConnectionDiagnostic[] {
  const net = context.connectivity.nets.find((n) => n.id === netId);
  if (!net) return [{ code: 'net-missing', level: 'blocking', message: 'That net does not exist.' }];
  const found = findPin(context, ref);
  if (!found) return [{ code: 'pin-missing', level: 'blocking', message: 'That pin does not exist.' }];
  const { label, pin } = found;

  const current = findNetOfPin(context.connectivity, ref);
  if (current?.id === netId) return [];
  const problems: ConnectionDiagnostic[] = [];
  const ask = (decision: ConnectionDecision, code: ConnectionDiagnostic['code'], message: string) => {
    if (!approved.includes(decision)) problems.push({ code, level: 'needs_decision', message, decision });
  };

  if (pin.type === 'no_connect') {
    problems.push({ code: 'no-connect-pin', level: 'blocking', message: `${label} must be left unconnected.` });
  }
  const others = net.pins.flatMap((p) => findPin(context, p) ?? []);
  if (pin.role) {
    const opposite = pin.role === 'power' ? 'ground' : 'power';
    const clash = others.find((o) => o.pin.role === opposite);
    if (net.kind === opposite || clash) {
      problems.push({
        code: 'power-ground-short',
        level: 'blocking',
        message: `${label} is ${pin.role} and ${clash ? clash.label : net.name} is ${opposite}. Joining them is a short circuit.`,
      });
    }
  }
  const driver = drives(pin) && others.find((o) => drives(o.pin));
  if (driver) ask('second_driver', 'second-driver', `${label} and ${driver.label} would both drive ${net.name}.`);

  const { nominalVoltage: volts } = net;
  if (pin.voltageRange && volts !== undefined && (volts < pin.voltageRange.min || volts > pin.voltageRange.max)) {
    ask(
      'voltage',
      'voltage-outside-pin-limits',
      `${net.name} is ${volts} V, and ${label} allows ${pin.voltageRange.min} V to ${pin.voltageRange.max} V.`,
    );
  }
  if (current) ask('move', 'already-connected-elsewhere', `${label} is on ${current.name}. Connecting it here takes it off that net.`);
  return problems;
}

export interface UnconnectedPin extends PinRef {
  label: string;
  /** True when leaving it open is a design mistake. */
  required: boolean;
}

/** Pins that reach no other pin. A net with one pin on it connects nothing. */
export function findUnconnectedPins({ connectivity, components, definitions }: ConnectionContext): UnconnectedPin[] {
  const connected = new Set(
    connectivity.nets.filter((n) => n.pins.length > 1).flatMap((n) => n.pins.map((p) => `${p.componentId}/${p.pinId}`)),
  );
  const byId = new Map(definitions.map((d) => [d.id, d]));
  return components.flatMap((component) =>
    (byId.get(component.definitionId)?.pins ?? [])
      .filter((pin) => pin.type !== 'no_connect' && !connected.has(`${component.id}/${pin.id}`))
      .map((pin) => ({
        componentId: component.id,
        pinId: pin.id,
        label: `${component.reference} pin ${pin.number} (${pin.name})`,
        required: pin.required && !component.doNotPopulate,
      })),
  );
}
