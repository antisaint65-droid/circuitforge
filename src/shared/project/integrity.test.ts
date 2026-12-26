import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { mm } from '../core/units';
import type { StorageDriver, StoreName } from '../persistence/driver';
import { createMemoryDriver } from '../persistence/memoryDriver';
import { validateProject } from '../validation/engine';
import { exportProject, importProject } from './exchange';
import { readProjectDocument } from './migrations';
import { createProjectDocument, InvalidProjectError, PROJECT_FORMAT_VERSION, type ProjectDocument } from './model';
import { createProjectRepository, type ProjectRepository } from './repository';
import { createProjectStore } from './store';
import { createFromTemplate } from './templates';

const must = <T>(result: { ok: true; value: T } | { ok: false; error: unknown }): T => {
  if (!result.ok) throw new Error(String(result.error));
  return result.value;
};
const reason = (result: { ok: boolean; error?: unknown }) => (result.ok ? null : String(result.error));

/** A real backup written by the Phase 1 code. Never regenerate it: it stands for files people already have. */
const PHASE_1_FILE = readFileSync('tests/fixtures/phase1-project.cforge.json', 'utf8');
const phase1 = () => JSON.parse(PHASE_1_FILE).project as Record<string, unknown>;

let driver: StorageDriver;
let repository: ProjectRepository;
let clock: number;
beforeEach(() => {
  clock = 1000;
  driver = createMemoryDriver();
  repository = createProjectRepository(driver, () => ++clock);
});
const putRaw = (store: StoreName, key: string, value: unknown) =>
  driver.transaction([store], 'write', (tx) => tx.put(store, key, value));
const summaryOf = (doc: Record<string, unknown>) => ({
  id: doc.id,
  name: doc.name,
  description: '',
  createdAt: 1,
  updatedAt: 1,
  lastOpenedAt: 1,
  componentCount: 0,
  netCount: 0,
});

describe('reading a document', () => {
  const valid = () => structuredClone(createFromTemplate('led-indicator', { name: 'T' })) as unknown as Record<string, unknown>;

  it('names each missing required field', () => {
    for (const field of ['id', 'name', 'components', 'connectivity', 'pcb', 'firmware', 'mechanical', 'settings']) {
      const doc = valid();
      delete doc[field];
      expect(reason(readProjectDocument(doc))).toContain(field);
    }
  });
  it('rejects impossible versions', () => {
    for (const formatVersion of [undefined, null, 0, -1, 1.5, '1', Number.NaN]) {
      expect(readProjectDocument({ ...valid(), formatVersion }).ok).toBe(false);
    }
  });
  it('rejects a newer version and says what to do', () => {
    expect(reason(readProjectDocument({ ...valid(), formatVersion: PROJECT_FORMAT_VERSION + 1 }))).toContain('Update the app');
  });
  it('rejects wrong types deep inside, and gives the path', () => {
    const doc = createFromTemplate('led-indicator', { name: 'T' }) as unknown as { connectivity: { nets: { pins: unknown }[] } };
    const broken = structuredClone(doc);
    broken.connectivity.nets[1]!.pins = 'none';
    expect(reason(readProjectDocument(broken))).toContain('connectivity.nets[1].pins');
  });
  it('refuses a field it does not know instead of dropping it', () => {
    const doc = valid();
    (doc.pcb as Record<string, unknown>).teardrops = [1];
    expect(reason(readProjectDocument(doc))).toContain('pcb.teardrops');
  });
});

describe('Phase 1 projects', () => {
  it('open with everything they had', () => {
    const old = phase1() as unknown as ProjectDocument;
    const doc = must(importProject(PHASE_1_FILE));
    expect(doc.formatVersion).toBe(PROJECT_FORMAT_VERSION);
    for (const key of ['id', 'revision', 'name', 'description', 'components', 'schematic', 'pcb', 'simulation', 'firmware', 'mechanical'] as const) {
      expect(doc[key]).toEqual(old[key]);
    }
    doc.connectivity.nets.forEach((net, i) => expect(net).toEqual({ ...old.connectivity.nets[i]!, kind: 'unspecified' }));
    expect(doc.connectivity.netClasses).toEqual(old.connectivity.netClasses);
    doc.definitions.forEach((d, i) => expect(d).toEqual({ ...old.definitions[i]!, version: 1, specifications: [] }));
    // Its one track lies along the board's edge, which nothing checked before 0.8.0.
    expect(validateProject(doc).findings.map((f) => f.ruleId)).toEqual(['copper-near-edge', 'copper-not-checked']);
  });
  it('do not have electrical facts guessed for them', () => {
    const nets = must(importProject(PHASE_1_FILE)).connectivity.nets;
    expect(nets.map((n) => n.kind)).toEqual(['unspecified', 'unspecified', 'unspecified']);
    expect(nets.every((n) => n.domainId === undefined && n.voltageRange === undefined)).toBe(true);
  });
  it('that are damaged fail with a reason, not a crash', () => {
    for (const damage of [{ connectivity: null }, { connectivity: { nets: 7 } }, { definitions: 'x' }, { definitions: [null] }]) {
      expect(reason(readProjectDocument({ ...phase1(), ...damage }))).toContain('damaged');
    }
  });
  it('keep their original beside the first upgraded save', async () => {
    const raw = phase1();
    await putRaw('projects', String(raw.id), raw);
    await putRaw('summaries', String(raw.id), summaryOf(raw));
    const doc = must(await repository.load(String(raw.id)));
    expect((await repository.readRaw(doc.id)) as unknown).toEqual(raw);

    const saved = must(await repository.save({ ...doc, name: 'Upgraded' }));
    const [original, ...others] = await repository.listCheckpoints(doc.id);
    expect(others).toEqual([]);
    expect([original!.label, original!.automatic]).toEqual(['Before upgrade to a newer format', true]);
    must(await repository.save(saved));
    expect(await repository.listCheckpoints(doc.id)).toHaveLength(1);
    expect(must(await repository.restoreCheckpoint(original!.id)).name).toBe('Phase 1 lamp');
  });
});

describe('damaged backups', () => {
  it('are refused wherever they are cut off', () => {
    const file = exportProject(createFromTemplate('led-indicator', { name: 'x' }));
    for (let end = 0; end < file.length - 1; end += 97) expect(importProject(file.slice(0, end)).ok).toBe(false);
  });
  it('are refused when any one section is replaced', () => {
    const { project, ...file } = JSON.parse(exportProject(createFromTemplate('led-indicator', { name: 'x' })));
    for (const key of Object.keys(project)) {
      const text = JSON.stringify({ ...file, project: { ...project, [key]: { wrong: true } } });
      expect(importProject(text).ok).toBe(false);
    }
  });
});

describe('writing', () => {
  const unsound = (doc: ProjectDocument) => ({ ...doc, components: [{ id: 5 }] }) as unknown as ProjectDocument;

  it('refuses unsound data and leaves the stored project as it was', async () => {
    const doc = await repository.add(createProjectDocument({ name: 'Good' }));
    await expect(repository.save(unsound(doc))).rejects.toThrow('components[0].id');
    await expect(repository.add(unsound(createProjectDocument({ name: 'Bad' })))).rejects.toBeInstanceOf(InvalidProjectError);
    expect(must(await repository.load(doc.id))).toEqual(doc);
    expect(await repository.list()).toHaveLength(1);
  });
  it('never leaves half a save behind, whichever write fails', async () => {
    let failOn: StoreName | null = null;
    const failing: StorageDriver = {
      ...driver,
      transaction: (stores, mode, work) =>
        driver.transaction(stores, mode, (tx) =>
          work({ ...tx, put: (store, key, value) => (store === failOn ? Promise.reject(new Error('disk')) : tx.put(store, key, value)) }),
        ),
    };
    const repo = createProjectRepository(failing, () => ++clock);
    const doc = await repo.add(createProjectDocument({ name: 'Whole' }));
    const checkpoint = must(await repo.addCheckpoint(doc.id, 'c'));
    const snapshot = async () => [await repo.readRaw(doc.id), await repo.list(), await repo.listCheckpoints(doc.id)];
    const before = await snapshot();
    for (failOn of ['projects', 'summaries'] as const) {
      await expect(repo.save({ ...doc, name: 'Half' })).rejects.toThrow('disk');
      await expect(repo.restoreCheckpoint(checkpoint.id)).rejects.toThrow('disk');
      await expect(repo.duplicate(doc.id)).rejects.toThrow('disk');
    }
    failOn = null;
    expect(await snapshot()).toEqual(before);
  });
});

describe('store recovery', () => {
  it('says why the last project will not open, and keeps its data', async () => {
    const raw: Record<string, unknown> = { ...phase1(), pcb: 'gone' };
    await putRaw('projects', String(raw.id), raw);
    await putRaw('summaries', String(raw.id), summaryOf(raw));
    const store = createProjectStore(repository);
    await store.getState().start();
    expect(store.getState().ready).toBe(true);
    expect(store.getState().startProblem?.message).toContain('pcb');
    expect((await store.getState().open(String(raw.id))).ok).toBe(false);
    expect(await store.getState().readRaw(String(raw.id))).toEqual(raw);
  });
  it('explains a full device, and does not lose the edit', async () => {
    const quota = Object.assign(new Error('full'), { name: 'QuotaExceededError' });
    let full = false;
    const store = createProjectStore({ ...repository, save: (d) => (full ? Promise.reject(quota) : repository.save(d)) });
    const doc = await store.getState().add(createProjectDocument({ name: 'A' }));
    await store.getState().open(doc.id);
    full = true;
    store.getState().edit((d) => ({ ...d, name: 'B' }));
    await store.getState().retrySave();
    expect(store.getState().saveProblem).toContain('out of storage');
    expect(store.getState().current?.name).toBe('B');
  });
  it('keeps this tab’s copy when the stored one cannot be read', async () => {
    const store = createProjectStore(repository);
    const doc = await store.getState().add(createProjectDocument({ name: 'Only good copy' }));
    await store.getState().open(doc.id);
    await putRaw('projects', doc.id, { nonsense: true });
    expect((await store.getState().reload()).ok).toBe(false);
    expect(store.getState().current?.name).toBe('Only good copy');
  });
  it('keeps an edit made while another project is opening', async () => {
    let release = () => {};
    const slow: ProjectRepository = {
      ...repository,
      load: async (id) => {
        const doc = await repository.load(id);
        await new Promise<void>((resolve) => (release = resolve));
        return doc;
      },
    };
    const store = createProjectStore(slow);
    const a = await store.getState().add(createProjectDocument({ name: 'A' }));
    const openA = store.getState().open(a.id);
    await new Promise((r) => setTimeout(r, 0));
    release();
    await openA;
    const b = await store.getState().add(createProjectDocument({ name: 'B' }));
    const openB = store.getState().open(b.id);
    await new Promise((r) => setTimeout(r, 0));
    store.getState().edit((d) => ({ ...d, name: 'A, late edit' }));
    release();
    await openB;
    expect(store.getState().current?.id).toBe(b.id);
    expect(must(await repository.load(a.id)).name).toBe('A, late edit');
  });
  it('shows the project asked for last when two are opened quickly', async () => {
    const store = createProjectStore(repository);
    const a = await store.getState().add(createProjectDocument({ name: 'A' }));
    const b = await store.getState().add(createProjectDocument({ name: 'B' }));
    const [first] = await Promise.all([store.getState().open(a.id), store.getState().open(b.id)]);
    expect(first.ok).toBe(false);
    expect(store.getState().current?.name).toBe('B');
  });
});

describe('templates', () => {
  it('use exact lengths', () => {
    expect(createProjectDocument({ name: 'x' }).pcb.thickness).toBe(mm(1.6));
  });
});
