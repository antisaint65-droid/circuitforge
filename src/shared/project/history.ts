import type { ProjectDocument } from './model';
import type { EditableKey } from './transaction';

/** How many steps can be undone. Steps share unchanged data, so each costs only what it changed. */
export const HISTORY_LIMIT = 100;

interface Step {
  label: string;
  before: Partial<ProjectDocument>;
  after: Partial<ProjectDocument>;
}

/**
 * Undo and redo for one open project, for as long as it stays open. A step
 * keeps the old and new value of each slice it touched, so undoing a
 * multi-slice change puts every slice back together.
 */
export interface History {
  record(label: string, changed: readonly EditableKey[], before: ProjectDocument, after: ProjectDocument): void;
  /** Returns the project one step back, without moving until `commit` is called. */
  peek(direction: 'undo' | 'redo'): { label: string; values: Partial<ProjectDocument> } | null;
  commit(direction: 'undo' | 'redo'): void;
  labels(): { undoLabel: string | null; redoLabel: string | null };
}

export function createHistory(): History {
  const past: Step[] = [];
  const future: Step[] = [];
  const pick = (doc: ProjectDocument, keys: readonly EditableKey[]): Partial<ProjectDocument> =>
    Object.fromEntries(keys.map((key) => [key, doc[key]]));
  return {
    record(label, changed, before, after) {
      past.push({ label, before: pick(before, changed), after: pick(after, changed) });
      if (past.length > HISTORY_LIMIT) past.shift();
      future.length = 0;
    },
    peek(direction) {
      const step = direction === 'undo' ? past.at(-1) : future.at(-1);
      return step ? { label: step.label, values: direction === 'undo' ? step.before : step.after } : null;
    },
    commit(direction) {
      const [source, target] = direction === 'undo' ? [past, future] : [future, past];
      const step = source.pop();
      if (step) target.push(step);
    },
    labels: () => ({ undoLabel: past.at(-1)?.label ?? null, redoLabel: future.at(-1)?.label ?? null }),
  };
}
