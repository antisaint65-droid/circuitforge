import type { Point } from '../core/geometry';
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
 * - `heuristic`: usual practice, or a screening estimate. It can raise a false
 *   alarm, and its absence proves nothing.
 * - `unverified`: something needed for the check is missing, so nothing was judged.
 */
export type Assessment = 'definite' | 'heuristic' | 'unverified';
export const ASSESSMENT_WORDS: Record<Assessment, { label: string; meaning: string }> = {
  definite: { label: 'Verified', meaning: 'Follows directly from what is in the project.' },
  heuristic: { label: 'Recommendation', meaning: 'Based on usual practice or an estimate. It can be wrong for your circuit.' },
  unverified: { label: 'Can’t verify', meaning: 'Something is missing, so this was not judged either way.' },
};

export interface Subject {
  kind: 'component' | 'net' | 'net_class' | 'definition' | 'track' | 'via' | 'pad' | 'differential_pair' | 'item';
  id: string;
  /** Name shown to people, such as R1 or +5V. */
  label: string;
}

/** Somewhere a studio can take the person to. */
export type Place =
  | { view: 'schematic'; sheetId: string; sheet: string; at: Point; symbolId?: string }
  /** `layerId` is absent when it concerns the whole thickness of the board. */
  | { view: 'board'; at: Point; layerId?: string; layer?: string; componentId?: string };

export interface Finding {
  ruleId: string;
  /** The rule in a few words. */
  title?: string;
  domain: RuleDomain;
  severity: Severity;
  assessment: Assessment;
  message: string;
  /** What the rule tests and where it stops. Part of the diagnostic, so learning modes never hide it. */
  explanation: string;
  /** What goes wrong if it is left. Also part of the diagnostic. */
  why?: string;
  /** What to do about it, for rules that can say. */
  remedy?: string;
  /** What is affected, so a studio can highlight it. */
  subjects: Subject[];
  /** Filled in for findings about a project. */
  affects?: { components: Subject[]; nets: Subject[] };
  places?: Place[];
}

/** What a rule reports. Severity and assessment only when this case differs from the rule's usual one. */
export type Hit = Pick<Finding, 'message' | 'subjects'> & Partial<Pick<Finding, 'severity' | 'assessment' | 'remedy'>> & {
  /** The exact spot on the board, when the rule knows it. */
  at?: { point: Point; layerId?: string };
};

/** A rule about one kind of document. Projects use it as it is; library parts supply their own type. */
export interface Rule<Doc = ProjectDocument> extends Pick<Finding, 'domain' | 'severity' | 'assessment' | 'explanation' | 'remedy'> {
  id: string;
  /**
   * True for structural faults that no edit may introduce. Transactions run
   * these before a commit. Everything else is advice about a sound document.
   */
  guard?: boolean;
  check(doc: Doc): Hit[];
}
/** A rule about a project always explains itself in full. */
export interface ProjectRule extends Rule {
  title: string;
  why: string;
  remedy: string;
  /** Guards against damage or harm. No project setting can lower or mute it. */
  locked?: boolean;
  /** Needs the board's geometry, so it runs after the quick ones. */
  heavy?: boolean;
}
export const isLocked = (rule: Pick<ProjectRule, 'locked' | 'guard'>): boolean => rule.locked === true || rule.guard === true;

/** There is deliberately no "passed" or "safe" field: an empty list means only that these rules found nothing. */
export interface ValidationReport {
  findings: Finding[];
  /** Rules that crashed. A silent gap would read as a clean result. */
  failedRules: string[];
  counts: Record<Severity, number>;
  /** Rules this project muted, and what they would have said. Absent when none are. */
  muted?: { ruleId: string; title: string; count: number }[];
  /** True when some checks have not run: they are still to come, or `stopped` says they are not. */
  partial?: true;
  /** The checks were given up. Those that did not run are in `failedRules`. */
  stopped?: true;
}
