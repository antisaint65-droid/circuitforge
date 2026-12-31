import { pointSchema } from '../core/geometry';
import { type Infer, int, list, object, oneOf, optional, positiveInt, str } from '../core/schema';
import type { ProjectDocument } from '../project/model';
import type { ValidationReport } from './model';

export const DIAGNOSTIC_SCHEMA_VERSION = 2;

const subjectSchema = object({
  kind: oneOf('component', 'net', 'net_class', 'definition', 'track', 'via', 'pad', 'differential_pair', 'item'),
  id: str,
  label: str,
});

/** A finding tied to the project state it came from, for studios to show, compare and highlight. */
export const guardrailDiagnosticSchema = object({
  schemaVersion: positiveInt,
  /** The same problem on the same objects keeps its id between runs. */
  id: str,
  projectId: str,
  projectRevision: int,
  detectedAt: int,
  ruleId: str,
  domain: oneOf('integrity', 'erc', 'drc', 'safety'),
  severity: oneOf('error', 'warning', 'info'),
  assessment: oneOf('definite', 'heuristic', 'unverified'),
  message: str,
  explanation: str,
  title: optional(str),
  why: optional(str),
  remedy: optional(str),
  subjects: list(subjectSchema),
  affects: optional(object({ components: list(subjectSchema), nets: list(subjectSchema) })),
  places: optional(
    list(
      object({
        view: oneOf('schematic', 'board'),
        at: pointSchema,
        sheetId: optional(str),
        sheet: optional(str),
        symbolId: optional(str),
        layerId: optional(str),
        layer: optional(str),
        componentId: optional(str),
      }),
    ),
  ),
});
export type GuardrailDiagnostic = Infer<typeof guardrailDiagnosticSchema>;

export function toDiagnostics(
  project: Pick<ProjectDocument, 'id' | 'revision'>,
  report: ValidationReport,
  now = Date.now(),
): GuardrailDiagnostic[] {
  const seen = new Map<string, number>();
  const diagnostics = report.findings.map((finding): GuardrailDiagnostic => {
    const base = `${finding.ruleId}:${finding.subjects.map((s) => `${s.kind}/${s.id}`).join('+')}`;
    // One rule can report the same object twice, such as two loose pins on one part.
    const repeat = seen.get(base) ?? 0;
    seen.set(base, repeat + 1);
    return {
      schemaVersion: DIAGNOSTIC_SCHEMA_VERSION,
      id: repeat ? `${base}#${repeat + 1}` : base,
      projectId: project.id,
      projectRevision: project.revision,
      detectedAt: now,
      ...finding,
    };
  });
  if (!report.failedRules.length) return diagnostics;
  // A list with a silent gap would read as a clean result.
  const n = report.failedRules.length;
  return [
    ...diagnostics,
    {
      schemaVersion: DIAGNOSTIC_SCHEMA_VERSION,
      id: 'checks-incomplete',
      projectId: project.id,
      projectRevision: project.revision,
      detectedAt: now,
      ruleId: 'checks-incomplete',
      domain: 'integrity',
      severity: 'warning',
      assessment: 'unverified',
      title: 'Some checks did not run',
      message: `${n} ${n === 1 ? 'check' : 'checks'} did not run, so what ${n === 1 ? 'it looks' : 'they look'} for was not judged: ${report.failedRules.join(', ')}.`,
      explanation: 'Reported when a check fails or has to be stopped before it finishes.',
      remedy: 'Run the checks again. If it keeps happening, look for these problems yourself.',
      subjects: [],
    },
  ];
}
