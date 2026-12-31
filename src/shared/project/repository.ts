import { newId } from '../core/id';
import { err, ok, type Result } from '../core/result';
import { checkStrict, strictProblems } from '../core/schema';
import type { StorageDriver, StorageTransaction } from '../persistence/driver';
import { needsMigration, readProjectDocument } from './migrations';
import {
  InvalidProjectError,
  PROJECT_FORMAT_VERSION,
  newProjectId,
  type ProjectDocument,
  projectDocumentSchema,
  type ProjectSummary,
  summarize,
} from './model';
import {
  type ProjectRevision,
  projectRevisionSchema,
  REVISION_LOG_LIMIT,
  REVISION_SCHEMA_VERSION,
  type RevisionChange,
  revisionKey,
} from './revision';

/** A named, restorable copy of the whole project. */
export interface Checkpoint {
  id: string;
  projectId: string;
  label: string;
  createdAt: number;
  revision: number;
  automatic: boolean;
}
interface StoredCheckpoint extends Checkpoint {
  document: unknown;
}

export type SaveFailure = 'conflict' | 'missing';

/** Every write checks the whole document first and throws InvalidProjectError, storing nothing, if it is unsound. */
export interface ProjectRepository {
  list(): Promise<ProjectSummary[]>;
  load(id: string): Promise<Result<ProjectDocument>>;
  /** Stored data exactly as it is, for rescuing a project that no longer opens. */
  readRaw(id: string): Promise<unknown>;
  add(doc: ProjectDocument): Promise<ProjectDocument>;
  /**
   * Writes only if `doc.revision` still matches what is stored. `changes` goes in the revision log.
   * `onCheckpoint` is called when the save also kept the original from before an upgrade.
   */
  save(doc: ProjectDocument, changes?: RevisionChange[], onCheckpoint?: () => void): Promise<Result<ProjectDocument, SaveFailure>>;
  /** What each save changed, newest first. */
  listRevisions(projectId: string): Promise<ProjectRevision[]>;
  markOpened(id: string): Promise<void>;
  duplicate(id: string): Promise<Result<ProjectDocument>>;
  remove(id: string): Promise<void>;
  listCheckpoints(projectId: string): Promise<Checkpoint[]>;
  addCheckpoint(projectId: string, label: string): Promise<Result<Checkpoint>>;
  restoreCheckpoint(checkpointId: string): Promise<Result<ProjectDocument>>;
  removeCheckpoint(checkpointId: string): Promise<void>;
}

const MISSING = 'That project is no longer on this device.';

export function createProjectRepository(driver: StorageDriver, now: () => number = Date.now): ProjectRepository {
  const note = (label: string): RevisionChange[] => [{ label, source: 'app', slices: [], at: now() }];
  const write = async (
    tx: StorageTransaction,
    doc: ProjectDocument,
    changes: RevisionChange[],
    parentRevision: number | null,
    lastOpenedAt?: number,
  ) => {
    const problems = strictProblems(projectDocumentSchema, doc);
    if (problems.length) throw new InvalidProjectError(problems);
    const existing = (await tx.get('summaries', doc.id)) as ProjectSummary | undefined;
    await tx.put('projects', doc.id, doc);
    await tx.put('summaries', doc.id, summarize(doc, lastOpenedAt ?? existing?.lastOpenedAt ?? now()));
    const entry: ProjectRevision = {
      schemaVersion: REVISION_SCHEMA_VERSION,
      id: newId('rev'),
      projectId: doc.id,
      revision: doc.revision,
      parentRevision,
      createdAt: now(),
      formatVersion: doc.formatVersion,
      changes,
    };
    await tx.put('revisions', revisionKey(doc.id, doc.revision), entry);
    if (doc.revision >= REVISION_LOG_LIMIT) await tx.delete('revisions', revisionKey(doc.id, doc.revision - REVISION_LOG_LIMIT));
  };
  /**
   * True when the log proves that what is stored has this revision and the
   * current format. Reading the whole project back, only to look at those two,
   * takes longer than everything else in a save. Every write logs its revision
   * in the same step, and revisions go up by one, so the newest entry speaks for
   * the project. Without that proof, the caller reads the project itself.
   */
  const isStillAt = async (tx: StorageTransaction, doc: ProjectDocument): Promise<boolean> => {
    const [summary, here, next] = [await tx.get('summaries', doc.id), await tx.get('revisions', revisionKey(doc.id, doc.revision)), await tx.get('revisions', revisionKey(doc.id, doc.revision + 1))];
    return summary !== undefined && next === undefined && (here as ProjectRevision | undefined)?.formatVersion === PROJECT_FORMAT_VERSION;
  };
  const read = async (tx: StorageTransaction, id: string): Promise<Result<ProjectDocument>> => {
    const raw = await tx.get('projects', id);
    return raw === undefined ? err(MISSING) : readProjectDocument(raw);
  };
  const putCheckpoint = async (
    tx: StorageTransaction,
    source: Pick<ProjectDocument, 'id' | 'revision'>,
    label: string,
    automatic: boolean,
    document: unknown = source,
  ) => {
    const checkpoint: Checkpoint = {
      id: newId('chk'),
      projectId: source.id,
      label,
      createdAt: now(),
      revision: source.revision,
      automatic,
    };
    await tx.put('checkpoints', checkpoint.id, { ...checkpoint, document } satisfies StoredCheckpoint);
    return checkpoint;
  };

  return {
    list: () =>
      driver.transaction(['summaries'], 'read', async (tx) =>
        ((await tx.getAll('summaries')) as ProjectSummary[]).sort((a, b) => b.lastOpenedAt - a.lastOpenedAt),
      ),

    readRaw: (id) => driver.transaction(['projects'], 'read', (tx) => tx.get('projects', id)),

    load: (id) => driver.transaction(['projects'], 'read', (tx) => read(tx, id)),

    add: (doc) =>
      driver.transaction(['projects', 'summaries', 'revisions'], 'write', async (tx) => {
        const taken = (await tx.get('projects', doc.id)) !== undefined;
        const stored = taken ? { ...doc, id: newProjectId() } : doc;
        await write(tx, stored, note('Added to this device'), null, now());
        return stored;
      }),

    async save(doc, changes = note('Edit'), onCheckpoint) {
      let made = false;
      const saved = await driver.transaction(['projects', 'summaries', 'checkpoints', 'revisions'], 'write', async (tx) => {
        if (!(await isStillAt(tx, doc))) {
          const current = (await tx.get('projects', doc.id)) as ProjectDocument | undefined;
          if (!current) return err('missing' as const);
          if (current.revision !== doc.revision) return err('conflict' as const);
          // The first save after an upgrade replaces the old format, so keep the original beside it.
          if (needsMigration(current)) {
            await putCheckpoint(tx, current, 'Before upgrade to a newer format', true, current);
            made = true;
          }
        }
        const stored = { ...doc, revision: doc.revision + 1, updatedAt: now() };
        await write(tx, stored, changes, doc.revision);
        return ok(stored);
      });
      // Only once it is really there.
      if (made) onCheckpoint?.();
      return saved;
    },

    listRevisions: (projectId) =>
      driver.transaction(['revisions'], 'read', async (tx) =>
        (await tx.getAll('revisions', `${projectId}/`))
          .flatMap((raw) => {
            const checked = checkStrict(projectRevisionSchema, raw);
            return checked.ok ? [checked.value] : [];
          })
          .reverse(),
      ),

    markOpened: (id) =>
      driver.transaction(['summaries'], 'write', async (tx) => {
        const summary = (await tx.get('summaries', id)) as ProjectSummary | undefined;
        if (summary) await tx.put('summaries', id, { ...summary, lastOpenedAt: now() });
      }),

    duplicate: (id) =>
      driver.transaction(['projects', 'summaries', 'revisions'], 'write', async (tx) => {
        const source = await read(tx, id);
        if (!source.ok) return source;
        const at = now();
        const copy: ProjectDocument = {
          ...source.value,
          id: newProjectId(),
          name: `${source.value.name} (copy)`,
          revision: 0,
          createdAt: at,
          updatedAt: at,
        };
        await write(tx, copy, note(`Copied from "${source.value.name}"`), null, at);
        return ok(copy);
      }),

    remove: (id) =>
      driver.transaction(['projects', 'summaries', 'checkpoints', 'revisions', 'records'], 'write', async (tx) => {
        await tx.delete('projects', id);
        await tx.delete('summaries', id);
        for (const checkpoint of (await tx.getAll('checkpoints')) as StoredCheckpoint[]) {
          if (checkpoint.projectId === id) await tx.delete('checkpoints', checkpoint.id);
        }
        for (const entry of (await tx.getAll('revisions', `${id}/`)) as ProjectRevision[]) {
          await tx.delete('revisions', revisionKey(id, entry.revision));
        }
        for (const record of (await tx.getAll('records', `${id}/`)) as { kind: string; id: string }[]) {
          await tx.delete('records', `${id}/${record.kind}/${record.id}`);
        }
      }),

    listCheckpoints: (projectId) =>
      driver.transaction(['checkpoints'], 'read', async (tx) =>
        ((await tx.getAll('checkpoints')) as StoredCheckpoint[])
          .filter((c) => c.projectId === projectId)
          .sort((a, b) => b.createdAt - a.createdAt)
          .map(({ document: _document, ...checkpoint }) => checkpoint),
      ),

    addCheckpoint: (projectId, label) =>
      driver.transaction(['projects', 'checkpoints'], 'write', async (tx) => {
        const doc = await read(tx, projectId);
        return doc.ok ? ok(await putCheckpoint(tx, doc.value, label.trim() || 'Checkpoint', false)) : doc;
      }),

    // The state being replaced is checkpointed in the same transaction, so a restore can be undone.
    restoreCheckpoint: (checkpointId) =>
      driver.transaction(['projects', 'summaries', 'checkpoints', 'revisions'], 'write', async (tx) => {
        const checkpoint = (await tx.get('checkpoints', checkpointId)) as StoredCheckpoint | undefined;
        if (!checkpoint) return err('That checkpoint no longer exists.');
        const target = readProjectDocument(checkpoint.document);
        if (!target.ok) return target;
        const current = await read(tx, checkpoint.projectId);
        if (!current.ok) return current;
        await putCheckpoint(tx, current.value, `Before restoring "${checkpoint.label}"`, true);
        const restored = { ...target.value, revision: current.value.revision + 1, updatedAt: now() };
        await write(tx, restored, note(`Restored "${checkpoint.label}"`), current.value.revision);
        return ok(restored);
      }),

    removeCheckpoint: (checkpointId) =>
      driver.transaction(['checkpoints'], 'write', (tx) => tx.delete('checkpoints', checkpointId)),
  };
}
