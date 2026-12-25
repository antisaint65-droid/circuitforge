import { create } from 'zustand';
import type { StorageDriver } from '../persistence/driver';
import type { StudioId } from '../studio/ids';
import { type AppSettings, DEFAULT_SETTINGS, type EducationMode, readSettings } from './model';

const KEY = 'app';

export interface SettingsState {
  settings: AppSettings;
  saveFailed: boolean;
  start(): Promise<void>;
  setUnits(units: AppSettings['units']): void;
  setEducationMode(mode: EducationMode): void;
  /** `null` removes the override, so the studio follows the global mode again. */
  setStudioOverride(studio: StudioId, mode: EducationMode | null): void;
  dismissLesson(id: string): void;
  resetLessons(): void;
}

export function createSettingsStore(driver: StorageDriver) {
  return create<SettingsState>()((set, get) => {
    const update = (settings: AppSettings) => {
      set({ settings });
      driver
        .transaction(['settings'], 'write', (tx) => tx.put('settings', KEY, settings))
        .then(() => set({ saveFailed: false }))
        .catch(() => set({ saveFailed: true }));
    };
    const updateEducation = (change: Partial<AppSettings['education']>) => {
      const { settings } = get();
      update({ ...settings, education: { ...settings.education, ...change } });
    };
    return {
      settings: DEFAULT_SETTINGS,
      saveFailed: false,
      async start() {
        const stored = await driver.transaction(['settings'], 'read', (tx) => tx.get('settings', KEY));
        set({ settings: readSettings(stored) });
      },
      setUnits: (units) => update({ ...get().settings, units }),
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
    };
  });
}
export type SettingsStore = ReturnType<typeof createSettingsStore>;
