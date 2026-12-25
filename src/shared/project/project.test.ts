import { beforeEach, describe, expect, it } from 'vitest';
import { mm } from '../core/units';
import { setCopperLayerCount } from '../pcb/model';
import type { StorageDriver } from '../persistence/driver';
import { createMemoryDriver } from '../persistence/memoryDriver';
import { exportProject, importProject, projectFileName } from './exchange';
import { readProjectDocument } from './migrations';
import { createProjectDocument, type ProjectDocument } from './model';
import { createProjectRepository, type ProjectRepository } from './repository';
import { createProjectStore } from './store';
import { createFromTemplate } from './templates';

const must = <T>(result: { ok: true; value: T } | { ok: false; error: unknown }): T => {
  if (!result.ok) throw new Error(String(result.error));
  return result.value;
};

let driver: StorageDriver;
let repository: ProjectRepository;
let clock: number;
beforeEach(() => {
  clock = 1000;
  driver = createMemoryDriver();
  repository = createProjectRepository(driver, () => ++clock);
});

describe('project document', () => {
  it('every template passes its own schema', () => {
    for (const template of ['blank', 'led-indicator'] as const) {
      const doc = createFromTemplate(template, { name: 'T' });
      expect(must(readProjectDocument(structuredClone(doc)))).toEqual(doc);
    }
  });
  it('refuses data from a newer app instead of guessing', () => {
    const result = readProjectDocument({ ...createProjectDocument({ name: 'T' }), formatVersion: 99 });
    expect(result.ok === false && result.error).toContain('newer version');
  });
  it('runs migrations in order', () => {
    const old = { ...createProjectDocument({ name: 'x' }), formatVersion: 1, name: undefined, title: 'Old name' };
    const steps = {
      1: ({ title, ...doc }: Record<string, unknown>) => ({ ...doc, name: title }),
      2: (doc: Record<string, unknown>) => ({ ...doc, description: `was ${doc.name}` }),
    };
    const doc = must(readProjectDocument(old, steps, 3));
    expect([doc.formatVersion, doc.name, doc.description]).toEqual([3, 'Old name', 'was Old name']);
  });
  it('will not drop a copper layer that is in use', () => {
    const four = must(setCopperLayerCount(createProjectDocument({ name: 'x' }).pcb, 4));
    const point = { x: 0, y: 0 };
    const used = { ...four, tracks: [{ id: 't', netId: 'n', layerId: 'in1-cu', width: mm(0.3), start: point, end: point }] };
    expect(setCopperLayerCount(used, 2).ok).toBe(false);
    expect(setCopperLayerCount(four, 2).ok).toBe(true);
  });
});

describe('backup files', () => {
  it('round-trip exactly', () => {
    const doc = createFromTemplate('led-indicator', { name: 'Lamp' });
    expect(must(importProject(exportProject(doc)))).toEqual(doc);
  });
  it('reject anything else with a readable reason', () => {
    for (const text of ['', 'null', '[]', '{"kind":"other"}', '{"kind":"circuitforge-project"}']) {
      expect(importProject(text).ok).toBe(false);
    }
    const damaged = exportProject(createProjectDocument({ name: 'x' })).replace('"components": []', '"components": 5');
    const result = importProject(damaged);
    expect(result.ok === false && result.error).toContain('components');
  });
  it('get safe names', () => {
    expect(projectFileName('My amp / rev #2')).toBe('My-amp-rev-2.cforge.json');
    expect(projectFileName('///')).toBe('project.cforge.json');
  });
});

describe('repository', () => {
  it('raises the revision on save and refuses a stale save', async () => {
    const doc = await repository.add(createProjectDocument({ name: 'A' }));
    const saved = must(await repository.save({ ...doc, name: 'B' }));
    expect(saved.revision).toBe(1);
    expect(await repository.save({ ...doc, name: 'C' })).toEqual({ ok: false, error: 'conflict' });
    expect(must(await repository.load(doc.id)).name).toBe('B');
  });
  it('does not bring a deleted project back', async () => {
    const doc = await repository.add(createProjectDocument({ name: 'A' }));
    await repository.remove(doc.id);
    expect(await repository.save(doc)).toEqual({ ok: false, error: 'missing' });
  });
  it('gives an import a new id when the original is still here', async () => {
    const doc = await repository.add(createProjectDocument({ name: 'A' }));
    const copy = await repository.add(doc);
    expect(copy.id).not.toBe(doc.id);
    expect(await repository.list()).toHaveLength(2);
  });
  it('lists the most recently opened first', async () => {
    const a = await repository.add(createProjectDocument({ name: 'A' }));
    await repository.add(createProjectDocument({ name: 'B' }));
    await repository.markOpened(a.id);
    expect((await repository.list()).map((p) => p.name)).toEqual(['A', 'B']);
  });
  it('restores a checkpoint, and the restore can be undone', async () => {
    const doc = await repository.add(createProjectDocument({ name: 'Before' }));
    const checkpoint = must(await repository.addCheckpoint(doc.id, 'Good'));
    await repository.save({ ...doc, name: 'After' });
    const restored = must(await repository.restoreCheckpoint(checkpoint.id));
    expect([restored.name, restored.revision]).toEqual(['Before', 2]);
    const undo = (await repository.listCheckpoints(doc.id)).find((c) => c.automatic)!;
    expect(must(await repository.restoreCheckpoint(undo.id)).name).toBe('After');
  });
  it('deletes only its own checkpoints with a project', async () => {
    const a = await repository.add(createProjectDocument({ name: 'A' }));
    const b = await repository.add(createProjectDocument({ name: 'B' }));
    await repository.addCheckpoint(a.id, 'a');
    await repository.addCheckpoint(b.id, 'b');
    await repository.remove(a.id);
    expect(await repository.listCheckpoints(a.id)).toEqual([]);
    expect(await repository.listCheckpoints(b.id)).toHaveLength(1);
  });
  it('writes nothing when a transaction fails part-way', async () => {
    const attempt = driver.transaction(['projects'], 'write', async (tx) => {
      await tx.put('projects', 'half', {});
      throw new Error('power cut');
    });
    await expect(attempt).rejects.toThrow('power cut');
    expect(await driver.transaction(['projects'], 'read', (tx) => tx.get('projects', 'half'))).toBeUndefined();
  });
});

describe('store', () => {
  const rename = (name: string) => (doc: ProjectDocument) => ({ ...doc, name });
  const openNew = async (store: ReturnType<typeof createProjectStore>, name = 'A') => {
    const doc = await store.getState().add(createProjectDocument({ name }));
    await store.getState().open(doc.id);
    return doc;
  };

  it('saves a burst of edits and reopens the last project', async () => {
    const store = createProjectStore(repository);
    const doc = await openNew(store);
    for (let i = 1; i <= 20; i++) store.getState().edit(rename(`A${i}`));
    expect(store.getState().current?.name).toBe('A20');
    await store.getState().retrySave();
    expect(store.getState().saveState).toBe('saved');
    expect(must(await repository.load(doc.id)).name).toBe('A20');

    const next = createProjectStore(repository);
    await next.getState().start();
    expect(next.getState().current?.name).toBe('A20');
  });
  it('finishes saving before switching projects', async () => {
    const store = createProjectStore(repository);
    const a = await openNew(store, 'A');
    const b = await store.getState().add(createProjectDocument({ name: 'B' }));
    store.getState().edit(rename('A edited'));
    await store.getState().open(b.id);
    expect(must(await repository.load(a.id)).name).toBe('A edited');
    expect(store.getState().current?.name).toBe('B');
  });
  it('keeps both versions after a conflict', async () => {
    const store = createProjectStore(repository);
    const doc = await openNew(store);
    must(await repository.save({ ...doc, name: 'Other tab' }));
    store.getState().edit(rename('Mine'));
    await store.getState().retrySave();
    expect(store.getState().saveState).toBe('conflict');
    expect((await store.getState().addCheckpoint('x')).ok).toBe(false);
    await store.getState().keepAsCopy();
    expect((await repository.list()).map((p) => p.name).sort()).toEqual(['Mine (my version)', 'Other tab']);
    expect(store.getState().saveState).toBe('saved');
  });
  it('keeps an edit that could not be written, and saves it on retry', async () => {
    let broken = false;
    const flaky: ProjectRepository = {
      ...repository,
      save: (d) => (broken ? Promise.reject(new Error('quota')) : repository.save(d)),
    };
    const store = createProjectStore(flaky);
    const doc = await openNew(store);
    broken = true;
    store.getState().edit(rename('Precious'));
    await store.getState().retrySave();
    expect([store.getState().saveState, store.getState().current?.name]).toEqual(['failed', 'Precious']);
    broken = false;
    await store.getState().retrySave();
    expect(must(await repository.load(doc.id)).name).toBe('Precious');
  });
});
