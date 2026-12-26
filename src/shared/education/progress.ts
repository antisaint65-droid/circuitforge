import { create } from 'zustand';
import { checkStrict, type Infer, int, object, oneOf, optional, positiveInt, record } from '../core/schema';
import type { StorageDriver } from '../persistence/driver';

export const PROGRESS_SCHEMA_VERSION = 1;
const KEY = 'education-progress';

/** What one person has read, across all projects. It belongs to the device, never to a project or its backups. */
export const educationalProgressSchema = object({
  schemaVersion: positiveInt,
  createdAt: int,
  updatedAt: int,
  lessons: record(object({ status: oneOf('opened', 'finished'), firstOpenedAt: int, finishedAt: optional(int) })),
});
export type EducationalProgress = Infer<typeof educationalProgressSchema>;

export interface ProgressState {
  progress: EducationalProgress;
  start(): Promise<void>;
  /** `finished` is never downgraded. */
  record(lessonId: string, status: 'opened' | 'finished'): void;
}

export function createProgressStore(driver: StorageDriver, now: () => number = Date.now) {
  const at = now();
  return create<ProgressState>()((set, get) => ({
    progress: { schemaVersion: PROGRESS_SCHEMA_VERSION, createdAt: at, updatedAt: at, lessons: {} },
    async start() {
      const stored = await driver.transaction(['settings'], 'read', (tx) => tx.get('settings', KEY));
      const checked = checkStrict(educationalProgressSchema, stored);
      if (checked.ok && checked.value.schemaVersion === PROGRESS_SCHEMA_VERSION) set({ progress: checked.value });
    },
    record(lessonId, status) {
      const { progress } = get();
      const known = progress.lessons[lessonId];
      if (known?.status === 'finished' || known?.status === status) return;
      const time = now();
      const next: EducationalProgress = {
        ...progress,
        updatedAt: time,
        lessons: {
          ...progress.lessons,
          [lessonId]: { status, firstOpenedAt: known?.firstOpenedAt ?? time, ...(status === 'finished' && { finishedAt: time }) },
        },
      };
      set({ progress: next });
      // Progress is a convenience: failing to store it must not interrupt work.
      driver.transaction(['settings'], 'write', (tx) => tx.put('settings', KEY, next)).catch(() => undefined);
    },
  }));
}
export type ProgressStore = ReturnType<typeof createProgressStore>;
