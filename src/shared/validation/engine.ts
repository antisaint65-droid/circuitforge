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
  const steps = checkInSteps(doc, rules, onQuick !== undefined);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    if (step.value) onQuick?.(step.value);
  }
}

/**
 * The same, one rule at a time, for whoever has something else to do in between.
 * Yields after every rule: the quick half when that is ready, otherwise null.
 */
export function* checkInSteps(doc: ProjectDocument, rules: readonly Rule[] = CORE_RULES, halves = true): Generator<ValidationReport | null, ValidationReport> {
  const all = rules as readonly (Rule & Partial<ProjectRule>)[];
  const results = new Map<string, ValidationReport>();
  // In the rules' own order, so the answer is the same however it was reached.
  const soFar = () => {
    const ran = all.flatMap((r) => results.get(r.id) ?? []);
    return describe(doc, all, { ...tally(ran.flatMap((r) => r.findings)), failedRules: ran.flatMap((r) => r.failedRules) });
  };
  for (const heavy of [false, true]) {
    for (const rule of all) {
      if (Boolean(rule.heavy) !== heavy) continue;
      results.set(rule.id, runRules(doc, [rule]));
      yield null;
    }
    if (halves && !heavy) yield { ...soFar(), partial: true };
  }
  return soFar();
}

/** For checks that had to be given up. What did not run is named, so nobody takes it for a clean result. */
export function unfinished(quick: ValidationReport | null): ValidationReport {
  const missing = CORE_RULES.filter((r) => !quick || r.heavy).map((r) => r.id);
  return { ...(quick ?? tally([])), failedRules: [...(quick?.failedRules ?? []), ...missing], partial: true, stopped: true };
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
