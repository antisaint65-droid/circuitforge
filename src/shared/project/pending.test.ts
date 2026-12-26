import { beforeEach, describe, expect, it } from 'vitest';
import { BUILTIN_COMPONENTS } from '../components/catalog';
import { createEngineeringCore, type EngineeringApi } from '../engineering/api';
import { readLibraryFiles } from '../library/exchange';
import { createComponentLibrary } from '../library/library';
import { createLibraryRepository } from '../library/repository';
import { createMemoryDriver } from '../persistence/memoryDriver';
import { createRecordRepository } from '../records/repository';
import { createStudioGateway } from '../studio/contract';
import { createValidationService } from '../validation/service';
import { createProjectDocument } from './model';
import { createProjectRepository, type ProjectRepository } from './repository';
import { projectRevisionSchema } from './revision';
import { checkStrict } from '../core/schema';
import { createProjectStore, type ProjectStore } from './store';

let store: ProjectStore;
let repository: ProjectRepository;
let api: EngineeringApi;
let gate: { hold: boolean; fail: boolean; release: () => void };
beforeEach(async () => {
  const driver = createMemoryDriver();
  repository = createProjectRepository(driver);
  gate = { hold: false, fail: false, release: () => {} };
  store = createProjectStore({
    ...repository,
    async save(doc, changes) {
      if (gate.hold) await new Promise<void>((resolve) => (gate.release = resolve));
      if (gate.fail) throw new Error('disk');
      return repository.save(doc, changes);
    },
  });
  const core = createEngineeringCore({
    projects: store,
    repository,
    records: createRecordRepository(driver),
    library: createComponentLibrary(createLibraryRepository(driver), async (files) => readLibraryFiles(files, 1)),
    validation: createValidationService(() => {
      throw new Error('no worker');
    }),
  });
  api = core.forStudio({ id: 'schematic', writes: ['definitions', 'components', 'connectivity'] });
  const doc = await store.getState().add(createProjectDocument({ name: 'A' }));
  await store.getState().open(doc.id);
});
const rename = (name: string) => store.getState().edit((d) => ({ ...d, name }), 'Rename project', name);
const count = () => store.getState().unsavedCount;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const lastChanges = async () => (await api.query.revisions())[0]!.changes;

describe('unsaved changes', () => {
  it('are counted until the database has them', async () => {
    gate.hold = true;
    expect(count()).toBe(0);
    rename('B');
    rename('C');
    rename('D');
    expect(count()).toBe(3);
    await tick();
    gate.hold = false;
    gate.release();
    await store.getState().retrySave();
    expect([count(), store.getState().saveState]).toEqual([0, 'saved']);
  });
  it('made during a save are not mistaken for saved ones', async () => {
    gate.hold = true;
    rename('B');
    await tick();
    rename('C');
    gate.release();
    await tick();
    expect(store.getState().current?.revision).toBe(1);
    expect(count()).toBe(1);
    gate.hold = false;
    gate.release();
    await store.getState().retrySave();
    expect(count()).toBe(0);
    expect((await repository.list())[0]!.name).toBe('C');
  });
  it('include undo and redo, which are changes to save like any other', async () => {
    rename('B');
    await store.getState().retrySave();
    gate.hold = true;
    store.getState().undo();
    store.getState().redo();
    expect(count()).toBe(2);
    await tick();
    gate.hold = false;
    gate.release();
    await store.getState().retrySave();
    expect(count()).toBe(0);
  });
  it('stay counted after a failed save, and ignore refused and empty edits', async () => {
    gate.fail = true;
    rename('B');
    await store.getState().retrySave();
    rename('C');
    await store.getState().retrySave();
    store.getState().edit((d) => d);
    store.getState().edit((d) => ({ ...d, name: 5 as never }));
    expect([count(), store.getState().saveState]).toEqual([2, 'failed']);
    gate.fail = false;
    await store.getState().retrySave();
    expect([count(), store.getState().saveState]).toEqual([0, 'saved']);
  });
  it('start again from zero when the project is replaced', async () => {
    const id = store.getState().current!.id;
    const stored = await repository.load(id);
    if (stored.ok) await repository.save(stored.value);
    rename('Mine');
    await store.getState().retrySave();
    expect([count(), store.getState().saveState]).toEqual([1, 'conflict']);
    await store.getState().reload();
    expect([count(), store.getState().saveState]).toEqual([0, 'saved']);
  });
});

describe('the revision log says exactly what happened', () => {
  const RESISTOR = BUILTIN_COMPONENTS.find((d) => d.id === 'cf-resistor')!;
  const LED = BUILTIN_COMPONENTS.find((d) => d.id === 'cf-led')!;
  const run = (command: Parameters<EngineeringApi['execute']>[0]) => {
    const result = api.execute(command);
    if (!result.ok) throw new Error(result.error.message);
    return result.value.createdId!;
  };
  const logged = async (command: Parameters<EngineeringApi['execute']>[0]) => {
    run(command);
    await store.getState().retrySave();
    const change = (await lastChanges()).at(-1)!;
    expect([change.source, typeof change.at]).toEqual(['schematic', 'number']);
    return `${change.label}: ${change.detail}`;
  };
  it('for commands, by name', async () => {
    expect(await logged({ type: 'component.add', definition: RESISTOR, value: '330 Ω' })).toBe('Add part: R1, 330 Ω, Resistor');
    const r1 = api.query.componentByReference('R1')!.id;
    expect(await logged({ type: 'component.update', componentId: r1, value: '470 Ω', reference: 'R9' })).toBe('Edit part: R1, renamed to R9, value 470 Ω');
    expect(await logged({ type: 'net.create', name: '+5V' })).toBe('Add net: +5V');
    const net = api.query.netByName('+5V')!.id;
    expect(await logged({ type: 'pin.connect', netId: net, pin: { componentId: r1, pinId: 'p1' } })).toBe('Connect pin: R9 pin 1 to +5V');
    expect(await logged({ type: 'net.update', netId: net, nominalVoltage: 5 })).toBe('Edit net: +5V, voltage changed');
    expect(await logged({ type: 'pin.disconnect', pin: { componentId: r1, pinId: 'p1' } })).toBe('Disconnect pin: R9 pin 1 from +5V');
    const other = run({ type: 'net.create', name: 'OLD' });
    expect(await logged({ type: 'net.merge', intoId: net, fromId: other })).toBe('Merge nets: OLD into +5V');
    expect(await logged({ type: 'definition.update', definition: { ...RESISTOR, version: 2 } })).toBe('Update part version: Resistor, version 1 to 2');
    expect(await logged({ type: 'net.remove', netId: net })).toBe('Delete net: +5V');
    expect(await logged({ type: 'component.remove', componentId: r1 })).toBe('Delete part: R9');
  });
  it('for undo, batches and Hub edits', async () => {
    run({ type: 'net.create', name: 'A' });
    api.undo();
    await store.getState().retrySave();
    expect((await lastChanges()).at(-1)).toMatchObject({ label: 'Undo: Add net', detail: 'A' });
    api.executeAll('Add parts', [RESISTOR, LED, RESISTOR, LED].map((definition) => ({ type: 'component.add' as const, definition })));
    await store.getState().retrySave();
    expect((await lastChanges()).at(-1)!.detail).toBe('R1, Resistor; D1, LED; R2, Resistor; and 1 more');
    rename('Better name');
    await store.getState().retrySave();
    expect((await lastChanges()).at(-1)).toMatchObject({ label: 'Rename project', detail: 'Better name', source: 'hub' });
  });
  it('and names the studio for direct slice access', async () => {
    const { edit, transact } = store.getState();
    const gateway = createStudioGateway({ id: 'mechanical', writes: ['mechanical'] }, edit, transact);
    gateway.update('mechanical', (m) => ({ ...m, mountingHoles: [{ id: 'h', position: { x: 0, y: 0 }, diameter: 3 }] }));
    await store.getState().retrySave();
    expect((await lastChanges()).at(-1)).toMatchObject({ detail: 'Mechanical', source: 'mechanical' });
    gateway.transact({ label: 'Clear holes', detail: '1 hole', run: (tx) => tx.update('mechanical', (m) => ({ ...m, mountingHoles: [] })) });
    await store.getState().retrySave();
    expect((await lastChanges()).at(-1)).toMatchObject({ label: 'Clear holes', detail: '1 hole', source: 'mechanical' });
  });
  it('still reads entries written by version 0.3', () => {
    const old = { schemaVersion: 1, id: 'r', projectId: 'p', revision: 1, parentRevision: 0, createdAt: 1, formatVersion: 3, changes: [{ label: 'Edit', source: 'hub', slices: ['name'] }] };
    expect(checkStrict(projectRevisionSchema, old).ok).toBe(true);
  });
});
