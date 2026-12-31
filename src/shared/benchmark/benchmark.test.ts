import { describe, expect, it } from 'vitest';
import { createMemoryDriver } from '../persistence/memoryDriver';
import { createProjectRepository } from '../project/repository';
import { createProjectStore } from '../project/store';
import { budgetFor, createResourceManager } from '../resources/manager';
import { type BenchmarkReport, type DeviceFacts, LEVELS, reportText } from './model';
import { type BenchmarkTools, runBenchmark } from './run';
import { createBenchmarkService } from './service';
import { SYNTHETIC } from './synthetic';

const DEVICE: DeviceFacts = { app: '0', browser: 'test', cores: 8, memoryGb: null, screen: '1 × 1', profile: 'balanced', rendering: 'auto', automated: true };
/** Says that it is busy, and goes on for ever. A real one would block this thread. */
function loadWorker(ended: () => void): Worker {
  const target = new EventTarget();
  const say = (data: unknown) => queueMicrotask(() => target.dispatchEvent(new MessageEvent('message', { data })));
  return {
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    terminate: ended,
    postMessage: ({ id, method }: { id: number; method: string }) => (method === 'ready' ? say({ id, ok: true, value: SYNTHETIC }) : say({ id, progress: { fraction: 0.1, stage: 'Synthetic load' } })),
  } as unknown as Worker;
}
function setup(more: Partial<BenchmarkTools> = {}) {
  const log = { opened: 0, removed: 0, started: 0, ended: new Set<number>(), hide: () => {}, storedAfterRemoval: 0 };
  const driver = createMemoryDriver();
  const watched = { ...driver, transaction: ((...a: Parameters<typeof driver.transaction>) => (log.removed && log.storedAfterRemoval++, driver.transaction(...a))) as typeof driver.transaction };
  const tools: BenchmarkTools = {
    openStore: async () => (log.opened++, createProjectStore(createProjectRepository(watched))),
    removeStorage: async () => (log.removed++, true),
    createValidationWorker: () => { throw new Error('No workers in this test'); },
    createLoadWorker: () => {
      const n = log.started++;
      return loadWorker(() => log.ended.add(n));
    },
    resources: createResourceManager({ read: () => ({ cores: 4, memoryGb: 4, pageHidden: false, battery: null, thermal: 'unknown' }), subscribe: () => () => {} }, (c) => budgetFor(c)),
    draw: null,
    device: DEVICE,
    isHidden: () => false,
    onHidden: (tell) => ((log.hide = tell), () => (log.hide = () => {})),
    nextPicture: () => new Promise((resolve) => setTimeout(() => resolve(performance.now()), 1)),
    memoryMb: () => 10,
    now: () => performance.now(),
    ...more,
  };
  return { log, tools, driver };
}
const soon = <T,>(p: Promise<T>) => Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error('It never settled')), 20_000))]);

describe('the performance test', () => {
  it('measures every size, and leaves nothing behind', async () => {
    const { log, tools, driver } = setup();
    const report = await soon(runBenchmark('light', tools, null, new AbortController().signal, () => {}));
    expect(report).toMatchObject({ ending: 'complete', problem: null, missing: [], cleanedUp: true, memoryMb: { before: 10, after: 10 } });
    expect(report.steps.map((s) => s.parts)).toEqual(LEVELS.light.steps.map((s) => s.parts));
    for (const s of report.steps) for (const value of [s.load, s.edit, s.save, s.allChecks, s.allChecksBesideLoad, s.cancelLoad]) expect(value).toBeGreaterThan(0);
    expect([log.started, log.ended.size, log.removed, log.storedAfterRemoval]).toEqual([12, 12, 1, 0]);
    expect(await driver.transaction(['projects'], 'read', (tx) => tx.getAll('projects'))).toEqual([]);
    expect(tools.resources.activity()).toEqual({ running: 0, queued: 0, simulations: { running: 0, queued: 0 } });
  }, 30_000);
  for (const [ending, at] of [['cancelled', 'editing'], ['cancelled', 'synthetic load'], ['left_screen', 'opening'], ['cancelled', 'ten loads']] as const) {
    it(`says so when it was ${ending} while ${at}, and still clears up`, async () => {
      const { log, tools } = setup();
      const cancel = new AbortController();
      const report = await soon(runBenchmark('light', tools, null, cancel.signal, ({ doing }) => {
        if (doing.includes(at)) ending === 'cancelled' ? setTimeout(() => cancel.abort(), 2) : log.hide();
      }));
      expect(report).toMatchObject({ ending, cleanedUp: true });
      expect(report.steps.length + report.missing.length).toBe(2);
      expect(reportText(report)).toContain('NOT COMPLETE');
      expect(log.ended.size).toBe(log.started);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect([log.removed, log.storedAfterRemoval]).toEqual([1, 0]);
    }, 30_000);
  }
  it('waits for storage that is still busy when it was stopped, so nothing is written after the clearing up', async () => {
    for (const at of ['opening', 'editing']) {
      const { log, tools } = setup();
      const slow = createMemoryDriver();
      const cancel = new AbortController();
      const store = createProjectStore(createProjectRepository({ ...slow, transaction: async (...a) => (await new Promise((r) => setTimeout(r, 25)), log.removed && log.storedAfterRemoval++, slow.transaction(...a)) }));
      const report = await soon(runBenchmark('light', { ...tools, openStore: async () => store }, null, cancel.signal, ({ doing }) => void (doing.includes(at) && setTimeout(() => cancel.abort(), 5))));
      expect(report.ending).toBe('cancelled');
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect([at, log.storedAfterRemoval]).toEqual([at, 0]);
    }
  }, 30_000);
  it('says what went wrong, and that the clearing up failed', async () => {
    const { tools } = setup({ openStore: () => Promise.reject(new Error('No room left')), removeStorage: async () => false });
    const report = await soon(runBenchmark('light', tools, null, new AbortController().signal, () => {}));
    expect(report).toMatchObject({ ending: 'failed', problem: 'No room left', cleanedUp: false, steps: [] });
    expect(reportText(report)).toContain('Temporary data removed: NO');
  });
  it('never calls an automated or synthetic figure anything else', () => {
    const text = reportText({ level: 'light', startedAt: 0, ending: 'complete', problem: null, steps: [], missing: [], workerStart: 1, memoryMb: null, cleanedUp: true, device: DEVICE });
    expect(text).toContain('automated browser, not by a person on a phone');
    expect(text).toContain('synthetic and says nothing about the speed of a circuit simulator');
  });
});

describe('a test that was cut off', () => {
  const host = (diary: Map<string, string>, more = {}) => ({
    diary: { getItem: (k: string) => diary.get(k) ?? null, setItem: (k: string, v: string) => void diary.set(k, v), removeItem: (k: string) => void diary.delete(k) },
    alone: async <T,>(work: () => Promise<T>) => work(),
    tools: async () => setup().tools,
    device: () => DEVICE,
    removeStorage: async () => true,
    ...more,
  });
  it('is told of once, as interrupted, with what it had measured', async () => {
    const diary = new Map<string, string>();
    let kept = '';
    const test = createBenchmarkService(host(diary)).start('light', null, (u) => {
      if (u.report.steps.length === 1 && !kept) kept = [...diary.values()][0]!;
    });
    expect((await soon(test.done)).ending).toBe('complete');
    // A test that ended by itself leaves no diary.
    expect(diary.size).toBe(0);
    const later = createBenchmarkService(host(new Map([['circuitforge:benchmark', kept]])));
    const found = (await later.leftOver()) as BenchmarkReport;
    expect(found).toMatchObject({ ending: 'interrupted', cleanedUp: true });
    expect([found.steps.length, found.missing.length]).toEqual([1, 1]);
    expect(await later.leftOver()).toBeNull();
  }, 30_000);
  it('is left alone while another tab is testing, and damaged notes are thrown away', async () => {
    const busy = new Map([['circuitforge:benchmark', '{}']]);
    const service = createBenchmarkService(host(busy, { alone: async () => null }));
    expect(await service.leftOver()).toBeNull();
    expect(busy.size).toBe(1);
    expect(await soon(service.start('light', null, () => {}).done)).toMatchObject({ ending: 'failed', problem: expect.stringContaining('another tab') });
    for (const bad of ['nonsense', '{}', 'null']) expect(await createBenchmarkService(host(new Map([['circuitforge:benchmark', bad]]))).leftOver()).toBeNull();
  });
});

describe('its time limit', () => {
  it('holds even when the page is blocked again and again', async () => {
    const { log, tools } = setup({
      draw: async (_box, _project, { signal }) => {
        // Each picture stops the page for longer than the timers' steps, as on a phone without a good graphics chip.
        for (;;) {
          signal.throwIfAborted();
          const end = performance.now() + 60;
          while (performance.now() < end);
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
      },
    });
    const real = LEVELS.light.limitMs;
    (LEVELS.light as { limitMs: number }).limitMs = 2500;
    try {
      const start = performance.now();
      const report = await soon(runBenchmark('light', tools, {} as HTMLElement, new AbortController().signal, () => {}));
      expect(report).toMatchObject({ ending: 'out_of_time', cleanedUp: true });
      expect(report.missing).toHaveLength(2);
      expect(performance.now() - start).toBeLessThan(6000);
      expect(log.ended.size).toBe(log.started);
    } finally {
      (LEVELS.light as { limitMs: number }).limitMs = real;
    }
  }, 30_000);
});
