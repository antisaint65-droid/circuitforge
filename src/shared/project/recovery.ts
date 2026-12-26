/**
 * Keeps edits that have not reached the database. IndexedDB cannot finish a
 * write while a page is closing, so this uses storage that writes at once.
 */
export interface RecoveryEntry {
  projectId: string;
  projectName: string;
  /** The stored revision these edits were made on top of. */
  baseRevision: number;
  savedAt: number;
  document: unknown;
}

export interface RecoveryJournal {
  /** Replaces this session's entry. Returns false if there was no room. */
  write(entry: RecoveryEntry): boolean;
  clear(): void;
  /** Entries left by sessions that are gone. Open tabs look after their own. */
  readAbandoned(): Promise<{ key: string; entry: RecoveryEntry }[]>;
  remove(key: string): void;
}

const PREFIX = 'circuitforge:recovery:';

type SyncStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

export function createRecoveryJournal(
  storage: SyncStorage,
  sessionId: string,
  liveSessions: () => Promise<ReadonlySet<string>> = async () => new Set(),
): RecoveryJournal {
  const own = PREFIX + sessionId;
  const attempt = (action: () => void): boolean => {
    try {
      action();
      return true;
    } catch {
      return false;
    }
  };
  return {
    write: (entry) => attempt(() => storage.setItem(own, JSON.stringify(entry))),
    clear: () => void attempt(() => storage.removeItem(own)),
    remove: (key) => void attempt(() => storage.removeItem(key)),
    async readAbandoned() {
      const live = await liveSessions().catch(() => new Set<string>());
      const found: { key: string; entry: RecoveryEntry }[] = [];
      attempt(() => {
        for (let i = 0; i < storage.length; i++) {
          const key = storage.key(i);
          if (!key?.startsWith(PREFIX) || key === own || live.has(key.slice(PREFIX.length))) continue;
          const text = storage.getItem(key);
          // A half-written entry is not possible: setItem writes whole or throws.
          attempt(() => {
            const entry = JSON.parse(text ?? 'null') as RecoveryEntry | null;
            if (entry && typeof entry.projectId === 'string') found.push({ key, entry });
          });
        }
      });
      return found;
    },
  };
}

/** For tests, and for when the browser offers no such storage. */
export const NO_JOURNAL: RecoveryJournal = {
  write: () => false,
  clear: () => undefined,
  readAbandoned: async () => [],
  remove: () => undefined,
};
