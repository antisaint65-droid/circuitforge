import { componentDefinitionSchema, componentInstanceSchema } from '../components/model';
import { connectivitySchema } from '../connectivity/model';
import { newId } from '../core/id';
import { type Infer, int, list, object, oneOf, optional, positiveInt, str } from '../core/schema';
import { mm } from '../core/units';
import { firmwareSchema } from '../firmware/model';
import { mechanicalSchema } from '../mechanical/model';
import { manufacturingSchema } from '../manufacturing/model';
import { designRuleSchema } from '../pcb/designRules';
import { createLayers, pcbSchema } from '../pcb/model';
import { schematicSchema } from '../schematic/model';
import { shapesSchema } from '../shapes/model';
import { guardrailsSchema } from '../validation/guardrails';
import { faultSchema } from '../simulation/fault';
import { simulationSchema } from '../simulation/model';

/** Raise this with every breaking change, and add a step to migrations.ts. */
export const PROJECT_FORMAT_VERSION = 7;

/**
 * The project document: one identity and one set of data that every studio
 * reads. Each design slice below has exactly one owning module in shared/.
 */
export const projectDocumentSchema = object({
  formatVersion: positiveInt,
  id: str,
  /** Goes up by one with each save. Used to detect a second tab editing the same project. */
  revision: int,
  name: str,
  description: str,
  createdAt: int,
  updatedAt: int,
  settings: object({
    /** Absent means "follow the app setting". */
    units: optional(oneOf('mm', 'mil')),
  }),
  definitions: list(componentDefinitionSchema),
  components: list(componentInstanceSchema),
  connectivity: connectivitySchema,
  schematic: schematicSchema,
  pcb: pcbSchema,
  simulation: simulationSchema,
  firmware: firmwareSchema,
  mechanical: mechanicalSchema,
  shapes: shapesSchema,
  /** Extra limits. The board-wide ones are in `pcb.designRules`. */
  designRules: list(designRuleSchema),
  faults: list(faultSchema),
  manufacturing: manufacturingSchema,
  /** Which limits and severities the checks use for this design. */
  guardrails: guardrailsSchema,
});
export type ProjectDocument = Infer<typeof projectDocumentSchema>;

export const DESIGN_SLICES = [
  'definitions',
  'components',
  'connectivity',
  'schematic',
  'pcb',
  'simulation',
  'firmware',
  'mechanical',
  'shapes',
  'designRules',
  'faults',
  'manufacturing',
  'guardrails',
] as const;
/** A part of the project a studio may be granted write access to. */
export type DesignSlice = (typeof DESIGN_SLICES)[number];

/** What lists need, stored separately so the Hub never loads whole designs. */
export interface ProjectSummary {
  id: string;
  name: string;
  description: string;
  createdAt: number;
  updatedAt: number;
  lastOpenedAt: number;
  componentCount: number;
  netCount: number;
}

export const summarize = (doc: ProjectDocument, lastOpenedAt: number): ProjectSummary => ({
  id: doc.id,
  name: doc.name,
  description: doc.description,
  createdAt: doc.createdAt,
  updatedAt: doc.updatedAt,
  lastOpenedAt,
  componentCount: doc.components.length,
  netCount: doc.connectivity.nets.length,
});

/** Thrown when something tries to store data that is not a sound project. Nothing is written. */
export class InvalidProjectError extends Error {
  constructor(readonly issues: string[]) {
    const more = issues.length > 1 ? ` (and ${issues.length - 1} more)` : '';
    super(`The project was not saved because its data is not valid: ${issues[0] ?? 'unknown problem'}${more}`);
    this.name = 'InvalidProjectError';
  }
}

export const newProjectId = (): string => newId('prj');

export function createProjectDocument(input: { name: string; description?: string }, now = Date.now()): ProjectDocument {
  return {
    formatVersion: PROJECT_FORMAT_VERSION,
    id: newProjectId(),
    revision: 0,
    name: input.name.trim() || 'Untitled project',
    description: input.description?.trim() ?? '',
    createdAt: now,
    updatedAt: now,
    settings: {},
    definitions: [],
    components: [],
    connectivity: {
      nets: [],
      netClasses: [
        {
          id: 'default',
          name: 'Default',
          trackWidth: mm(0.25),
          clearance: mm(0.2),
          viaDiameter: mm(0.6),
          viaDrill: mm(0.3),
        },
      ],
      domains: [],
      differentialPairs: [],
    },
    schematic: { sheets: [{ id: 'root', name: 'Main', symbols: [], wires: [], labels: [] }] },
    pcb: {
      layers: createLayers(2),
      thickness: mm(1.6),
      outline: [],
      designRules: {
        minTrackWidth: mm(0.15),
        minClearance: mm(0.15),
        minViaDrill: mm(0.3),
        minEdgeClearance: mm(0.3),
      },
      footprints: [],
      tracks: [],
      vias: [],
      zones: [],
    },
    simulation: { setups: [] },
    firmware: { targets: [], files: [], pinMappings: [] },
    mechanical: { enclosure: null, mountingHoles: [] },
    shapes: { symbols: [], footprints: [] },
    designRules: [],
    faults: [],
    manufacturing: { jobs: [] },
    guardrails: { severities: [] },
  };
}
