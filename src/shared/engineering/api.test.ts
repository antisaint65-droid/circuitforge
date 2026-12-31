import { beforeEach, describe, expect, it } from 'vitest';
import { STUDIOS } from '@/app/studios';
import { BUILTIN_COMPONENTS } from '../components/catalog';
import type { ComponentDefinition } from '../components/model';
import { mm } from '../core/units';
import { readLibraryFiles } from '../library/exchange';
import { createComponentLibrary } from '../library/library';
import { createLibraryRepository } from '../library/repository';
import { createMemoryDriver } from '../persistence/memoryDriver';
import { createProjectDocument } from '../project/model';
import { createProjectRepository, type ProjectRepository } from '../project/repository';
import { createProjectStore, type ProjectStore } from '../project/store';
import { createRecordRepository } from '../records/repository';
import { createValidationService } from '../validation/service';
import { createEngineeringCore, type EngineeringApi, type EngineeringCore } from './api';
import { COMMANDS, type CommandType } from './commands';
import type { EngineeringEvent } from './events';

const part = (id: string) => BUILTIN_COMPONENTS.find((d) => d.id === id)!;
const RESISTOR = part('cf-resistor');
const LED = part('cf-led');
const POWER = part('cf-power-input-2');
/** A chip with the pin types that matter to connection checks. */
const CHIP: ComponentDefinition = {
  id: 'chip',
  version: 1,
  name: 'Test chip',
  description: '',
  category: 'integrated_circuit',
  referencePrefix: 'U',
  source: 'user',
  specifications: [],
  footprintRef: 'fp-chip',
  pins: [
    { id: 'vcc', number: '1', name: 'VCC', type: 'power_in', required: true, role: 'power', voltageRange: { min: 1.8, max: 3.6 } },
    { id: 'gnd', number: '2', name: 'GND', type: 'power_in', required: true, role: 'ground' },
    { id: 'out', number: '3', name: 'OUT', type: 'output', required: false },
    { id: 'nc', number: '4', name: 'NC', type: 'no_connect', required: false },
  ],
};

let store: ProjectStore;
let repository: ProjectRepository;
let core: EngineeringCore;
let api: EngineeringApi;
beforeEach(async () => {
  const driver = createMemoryDriver();
  repository = createProjectRepository(driver);
  store = createProjectStore(repository);
  core = createEngineeringCore({
    projects: store,
    repository,
    records: createRecordRepository(driver),
    library: createComponentLibrary(createLibraryRepository(driver), async (files) => readLibraryFiles(files, 1)),
    validation: createValidationService(() => {
      throw new Error('no worker here');
    }),
    now: () => 5000,
  });
  api = core.api;
  const doc = await store.getState().add(createProjectDocument({ name: 'Bench' }));
  await store.getState().open(doc.id);
});

const must = <T>(result: { ok: true; value: T } | { ok: false; error: unknown }): T => {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
};
const add = (definition: ComponentDefinition, reference?: string) => must(api.execute({ type: 'component.add', definition, reference })).createdId!;
const net = (name: string, more = {}) => must(api.execute({ type: 'net.create', name, ...more })).createdId!;
const connect = (netId: string, componentId: string, pinId: string) => api.execute({ type: 'pin.connect', netId, pin: { componentId, pinId } });
const refusal = (result: ReturnType<EngineeringApi['execute']>) => {
  if (result.ok) throw new Error('Expected a refusal');
  return result.error;
};

describe('parts', () => {
  it('are created with an id, the next free name and their own copy of the definition', () => {
    const first = add(RESISTOR);
    add(RESISTOR, 'R3');
    add(RESISTOR);
    add(RESISTOR);
    expect(api.query.project()!.components.map((c) => c.reference)).toEqual(['R1', 'R3', 'R2', 'R4']);
    expect(api.query.component(first)).toMatchObject({ definitionId: 'cf-resistor', doNotPopulate: false });
    expect(api.query.project()!.definitions).toEqual([RESISTOR]);
    expect(api.query.definitionOf(first)).not.toBe(RESISTOR);
  });
  it('refuse a name that is taken or empty', () => {
    add(RESISTOR);
    expect(refusal(api.execute({ type: 'component.add', definition: RESISTOR, reference: 'R1' })).message).toBe('R1 is already in use.');
    expect(api.execute({ type: 'component.add', definition: RESISTOR, reference: ' ' }).ok).toBe(false);
    const other = add(RESISTOR);
    expect(api.execute({ type: 'component.update', componentId: other, reference: 'R1' }).ok).toBe(false);
    must(api.execute({ type: 'component.update', componentId: other, reference: 'R2', value: '10k' }));
    expect(api.query.component(other)?.value).toBe('10k');
  });
  it('keep the version already in the project, and say so', () => {
    add(LED);
    const receipt = must(api.execute({ type: 'component.add', definition: { ...LED, version: 2, name: 'LED' } }));
    expect(receipt.notices.join()).toContain('keeps version 1');
    expect(api.query.project()!.definitions[0]!.version).toBe(1);
  });
  it('take every reference with them when deleted, and undo brings it all back', () => {
    const r = add(RESISTOR);
    const u = add(CHIP);
    const n = net('SIG');
    must(connect(n, r, 'p1'));
    must(connect(n, u, 'out'));
    must(api.execute({ type: 'fault.create', name: 'Loose', kind: 'open_pin', pin: { componentId: u, pinId: 'out' } }));
    must(
      store.getState().transact({
        label: 'Place',
        run: (tx) => {
          tx.update('pcb', (p) => ({ ...p, footprints: [{ id: 'f', componentId: u, position: { x: 0, y: 0 }, rotation: 0, side: 'front', locked: false }] }));
          tx.update('firmware', (f) => ({
            ...f,
            targets: [{ id: 't', name: 'Blink', platform: 'x', language: 'c' }],
            pinMappings: [{ targetId: 't', signal: 'LED', direction: 'output', pin: { componentId: u, pinId: 'out' } }],
          }));
        },
      }),
    );
    const before = api.query.project()!;
    const receipt = must(api.execute({ type: 'component.remove', componentId: u }));
    expect(receipt.notices).toEqual(['Also deleted test faults on U1: Loose.', 'Also removed firmware pin names: LED.']);
    const after = api.query.project()!;
    expect([after.pcb.footprints, after.faults, after.firmware.pinMappings, api.query.net(n)!.pins.length]).toEqual([[], [], [], 1]);
    api.undo();
    for (const key of ['components', 'connectivity', 'pcb', 'faults', 'firmware'] as const) expect(api.query.project()![key]).toEqual(before[key]);
  });
});

describe('connections', () => {
  it('come only from nets', () => {
    const [r1, r2] = [add(RESISTOR), add(RESISTOR)];
    expect(api.query.connectedPins({ componentId: r1, pinId: 'p2' })).toEqual([]);
    const n = net('MID');
    must(connect(n, r1, 'p2'));
    must(connect(n, r2, 'p1'));
    expect(api.query.connectedPins({ componentId: r1, pinId: 'p2' })).toEqual([{ componentId: r2, pinId: 'p1' }]);
    expect(api.query.netOfPin({ componentId: r2, pinId: 'p1' })?.name).toBe('MID');
    expect(api.query.netOfPin({ componentId: r2, pinId: 'p2' })).toBeNull();
  });
  it('are never made by placing parts beside or on top of each other', async () => {
    const footprint = {
      id: 'Resistor_SMD:R_0805_2012Metric',
      version: 1,
      name: 'Two pads',
      source: 'user' as const,
      pads: ['1', '2'].map((number, i) => ({
        id: number, number, shape: 'rect' as const, mount: 'smd' as const, position: { x: mm(i * 2), y: 0 }, width: mm(1), height: mm(1), rotation: 0,
      })),
    };
    const [r1, r2] = [add(RESISTOR), add(RESISTOR)];
    must(api.execute({ type: 'footprint.add', footprint }));
    must(
      store.getState().transact({
        label: 'Stack the parts exactly',
        run: (tx) => {
          tx.update('pcb', (p) => ({
            ...p,
            footprints: [r1, r2].map((componentId, i) => ({ id: `f${i}`, componentId, position: { x: 0, y: 0 }, rotation: 0, side: 'front' as const, locked: false })),
          }));
          tx.update('schematic', (s) => ({
            sheets: s.sheets.map((sheet) => ({
              ...sheet,
              symbols: [r1, r2].map((componentId, i) => ({ id: `s${i}`, componentId, unit: 1, position: { x: 0, y: 0 }, rotation: 0, mirrored: false })),
            })),
          }));
        },
      }),
    );
    expect(api.query.project()!.connectivity.nets).toEqual([]);
    expect(api.query.connectedPins({ componentId: r1, pinId: 'p1' })).toEqual([]);
    expect(api.query.unconnectedPins()).toHaveLength(4);
    // The overlap is reported as the fault it is.
    const shorts = (await api.query.diagnostics()).filter((d) => d.ruleId === 'copper-short');
    expect(shorts.map((d) => d.message)).toContain('Short circuit: R1 pad 1 touches R2 pad 1.');
  });
  it('list open pins, leaving out no-connect pins and counting lone pins as open', () => {
    const u = add(CHIP);
    must(connect(net('LONELY'), u, 'out'));
    expect(api.query.unconnectedPins().map((p) => [p.label, p.required])).toEqual([
      ['U1 pin 1 (VCC)', true],
      ['U1 pin 2 (GND)', true],
      ['U1 pin 3 (OUT)', false],
    ]);
  });
  it('refuse power to ground, whichever way round', () => {
    const [u, j] = [add(CHIP), add(POWER)];
    const supply = net('V');
    must(connect(supply, j, 'p1'));
    expect(refusal(connect(supply, u, 'gnd')).diagnostics).toMatchObject([{ code: 'power-ground-short', level: 'blocking' }]);
    const ground = net('GND', { kind: 'ground' });
    const refused = refusal(api.execute({ type: 'pin.connect', netId: ground, pin: { componentId: u, pinId: 'vcc' }, approve: ['move', 'second_driver', 'voltage'] }));
    expect([refused.code, refused.message]).toEqual(['aborted', 'U1 pin 1 is power and GND is ground. Joining them is a short circuit.']);
  });
  it('refuse pins that do not exist or must stay open', () => {
    const u = add(CHIP);
    const n = net('A');
    expect(refusal(connect(n, u, 'nc')).diagnostics[0]!.code).toBe('no-connect-pin');
    expect(refusal(connect(n, u, 'zz')).diagnostics[0]!.code).toBe('pin-missing');
    expect(refusal(connect('zz', u, 'out')).diagnostics[0]!.code).toBe('net-missing');
  });
  it('ask before moving a pin, adding a second driver or exceeding a voltage', () => {
    const [u1, u2] = [add(CHIP), add(CHIP)];
    const [a, b, five] = [net('A'), net('B'), net('+5V', { nominalVoltage: 5 })];
    must(connect(a, u1, 'out'));
    const ask = (netId: string, componentId: string, pinId: string, decision: 'move' | 'second_driver' | 'voltage') => {
      const before = api.query.project();
      expect(refusal(connect(netId, componentId, pinId)).diagnostics).toMatchObject([{ level: 'needs_decision', decision }]);
      expect(api.query.project()).toBe(before);
      must(api.execute({ type: 'pin.connect', netId, pin: { componentId, pinId }, approve: [decision] }));
    };
    ask(a, u2, 'out', 'second_driver');
    ask(b, u1, 'out', 'move');
    ask(five, u1, 'vcc', 'voltage');
    expect(api.query.net(a)!.pins).toEqual([{ componentId: u2, pinId: 'out' }]);
  });
  it('do nothing when the pin is already there', () => {
    const u = add(CHIP);
    const n = net('A');
    must(connect(n, u, 'out'));
    expect(must(connect(n, u, 'out')).changed).toEqual([]);
    must(api.execute({ type: 'pin.disconnect', pin: { componentId: u, pinId: 'out' } }));
    expect(api.query.net(n)!.pins).toEqual([]);
  });
});

describe('nets', () => {
  it('can have settings added and cleared', () => {
    const id = net('VBUS');
    must(api.execute({ type: 'net.update', netId: id, kind: 'power', nominalVoltage: 5, voltageRange: { min: 4.5, max: 5.5 } }));
    expect(api.query.netByName('VBUS')).toMatchObject({ kind: 'power', nominalVoltage: 5 });
    must(api.execute({ type: 'net.update', netId: id, name: 'VIN', nominalVoltage: null }));
    expect(api.query.net(id)).toEqual({ id, name: 'VIN', kind: 'power', netClassId: 'default', pins: [], voltageRange: { min: 4.5, max: 5.5 } });
  });
  it('need a unique name and a real domain', () => {
    net('A');
    expect(api.execute({ type: 'net.create', name: 'A' }).ok).toBe(false);
    expect(refusal(api.execute({ type: 'net.create', name: 'B', domainId: 'nope' })).code).toBe('invalid');
    const domainId = must(api.execute({ type: 'domain.create', name: 'Mains', isolated: true })).createdId!;
    must(api.execute({ type: 'net.create', name: 'B', domainId }));
  });
  it('cannot be deleted from under something that uses them', () => {
    const id = net('SIG');
    must(api.execute({ type: 'design_rule.create', name: 'Wide', kind: 'track_width', minimum: mm(1), scope: 'net', targetId: id }));
    expect(refusal(api.execute({ type: 'net.remove', netId: id })).details).toEqual(['design rules: 1']);
    must(api.execute({ type: 'design_rule.remove', ruleId: api.query.project()!.designRules[0]!.id }));
    must(api.execute({ type: 'net.remove', netId: id }));
  });
  it('carry design rules and faults along in a merge, with structured reasons', () => {
    const [a, b, c] = [net('A'), net('B', { nominalVoltage: 5 }), net('C')];
    must(api.execute({ type: 'design_rule.create', name: 'Wide', kind: 'track_width', minimum: mm(1), scope: 'net', targetId: b }));
    must(api.execute({ type: 'fault.create', name: 'Short', kind: 'short', netIds: [b, c] }));
    const receipt = must(api.execute({ type: 'net.merge', intoId: a, fromId: b }));
    expect(receipt.diagnostics.map((d) => d.code)).toContain('constraint-inherited');
    expect([api.query.project()!.designRules[0]!.targetId, api.query.project()!.faults[0]!.netIds]).toEqual([a, [a, c]]);
    expect(refusal(api.execute({ type: 'net.merge', intoId: a, fromId: c })).message).toContain('"Short" joins these two nets');
  });
});

describe('jobs and faults', () => {
  it('record who made what and when', () => {
    const [a, b] = [net('A'), net('B')];
    expect(refusal(api.execute({ type: 'fault.create', name: 'Bad', kind: 'short', netIds: [a, a] })).message).toBe('A short needs two different nets.');
    must(api.execute({ type: 'fault.create', name: 'Short', kind: 'short', netIds: [a, b] }));
    expect(api.query.project()!.faults[0]).toMatchObject({ createdAt: 5000, updatedAt: 5000, enabled: true });
    expect(api.query.net(a)!.pins).toEqual([]);
  });
  it('block a manufacturing job while there are errors', () => {
    const job = { type: 'manufacturing_job.create' as const, outputs: ['gerber' as const, 'drill' as const], boardQuantity: 5, finish: 'enig' as const };
    must(api.execute({ ...job, name: 'Early' }));
    must(api.execute({ type: 'net.create', name: 'Odd', voltageRange: { min: 5, max: 1 } }));
    must(api.execute({ ...job, name: 'Broken' }));
    expect(api.query.project()!.manufacturing.jobs.map((j) => j.status)).toEqual(['draft', 'blocked']);
  });
});

describe('commands', () => {
  it('run as one change, or not at all', () => {
    const n = net('A');
    const before = api.query.project();
    const failed = api.executeAll('Add two', [
      { type: 'component.add', definition: RESISTOR },
      { type: 'component.add', definition: LED },
      { type: 'net.create', name: 'A' },
    ]);
    expect(failed.ok === false && [failed.error.index, failed.error.message]).toEqual([2, 'A is already in use.']);
    expect(api.query.project()).toBe(before);

    const done = must(api.executeAll('Add two', [{ type: 'component.add', definition: RESISTOR }, { type: 'component.add', definition: RESISTOR }]));
    expect(done.reports.map((r) => api.query.component(r.createdId!)?.reference)).toEqual(['R1', 'R2']);
    expect(store.getState().undoLabel).toBe('Add two');
    api.undo();
    expect(api.query.project()!.components).toEqual([]);
    expect(api.query.net(n)).not.toBeNull();
    api.redo();
    expect(api.query.project()!.components).toHaveLength(2);
  });
  it('are refused when based on an old state', () => {
    const basedOn = api.stamp()!;
    net('A');
    expect(refusal(api.execute({ type: 'net.create', name: 'B' }, { basedOn })).code).toBe('conflict');
  });
  it('are refused with no project open', async () => {
    await store.getState().remove(api.query.project()!.id);
    expect(refusal(api.execute({ type: 'net.create', name: 'A' })).code).toBe('no_project');
    expect([api.query.project(), api.query.netlist(), await api.query.diagnostics(), await api.query.revisions()]).toEqual([null, [], [], []]);
  });
  it('that do not exist are refused, whatever they are called', () => {
    for (const type of ['nope', 'toString', '__proto__']) expect(refusal(api.execute({ type } as never)).code).toBe('not_permitted');
  });
  it('neither keep nor freeze the objects passed to them', () => {
    const parameters = { tolerance: '5%' };
    const id = must(api.execute({ type: 'component.add', definition: RESISTOR, parameters })).createdId!;
    parameters.tolerance = '1%';
    expect(api.query.component(id)!.parameters).toEqual({ tolerance: '5%' });
  });
  it('that are malformed cannot damage the project', () => {
    const before = api.query.project();
    for (const bad of [
      { type: 'component.add' },
      { type: 'net.create', name: 5 },
      { type: 'net.create', name: 'X', nominalVoltage: '5' },
      { type: 'design_rule.create', name: 'X', kind: 'clearance', minimum: -1, scope: 'board' },
      { type: 'design_rule.create', name: 'X', kind: 'clearance', minimum: 1, scope: 'net' },
    ]) {
      expect(api.execute(bad as never).ok).toBe(false);
    }
    expect(api.query.project()).toBe(before);
  });
});

describe('studios', () => {
  it('may run only the commands their manifest covers', () => {
    const allowed = (id: string) => {
      const studio = STUDIOS.find((s) => s.id === id)!;
      const limited = core.forStudio(studio);
      return (Object.keys(COMMANDS) as CommandType[]).filter((type) => {
        const result = limited.execute({ type } as never);
        return result.ok || result.error.code !== 'not_permitted';
      });
    };
    expect(allowed('testbench')).toEqual(['fault.create', 'fault.remove']);
    expect(allowed('board3d')).toEqual([
      // Named one by one: it may place a part, but not edit or delete parts.
      'component.add', 'definition.update',
      'placement.add', 'placement.update', 'placement.remove', 'board.update', 'board.sync', 'mounting_hole.add', 'mounting_hole.update', 'mounting_hole.remove',
      'design_rule.create', 'design_rule.update', 'guardrails.profile', 'guardrails.severity', 'design_rule.remove', 'manufacturing_job.create',
    ]);
    expect(allowed('library')).toEqual(['definition.update', 'definition.add', 'definition.remove', 'footprint.add', 'symbol.add']);
    expect(allowed('mechanical')).toEqual(['mounting_hole.add', 'mounting_hole.update', 'mounting_hole.remove']);
    expect(allowed('schematic')).toContain('pin.connect');
    // One command that reaches the board, and no other.
    expect(allowed('schematic').filter((type) => /^(placement|board|mounting_hole|design_rule|manufacturing|fault)/.test(type))).toEqual(['board.sync']);
  });
  it('cannot smuggle a command in a batch', () => {
    const bench = core.forStudio({ id: 'testbench', writes: ['faults'] });
    const before = api.query.project();
    const result = bench.executeAll('Mixed', [{ type: 'fault.remove', faultId: 'x' }, { type: 'net.create', name: 'A' }]);
    expect(result.ok === false && [result.error.code, result.error.index]).toEqual(['not_permitted', 1]);
    expect(api.query.project()).toBe(before);
  });
  it('cannot change what a query returns', () => {
    add(RESISTOR);
    expect(() => ((api.query.project()!.components[0] as { value: string }).value = 'x')).toThrow();
  });
});

describe('events', () => {
  const record = () => {
    const seen: EngineeringEvent[] = [];
    api.events.onAny((e) => seen.push(e));
    return seen;
  };
  it('say what changed, who did it, and when it was saved', async () => {
    const seen = record();
    core.forStudio({ id: 'schematic', writes: ['connectivity'] }).execute({ type: 'net.create', name: 'A' });
    expect(seen).toMatchObject([{ type: 'project.changed', label: 'Add net', source: 'schematic', origin: 'edit', slices: ['connectivity'] }]);
    await store.getState().retrySave();
    expect(seen.at(-1)).toMatchObject({ type: 'project.saved', revision: 1 });
    api.undo();
    expect(seen.at(-1)).toMatchObject({ type: 'project.changed', origin: 'undo', label: 'Undo: Add net' });
  });
  it('stay silent for refused and empty changes', () => {
    const seen = record();
    api.execute({ type: 'net.remove', netId: 'nope' });
    api.executeAll('Nothing', []);
    expect(seen).toEqual([]);
  });
  it('arrive in order even when a listener makes another change', () => {
    const order: string[] = [];
    api.events.on('project.changed', (e) => {
      if (e.slices.includes('components') && !api.query.netByName('AUTO')) api.execute({ type: 'net.create', name: 'AUTO' });
    });
    api.events.on('project.changed', (e) => order.push(e.label));
    add(RESISTOR);
    expect(order).toEqual(['Add part', 'Add net']);
  });
  it('stop when asked', () => {
    let count = 0;
    const stop = api.events.on('project.changed', () => count++);
    net('A');
    stop();
    net('B');
    expect(count).toBe(1);
  });
  it('report opening, closing, restoring and conflicts', async () => {
    const first = api.query.project()!;
    net('A');
    must(await store.getState().addCheckpoint('Point'));
    const seen = record();
    must(await store.getState().restoreCheckpoint(store.getState().checkpoints[0]!.id));
    const second = await store.getState().add(createProjectDocument({ name: 'Second' }));
    must(await store.getState().open(second.id));
    expect(seen.map((e) => [e.type, e.projectId, 'reason' in e ? e.reason : ''])).toEqual([
      ['project.opened', first.id, 'replaced'],
      ['project.closed', first.id, ''],
      ['project.opened', second.id, 'opened'],
    ]);
    must(await repository.save(must(await repository.load(second.id))));
    net('B');
    await store.getState().retrySave();
    expect(seen.at(-1)).toMatchObject({ type: 'project.save_failed', reason: 'conflict' });
  });
});

describe('revisions and diagnostics', () => {
  it('log every save with its changes and source', async () => {
    core.forStudio({ id: 'schematic', writes: ['connectivity'] }).execute({ type: 'net.create', name: 'A' });
    await store.getState().retrySave();
    net('B');
    net('C');
    await store.getState().retrySave();
    const log = await api.query.revisions();
    expect(log.at(-1)).toMatchObject({ revision: 0, parentRevision: null, changes: [{ label: 'Added to this device' }] });
    expect(log.at(-2)).toMatchObject({ revision: 1, parentRevision: 0, changes: [{ label: 'Add net', source: 'schematic', slices: ['connectivity'] }] });
    expect(log.slice(0, -2).flatMap((r) => r.changes)).toHaveLength(2);
    expect(new Set(log.map((r) => r.id)).size).toBe(log.length);
  });
  it('keep a diagnostic id while the problem stays', async () => {
    add(RESISTOR);
    const first = await api.query.diagnostics();
    net('Unrelated');
    const second = await api.query.diagnostics();
    expect(second.map((d) => d.id)).toEqual(first.map((d) => d.id));
    expect(new Set(first.map((d) => d.id)).size).toBe(first.length);
    expect(first[0]).toMatchObject({ detectedAt: 5000, projectId: api.query.project()!.id });
  });
});

describe('the example in docs/ENGINEERING_API.md', () => {
  it('works as written', async () => {
    const schematic = core.forStudio(STUDIOS.find((s) => s.id === 'schematic')!);
    const parts = schematic.executeAll('Add LED circuit', [
      { type: 'component.add', definition: POWER, value: '5 V DC' },
      { type: 'component.add', definition: RESISTOR, value: '330 Ω' },
      { type: 'component.add', definition: LED, value: 'Red' },
      { type: 'net.create', name: '+5V', kind: 'power', nominalVoltage: 5 },
      { type: 'net.create', name: 'LED_A', kind: 'signal' },
      { type: 'net.create', name: 'GND', kind: 'ground', nominalVoltage: 0 },
    ]);
    if (!parts.ok) throw new Error(parts.error.message);
    const [j1, r1, d1, supply, middle, ground] = parts.value.reports.map((r) => r.createdId!) as [string, string, string, string, string, string];
    const wired = schematic.executeAll('Wire LED circuit', [
      { type: 'pin.connect', netId: supply, pin: { componentId: j1, pinId: 'p1' } },
      { type: 'pin.connect', netId: supply, pin: { componentId: r1, pinId: 'p1' } },
      { type: 'pin.connect', netId: middle, pin: { componentId: r1, pinId: 'p2' } },
      { type: 'pin.connect', netId: middle, pin: { componentId: d1, pinId: 'p2' } },
      { type: 'pin.connect', netId: ground, pin: { componentId: d1, pinId: 'p1' } },
      { type: 'pin.connect', netId: ground, pin: { componentId: j1, pinId: 'p2' } },
    ]);
    expect(wired.ok).toBe(true);
    expect(schematic.query.unconnectedPins()).toEqual([]);
    expect(schematic.query.netlist()[1]).toEqual({ reference: 'R1', value: '330 Ω', definitionId: 'cf-resistor', pads: { '1': '+5V', '2': 'LED_A' } });
    expect((await schematic.query.diagnostics()).map((d) => d.ruleId)).toEqual(['no-board-outline']);
  });
});
