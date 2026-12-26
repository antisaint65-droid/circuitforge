import type { ProjectDocument } from '../project/model';

/**
 * - `error`: the design breaks a rule and should not be built as it is.
 * - `warning`: probably a mistake, or a hazard someone must review.
 * - `info`: unfinished, or something the checks could not judge.
 */
export type Severity = 'error' | 'warning' | 'info';
export type RuleDomain = 'integrity' | 'erc' | 'drc' | 'safety';

/**
 * How far a finding can be trusted, separate from how serious it is.
 * - `definite`: follows directly from the project data.
 * - `heuristic`: a screening estimate. It can raise a false alarm, and its
 *   absence proves nothing.
 */
export type Assessment = 'definite' | 'heuristic';

export interface Subject {
  kind: 'component' | 'net' | 'net_class' | 'definition' | 'track' | 'via' | 'pad' | 'differential_pair' | 'item';
  id: string;
  /** Name shown to people, such as R1 or +5V. */
  label: string;
}

export interface Finding {
  ruleId: string;
  domain: RuleDomain;
  severity: Severity;
  assessment: Assessment;
  message: string;
  /** What the rule tests and where it stops. Part of the diagnostic, so learning modes never hide it. */
  explanation: string;
  /** What to do about it, for rules that can say. */
  remedy?: string;
  /** What is affected, so a studio can highlight it. */
  subjects: Subject[];
}

/** A rule about one kind of document. Projects use it as it is; library parts supply their own type. */
export interface Rule<Doc = ProjectDocument> extends Pick<Finding, 'domain' | 'severity' | 'assessment' | 'explanation' | 'remedy'> {
  id: string;
  /**
   * True for structural faults that no edit may introduce. Transactions run
   * these before a commit. Everything else is advice about a sound document.
   */
  guard?: boolean;
  check(doc: Doc): Pick<Finding, 'message' | 'subjects'>[];
}

/** There is deliberately no "passed" or "safe" field: an empty list means only that these rules found nothing. */
export interface ValidationReport {
  findings: Finding[];
  /** Rules that crashed. A silent gap would read as a clean result. */
  failedRules: string[];
  counts: Record<Severity, number>;
}
