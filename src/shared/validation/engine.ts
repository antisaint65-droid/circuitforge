import type { ProjectDocument } from '../project/model';
import type { Finding, Rule, Severity, ValidationReport } from './model';
import { CORE_RULES } from './rules';

/** Shown with every report, whatever it found. */
export const COVERAGE_NOTE =
  'These checks catch some mistakes, not all. Passing them does not show that a design is safe, correct or ready to build.';

const RANK: Record<Severity, number> = { error: 0, warning: 1, info: 2 };

/**
 * Takes a project and nothing else. There is deliberately no settings or
 * education argument: no preference can switch an engineering warning off.
 */
export const validateProject = (doc: ProjectDocument, rules: readonly Rule[] = CORE_RULES): ValidationReport => runRules(doc, rules);

export function runRules<Doc>(doc: Doc, rules: readonly Rule<Doc>[]): ValidationReport {
  const findings: Finding[] = [];
  const failedRules: string[] = [];
  for (const rule of rules) {
    try {
      for (const hit of rule.check(doc)) {
        findings.push({
          ruleId: rule.id,
          domain: rule.domain,
          severity: rule.severity,
          assessment: rule.assessment,
          explanation: rule.explanation,
          ...(rule.remedy !== undefined && { remedy: rule.remedy }),
          ...hit,
        });
      }
    } catch {
      failedRules.push(rule.id);
    }
  }
  findings.sort((a, b) => RANK[a.severity] - RANK[b.severity]);
  const count = (severity: Severity) => findings.filter((f) => f.severity === severity).length;
  return { findings, failedRules, counts: { error: count('error'), warning: count('warning'), info: count('info') } };
}
