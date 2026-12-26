import { bytes, floats, type Infer, int, list, object, oneOf, positiveInt, str } from '../core/schema';

/**
 * Large outputs made from a project: simulation results and built firmware.
 * They live beside the project, not in it, so saves and backups stay small.
 * Each can be made again from the revision it names. Backups leave them out.
 */
export const RECORD_SCHEMA_VERSION = 1;

const recordBase = {
  schemaVersion: positiveInt,
  id: str,
  projectId: str,
  /** The saved revision this came from. If the project has moved on, the record is out of date. */
  projectRevision: int,
  createdAt: int,
  updatedAt: int,
};

export const simulationResultSchema = object({
  ...recordBase,
  kind: oneOf('simulation_result'),
  setupId: str,
  engineId: str,
  engineVersion: str,
  /** Ids of the faults that were switched on. */
  faultIds: list(str),
  axis: object({ name: str, unit: str, values: floats }),
  traces: list(object({ probeId: str, unit: str, values: floats })),
  /** Convergence trouble and missing models are reported, never hidden. */
  warnings: list(str),
});
export type SimulationResult = Infer<typeof simulationResultSchema>;

export const firmwareImageSchema = object({
  ...recordBase,
  kind: oneOf('firmware_image'),
  targetId: str,
  platform: str,
  toolchainId: str,
  format: oneOf('hex', 'bin', 'uf2', 'elf'),
  data: bytes,
  /** Lower-case hex. Compare before flashing. */
  sha256: str,
});
export type FirmwareImage = Infer<typeof firmwareImageSchema>;

export const RECORD_SCHEMAS = { simulation_result: simulationResultSchema, firmware_image: firmwareImageSchema } as const;
export type RecordKind = keyof typeof RECORD_SCHEMAS;
export type RecordOf<K extends RecordKind> = Infer<(typeof RECORD_SCHEMAS)[K]>;
