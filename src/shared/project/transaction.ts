import { findSilentChanges } from '../components/ownership';
import { deepFreeze } from '../core/immutable';
import { err, ok, type Result } from '../core/result';
import { checkStrict } from '../core/schema';
import { validateProject } from '../validation/engine';
import type { Finding } from '../validation/model';
import { GUARD_RULES } from '../validation/rules';
import { DESIGN_SLICES, type DesignSlice, type ProjectDocument, projectDocumentSchema } from './model';

/**
 * One logical change to a project, across any number of slices. It either
 * applies whole or leaves the project untouched: work happens on a private
 * copy, the open project is frozen, and the copy replaces it only after
 * every check has passed.
 */

/** Everything a transaction may change. Identity, revision and times belong to the repository. */
export type EditableKey = DesignSlice | 'name' | 'description' | 'settings';
const EDITABLE: readonly EditableKey[] = ['name', 'description', 'settings', ...DESIGN_SLICES];

/** Identifies the exact state some work was based on, for changes prepared in the background. */
export interface ProjectStamp {
  projectId: string;
  editSequence: number;
}

export interface TransactionRequest {
  /** Plain words for an undo menu: "Merge nets". */
  label: string;
  /** What exactly changed, for the revision log: "R1, 330 Ω". Asked for only after success. */
  detail?: string | (() => string | undefined);
  /** Who asked: a studio id, `hub` or `app`. Kept in the revision log. */
  source?: string;
  /** Synchronous. Prepare slow work first and pass `basedOn`. */
  run(tx: Transaction): void;
  /** Slices this change may write. Absent means all. */
  writes?: readonly DesignSlice[];
  /** Refuse with `conflict` if the project has changed since this stamp. */
  basedOn?: ProjectStamp;
}

export interface Transaction {
  /** The project as this transaction has changed it so far. Read only. */
  readonly project: ProjectDocument;
  /** Return a new value. Changing the old one in place throws, which rolls everything back. */
  update<K extends EditableKey>(key: K, change: (value: ProjectDocument[K]) => ProjectDocument[K]): void;
  /** Rolls everything back and reports `message`. */
  abort(message: string, details?: string[]): never;
}

export interface TransactionFailure {
  code:
    | 'no_project'
    | 'conflict'
    | 'not_permitted'
    /** The change itself decided to stop. */
    | 'aborted'
    /** The result would not be a sound project. */
    | 'invalid'
    /** A bug in the change. */
    | 'crashed';
  message: string;
  details: string[];
}

export interface TransactionOutcome {
  project: ProjectDocument;
  changed: EditableKey[];
}

class Rollback extends Error {
  constructor(readonly failure: TransactionFailure) {
    super(failure.message);
  }
}
const failure = (code: TransactionFailure['code'], message: string, details: string[] = []): TransactionFailure => ({
  code,
  message,
  details,
});

export const NO_PROJECT = failure('no_project', 'Open a project first.');

const keyOf = (finding: Finding) => `${finding.ruleId}:${finding.subjects.map((s) => `${s.kind}/${s.id}`).join(',')}`;

/**
 * Structural faults that `after` has and `before` did not. Comparing the two
 * lets a project that is already damaged be repaired one step at a time.
 */
function newFaults(before: ProjectDocument, after: ProjectDocument): string[] {
  const found = validateProject(after, GUARD_RULES);
  // A rule that crashed has not cleared the change.
  const crashed = found.failedRules.map((id) => `The check "${id}" could not run.`);
  if (found.findings.length === 0) return crashed;
  const known = new Set(validateProject(before, GUARD_RULES).findings.map(keyOf));
  return [...crashed, ...found.findings.filter((f) => !known.has(keyOf(f))).map((f) => f.message)];
}

/** Checks a finished change, whichever way it was made. */
export function acceptChange(before: ProjectDocument, after: ProjectDocument): Result<TransactionOutcome, TransactionFailure> {
  deepFreeze(after);
  const changed = EDITABLE.filter((key) => !Object.is(before[key], after[key]));
  const problems = changed.flatMap((key) => {
    const checked = checkStrict<unknown>(projectDocumentSchema.shape[key], after[key], key);
    return checked.ok ? [] : checked.error;
  });
  if (problems.length) return err(failure('invalid', 'That change would damage the project data, so it was not made.', problems));

  const silent = [
    ...findSilentChanges(before.definitions, after.definitions),
    ...findSilentChanges(before.shapes.symbols, after.shapes.symbols),
    ...findSilentChanges(before.shapes.footprints, after.shapes.footprints),
  ];
  if (silent.length) {
    return err(
      failure(
        'invalid',
        'A part definition changed without a new version number, so the change was not made.',
        silent.map((d) => `${d.name} (version ${d.version})`),
      ),
    );
  }
  const faults = changed.length ? newFaults(before, after) : [];
  if (faults.length) return err(failure('invalid', 'That change would leave the design inconsistent, so it was not made.', faults));

  // Only editable keys are taken over, so no caller can alter identity or revision.
  const project = { ...before, ...Object.fromEntries(changed.map((key) => [key, after[key]])) } as ProjectDocument;
  return ok({ project: Object.freeze(project), changed });
}

export function runTransaction(
  original: ProjectDocument,
  request: Pick<TransactionRequest, 'run' | 'writes'>,
): Result<TransactionOutcome, TransactionFailure> {
  const before = deepFreeze(original);
  let working = before;
  let open = true;
  const tx: Transaction = {
    get project() {
      return working;
    },
    update(key, change) {
      if (!open) throw new Error('This transaction has already finished');
      const permitted = !request.writes || (request.writes as readonly EditableKey[]).includes(key);
      if (!permitted || !EDITABLE.includes(key)) {
        throw new Rollback(failure('not_permitted', `This change may not write to "${key}".`));
      }
      working = Object.freeze({ ...working, [key]: deepFreeze(change(working[key])) });
    },
    abort(message, details) {
      throw new Rollback(failure('aborted', message, details));
    },
  };
  try {
    const returned: unknown = request.run(tx);
    if (returned instanceof Promise) {
      returned.catch(() => undefined);
      throw new Error('A transaction must finish synchronously');
    }
    return acceptChange(before, working);
  } catch (error) {
    if (error instanceof Rollback) return err(error.failure);
    return err(
      failure('crashed', 'That change failed part-way, so none of it was kept.', [error instanceof Error ? error.message : String(error)]),
    );
  } finally {
    open = false;
  }
}
