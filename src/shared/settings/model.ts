import { check, type Infer, list, object, oneOf, optional, str } from '../core/schema';

export const EDUCATION_MODES = ['guided', 'on_demand', 'off'] as const;
export const educationModeSchema = oneOf(...EDUCATION_MODES);
export type EducationMode = Infer<typeof educationModeSchema>;

export const THEMES = ['system', 'dark', 'light', 'contrast'] as const;
export const PLACEHOLDER_VIEWS = ['plan', 'data'] as const;

/** Settings for one studio. Studios add their own fields here as they are built. */
const studioSettingsSchema = object({
  /** Which half of the placeholder opens first. */
  opensOn: optional(oneOf(...PLACEHOLDER_VIEWS)),
});

export const appSettingsSchema = object({
  units: oneOf('mm', 'mil'),
  // Absent means the default in PREFERENCE_DEFAULTS, so settings saved before
  // these existed stay valid and a default can improve for people who never chose.
  theme: optional(oneOf(...THEMES)),
  motion: optional(oneOf('system', 'reduced')),
  rendering: optional(oneOf('auto', 'full', 'reduced')),
  /** How much the app may ask of the phone. */
  profile: optional(oneOf('performance', 'balanced', 'high_fidelity')),
  /** What 0.8.0 and earlier read. Kept in step with `profile`, so going back to one of them loses nothing. */
  performance: optional(oneOf('balanced', 'saver')),
  offline: optional(oneOf('keep', 'online_only')),
  studios: optional(
    object({
      board3d: optional(studioSettingsSchema),
      schematic: optional(studioSettingsSchema),
      testbench: optional(studioSettingsSchema),
      firmware: optional(studioSettingsSchema),
      library: optional(studioSettingsSchema),
      mechanical: optional(studioSettingsSchema),
    }),
  ),
  /** Library part ids. Kept here because they are about the person, not the parts. */
  library: optional(object({ favorites: list(str), recent: list(str) })),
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

export const PREFERENCE_DEFAULTS = {
  theme: 'dark',
  motion: 'system',
  rendering: 'auto',
  profile: 'balanced',
  offline: 'keep',
} as const satisfies Partial<AppSettings>;
export type PreferenceKey = keyof typeof PREFERENCE_DEFAULTS;
export type PreferenceValue<K extends PreferenceKey> = NonNullable<AppSettings[K]>;

export const preference = <K extends PreferenceKey>(settings: AppSettings, key: K): PreferenceValue<K> =>
  (settings[key] ?? PREFERENCE_DEFAULTS[key]) as PreferenceValue<K>;

export type StudioSettings = Infer<typeof studioSettingsSchema>;

/** Merges over the defaults, so settings saved by an older version keep loading. */
export function readSettings(stored: unknown): AppSettings {
  if (typeof stored !== 'object' || stored === null) return DEFAULT_SETTINGS;
  const raw = stored as Partial<AppSettings>;
  // Before there were profiles, there was a battery saver. It is the Performance profile now.
  const profile = raw.profile ?? (raw.performance === 'saver' ? 'performance' : raw.performance === 'balanced' ? 'balanced' : undefined);
  const parsed = check(appSettingsSchema, {
    ...DEFAULT_SETTINGS,
    ...raw,
    ...(profile && { profile }),
    education: { ...DEFAULT_SETTINGS.education, ...raw.education },
  });
  return parsed.ok ? parsed.value : DEFAULT_SETTINGS;
}
