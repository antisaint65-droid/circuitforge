import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { createProgressStore } from '../education/progress';
import type { StorageDriver } from '../persistence/driver';
import { createMemoryDriver } from '../persistence/memoryDriver';
import { createRecordRepository } from '../records/repository';
import { createSettingsStore } from '../settings/store';
import { validateProject } from '../validation/engine';
import { importProject } from './exchange';
import { createProjectDocument, type ProjectDocument } from './model';
import { createRecoveryJournal } from './recovery';
import { createProjectRepository, type ProjectRepository } from './repository';
import { REVISION_LOG_LIMIT } from './revision';
import { createProjectStore } from './store';

const must = <T>(result: { ok: true; value: T } | { ok: false; error: unknown }): T => {
  if (!result.ok) throw new Error(String(result.error));
  return result.value;
};

/** localStorage, with a limit. */
function fakeStorage(room = Number.POSITIVE_INFINITY) {
  const data = new Map<string, string>();
  return {
    data,
    get length() {
      return data.size;
    },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (v.length > room) throw new Error('QuotaExceededError');
      data.set(k, v);
    },
    removeItem: (k: string) => void data.delete(k),
  };
}

let driver: StorageDriver;
let repository: ProjectRepository;
let storage: ReturnType<typeof fakeStorage>;
beforeEach(() => {
  driver = createMemoryDriver();
  repository = createProjectRepository(driver);
  storage = fakeStorage();
});
/** One run of the app. `dies` models a page that closes before the database finishes. */
async function session(name: string, options: { dies?: boolean; live?: string[] } = {}) {
  let closing = false;
  const store = createProjectStore(
    { ...repository, save: (doc, changes) => (closing ? new Promise(() => {}) : repository.save(doc, changes)) },
    createRecoveryJournal(storage, name, async () => new Set(options.live ?? [])),
  );
  await store.getState().start();
  return { ...store.getState(), store, close: () => (closing = true) };
}
const rename = (name: string) => (d: ProjectDocument) => ({ ...d, name });

describe('closing before a save finishes', () => {
  it('loses nothing: the next start puts the edit back', async () => {
    const first = await session('one');
    const doc = await first.add(createProjectDocument({ name: 'Before' }));
    must(await first.open(doc.id));
    first.close();
    first.edit(rename('Typed just before closing'));
    first.preserveUnsaved();
    expect(must(await repository.load(doc.id)).name).toBe('Before');

    const second = await session('two');
    expect(second.store.getState().current?.name).toBe('Typed just before closing');
    expect(second.store.getState().recoverable).toEqual([]);
    expect(storage.data.size).toBe(0);
    expect((await repository.listRevisions(doc.id))[0]!.changes[0]!.label).toBe('Recovered after closing');
  });
  it('does not replay a save that did finish', async () => {
    const first = await session('one');
    const doc = await first.add(createProjectDocument({ name: 'A' }));
    must(await first.open(doc.id));
    first.edit(rename('Saved'));
    first.preserveUnsaved();
    const entry = [...storage.data][0]!;
    await first.retrySave();
    expect(storage.data.size).toBe(0);
    storage.data.set(...entry);
    await session('two');
    expect(must(await repository.load(doc.id)).revision).toBe(1);
    expect(storage.data.size).toBe(0);
  });
  it('writes nothing when everything is saved', async () => {
    const first = await session('one');
    const doc = await first.add(createProjectDocument({ name: 'A' }));
    must(await first.open(doc.id));
    first.preserveUnsaved();
    expect(storage.data.size).toBe(0);
  });
});

describe('work that cannot be put back by itself', () => {
  async function conflicted() {
    const first = await session('one');
    const doc = await first.add(createProjectDocument({ name: 'Shared' }));
    must(await first.open(doc.id));
    must(await repository.save({ ...doc, name: 'From the other tab' }));
    first.edit(rename('Mine'));
    await first.retrySave();
    expect(first.store.getState().saveState).toBe('conflict');
    return doc;
  }
  it('is offered, and never overwrites newer work', async () => {
    const doc = await conflicted();
    const next = await session('two');
    const [work] = next.store.getState().recoverable;
    expect([work!.projectName, work!.problem]).toEqual(['Mine', null]);
    expect(must(await repository.load(doc.id)).name).toBe('From the other tab');
    const copy = must(await next.recoverAsCopy(work!.key));
    expect([copy.name, copy.id === doc.id]).toEqual(['Mine (recovered)', false]);
    expect(next.store.getState().recoverable).toEqual([]);
    expect((await repository.list()).length).toBe(2);
    expect((await session('three')).store.getState().recoverable).toEqual([]);
  });
  it('keeps later edits too, while the conflict is unresolved', async () => {
    const first = await session('one');
    const doc = await first.add(createProjectDocument({ name: 'A' }));
    must(await first.open(doc.id));
    must(await repository.save(doc));
    first.edit(rename('Mine 1'));
    await first.retrySave();
    first.edit(rename('Mine 2'));
    expect((await session('two')).store.getState().recoverable[0]!.projectName).toBe('Mine 2');
  });
  it('is left alone while its own tab is still open', async () => {
    await conflicted();
    expect((await session('two', { live: ['one'] })).store.getState().recoverable).toEqual([]);
    expect((await session('three')).store.getState().recoverable).toHaveLength(1);
  });
  it('can be thrown away on request', async () => {
    await conflicted();
    const next = await session('two');
    next.discardRecovered(next.store.getState().recoverable[0]!.key);
    expect(storage.data.size).toBe(0);
  });
  it('is shown with a reason when it is damaged', async () => {
    storage.data.set('circuitforge:recovery:old', JSON.stringify({ projectId: 'x', projectName: 'Broken', baseRevision: 0, savedAt: 1, document: { formatVersion: 3 } }));
    storage.data.set('circuitforge:recovery:junk', '{');
    storage.data.set('someone-elses-key', '{}');
    const [work, ...rest] = (await session('one')).store.getState().recoverable;
    expect(rest).toEqual([]);
    expect(work!.problem).toContain('damaged');
  });
  it('still reports the problem when there is no room to keep it', async () => {
    storage = fakeStorage(10);
    await conflicted();
    expect(storage.data.size).toBe(0);
  });
});

describe('settings', () => {
  it('survive a page that closes before the database has them', async () => {
    const stuck: StorageDriver = { durable: true, transaction: () => new Promise(() => {}) };
    createSettingsStore(stuck, storage).getState().setStudioOverride('firmware', 'guided');
    const next = createSettingsStore(driver, storage);
    await next.getState().start();
    expect(next.getState().settings.education.overrides).toEqual({ firmware: 'guided' });
    await new Promise((r) => setTimeout(r, 0));
    expect(storage.data.size).toBe(0);
    const later = createSettingsStore(driver, storage);
    await later.getState().start();
    expect(later.getState().settings.education.overrides).toEqual({ firmware: 'guided' });
  });
});

describe('projects from version 0.2.0', () => {
  const FILE = readFileSync('tests/fixtures/format2-project.cforge.json', 'utf8');
  it('gain the new sections empty and keep everything else', () => {
    const old = JSON.parse(FILE).project;
    expect(old.formatVersion).toBe(2);
    const doc = must(importProject(FILE));
    expect(doc).toEqual({
      ...old,
      formatVersion: 7,
      guardrails: { severities: [] },
      shapes: { symbols: [], footprints: [] },
      designRules: [],
      faults: [],
      manufacturing: { jobs: [] },
    });
    expect(validateProject(doc).counts.error).toBe(0);
  });
});

describe('the revision log', () => {
  it('stays within its limit and goes with its project', async () => {
    const doc = await repository.add(createProjectDocument({ name: 'A' }));
    const other = await repository.add(createProjectDocument({ name: 'B' }));
    let latest = doc;
    for (let i = 0; i < REVISION_LOG_LIMIT + 5; i++) latest = must(await repository.save(latest));
    const log = await repository.listRevisions(doc.id);
    expect([log.length, log[0]!.revision, log.at(-1)!.revision]).toEqual([REVISION_LOG_LIMIT, REVISION_LOG_LIMIT + 5, 6]);
    await repository.remove(doc.id);
    expect(await repository.listRevisions(doc.id)).toEqual([]);
    expect(await repository.listRevisions(other.id)).toHaveLength(1);
  });
  it('remembers changes whose first save failed', async () => {
    let broken = true;
    const store = createProjectStore({ ...repository, save: (d, c) => (broken ? Promise.reject(new Error('disk')) : repository.save(d, c)) });
    const doc = await store.getState().add(createProjectDocument({ name: 'A' }));
    must(await store.getState().open(doc.id));
    store.getState().transact({ label: 'First', run: (tx) => tx.update('name', () => 'B') });
    await store.getState().retrySave();
    store.getState().transact({ label: 'Second', run: (tx) => tx.update('name', () => 'C') });
    await store.getState().retrySave();
    broken = false;
    await store.getState().retrySave();
    expect((await repository.listRevisions(doc.id))[0]!.changes.map((c) => c.label)).toEqual(['First', 'Second']);
  });
  it('is not written when the save is refused', async () => {
    const doc = await repository.add(createProjectDocument({ name: 'A' }));
    must(await repository.save(doc));
    await repository.save(doc);
    expect(await repository.listRevisions(doc.id)).toHaveLength(2);
  });
});

describe('records', () => {
  const image = (projectId: string) => ({
    projectId, projectRevision: 0, targetId: 't', platform: 'x', toolchainId: 'c', format: 'bin' as const, data: new Uint8Array([1, 2]), sha256: 'ab',
  });
  it('are stored whole, listed by kind, and deleted with their project', async () => {
    const records = createRecordRepository(driver, () => 9);
    const doc = await repository.add(createProjectDocument({ name: 'A' }));
    const saved = must(await records.add('firmware_image', image(doc.id)));
    expect(saved).toMatchObject({ schemaVersion: 1, createdAt: 9, kind: 'firmware_image' });
    expect(await records.list(doc.id, 'firmware_image')).toEqual({ records: [saved], unreadable: 0 });
    expect((await records.list(doc.id, 'simulation_result')).records).toEqual([]);
    await repository.remove(doc.id);
    expect((await records.list(doc.id, 'firmware_image')).records).toEqual([]);
  });
  it('are refused if damaged or for a missing project, and unreadable ones are counted', async () => {
    const records = createRecordRepository(driver);
    const doc = await repository.add(createProjectDocument({ name: 'A' }));
    expect((await records.add('firmware_image', image('nope'))).ok).toBe(false);
    expect((await records.add('firmware_image', { ...image(doc.id), data: 'text' as never })).ok).toBe(false);
    await driver.transaction(['records'], 'write', (tx) => tx.put('records', `${doc.id}/firmware_image/x`, { old: true }));
    expect(await records.list(doc.id, 'firmware_image')).toEqual({ records: [], unreadable: 1 });
  });
});

describe('educational progress', () => {
  it('survives a restart and never goes backwards', async () => {
    let time = 1;
    const progress = createProgressStore(driver, () => time++);
    progress.getState().record('a', 'opened');
    progress.getState().record('a', 'finished');
    progress.getState().record('a', 'opened');
    await driver.transaction(['settings'], 'read', async () => undefined);
    const next = createProgressStore(driver);
    await next.getState().start();
    expect(next.getState().progress.lessons).toEqual({ a: { status: 'finished', firstOpenedAt: 2, finishedAt: 3 } });
  });
});
