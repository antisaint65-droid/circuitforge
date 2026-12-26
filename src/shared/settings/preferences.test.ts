import { describe, expect, it } from 'vitest';
import { createMemoryDriver } from '../persistence/memoryDriver';
import { budgetFor, createResourceManager, type DeviceConditions } from '../resources/manager';
import { preference, PREFERENCE_DEFAULTS, readSettings } from './model';
import { createSettingsStore } from './store';

const PHONE: DeviceConditions = { cores: 8, memoryGb: 8, pageHidden: false, battery: { level: 0.9, charging: false }, thermal: 'unknown' };

describe('preferences', () => {
  it('survive a restart, each studio on its own', async () => {
    const driver = createMemoryDriver();
    const first = createSettingsStore(driver).getState();
    first.setPreference('theme', 'light');
    first.setPreference('motion', 'reduced');
    first.setPreference('rendering', 'reduced');
    first.setPreference('performance', 'saver');
    first.setPreference('offline', 'online_only');
    first.setStudioSetting('firmware', { opensOn: 'data' });
    first.setStudioSetting('library', { opensOn: 'plan' });
    const next = createSettingsStore(driver);
    await next.getState().start();
    expect(next.getState().settings).toMatchObject({
      theme: 'light',
      motion: 'reduced',
      rendering: 'reduced',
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
});

describe('the resource budget follows preferences', () => {
  it('in what it allows', () => {
    const budget = (rendering: 'auto' | 'full' | 'reduced', performance: 'balanced' | 'saver', more: Partial<DeviceConditions> = {}) =>
      budgetFor({ ...PHONE, ...more }, { rendering, performance });
    expect(budget('auto', 'balanced')).toEqual({ maxJobs: 4, backgroundPaused: false, renderQuality: 'full' });
    expect(budget('auto', 'saver')).toEqual({ maxJobs: 1, backgroundPaused: true, renderQuality: 'reduced' });
    expect(budget('full', 'saver').renderQuality).toBe('full');
    expect(budget('reduced', 'balanced')).toEqual({ maxJobs: 4, backgroundPaused: false, renderQuality: 'reduced' });
    expect(budget('full', 'balanced', { pageHidden: true }).renderQuality).toBe('paused');
  });
  it('at once, for jobs already waiting, and never for engineering checks', async () => {
    const settings = createSettingsStore(createMemoryDriver());
    settings.getState().setPreference('performance', 'saver');
    const manager = createResourceManager({ read: () => PHONE, subscribe: (f) => settings.subscribe(f) }, (c) =>
      budgetFor(c, { rendering: 'auto', performance: preference(settings.getState().settings, 'performance') }),
    );
    const done: string[] = [];
    const job = (name: string, priority: 'background' | 'interactive') => manager.run({ kind: 'other', priority }, async () => done.push(name));
    const waiting = job('background', 'background');
    await job('check', 'interactive');
    expect(done).toEqual(['check']);
    settings.getState().setPreference('performance', 'balanced');
    await waiting;
    expect(done).toEqual(['check', 'background']);
  });
});
