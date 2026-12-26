/**
 * The shared engineering models under one roof. Each is defined next to the
 * code that owns it; this file gives them their public names and gathers their
 * runtime schemas. Import models from here in studios.
 */
import { type ComponentInstance, componentInstanceSchema, pinSchema } from '../components/model';
import { netSchema } from '../connectivity/model';
import { educationalProgressSchema } from '../education/progress';
import { manufacturingJobSchema } from '../manufacturing/model';
import { designRuleSchema } from '../pcb/designRules';
import { layerSchema, type Layer, pcbSchema, traceSchema, viaSchema } from '../pcb/model';
import { type ProjectDocument, projectDocumentSchema } from '../project/model';
import { projectRevisionSchema } from '../project/revision';
import { firmwareImageSchema, simulationResultSchema } from '../records/model';
import { schematicSchema } from '../schematic/model';
import { footprintSchema, padSchema, type SymbolShape, symbolSchema } from '../shapes/model';
import { faultSchema } from '../simulation/fault';
import { guardrailDiagnosticSchema } from '../validation/diagnostic';

export type Project = ProjectDocument;
export type Component = ComponentInstance;
export type BoardLayer = Layer;
/** Named for the drawing, not JavaScript's built-in Symbol. */
export type PartSymbol = SymbolShape;
export type { ComponentDefinition, PartModel, PartPackage, Pin, Specification } from '../components/model';
export type { Characteristic } from '../components/characteristics';
export type { Provenance } from '../components/provenance';
export type { Connectivity, DifferentialPair, ElectricalDomain, Net, NetClass, NetKind, PinRef } from '../connectivity/model';
export type { EducationalProgress } from '../education/progress';
export type { ManufacturingJob } from '../manufacturing/model';
export type { DesignRule } from '../pcb/designRules';
export type { Pcb as PCB, Placement, Trace, Via } from '../pcb/model';
export type { ProjectRevision } from '../project/revision';
export type { FirmwareImage, SimulationResult } from '../records/model';
export type { Schematic } from '../schematic/model';
export type { Footprint, Pad } from '../shapes/model';
export type { Fault } from '../simulation/fault';
export type { GuardrailDiagnostic } from '../validation/diagnostic';

/** Check unknown data with `checkStrict(MODEL_SCHEMAS.Net, data)` from core/schema. */
export const MODEL_SCHEMAS = {
  Project: projectDocumentSchema,
  ProjectRevision: projectRevisionSchema,
  Schematic: schematicSchema,
  PCB: pcbSchema,
  BoardLayer: layerSchema,
  Component: componentInstanceSchema,
  Footprint: footprintSchema,
  Symbol: symbolSchema,
  Pin: pinSchema,
  Net: netSchema,
  Trace: traceSchema,
  Via: viaSchema,
  Pad: padSchema,
  DesignRule: designRuleSchema,
  GuardrailDiagnostic: guardrailDiagnosticSchema,
  SimulationResult: simulationResultSchema,
  Fault: faultSchema,
  FirmwareImage: firmwareImageSchema,
  ManufacturingJob: manufacturingJobSchema,
  EducationalProgress: educationalProgressSchema,
} as const;
