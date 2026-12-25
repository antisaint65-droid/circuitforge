import { create } from 'zustand';
import { deepFreeze } from '../core/immutable';
import { err, ok, type Result } from '../core/result';
import { createHistory } from './history';
import { InvalidProjectError, newProjectId, type ProjectDocument, type ProjectSummary } from './model';
import type { Checkpoint, ProjectRepository } from './repository';
import {
  acceptChange,
  NO_PROJECT,
  type ProjectStamp,
  runTransaction,
  type TransactionFailure,
  type TransactionOutcome,
  type TransactionRequest,
} from './transaction';

export type SaveState = 'saved' | 'saving' | 'conflict' | 'failed';
export type ProjectEdit = (doc: ProjectDocument) => ProjectDocument;
export type EditResult = Result<TransactionOutcome, TransactionFailure>;

export interface ProjectState {
  ready: boolean;
  summaries: ProjectSummary[];
  /** Deeply frozen. Change it only through `edit`, `transact`, `undo` and `redo`. */
  current: ProjectDocument | null;
  checkpoints: Checkpoint[];
  saveState: SaveState;
  /** Why the last save failed, in plain words. */
  saveProblem: string | null;
  /** Why the last `edit` was refused. Cleared by the next one that works. */
  editProblem: string | null;
  /** Set when the most recent project could not be reopened at start-up. */
  startProblem: { projectId: string; message: string } | null;
  undoLabel: string | null;
  redoLabel: string | null;
  /** Loads the list and reopens the most recent project. */
  start(): Promise<void>;
  open(id: string): Promise<Result<ProjectDocument>>;
  add(doc: ProjectDocument): Promise<ProjectDocument>;
  duplicate(id: string): Promise<Result<ProjectDocument>>;
  remove(id: string): Promise<void>;
  /** The stored data exactly as it is, even when it cannot be opened. */
  readRaw(id: string): Promise<unknown>;
  /** A single-step transaction. Applies at once and saves in the background. */
  edit(change: ProjectEdit): EditResult;
  /** Applies a change to several slices whole, or not at all. */
  transact(request: TransactionRequest): EditResult;
  /** Marks the state some background work starts from, for `basedOn`. */
  stamp(): ProjectStamp | null;
  undo(): boolean;
  redo(): boolean;
  dismissEditProblem(): void;
  retrySave(): Promise<void>;
  /** Drops unsaved edits and takes the stored version. */
  reload(): Promise<Result<ProjectDocument>>;
  /** Resolves a conflict by keeping this tab's version as a separate project. */
  keepAsCopy(): Promise<ProjectDocument | null>;
  addCheckpoint(label: string): Promise<Result<Checkpoint>>;
  restoreCheckpoint(id: string): Promise<Result<ProjectDocument>>;
  removeCheckpoint(id: string): Promise<void>;
}

const UNSAVED = 'This project has changes that could not be saved. Resolve that first.';
const SUPERSEDED = 'Another project was opened instead.';

function describeSaveError(error: unknown): string {
  if (error instanceof InvalidProjectError) return error.message;
  if (error instanceof Error && error.name === 'QuotaExceededError') return 'This device is out of storage space. Free some, then try again.';
  return 'This device did not accept the save. Try again in a moment.';
}

export function createProjectStore(repository: ProjectRepository) {
  return create<ProjectState>()((set, get) => {
    let dirty = false;
    let saving: Promise<void> | null = null;
    let history = createHistory();
    let editSequence = 0;
    let openRequest = 0;

    const refresh = async () => set({ summaries: await repository.list() });

    /** Swaps the open project. Runs in one step, so no edit can fall between the old and the new. */
    const show = (doc: ProjectDocument | null, checkpoints: Checkpoint[]) => {
      dirty = false;
      history = createHistory();
      editSequence++;
      set({
        current: doc && deepFreeze(doc),
        checkpoints,
        saveState: 'saved',
        saveProblem: null,
        editProblem: null,
        ...history.labels(),
      });
    };
    const showStored = async (doc: ProjectDocument) => show(doc, await repository.listCheckpoints(doc.id));

    // One save at a time. Edits made meanwhile are picked up by the next pass.
    const saveLoop = async () => {
      while (dirty) {
        const doc = get().current;
        if (!doc) return;
        dirty = false;
        set({ saveState: 'saving' });
        try {
          const saved = await repository.save(doc);
          if (!saved.ok) {
            dirty = true;
            set(
              saved.error === 'conflict'
                ? { saveState: 'conflict', saveProblem: null }
                : { saveState: 'failed', saveProblem: 'This project was deleted in another tab.' },
            );
            return;
          }
          const latest = get().current;
          if (latest?.id === doc.id) {
            const { revision, updatedAt } = saved.value;
            set({ current: Object.freeze({ ...latest, revision, updatedAt }) });
          }
        } catch (error) {
          dirty = true;
          set({ saveState: 'failed', saveProblem: describeSaveError(error) });
          return;
        }
      }
      set({ saveState: 'saved', saveProblem: null });
      // The list is only a view. Failing to refresh it does not undo a good save.
      await refresh().catch(() => undefined);
    };
    const flush = (): Promise<void> => {
      saving ??= saveLoop().finally(() => {
        saving = null;
        // An edit can land after the loop's last check; do not leave it waiting.
        if (dirty && get().saveState === 'saved') void flush();
      });
      return saving;
    };
    /** Called before leaving a project, so no edit is dropped. Loops because edits can land while it waits. */
    const settle = async (): Promise<boolean> => {
      while (dirty || saving) {
        await flush();
        if (dirty && get().saveState !== 'saved' && get().saveState !== 'saving') return false;
      }
      return true;
    };

    const adopt = (project: ProjectDocument) => {
      editSequence++;
      set({ current: project, editProblem: null, ...history.labels() });
      dirty = true;
      if (get().saveState !== 'conflict') void flush();
    };
    const commit = (label: string, attempt: (doc: ProjectDocument) => EditResult): EditResult => {
      const { current } = get();
      if (!current) return err(NO_PROJECT);
      const result = attempt(current);
      if (result.ok && result.value.changed.length) {
        history.record(label, result.value.changed, current, result.value.project);
        adopt(result.value.project);
      }
      return result;
    };
    const step = (direction: 'undo' | 'redo'): boolean => {
      const { current } = get();
      const target = history.peek(direction);
      if (!current || !target) return false;
      history.commit(direction);
      // These values were already accepted once. Revision and times stay current, so this saves as a new edit.
      adopt(Object.freeze({ ...current, ...target.values }));
      return true;
    };

    return {
      ready: false,
      summaries: [],
      current: null,
      checkpoints: [],
      saveState: 'saved',
      saveProblem: null,
      editProblem: null,
      startProblem: null,
      undoLabel: null,
      redoLabel: null,

      async start() {
        await refresh();
        const recent = get().summaries[0];
        if (recent) {
          const doc = await repository.load(recent.id);
          if (doc.ok) await showStored(doc.value);
          else set({ startProblem: { projectId: recent.id, message: doc.error } });
        }
        set({ ready: true });
      },

      async open(id) {
        const request = ++openRequest;
        const { current } = get();
        if (current?.id === id) {
          await repository.markOpened(id);
          await refresh();
          return ok(get().current ?? current);
        }
        if (!(await settle())) return err(UNSAVED);
        const doc = await repository.load(id);
        if (!doc.ok) return doc;
        const checkpoints = await repository.listCheckpoints(id);
        // Edits to the old project may have landed while the new one loaded.
        if (!(await settle())) return err(UNSAVED);
        if (request !== openRequest) return err(SUPERSEDED);
        show(doc.value, checkpoints);
        set({ startProblem: null });
        await repository.markOpened(id);
        await refresh();
        return doc;
      },

      async add(doc) {
        await settle();
        const stored = await repository.add(doc);
        await refresh();
        return stored;
      },

      async duplicate(id) {
        if (!(await settle())) return err(UNSAVED);
        const copy = await repository.duplicate(id);
        await refresh();
        return copy;
      },

      async remove(id) {
        if (get().current?.id === id) {
          dirty = false;
          await saving;
          show(null, []);
        }
        await repository.remove(id);
        if (get().startProblem?.projectId === id) set({ startProblem: null });
        await refresh();
      },

      readRaw: (id) => repository.readRaw(id),

      edit(change) {
        const result = commit('Edit', (doc) => {
          let next: ProjectDocument;
          try {
            next = change(doc);
          } catch (error) {
            return err({
              code: 'crashed',
              message: 'That change failed part-way, so none of it was kept.',
              details: [error instanceof Error ? error.message : String(error)],
            });
          }
          return acceptChange(doc, next);
        });
        if (!result.ok && result.error.code !== 'no_project') set({ editProblem: result.error.message });
        return result;
      },

      transact: (request) =>
        commit(request.label, (doc) => {
          const { basedOn } = request;
          if (basedOn && (basedOn.projectId !== doc.id || basedOn.editSequence !== editSequence)) {
            return err({
              code: 'conflict',
              message: 'The project changed while this was being prepared, so it was not applied.',
              details: [],
            });
          }
          return runTransaction(doc, request);
        }),

      stamp() {
        const { current } = get();
        return current && { projectId: current.id, editSequence };
      },

      undo: () => step('undo'),
      redo: () => step('redo'),
      dismissEditProblem: () => set({ editProblem: null }),
      retrySave: () => flush(),

      async reload() {
        const { current } = get();
        if (!current) return err('Open a project first.');
        const doc = await repository.load(current.id);
        // If the stored version cannot be read, this tab may hold the only good copy. Keep it.
        if (!doc.ok) {
          set({ saveProblem: doc.error, saveState: 'failed' });
          return doc;
        }
        await showStored(doc.value);
        await refresh();
        return doc;
      },

      async keepAsCopy() {
        const { current } = get();
        if (!current) return null;
        const copy = { ...current, id: newProjectId(), revision: 0, name: `${current.name} (my version)` };
        const stored = await repository.add(copy);
        await showStored(stored);
        await refresh();
        return stored;
      },

      async addCheckpoint(label) {
        const { current } = get();
        if (!current) return err('Open a project first.');
        if (!(await settle())) return err(UNSAVED);
        const checkpoint = await repository.addCheckpoint(current.id, label);
        set({ checkpoints: await repository.listCheckpoints(current.id) });
        return checkpoint;
      },

      async restoreCheckpoint(id) {
        if (!(await settle())) return err(UNSAVED);
        const doc = await repository.restoreCheckpoint(id);
        if (doc.ok) await showStored(doc.value);
        await refresh();
        return doc;
      },

      async removeCheckpoint(id) {
        await repository.removeCheckpoint(id);
        const { current } = get();
        if (current) set({ checkpoints: await repository.listCheckpoints(current.id) });
      },
    };
  });
}
export type ProjectStore = ReturnType<typeof createProjectStore>;
