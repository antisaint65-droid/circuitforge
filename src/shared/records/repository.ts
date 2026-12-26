import { newId } from '../core/id';
import { err, ok, type Result } from '../core/result';
import { checkStrict, type Schema } from '../core/schema';
import type { StorageDriver } from '../persistence/driver';
import { RECORD_SCHEMA_VERSION, RECORD_SCHEMAS, type RecordKind, type RecordOf } from './model';

type Stamped = 'schemaVersion' | 'id' | 'createdAt' | 'updatedAt' | 'kind';

export interface RecordRepository {
  add<K extends RecordKind>(kind: K, record: Omit<RecordOf<K>, Stamped>): Promise<Result<RecordOf<K>>>;
  /** Newest first. Records that cannot be read are counted, not hidden. */
  list<K extends RecordKind>(projectId: string, kind: K): Promise<{ records: RecordOf<K>[]; unreadable: number }>;
  remove(projectId: string, kind: RecordKind, id: string): Promise<void>;
}

const keyOf = (projectId: string, kind: RecordKind, id: string) => `${projectId}/${kind}/${id}`;

export function createRecordRepository(driver: StorageDriver, now: () => number = Date.now): RecordRepository {
  return {
    add: <K extends RecordKind>(kind: K, record: Omit<RecordOf<K>, Stamped>) =>
      driver.transaction(['projects', 'records'], 'write', async (tx): Promise<Result<RecordOf<K>>> => {
        const at = now();
        const input = { ...record, kind, schemaVersion: RECORD_SCHEMA_VERSION, id: newId('rec'), createdAt: at, updatedAt: at };
        const checked = checkStrict(RECORD_SCHEMAS[kind] as unknown as Schema<RecordOf<K>>, input);
        if (!checked.ok) return err(`The record is not valid: ${checked.error[0]}`);
        if ((await tx.get('projects', checked.value.projectId)) === undefined) return err('That project is no longer on this device.');
        await tx.put('records', keyOf(checked.value.projectId, kind, checked.value.id), checked.value);
        return ok(checked.value);
      }),

    list: <K extends RecordKind>(projectId: string, kind: K) =>
      driver.transaction(['records'], 'read', async (tx) => {
        const stored = await tx.getAll('records', keyOf(projectId, kind, ''));
        const records = stored.flatMap((raw) => {
          const checked = checkStrict(RECORD_SCHEMAS[kind] as unknown as Schema<RecordOf<K>>, raw);
          return checked.ok && checked.value.schemaVersion === RECORD_SCHEMA_VERSION ? [checked.value] : [];
        });
        return { records: records.sort((a, b) => b.createdAt - a.createdAt), unreadable: stored.length - records.length };
      }),

    remove: (projectId, kind, id) =>
      driver.transaction(['records'], 'write', (tx) => tx.delete('records', keyOf(projectId, kind, id))),
  };
}
