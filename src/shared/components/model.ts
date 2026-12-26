import { voltageRangeSchema } from '../core/electrical';
import { bool, type Infer, list, num, object, oneOf, optional, positiveInt, record, str } from '../core/schema';

/** Electrical pin types, matching KiCad's set so symbols can round-trip. */
export const pinTypeSchema = oneOf(
  'input',
  'output',
  'bidirectional',
  'tri_state',
  'passive',
  'free',
  'unspecified',
  'power_in',
  'power_out',
  'open_collector',
  'open_emitter',
  'no_connect',
);
export type PinType = Infer<typeof pinTypeSchema>;

export const pinSchema = object({
  /** Stable within the definition. Nets refer to this, not to the printed number. */
  id: str,
  /** Pad number printed on the package: "1", "A4", "EP". */
  number: str,
  name: str,
  type: pinTypeSchema,
  /** True when leaving the pin unconnected is a design mistake. */
  required: bool,
  /** Set for supply and ground pins. Absent means it was not stated, never that it does not matter. */
  role: optional(oneOf('power', 'ground')),
  /** The voltage this pin tolerates, relative to ground, from its datasheet. */
  voltageRange: optional(voltageRangeSchema),
});
export type Pin = Infer<typeof pinSchema>;

export const componentCategorySchema = oneOf(
  'passive',
  'semiconductor',
  'integrated_circuit',
  'connector',
  'electromechanical',
  'power',
  'module',
  'other',
);

/**
 * One figure about a part, with where it came from. `estimated` must never be
 * presented as fact, and `manufacturer` should name its document in `source`.
 */
export const specificationSchema = object({
  /** Such as "Forward voltage" or "Maximum collector current". */
  name: str,
  value: num,
  unit: str,
  basis: oneOf('manufacturer', 'user', 'estimated'),
  source: optional(str),
  /** Test conditions, such as "at 20 mA, 25 °C". */
  conditions: optional(str),
});
export type Specification = Infer<typeof specificationSchema>;

/**
 * What a part is. A project owns copies of the definitions it uses, so it opens
 * the same everywhere. See components/ownership.ts for how copies change.
 */
export const componentDefinitionSchema = object({
  /** The library component's id. The same in every version of it. */
  id: str,
  /** A published version never changes. Any change of content takes a new number. */
  version: positiveInt,
  name: str,
  description: str,
  category: componentCategorySchema,
  /** Reference designator prefix: R, C, U, J. */
  referencePrefix: str,
  pins: list(pinSchema),
  source: oneOf('builtin', 'user', 'kicad'),
  symbolRef: optional(str),
  footprintRef: optional(str),
  model3dRef: optional(str),
  datasheetUrl: optional(str),
  specifications: list(specificationSchema),
  simulationModel: optional(object({ kind: oneOf('primitive', 'spice', 'behavioural'), ref: str })),
});
export type ComponentDefinition = Infer<typeof componentDefinitionSchema>;

/** One placed use of a definition. Schematic symbols and PCB footprints both point here. */
export const componentInstanceSchema = object({
  id: str,
  definitionId: str,
  reference: str,
  /** `value` and `parameters` are what the designer typed, never manufacturer data. */
  value: str,
  parameters: record(str),
  doNotPopulate: bool,
});
export type ComponentInstance = Infer<typeof componentInstanceSchema>;
