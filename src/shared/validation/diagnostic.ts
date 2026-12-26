import { type Infer, int, list, object, oneOf, positiveInt, str } from '../core/schema';
import type { ProjectDocument } from '../project/model';
import type { ValidationReport } from './model';

export const DIAGNOSTIC_SCHEMA_VERSION = 1;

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
  assessment: oneOf('definite', 'heuristic'),
  message: str,
  explanation: str,
  subjects: list(
    object({
      kind: oneOf('component', 'net', 'net_class', 'definition', 'track', 'via', 'pad', 'differential_pair', 'item'),
      id: str,
      label: str,
    }),
  ),
});
export type GuardrailDiagnostic = Infer<typeof guardrailDiagnosticSchema>;

export function toDiagnostics(
  project: Pick<ProjectDocument, 'id' | 'revision'>,
  report: ValidationReport,
  now = Date.now(),
): GuardrailDiagnostic[] {
  const seen = new Map<string, number>();
  return report.findings.map((finding) => {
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
}
