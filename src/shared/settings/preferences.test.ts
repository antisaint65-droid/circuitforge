import { describe, expect, it } from 'vitest';
import { createMemoryDriver } from '../persistence/memoryDriver';
import { budgetFor, createResourceManager, type DeviceConditions, type ResourceProfile, SIMULATION_CEILING } from '../resources/manager';
import { preference, PREFERENCE_DEFAULTS, readSettings } from './model';
import { createSettingsStore } from './store';

const PHONE: DeviceConditions = { cores: 8, memoryGb: 8, pageHidden: false, battery: { level: 0.9, charging: false }, thermal: 'unknown' };

const REST = { renderEased: false, pageHidden: false };
const BALANCED = { ...REST, simulation: { maxRunMs: 60_000, maxHiddenMs: 120_000, maxResultBytes: 64e6, maxMemoryMb: 256, maxScratchBytes: 128e6 } };
const PERFORMANCE = { ...REST, simulation: { maxRunMs: 30_000, maxHiddenMs: 30_000, maxResultBytes: 16e6, maxMemoryMb: 128, maxScratchBytes: 32e6 } };

describe('preferences', () => {
  it('survive a restart, each studio on its own', async () => {
    const driver = createMemoryDriver();
    const first = createSettingsStore(driver).getState();
    first.setPreference('theme', 'light');
    first.setPreference('motion', 'reduced');
    first.setPreference('rendering', 'reduced');
    first.setPreference('profile', 'performance');
    first.setPreference('offline', 'online_only');
    first.setStudioSetting('firmware', { opensOn: 'data' });
    first.setStudioSetting('library', { opensOn: 'plan' });
    const next = createSettingsStore(driver);
    await next.getState().start();
    expect(next.getState().settings).toMatchObject({
      theme: 'light',
      motion: 'reduced',
      rendering: 'reduced',
      profile: 'performance',
      // For going back to 0.8.0, which knows only this.
      performance: 'saver',
      offline: 'online_only',
      studios: { firmware: { opensOn: 'data' }, library: { opensOn: 'plan' } },
      education: { mode: 'guided' },
    });
  });
  it('use the default until chosen, so 0.3 settings load unchanged', () => {
    const old = { units: 'mil', education: { mode: 'off', overrides: { firmware: 'guided' }, dismissed: ['a'] } };
    const settings = readSettings(old);
    expect(settings).toEqual(old);
    for (const [key, value] of Object.entries(PREFERENCE_DEFAULTS)) {
      expect(preference(settings, key as keyof typeof PREFERENCE_DEFAULTS)).toBe(value);
    }
  });
  it('turn the old battery saver into the Performance profile, and touch nothing else', () => {
    const old = { units: 'mil', theme: 'light', rendering: 'full', library: { favorites: ['a'], recent: ['b'] }, education: { mode: 'off', overrides: {}, dismissed: ['x'] } };
    expect(readSettings({ ...old, performance: 'saver' })).toEqual({ ...old, performance: 'saver', profile: 'performance' });
    expect(readSettings({ ...old, performance: 'balanced' })).toEqual({ ...old, performance: 'balanced', profile: 'balanced' });
    // A choice made since then wins over the old one.
    expect(preference(readSettings({ ...old, performance: 'balanced', profile: 'high_fidelity' }), 'profile')).toBe('high_fidelity');
  });
  it('still say something 0.8.0 understands, for every profile', () => {
    const settings = createSettingsStore(createMemoryDriver());
    for (const [profile, performance] of [['high_fidelity', 'balanced'], ['performance', 'saver'], ['balanced', 'balanced']] as const) {
      settings.getState().setPreference('profile', profile);
      expect(settings.getState().settings).toMatchObject({ profile, performance });
    }
  });
});

describe('the resource budget follows preferences', () => {
  it('in what it allows', () => {
    const budget = (rendering: 'auto' | 'full' | 'reduced', profile: ResourceProfile, more: Partial<DeviceConditions> = {}) =>
      budgetFor({ ...PHONE, ...more }, { rendering, profile });
    expect(budget('auto', 'balanced')).toEqual({ ...BALANCED, maxJobs: 4, backgroundPaused: false, renderQuality: 'full', maxPixelRatio: 2 });
    expect(budget('auto', 'performance')).toEqual({ ...PERFORMANCE, maxJobs: 1, backgroundPaused: true, renderQuality: 'reduced', maxPixelRatio: 1 });
    expect(budget('full', 'performance').renderQuality).toBe('full');
    expect(budget('reduced', 'balanced')).toEqual({ ...BALANCED, maxJobs: 4, backgroundPaused: false, renderQuality: 'reduced', maxPixelRatio: 1 });
    expect(budget('full', 'balanced', { pageHidden: true }).renderQuality).toBe('paused');
  });
  it('and no profile goes past what protects the phone', () => {
    const low = { battery: { level: 0.1, charging: false } };
    for (const profile of ['performance', 'balanced', 'high_fidelity'] as const) {
      const of = (more: Partial<DeviceConditions>) => budgetFor({ ...PHONE, ...more }, { rendering: 'auto', profile });
      expect(of(low)).toEqual({ ...PERFORMANCE, maxJobs: 1, backgroundPaused: true, renderQuality: 'reduced', maxPixelRatio: 1 });
      expect(of({ thermal: 'hot' })).toEqual(of(low));
      expect(of({ pageHidden: true })).toMatchObject({ renderQuality: 'paused', backgroundPaused: true, pageHidden: true });
      const { simulation } = of({});
      for (const key of Object.keys(SIMULATION_CEILING) as (keyof typeof SIMULATION_CEILING)[]) expect(simulation[key]).toBeLessThanOrEqual(SIMULATION_CEILING[key]);
    }
    expect(budgetFor(PHONE, { rendering: 'auto', profile: 'high_fidelity' }).maxPixelRatio).toBe(3);
  });
  it('at once, for jobs already waiting, and never for engineering checks', async () => {
    const settings = createSettingsStore(createMemoryDriver());
    settings.getState().setPreference('profile', 'performance');
    const manager = createResourceManager({ read: () => PHONE, subscribe: (f) => settings.subscribe(f) }, (c) =>
      budgetFor(c, { rendering: 'auto', profile: preference(settings.getState().settings, 'profile') }),
    );
    const done: string[] = [];
    const job = (name: string, priority: 'background' | 'interactive') => manager.run({ kind: 'other', priority }, async () => done.push(name));
    const waiting = job('background', 'background');
    await job('check', 'interactive');
    expect(done).toEqual(['check']);
    settings.getState().setPreference('profile', 'balanced');
    await waiting;
    expect(done).toEqual(['check', 'background']);
  });
});
