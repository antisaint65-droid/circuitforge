import type { StorageDriver, StorageTransaction, StoreName } from './driver';

/** Used by tests, and as a clearly announced fallback when the browser blocks storage. */
export function createMemoryDriver(): StorageDriver {
  let data = new Map<string, unknown>();
  let queue: Promise<unknown> = Promise.resolve();
  const keyOf = (store: StoreName, key: string) => `${store}/${key}`;

  return {
    durable: false,
    transaction<T>(_stores: readonly StoreName[], _mode: 'read' | 'write', work: (tx: StorageTransaction) => Promise<T>) {
      const run = async (): Promise<T> => {
        const draft = new Map(data);
        const result = await work({
          get: async (store, key) => structuredClone(draft.get(keyOf(store, key))),
          getAll: async (store, keyPrefix = '') =>
            [...draft]
              .filter(([key]) => key.startsWith(keyOf(store, keyPrefix)))
              .sort(([a], [b]) => (a < b ? -1 : 1))
              .map(([, value]) => structuredClone(value)),
          put: async (store, key, value) => {
            draft.set(keyOf(store, key), structuredClone(value));
          },
          delete: async (store, key) => {
            draft.delete(keyOf(store, key));
          },
        });
        data = draft;
        return result;
      };
      const next = queue.then(run);
      queue = next.catch(() => undefined);
      return next;
    },
  };
}
