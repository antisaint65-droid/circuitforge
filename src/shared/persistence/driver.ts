/**
 * The storage port. Everything above it is unaware of IndexedDB, so a native
 * SQLite or cloud driver can be added without touching repositories.
 */
export const STORES = ['projects', 'summaries', 'checkpoints', 'settings'] as const;
export type StoreName = (typeof STORES)[number];

export interface StorageTransaction {
  get(store: StoreName, key: string): Promise<unknown>;
  getAll(store: StoreName): Promise<unknown[]>;
  put(store: StoreName, key: string, value: unknown): Promise<void>;
  delete(store: StoreName, key: string): Promise<void>;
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
