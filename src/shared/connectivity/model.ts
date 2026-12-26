import { voltageRangeSchema } from '../core/electrical';
import { bool, type Infer, list, num, object, oneOf, optional, positiveInt, str } from '../core/schema';

/** A pin on a placed component: the one address every studio uses for a connection point. */
export const pinRefSchema = object({ componentId: str, pinId: str });
export type PinRef = Infer<typeof pinRefSchema>;

export const netClassSchema = object({
  id: str,
  name: str,
  trackWidth: positiveInt,
  clearance: positiveInt,
  viaDiameter: positiveInt,
  viaDrill: positiveInt,
});
export type NetClass = Infer<typeof netClassSchema>;

/** What a net is for. `unspecified` means nobody has said, so checks must not assume. */
export const netKindSchema = oneOf('unspecified', 'signal', 'power', 'ground');
export type NetKind = Infer<typeof netKindSchema>;

/** A part of the circuit with its own reference, such as the mains side of an isolated supply. */
export const electricalDomainSchema = object({
  id: str,
  name: str,
  /** True when a safety or noise barrier separates it from the other domains. */
  isolated: bool,
  /** The voltage its supply is meant to have, in volts. Absent means not stated. */
  nominalVoltage: optional(num),
  /** What every net in it must stay within. */
  voltageRange: optional(voltageRangeSchema),
});
export type ElectricalDomain = Infer<typeof electricalDomainSchema>;

export const differentialPairSchema = object({ id: str, name: str, positiveNetId: str, negativeNetId: str });
export type DifferentialPair = Infer<typeof differentialPairSchema>;

export type { VoltageRange } from '../core/electrical';

/**
 * An electrical node. `pins` is the source of truth for what is connected.
 * Schematic wires and PCB tracks draw or realise a net; they never define one.
 */
export const netSchema = object({
  id: str,
  name: str,
  netClassId: str,
  pins: list(pinRefSchema),
  kind: netKindSchema,
  /** Expected voltage relative to ground, in volts. Drives safety checks. */
  nominalVoltage: optional(num),
  /** The limits this net must stay within, set by the parts on it. Not a prediction. */
  voltageRange: optional(voltageRangeSchema),
  /** The most current it is expected to carry, in amps, as entered by a person. Never calculated. */
  maxCurrent: optional(num),
  /** Absent means the domain has not been stated. */
  domainId: optional(str),
  /** The app made up its name. Naming it, or joining it to a named net, settles the matter. */
  autoNamed: optional(bool),
});
export type Net = Infer<typeof netSchema>;

export const connectivitySchema = object({
  nets: list(netSchema),
  netClasses: list(netClassSchema),
  domains: list(electricalDomainSchema),
  differentialPairs: list(differentialPairSchema),
});
export type Connectivity = Infer<typeof connectivitySchema>;
