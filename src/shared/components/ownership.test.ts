import { describe, expect, it } from 'vitest';
import { updateProjectDefinition } from '../project/commands';
import { createFromTemplate } from '../project/templates';
import { runTransaction } from '../project/transaction';
import { BUILTIN_COMPONENTS } from './catalog';
import type { ComponentDefinition } from './model';
import { embedDefinition, planDefinitionUpdate } from './ownership';

const project = () => createFromTemplate('led-indicator', { name: 'x' });
const libraryLed = BUILTIN_COMPONENTS.find((d) => d.id === 'cf-led')!;
const led = (change: Partial<ComponentDefinition>): ComponentDefinition => ({ ...structuredClone(libraryLed), ...change });
const must = <T>(result: { ok: true; value: T } | { ok: false; error: unknown }): T => {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
};

describe('the library and the project', () => {
  it('share no data, so neither can change the other', () => {
    const doc = project();
    const copy = doc.definitions.find((d) => d.id === 'cf-led')!;
    expect(copy).toEqual(libraryLed);
    expect(copy).not.toBe(libraryLed);
    expect(copy.pins).not.toBe(libraryLed.pins);
    expect(() => ((libraryLed as { name: string }).name = 'Hacked')).toThrow();
    expect(() => libraryLed.pins.push(libraryLed.pins[0]!)).toThrow();
  });
  it('keep the version a project was made with when a newer part is placed', () => {
    const { definitions } = project();
    const result = must(embedDefinition(definitions, led({ version: 2, name: 'LED, revised' })));
    expect(result.definitions).toEqual(definitions);
    expect(result.keptVersion).toBe(1);
  });
  it('catch a library that changed a part without a new version', () => {
    const result = embedDefinition(project().definitions, led({ footprintRef: 'Other' }));
    expect(result.ok === false && result.error).toContain('needs a new version number');
  });
  it('add a part once', () => {
    const cap = BUILTIN_COMPONENTS.find((d) => d.id === 'cf-capacitor')!;
    const once = must(embedDefinition(project().definitions, cap)).definitions;
    expect(must(embedDefinition(once, cap)).definitions).toHaveLength(once.length);
  });
  it('cannot change a copy in place through a transaction', () => {
    const result = runTransaction(project(), {
      run: (tx) =>
        tx.update('definitions', (list) => list.map((d) => ({ ...d, pins: d.pins.map((p) => ({ ...p, number: `${p.number}x` })) }))),
    });
    expect(result.ok === false && result.error.message).toContain('without a new version number');
  });
});

describe('updating a part on request', () => {
  it('shows what will change first', () => {
    const next = led({ version: 2, pins: [{ ...libraryLed.pins[0]!, name: 'Cathode' }] });
    expect(must(planDefinitionUpdate(project(), next))).toEqual({
      componentId: 'cf-led',
      fromVersion: 1,
      toVersion: 2,
      affectedInstanceIds: ['d1'],
      changedPins: [{ before: libraryLed.pins[0], after: next.pins[0] }],
      unmappedPinIds: ['p2'],
    });
  });
  it('refuses to drop a connected pin, and changes nothing', () => {
    const doc = project();
    const result = runTransaction(doc, { run: updateProjectDefinition(led({ version: 2, pins: [libraryLed.pins[0]!] })).run });
    expect(result.ok === false && [result.error.code, result.error.message]).toEqual([
      'aborted',
      'Connected pins are missing from version 2: p2. Say where each one goes.',
    ]);
    expect(doc.definitions.find((d) => d.id === 'cf-led')?.version).toBe(1);
  });
  it('follows a pin map everywhere, keeping ids and other parts', () => {
    const doc = project();
    doc.firmware = {
      targets: [{ id: 't', name: 'MCU', platform: 'x', language: 'c' }],
      files: [],
      pinMappings: [{ targetId: 't', signal: 'LED', direction: 'output', pin: { componentId: 'd1', pinId: 'p2' } }],
    };
    const next = led({ version: 2, pins: [libraryLed.pins[0]!, { ...libraryLed.pins[1]!, id: 'anode' }] });
    const { project: updated } = must(runTransaction(doc, { run: updateProjectDefinition(next, { p2: 'anode' }).run }));
    expect(updated.components).toEqual(doc.components);
    expect(updated.connectivity.nets.find((n) => n.id === 'n-led')?.pins).toEqual([
      { componentId: 'r1', pinId: 'p2' },
      { componentId: 'd1', pinId: 'anode' },
    ]);
    expect(updated.firmware.pinMappings[0]?.pin.pinId).toBe('anode');
    expect(updated.definitions.find((d) => d.id === 'cf-led')?.version).toBe(2);
    expect(updated.definitions.find((d) => d.id === 'cf-resistor')).toEqual(doc.definitions.find((d) => d.id === 'cf-resistor'));
  });
  it('refuses maps that are wrong or would join two pins', () => {
    const next = led({ version: 2, pins: [libraryLed.pins[0]!, { ...libraryLed.pins[1]!, id: 'anode' }] });
    const run = (map: Record<string, string>) => runTransaction(project(), { run: updateProjectDefinition(next, map).run });
    expect(run({ p2: 'nowhere' }).ok).toBe(false);
    expect(run({ p9: 'anode' }).ok).toBe(false);
    const joined = run({ p2: 'p1' });
    expect(joined.ok === false && joined.error.message).toContain('two connected pins');
  });
  it('refuses parts the project does not use, and the version it already has', () => {
    expect(planDefinitionUpdate(project(), BUILTIN_COMPONENTS.find((d) => d.id === 'cf-capacitor')!).ok).toBe(false);
    expect(planDefinitionUpdate(project(), led({})).ok).toBe(false);
  });
});
