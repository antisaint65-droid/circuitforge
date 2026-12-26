import { voltageRangeSchema } from '../core/electrical';
import { point3Schema, vector3Schema } from '../core/geometry';
import { bool, type Infer, list, num, object, oneOf, optional, positiveInt, record, str } from '../core/schema';
import { characteristicSchema } from './characteristics';
import { provenanceSchema } from './provenance';

/** Electrical pin types: KiCad's set, plus open drain, which KiCad files call open collector. */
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
  'open_drain',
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
  /** Stated only where the type leaves it open, such as a passive pin that is always driven. */
  direction: optional(oneOf('in', 'out', 'both')),
  /** What the pin does, in words. */
  function: optional(str),
  /** Other functions the pin can be switched to, such as "SPI1_SCK". Firmware reads these. */
  alternates: optional(list(str)),
  active: optional(oneOf('high', 'low')),
  /** Drawn with an inversion circle. */
  inverted: optional(bool),
  /** Drawn with a clock mark. */
  clock: optional(bool),
  /** Not drawn on the schematic. It still exists, and still needs its connection. */
  hidden: optional(bool),
  /** Which section of a multi-unit part it belongs to, from 1. Absent means shared by all. */
  unit: optional(positiveInt),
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

/** A 3D model placed on a package's footprint. The file itself is stored once, under its hash. */
export const partModelSchema = object({
  id: str,
  name: str,
  format: oneOf('glb', 'gltf', 'step'),
  /** Absent when a library named a model but its file is not here. */
  sha256: optional(str),
  /** The path another tool used, kept as a clue. Never opened. */
  originalPath: optional(str),
  /** From the footprint's origin at the board surface. Z points away from the board. */
  offset: point3Schema,
  /** Degrees about X, then Y, then Z. */
  rotation: vector3Schema,
  scale: vector3Schema,
  accuracy: oneOf('exact', 'approximate', 'unknown'),
  provenance: provenanceSchema,
});
export type PartModel = Infer<typeof partModelSchema>;

/** One way the part is packaged: its footprint, how pins reach pads, and its body. */
export const partPackageSchema = object({
  id: str,
  /** Such as "SOIC-14". */
  name: str,
  /** Orderable number for this package, when it differs from the part's. */
  partNumber: optional(str),
  footprintRef: optional(str),
  /** Pin id to pad numbers. A pin that is not listed uses the pad with its own number. */
  pads: optional(record(list(str))),
  /** Body size in nanometres. */
  body: optional(object({ length: positiveInt, width: positiveInt, height: optional(positiveInt), provenance: provenanceSchema })),
  models: optional(list(partModelSchema)),
});
export type PartPackage = Infer<typeof partPackageSchema>;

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
  source: oneOf('builtin', 'user', 'kicad', 'imported'),
  symbolRef: optional(str),
  footprintRef: optional(str),
  model3dRef: optional(str),
  datasheetUrl: optional(str),
  specifications: list(specificationSchema),
  simulationModel: optional(object({ kind: oneOf('primitive', 'spice', 'behavioural'), ref: str })),
  manufacturer: optional(str),
  partNumber: optional(str),
  /** The library's finer category, built in or made by the user. `category` stays the broad kind. */
  categoryId: optional(str),
  subcategory: optional(str),
  tags: optional(list(str)),
  datasheets: optional(list(object({ title: str, url: optional(str), revision: optional(str) }))),
  characteristics: optional(list(characteristicSchema)),
  /** The first is the default, and `symbolRef` names it. */
  symbols: optional(list(object({ ref: str, name: str }))),
  /** The first is the default, and `footprintRef` names its footprint. */
  packages: optional(list(partPackageSchema)),
  /** Where the name and number, and the pinout, came from. Ratings, packages and shapes carry their own. */
  /** Named fields from an imported file that have no place of their own here. Kept so nothing is lost. */
  fields: optional(record(str)),
  provenance: optional(object({ identity: optional(provenanceSchema), pins: optional(provenanceSchema) })),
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
  /** In the circuit but never on the board, such as a screw or a cable. Absent means it belongs there. */
  offBoard: optional(bool),
  /** Which of the definition's packages is fitted. Absent means the first. */
  packageId: optional(str),
});
export type ComponentInstance = Infer<typeof componentInstanceSchema>;
