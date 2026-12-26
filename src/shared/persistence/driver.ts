/**
 * The storage port. Everything above it is unaware of IndexedDB, so a native
 * SQLite or cloud driver can be added without touching repositories.
 */
export const STORES = ['projects', 'summaries', 'checkpoints', 'settings', 'revisions', 'records', 'library', 'library_index', 'models'] as const;
export type StoreName = (typeof STORES)[number];

export interface StorageTransaction {
  get(store: StoreName, key: string): Promise<unknown>;
  /** All values, or those whose key starts with `keyPrefix`, in key order. */
  getAll(store: StoreName, keyPrefix?: string): Promise<unknown[]>;
  put(store: StoreName, key: string, value: unknown): Promise<void>;
  delete(store: StoreName, key: string): Promise<void>;
}

/** Another tab holds an incompatible version open. The data is fine; the page must be reloaded. */
export class StorageBusyError extends Error {
  override name = 'StorageBusyError';
}

export interface StorageDriver {
  /** False when data disappears once the page closes. */
  readonly durable: boolean;
  /**
   * Runs `work` atomically: every write lands, or none do. `work` may await
   * only the transaction's own methods, because IndexedDB commits as soon as
   * a transaction goes idle.
   */
  transaction<T>(stores: readonly StoreName[], mode: 'read' | 'write', work: (tx: StorageTransaction) => Promise<T>): Promise<T>;
}
