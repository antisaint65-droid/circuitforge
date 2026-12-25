import { check, type Infer, list, object, oneOf, optional, str } from '../core/schema';

export const EDUCATION_MODES = ['guided', 'on_demand', 'off'] as const;
export const educationModeSchema = oneOf(...EDUCATION_MODES);
export type EducationMode = Infer<typeof educationModeSchema>;

export const appSettingsSchema = object({
  units: oneOf('mm', 'mil'),
  education: object({
    mode: educationModeSchema,
    /** Studios without an entry follow `mode`. */
    overrides: object({
      board3d: optional(educationModeSchema),
      schematic: optional(educationModeSchema),
      testbench: optional(educationModeSchema),
      firmware: optional(educationModeSchema),
      library: optional(educationModeSchema),
      mechanical: optional(educationModeSchema),
    }),
    /** Lessons closed in Guided mode. They stay available on demand. */
    dismissed: list(str),
  }),
});
export type AppSettings = Infer<typeof appSettingsSchema>;

export const DEFAULT_SETTINGS: AppSettings = {
  units: 'mm',
  education: { mode: 'guided', overrides: {}, dismissed: [] },
};

/** Merges over the defaults, so settings saved by an older version keep loading. */
export function readSettings(stored: unknown): AppSettings {
  if (typeof stored !== 'object' || stored === null) return DEFAULT_SETTINGS;
  const raw = stored as Partial<AppSettings>;
  const parsed = check(appSettingsSchema, {
    ...DEFAULT_SETTINGS,
    ...raw,
    education: { ...DEFAULT_SETTINGS.education, ...raw.education },
  });
  return parsed.ok ? parsed.value : DEFAULT_SETTINGS;
}
