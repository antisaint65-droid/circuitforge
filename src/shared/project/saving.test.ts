import { describe, expect, it } from 'vitest';
import old from '../../../tests/fixtures/format6-project.cforge.json';
import { findPin } from '../connectivity/connection';
import { deepFreeze } from '../core/immutable';
import { createMemoryDriver } from '../persistence/memoryDriver';
import type { StorageDriver } from '../persistence/driver';
import { validateProject } from '../validation/engine';
import { importProject } from './exchange';
import { createProjectDocument, InvalidProjectError, PROJECT_FORMAT_VERSION, type ProjectDocument } from './model';
import { createProjectRepository } from './repository';
import { revisionKey } from './revision';
import { createProjectStore } from './store';
import { createFromTemplate } from './templates';

/** Counts how often a whole project is read back. */
function watched(): { driver: StorageDriver; reads: () => number } {
  const inner = createMemoryDriver();
  let reads = 0;
  return {
    reads: () => reads,
    driver: { ...inner, transaction: (stores, mode, work) => inner.transaction(stores, mode, (tx) => work({ ...tx, get: (store, key) => (store === 'projects' && reads++, tx.get(store, key)) })) },
  };
}
const raw = (driver: StorageDriver, id: string, value: unknown) => driver.transaction(['projects'], 'write', (tx) => tx.put('projects', id, value));

describe('saving', () => {
  it('does not read the whole project back when the log says enough, and still notices everything', async () => {
    const { driver, reads } = watched();
    const repository = createProjectRepository(driver);
    const doc = await repository.add(createProjectDocument({ name: 'A' }));
    let now = doc;
    const before = reads();
    for (let i = 0; i < 3; i++) {
      const saved = await repository.save({ ...now, name: `A${i}` });
      if (!saved.ok) throw new Error('not saved');
      now = saved.value;
    }
    expect(reads()).toBe(before);
    // Another tab saved in between, and a project that was deleted.
    expect(await repository.save({ ...doc, name: 'Behind' })).toEqual({ ok: false, error: 'conflict' });
    expect(await repository.save({ ...now, revision: now.revision + 1 })).toEqual({ ok: false, error: 'conflict' });
    await repository.remove(doc.id);
    expect(await repository.save(now)).toEqual({ ok: false, error: 'missing' });
    expect((await repository.load(doc.id)).ok).toBe(false);
  });
  it('reads it when the log is missing, old or damaged', async () => {
    const { driver, reads } = watched();
    const repository = createProjectRepository(driver);
    const doc = await repository.add(createProjectDocument({ name: 'A' }));
    for (const entry of [undefined, { formatVersion: PROJECT_FORMAT_VERSION - 1 }, 'nonsense']) {
      const before = reads();
      const current = await repository.load(doc.id);
      if (!current.ok) throw new Error(current.error);
      await driver.transaction(['revisions'], 'write', (tx) => (entry === undefined ? tx.delete('revisions', revisionKey(doc.id, current.value.revision)) : tx.put('revisions', revisionKey(doc.id, current.value.revision), entry)));
      expect((await repository.save(current.value)).ok).toBe(true);
      expect(reads()).toBe(before + 2);
    }
  });
  it('still refuses data that is not sound, and keeps what was there', async () => {
    const repository = createProjectRepository(createMemoryDriver());
    const doc = await repository.add(createProjectDocument({ name: 'A' }));
    await expect(repository.save({ ...doc, components: [{ id: 'x' }] as never })).rejects.toThrow(InvalidProjectError);
    await expect(repository.save({ ...doc, surprise: 1 } as never)).rejects.toThrow('not a field');
    expect(await repository.load(doc.id)).toEqual({ ok: true, value: doc });
  });
});

describe('the checkpoint from before an upgrade', () => {
  it('is in the list as soon as the first change is saved', async () => {
    const driver = createMemoryDriver();
    const repository = createProjectRepository(driver);
    const imported = importProject(JSON.stringify(old));
    if (!imported.ok) throw new Error(imported.error);
    const doc = await repository.add(imported.value);
    // As 0.7.0 left it, with a log entry of that time.
    const before = { ...(old as unknown as { project: ProjectDocument }).project, id: doc.id, revision: doc.revision };
    await raw(driver, doc.id, before);
    await driver.transaction(['revisions'], 'write', async (tx) => tx.put('revisions', revisionKey(doc.id, doc.revision), { ...((await tx.get('revisions', revisionKey(doc.id, doc.revision))) as object), formatVersion: 6 }));
    const store = createProjectStore(repository);
    await store.getState().open(doc.id);
    expect(store.getState().checkpoints).toEqual([]);
    store.getState().edit((d) => ({ ...d, name: 'Changed' }));
    await store.getState().retrySave();
    expect(store.getState().checkpoints).toMatchObject([{ label: 'Before upgrade to a newer format', automatic: true }]);
    // Once. The next save has nothing to keep.
    store.getState().edit((d) => ({ ...d, name: 'Again' }));
    await store.getState().retrySave();
    expect(store.getState().checkpoints).toHaveLength(1);
    const kept = await driver.transaction(['checkpoints'], 'read', (tx) => tx.getAll('checkpoints'));
    expect((kept[0] as { document: unknown }).document).toEqual(before);
  });
  it('does not show up under another project that was opened meanwhile', async () => {
    const repository = createProjectRepository(createMemoryDriver());
    const [one, two] = [await repository.add(createProjectDocument({ name: '1' })), await repository.add(createProjectDocument({ name: '2' }))];
    const store = createProjectStore({ ...repository, save: async (doc, changes, onCheckpoint) => (onCheckpoint?.(), repository.save(doc, changes)), listCheckpoints: async (id) => (await new Promise((r) => setTimeout(r, id === one.id ? 20 : 0)), [{ id: `of ${id}` } as never]) });
    await store.getState().open(one.id);
    store.getState().edit((d) => ({ ...d, name: 'x' }));
    await store.getState().open(two.id);
    await new Promise((r) => setTimeout(r, 40));
    expect(store.getState().checkpoints).toEqual([{ id: `of ${two.id}` }]);
  });
});

describe('what is looked up quickly', () => {
  it('follows every kind of change: edits across slices, undo, redo, a new part version and another project', async () => {
    const repository = createProjectRepository(createMemoryDriver());
    const doc = await repository.add(createFromTemplate('routed-board', { name: 'Lamp' }));
    const store = createProjectStore(repository);
    await store.getState().open(doc.id);
    const slow = (d: ProjectDocument) => d.connectivity.nets.flatMap((n) => n.pins.map((ref) => {
      const c = d.components.find((x) => x.id === ref.componentId);
      const pin = d.definitions.find((x) => x.id === c?.definitionId)?.pins.find((p) => p.id === ref.pinId);
      return c && pin ? { label: `${c.reference} pin ${pin.number}`, pin } : null;
    }));
    /** The lookup and the checks must see what is there now, as if nothing had ever been looked up before. */
    const same = () => {
      const now = store.getState().current!;
      expect(now.connectivity.nets.flatMap((n) => n.pins.map((ref) => findPin(now, ref)))).toEqual(slow(now));
      expect(validateProject(now)).toEqual(validateProject(deepFreeze(structuredClone(now))));
      return validateProject(now).findings.length;
    };
    const first = same();
    const { transact, undo, redo } = store.getState();
    // Parts and pins in one step: a new name, a new version with another pin number, and a net without its pins.
    const done = transact({
      label: 'Across slices',
      run: (tx) => {
        tx.update('components', (list) => list.map((c, i) => (i ? c : { ...c, reference: 'Z99' })));
        tx.update('definitions', (list) => list.map((d, i) => (i ? d : { ...d, version: d.version + 1, pins: d.pins.map((p) => ({ ...p, number: `9${p.number}` })) })));
        tx.update('connectivity', (c) => ({ ...c, nets: c.nets.map((n, i) => (i ? n : { ...n, pins: n.pins.slice(1) })) }));
      },
    });
    expect(done.ok).toBe(true);
    const after = same();
    expect(after).not.toBe(first);
    expect(undo()).toBe(true);
    expect(same()).toBe(first);
    expect(redo()).toBe(true);
    expect(same()).toBe(after);
    const other = await repository.add(createFromTemplate('led-indicator', { name: 'Other' }));
    await store.getState().open(other.id);
    same();
  });
  it('is not kept for a list that can still change', () => {
    const pins = [{ id: 'p', number: '1', name: 'A', type: 'passive' as const, required: false }];
    const context = { components: [{ id: 'c', definitionId: 'd', reference: 'R1', value: '', parameters: {}, doNotPopulate: false }], definitions: [{ id: 'd', pins }] as never };
    expect(findPin(context, { componentId: 'c', pinId: 'p' })?.label).toBe('R1 pin 1');
    context.components[0]!.reference = 'R2';
    expect(findPin(context, { componentId: 'c', pinId: 'p' })?.label).toBe('R2 pin 1');
    expect(findPin(context, { componentId: 'new', pinId: 'p' })).toBeNull();
    context.components.push({ ...context.components[0]!, id: 'new', reference: 'R3' });
    expect(findPin(context, { componentId: 'new', pinId: 'p' })?.label).toBe('R3 pin 1');
  });
});
