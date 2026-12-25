import { describe, expect, it } from 'vitest';
import { educationModeFor, findLesson, presentLesson } from '../education/engine';
import { createMemoryDriver } from '../persistence/memoryDriver';
import { STUDIO_IDS } from '../studio/ids';
import { type AppSettings, DEFAULT_SETTINGS, readSettings } from './model';
import { createSettingsStore } from './store';

const withEducation = (education: Partial<AppSettings['education']>): AppSettings => ({
  ...DEFAULT_SETTINGS,
  education: { ...DEFAULT_SETTINGS.education, ...education },
});

describe('education modes', () => {
  it('let one studio differ from the rest', () => {
    const settings = withEducation({ mode: 'off', overrides: { firmware: 'guided' } });
    expect(educationModeFor(settings, 'firmware')).toBe('guided');
    expect(educationModeFor(settings, 'schematic')).toBe('off');
    expect(educationModeFor(settings, 'hub')).toBe('off');
  });
  it('decide how a lesson appears', () => {
    const id = 'studio:schematic';
    expect(presentLesson(withEducation({ mode: 'guided' }), 'schematic', id)).toBe('open');
    expect(presentLesson(withEducation({ mode: 'guided', dismissed: [id] }), 'schematic', id)).toBe('button');
    expect(presentLesson(withEducation({ mode: 'on_demand' }), 'schematic', id)).toBe('button');
    expect(presentLesson(withEducation({ mode: 'off' }), 'schematic', id)).toBe('hidden');
  });
  it('every studio has an introduction', () => {
    for (const id of STUDIO_IDS) expect(findLesson(`studio:${id}`)).toBeDefined();
  });
});

describe('settings', () => {
  it('survive a restart', async () => {
    const driver = createMemoryDriver();
    const first = createSettingsStore(driver);
    first.getState().setEducationMode('on_demand');
    first.getState().setStudioOverride('library', 'off');
    first.getState().setUnits('mil');
    first.getState().setStudioOverride('board3d', 'guided');
    first.getState().setStudioOverride('board3d', null);
    const second = createSettingsStore(driver);
    await second.getState().start();
    expect(second.getState().settings).toEqual({
      units: 'mil',
      education: { mode: 'on_demand', overrides: { library: 'off' }, dismissed: [] },
    });
  });
  it('fall back safely from missing, partial or damaged data', () => {
    expect(readSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(readSettings({ units: 'mil' })).toEqual({ ...DEFAULT_SETTINGS, units: 'mil' });
    expect(readSettings({ units: 'furlong' })).toEqual(DEFAULT_SETTINGS);
  });
});
