import { create } from 'zustand';
import type { StorageDriver } from '../persistence/driver';
import type { StudioId } from '../studio/ids';
import {
  type AppSettings,
  DEFAULT_SETTINGS,
  type EducationMode,
  type PreferenceKey,
  type PreferenceValue,
  readSettings,
  type StudioSettings,
} from './model';

const KEY = 'app';
const PENDING_KEY = 'circuitforge:settings';

/** Finishes at once, so a change is kept even if the page closes before the database has it. */
type PendingStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface SettingsState {
  settings: AppSettings;
  saveFailed: boolean;
  start(): Promise<void>;
  setUnits(units: AppSettings['units']): void;
  setPreference<K extends PreferenceKey>(key: K, value: PreferenceValue<K>): void;
  setStudioSetting(studio: StudioId, change: StudioSettings): void;
  setEducationMode(mode: EducationMode): void;
  /** `null` removes the override, so the studio follows the global mode again. */
  setStudioOverride(studio: StudioId, mode: EducationMode | null): void;
  dismissLesson(id: string): void;
  resetLessons(): void;
  toggleFavorite(partId: string): void;
  /** Newest first. The last 30 are kept. */
  noteRecentPart(partId: string): void;
  forgetPart(partId: string): void;
}

export function createSettingsStore(driver: StorageDriver, pending?: PendingStorage) {
  return create<SettingsState>()((set, get) => {
    let writes = 0;
    const quietly = <T>(action: () => T): T | null => {
      try {
        return action();
      } catch {
        return null;
      }
    };
    const update = (settings: AppSettings) => {
      set({ settings });
      const write = ++writes;
      quietly(() => pending?.setItem(PENDING_KEY, JSON.stringify(settings)));
      driver
        .transaction(['settings'], 'write', (tx) => tx.put('settings', KEY, settings))
        .then(() => {
          if (write === writes) quietly(() => pending?.removeItem(PENDING_KEY));
          set({ saveFailed: false });
        })
        .catch(() => set({ saveFailed: true }));
    };
    const updateEducation = (change: Partial<AppSettings['education']>) => {
      const { settings } = get();
      update({ ...settings, education: { ...settings.education, ...change } });
    };
    type Marks = NonNullable<AppSettings['library']>;
    const updateLibrary = (change: (marks: Marks) => Partial<Marks>) => {
      const { settings } = get();
      const marks = settings.library ?? { favorites: [], recent: [] };
      update({ ...settings, library: { ...marks, ...change(marks) } });
    };
    return {
      settings: DEFAULT_SETTINGS,
      saveFailed: false,
      async start() {
        const stored = await driver.transaction(['settings'], 'read', (tx) => tx.get('settings', KEY));
        const cutOff = quietly(() => JSON.parse(pending?.getItem(PENDING_KEY) ?? 'null'));
        if (cutOff) update(readSettings(cutOff));
        else set({ settings: readSettings(stored) });
      },
      setUnits: (units) => update({ ...get().settings, units }),
      setPreference: (key, value) => update({ ...get().settings, [key]: value, ...(key === 'profile' && { performance: value === 'performance' ? ('saver' as const) : ('balanced' as const) }) }),
      setStudioSetting: (studio, change) => {
        const { settings } = get();
        update({ ...settings, studios: { ...settings.studios, [studio]: { ...settings.studios?.[studio], ...change } } });
      },
      setEducationMode: (mode) => updateEducation({ mode }),
      setStudioOverride: (studio, mode) => {
        const { [studio]: _previous, ...others } = get().settings.education.overrides;
        updateEducation({ overrides: mode ? { ...others, [studio]: mode } : others });
      },
      dismissLesson: (id) => {
        const { dismissed } = get().settings.education;
        if (!dismissed.includes(id)) updateEducation({ dismissed: [...dismissed, id] });
      },
      resetLessons: () => updateEducation({ dismissed: [] }),
      toggleFavorite: (id) => updateLibrary(({ favorites }) => ({ favorites: favorites.includes(id) ? favorites.filter((f) => f !== id) : [...favorites, id] })),
      noteRecentPart: (id) => {
        if (get().settings.library?.recent[0] !== id) updateLibrary(({ recent }) => ({ recent: [id, ...recent.filter((r) => r !== id)].slice(0, 30) }));
      },
      forgetPart: (id) => updateLibrary(({ favorites, recent }) => ({ favorites: favorites.filter((f) => f !== id), recent: recent.filter((r) => r !== id) })),
    };
  });
}
export type SettingsStore = ReturnType<typeof createSettingsStore>;
