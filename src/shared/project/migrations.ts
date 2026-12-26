import { err, ok, type Result } from '../core/result';
import { checkStrict } from '../core/schema';
import { PROJECT_FORMAT_VERSION, type ProjectDocument, projectDocumentSchema } from './model';

type RawDocument = Record<string, unknown>;

/** `migrations[n]` turns a version n document into version n + 1. Never edit one after release. */
const migrations: Record<number, (doc: RawDocument) => RawDocument> = {
  // 2: electrical constraints on nets, and versions on part definitions. New
  // fields say "not stated" instead of guessing from names such as GND.
  1: (doc) => {
    const connectivity = asObject(doc.connectivity);
    return {
      ...doc,
      connectivity: {
        ...connectivity,
        nets: mapList(connectivity.nets, (net) => ({ ...net, kind: 'unspecified' })),
        domains: [],
        differentialPairs: [],
      },
      definitions: mapList(doc.definitions, (definition) => ({ ...definition, version: 1, specifications: [] })),
    };
  },
  // 3: shapes, extra design rules, faults and manufacturing jobs. All start empty.
  2: (doc) => ({
    ...doc,
    shapes: { symbols: [], footprints: [] },
    designRules: [],
    faults: [],
    manufacturing: { jobs: [] },
  }),
  // 4: library parts. Every new field is optional and absent means not stated, so nothing is added.
  3: (doc) => doc,
  // 5: board corners, appearance and stackup, and up to 12 copper layers. All optional, so again nothing is added.
  4: (doc) => doc,
  // 6: what wires join, junctions, power signs, sheets inside sheets, and the last board update. All optional.
  5: (doc) => doc,
  // 7: which limits and severities the checks use. Nothing is chosen, so the old limits still hold.
  6: (doc) => ({ ...doc, guardrails: { severities: [] } }),
};

// Damaged input passes through unchanged, so the schema check can name the fault.
function asObject(value: unknown): RawDocument {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as RawDocument) : {};
}
function mapList(value: unknown, change: (item: RawDocument) => RawDocument): unknown {
  return Array.isArray(value) ? value.map((item: unknown) => (typeof item === 'object' && item !== null ? change(item as RawDocument) : item)) : value;
}

/** True when stored data predates this version of the app. */
export const needsMigration = (raw: unknown): boolean =>
  typeof raw === 'object' && raw !== null && Number((raw as RawDocument).formatVersion) < PROJECT_FORMAT_VERSION;

/** The only way untrusted data (storage, imports) becomes a ProjectDocument. */
export function readProjectDocument(
  input: unknown,
  steps = migrations,
  currentVersion = PROJECT_FORMAT_VERSION,
): Result<ProjectDocument> {
  if (typeof input !== 'object' || input === null) return err('This is not a CircuitForge project.');
  let doc = input as RawDocument;
  const from = doc.formatVersion;
  if (!Number.isSafeInteger(from) || (from as number) < 1) return err('This is not a CircuitForge project.');
  if ((from as number) > currentVersion) {
    return err('This project was made with a newer version of CircuitForge. Update the app to open it.');
  }
  for (let version = from as number; version < currentVersion; version++) {
    const step = steps[version];
    if (!step) return err(`No upgrade path from project format ${version}.`);
    try {
      doc = { ...step(doc), formatVersion: version + 1 };
    } catch {
      return err(`The project data is damaged and could not be upgraded from format ${version}.`);
    }
  }
  const parsed = checkStrict(projectDocumentSchema, doc);
  if (parsed.ok) return ok(parsed.value);
  const more = parsed.error.length > 1 ? ` (and ${parsed.error.length - 1} more)` : '';
  return err(`The project data is damaged: ${parsed.error[0]}${more}`);
}
