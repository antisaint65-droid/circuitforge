import type { ProjectDocument } from '../project/model';
import { createLocator } from './locate';
import { type Finding, isLocked, type ProjectRule, type Rule, type Severity, type ValidationReport } from './model';
import { CORE_RULES } from './rules';

/** Shown with every report, whatever it found. */
export const COVERAGE_NOTE =
  'These checks catch some mistakes, not all. Passing them does not show that a design is safe, correct or ready to build.';

const RANK: Record<Severity, number> = { error: 0, warning: 1, info: 2 };

/**
 * Takes a project and nothing else. There is deliberately no settings or
 * education argument: no preference can switch an engineering warning off.
 * What the project itself asks for is read from the project, and locked rules
 * do not listen to that either.
 */
export function validateProject(doc: ProjectDocument, rules: readonly Rule[] = CORE_RULES, onQuick?: (report: ValidationReport) => void): ValidationReport {
  const all = rules as readonly (Rule & Partial<ProjectRule>)[];
  if (!onQuick) return describe(doc, all, runRules(doc, all));
  const quick = runRules(doc, all.filter((r) => !r.heavy));
  onQuick({ ...describe(doc, all, quick), partial: true });
  const slow = runRules(doc, all.filter((r) => r.heavy));
  // In the rules' own order, so the answer is the same however it was reached.
  const order = new Map(all.map((r, i) => [r.id, i]));
  const findings = [...quick.findings, ...slow.findings].sort((a, b) => order.get(a.ruleId)! - order.get(b.ruleId)!);
  return describe(doc, all, { ...tally(findings), failedRules: all.map((r) => r.id).filter((id) => quick.failedRules.includes(id) || slow.failedRules.includes(id)) });
}

const HEAVY = new Set(CORE_RULES.filter((r) => r.heavy).map((r) => r.id));
/**
 * What to show while the board checks for the newest design are still running:
 * its quick findings, with the last known board findings. Still marked partial.
 */
export function carryOver(quick: ValidationReport, older: ValidationReport): ValidationReport {
  return { ...quick, ...tally([...quick.findings, ...older.findings.filter((f) => HEAVY.has(f.ruleId))]) };
}

/** Applies the project's own severities, then says where each finding is and what it touches. */
function describe(doc: ProjectDocument, rules: readonly (Rule & Partial<ProjectRule>)[], report: ValidationReport): ValidationReport {
  const chosen = new Map(doc.guardrails.severities.map((s) => [s.ruleId, s.severity]));
  const changed = rules.filter((r) => chosen.has(r.id) && !isLocked(r));
  if (!report.findings.length && !changed.length) return report;
  const settings = new Map(changed.map((r) => [r.id, chosen.get(r.id)!]));
  const locate = createLocator(doc);
  const own = new Map(rules.map((r) => [r.id, r.severity]));
  const muted = changed.filter((r) => settings.get(r.id) === 'muted').map((r) => ({ ruleId: r.id, title: r.title ?? r.id, count: report.findings.filter((f) => f.ruleId === r.id).length }));
  const findings = report.findings.flatMap((finding): Finding[] => {
    const setting = settings.get(finding.ruleId);
    if (setting === 'muted') return [];
    // A case the rule itself plays down is never raised by the rule's setting.
    const severity = setting === undefined ? finding.severity : finding.severity !== own.get(finding.ruleId) && RANK[finding.severity] > RANK[setting] ? finding.severity : setting;
    return [locate({ ...finding, severity })];
  });
  return { ...tally(findings), failedRules: report.failedRules, ...(muted.length && { muted }) };
}

function tally(findings: Finding[]): Pick<ValidationReport, 'findings' | 'counts'> {
  findings.sort((a, b) => RANK[a.severity] - RANK[b.severity]);
  const count = (severity: Severity) => findings.filter((f) => f.severity === severity).length;
  return { findings, counts: { error: count('error'), warning: count('warning'), info: count('info') } };
}

export function runRules<Doc>(doc: Doc, rules: readonly Rule<Doc>[]): ValidationReport {
  const findings: Finding[] = [];
  const failedRules: string[] = [];
  for (const rule of rules) {
    const { title, why } = rule as Partial<ProjectRule>;
    try {
      for (const { at, ...hit } of rule.check(doc)) {
        findings.push({
          ruleId: rule.id,
          ...(title !== undefined && { title }),
          domain: rule.domain,
          severity: rule.severity,
          assessment: rule.assessment,
          explanation: rule.explanation,
          ...(why !== undefined && { why }),
          ...(rule.remedy !== undefined && { remedy: rule.remedy }),
          ...hit,
          ...(at && { places: [{ view: 'board' as const, at: at.point, ...(at.layerId !== undefined && { layerId: at.layerId }) }] }),
        });
      }
    } catch {
      failedRules.push(rule.id);
    }
  }
  const { counts } = tally(findings);
  return { findings, failedRules, counts };
}
