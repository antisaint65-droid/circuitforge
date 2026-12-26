import { StorageBusyError, STORES, type StorageDriver, type StorageTransaction } from './driver';

const DB_VERSION = 3;

const settle = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

function openDatabase(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, DB_VERSION);
    request.onupgradeneeded = () => {
      for (const store of STORES) {
        if (!request.result.objectStoreNames.contains(store)) request.result.createObjectStore(store);
      }
    };
    let abandoned = false;
    request.onsuccess = () => {
      if (abandoned) request.result.close();
      else resolve(request.result);
    };
    request.onerror = () =>
      reject(
        request.error?.name === 'VersionError'
          ? new StorageBusyError('CircuitForge was updated in another tab. Reload this page.')
          : request.error,
      );
    request.onblocked = () => {
      abandoned = true;
      reject(new StorageBusyError('CircuitForge is being updated. Close its other tabs, then reload this page.'));
    };
  });
}

export async function createIndexedDbDriver(name = 'circuitforge'): Promise<StorageDriver> {
  let db: IDBDatabase | null = null;
  const connect = async () => {
    if (db) return db;
    const opened = await openDatabase(name);
    // Let another tab upgrade the schema, and reconnect if the browser drops us
    // (Android may do that while the app is in the background).
    opened.onversionchange = () => {
      opened.close();
      db = null;
    };
    opened.onclose = () => {
      db = null;
    };
    db = opened;
    return opened;
  };
  await connect();

  return {
    durable: true,
    async transaction(stores, mode, work) {
      const connection = await connect();
      const tx = connection.transaction([...stores], mode === 'read' ? 'readonly' : 'readwrite');
      const finished = new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error('Storage transaction was cancelled'));
      });
      const api: StorageTransaction = {
        get: (store, key) => settle(tx.objectStore(store).get(key)),
        getAll: (store, keyPrefix) =>
          settle(tx.objectStore(store).getAll(keyPrefix ? IDBKeyRange.bound(keyPrefix, `${keyPrefix}\uffff`) : null)),
        put: async (store, key, value) => {
          await settle(tx.objectStore(store).put(value, key));
        },
        delete: async (store, key) => {
          await settle(tx.objectStore(store).delete(key));
        },
      };
      try {
        const result = await work(api);
        // Resolve only once the data is committed, not merely requested.
        await finished;
        return result;
      } catch (error) {
        finished.catch(() => undefined);
        try {
          tx.abort();
        } catch {
          // Already finished or aborted.
        }
        throw error;
      }
    },
  };
}
