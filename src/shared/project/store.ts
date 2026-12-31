import { create } from 'zustand';
import { deepFreeze, sameData } from '../core/immutable';
import { err, ok, type Result } from '../core/result';
import { StorageBusyError } from '../persistence/driver';
import { createHistory } from './history';
import { readProjectDocument } from './migrations';
import { DESIGN_SLICES, InvalidProjectError, newProjectId, type ProjectDocument, type ProjectSummary } from './model';
import { NO_JOURNAL, type RecoveryEntry, type RecoveryJournal } from './recovery';
import type { Checkpoint, ProjectRepository } from './repository';
import type { RevisionChange } from './revision';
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

/** The latest change to the open project. Engineering events are derived from it. */
export interface LastChange extends RevisionChange {
  origin: 'edit' | 'undo' | 'redo';
  editSequence: number;
}

/** Work found from a session that closed before it was saved, which could not be put back by itself. */
export interface RecoverableWork {
  key: string;
  projectName: string;
  savedAt: number;
  /** Why it cannot be opened, or null if it can. */
  problem: string | null;
}

export interface ProjectState {
  ready: boolean;
  summaries: ProjectSummary[];
  /** Deeply frozen. Change it only through `edit`, `transact`, `undo` and `redo`. */
  current: ProjectDocument | null;
  checkpoints: Checkpoint[];
  saveState: SaveState;
  /** Changes made here that the database does not have yet. */
  unsavedCount: number;
  /** Why the last save failed, in plain words. */
  saveProblem: string | null;
  /** Why the last `edit` was refused. Cleared by the next one that works. */
  editProblem: string | null;
  /** Set when the most recent project could not be reopened at start-up. */
  startProblem: { projectId: string; message: string } | null;
  undoLabel: string | null;
  redoLabel: string | null;
  lastChange: LastChange | null;
  /** Goes up whenever the open project is swapped or replaced: opened, reloaded, restored or closed. */
  loadSequence: number;
  recoverable: RecoverableWork[];
  /** Loads the list and reopens the most recent project. */
  start(): Promise<void>;
  open(id: string): Promise<Result<ProjectDocument>>;
  add(doc: ProjectDocument): Promise<ProjectDocument>;
  duplicate(id: string): Promise<Result<ProjectDocument>>;
  remove(id: string): Promise<void>;
  /** The stored data exactly as it is, even when it cannot be opened. */
  readRaw(id: string): Promise<unknown>;
  /** A single-step transaction. `label` and `detail` go in the revision log; `source` is the Hub unless given. */
  edit(change: ProjectEdit, label?: string, detail?: string, source?: string): EditResult;
  /** Applies a change to several slices whole, or not at all. */
  transact(request: TransactionRequest): EditResult;
  /** Marks the state some background work starts from, for `basedOn`. */
  stamp(): ProjectStamp | null;
  undo(): boolean;
  redo(): boolean;
  dismissEditProblem(): void;
  /** Call when the page may be about to close. Writes unsaved edits to storage that finishes at once. */
  preserveUnsaved(): void;
  /** Opens recovered work as a separate project. */
  recoverAsCopy(key: string): Promise<Result<ProjectDocument>>;
  discardRecovered(key: string): void;
  retrySave(): Promise<void>;
  /** Drops unsaved edits and takes the stored version. */
  reload(): Promise<Result<ProjectDocument>>;
  /** Resolves a conflict by keeping this tab's version as a separate project. */
  keepAsCopy(): Promise<ProjectDocument | null>;
  addCheckpoint(label: string): Promise<Result<Checkpoint>>;
  restoreCheckpoint(id: string): Promise<Result<ProjectDocument>>;
  removeCheckpoint(id: string): Promise<void>;
}

const UNSAVED = 'The project that is open has changes that could not be saved. Go back to it and resolve that first.';
const SUPERSEDED = 'Another project was opened instead.';

function describeSaveError(error: unknown): string {
  if (error instanceof InvalidProjectError || error instanceof StorageBusyError) return error.message;
  if (error instanceof Error && error.name === 'QuotaExceededError') return 'This device is out of storage space. Free some, then try again.';
  return 'This device did not accept the save. Try again in a moment.';
}

const CONTENT = ['name', 'description', 'settings', ...DESIGN_SLICES] as const;
const sameContent = (a: ProjectDocument, b: ProjectDocument) => CONTENT.every((key) => sameData(a[key], b[key]));

export function createProjectStore(repository: ProjectRepository, journal: RecoveryJournal = NO_JOURNAL) {
  return create<ProjectState>()((set, get) => {
    let dirty = false;
    let saving: Promise<void> | null = null;
    let history = createHistory();
    let editSequence = 0;
    let openRequest = 0;
    let unsavedChanges: RevisionChange[] = [];
    const recovered = new Map<string, RecoveryEntry>();

    const refresh = async () => set({ summaries: await repository.list() });

    /** Swaps the open project. Runs in one step, so no edit can fall between the old and the new. */
    const show = (doc: ProjectDocument | null, checkpoints: Checkpoint[]) => {
      dirty = false;
      unsavedChanges = [];
      journal.clear();
      history = createHistory();
      editSequence++;
      set({
        lastChange: null,
        loadSequence: get().loadSequence + 1,
        current: doc && deepFreeze(doc),
        checkpoints,
        saveState: 'saved',
        unsavedCount: 0,
        saveProblem: null,
        editProblem: null,
        ...history.labels(),
      });
    };
    const showStored = async (doc: ProjectDocument) => show(doc, await repository.listCheckpoints(doc.id));

    const preserve = () => {
      const { current } = get();
      if (!current || !(dirty || saving)) return;
      journal.write({
        projectId: current.id,
        projectName: current.name,
        baseRevision: current.revision,
        savedAt: Date.now(),
        document: current,
      });
    };

    // One save at a time. Edits made meanwhile are picked up by the next pass.
    const saveLoop = async () => {
      while (dirty) {
        const doc = get().current;
        if (!doc) return;
        dirty = false;
        const changes = unsavedChanges;
        unsavedChanges = [];
        const keep = () => {
          dirty = true;
          unsavedChanges = [...changes, ...unsavedChanges];
        };
        set({ saveState: 'saving' });
        try {
          // Told by the save itself, so the list on screen has the checkpoint that an upgrade makes.
          let checkpointed = false;
          const saved = await repository.save(doc, changes, () => (checkpointed = true));
          if (!saved.ok) {
            keep();
            set(
              saved.error === 'conflict'
                ? { saveState: 'conflict', saveProblem: null }
                : { saveState: 'failed', saveProblem: 'This project was deleted in another tab.' },
            );
            preserve();
            return;
          }
          const latest = get().current;
          if (latest?.id === doc.id) {
            const { revision, updatedAt } = saved.value;
            set({
              current: Object.freeze({ ...latest, revision, updatedAt }),
              unsavedCount: Math.max(0, get().unsavedCount - changes.length),
            });
            if (checkpointed) {
              // The save was good, whatever happens to a list.
              const checkpoints = await repository.listCheckpoints(doc.id).catch(() => null);
              if (checkpoints && get().current?.id === doc.id) set({ checkpoints });
            }
          }
        } catch (error) {
          keep();
          set({ saveState: 'failed', saveProblem: describeSaveError(error) });
          preserve();
          return;
        }
      }
      journal.clear();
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

    const adopt = (project: ProjectDocument, change: RevisionChange, origin: LastChange['origin']) => {
      editSequence++;
      // Before `set`, so a listener that saves or edits again sees consistent state.
      dirty = true;
      unsavedChanges.push(change);
      set({
        current: project,
        unsavedCount: get().unsavedCount + 1,
        editProblem: null,
        lastChange: { ...change, origin, editSequence },
        ...history.labels(),
      });
      if (get().saveState === 'conflict' || get().saveState === 'failed') preserve();
      if (get().saveState !== 'conflict') void flush();
    };
    const commit = (
      { label, source = 'app', detail }: Pick<TransactionRequest, 'label' | 'source' | 'detail'>,
      attempt: (doc: ProjectDocument) => EditResult,
    ): EditResult => {
      const { current } = get();
      if (!current) return err(NO_PROJECT);
      const result = attempt(current);
      if (result.ok && result.value.changed.length) {
        const { project, changed } = result.value;
        const exactly = typeof detail === 'function' ? detail() : detail;
        const change = { label, ...(exactly && { detail: exactly }) };
        history.record(change, changed, current, project);
        adopt(project, { ...change, source, slices: changed, at: Date.now() }, 'edit');
      }
      return result;
    };
    const step = (direction: 'undo' | 'redo'): boolean => {
      const { current } = get();
      const target = history.peek(direction);
      if (!current || !target) return false;
      history.commit(direction);
      // These values were already accepted once. Revision and times stay current, so this saves as a new edit.
      adopt(
        Object.freeze({ ...current, ...target.values }),
        {
          label: `${direction === 'undo' ? 'Undo' : 'Redo'}: ${target.label}`,
          ...(target.detail && { detail: target.detail }),
          source: 'app',
          slices: Object.keys(target.values),
          at: Date.now(),
        },
        direction,
      );
      return true;
    };

    /** Puts back work that was cut off by the page closing. Anything doubtful is offered, never applied. */
    const recover = async () => {
      const waiting: RecoverableWork[] = [];
      for (const { key, entry } of await journal.readAbandoned()) {
        const work = readProjectDocument(entry.document);
        if (work.ok) {
          const stored = await repository.load(entry.projectId);
          if (stored.ok && sameContent(stored.value, work.value)) {
            journal.remove(key);
            continue;
          }
          if (stored.ok && stored.value.revision === entry.baseRevision) {
            const change = { label: 'Recovered after closing', source: 'app', slices: [], at: entry.savedAt };
            const saved = await repository.save({ ...work.value, revision: entry.baseRevision }, [change]).catch(() => null);
            if (saved?.ok) {
              journal.remove(key);
              continue;
            }
          }
        }
        recovered.set(key, entry);
        waiting.push({ key, projectName: entry.projectName, savedAt: entry.savedAt, problem: work.ok ? null : work.error });
      }
      set({ recoverable: waiting });
    };
    const forget = (key: string) => {
      journal.remove(key);
      recovered.delete(key);
      set({ recoverable: get().recoverable.filter((w) => w.key !== key) });
    };

    return {
      ready: false,
      summaries: [],
      current: null,
      checkpoints: [],
      saveState: 'saved',
      unsavedCount: 0,
      saveProblem: null,
      editProblem: null,
      startProblem: null,
      undoLabel: null,
      redoLabel: null,
      lastChange: null,
      loadSequence: 0,
      recoverable: [],

      async start() {
        await recover();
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

      edit(change, label = 'Edit', detail, source = 'hub') {
        const result = commit({ label, detail, source }, (doc) => {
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
        commit(request, (doc) => {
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
      preserveUnsaved: preserve,

      async recoverAsCopy(key) {
        const entry = recovered.get(key);
        const work = readProjectDocument(entry?.document);
        if (!work.ok) return work;
        const stored = await repository.add({ ...work.value, id: newProjectId(), revision: 0, name: `${work.value.name} (recovered)` });
        forget(key);
        await refresh();
        return ok(stored);
      },
      discardRecovered: forget,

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
