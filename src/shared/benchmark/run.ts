import type { ProjectDocument } from '../project/model';
import type { ProjectStore } from '../project/store';
import type { DeviceResourceManager } from '../resources/manager';
import { createSimulationService } from '../simulation/service';
import { takeSnapshot } from '../simulation/snapshot';
import type { DrawingTest } from '../studio/contract';
import { createValidationService, type ValidationService } from '../validation/service';
import { scaleBoard } from './board';
import { type BenchmarkLevel, type BenchmarkReport, type BenchmarkStep, type BenchmarkUpdate, type DeviceFacts, LEVELS, type StepResult, stepName } from './model';
import { SYNTHETIC } from './synthetic';

export interface BenchmarkTools {
  /** The app's own project store, over storage of its own. Never the one that holds the person's projects. */
  openStore(): Promise<ProjectStore>;
  /** Removes that storage. True when it is gone. */
  removeStorage(): Promise<boolean>;
  createValidationWorker(): Worker;
  createLoadWorker(): Worker;
  resources: DeviceResourceManager;
  draw: DrawingTest | null;
  device: DeviceFacts;
  isHidden(): boolean;
  onHidden(tell: () => void): () => void;
  nextPicture(): Promise<number>;
  memoryMb(): number | null;
  now(): number;
}
class Ended extends Error {
  constructor(readonly ending: BenchmarkReport['ending']) {
    super(ending);
  }
}
const middle = (list: readonly number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0;

/**
 * Measures the app's real code on made-up projects, in storage of its own. It
 * is given no way to reach the person's projects. Every way of ending goes
 * through the same clearing up, and a test that did not finish says so.
 */
export async function runBenchmark(level: BenchmarkLevel, tools: BenchmarkTools, box: HTMLElement | null, cancelled: AbortSignal, onUpdate: (update: BenchmarkUpdate) => void): Promise<BenchmarkReport> {
  const { steps, limitMs } = LEVELS[level];
  const { now } = tools;
  const report: BenchmarkReport = { level, startedAt: Date.now(), ending: 'complete', problem: null, steps: [], missing: [...steps], workerStart: null, memoryMb: null, cleanedUp: null, device: tools.device };
  const stop = new AbortController();
  const end = (ending: BenchmarkReport['ending']) => stop.abort(new Ended(ending));
  const onCancel = () => end('cancelled');
  cancelled.addEventListener('abort', onCancel, { once: true });
  if (cancelled.aborted) onCancel();
  const quiet = tools.onHidden(() => end('left_screen'));
  if (tools.isHidden()) end('left_screen');
  // Plain time: a phone that sleeps hides the page, and that ends the test anyway.
  const late = setTimeout(() => end('out_of_time'), limitMs);
  const { signal } = stop;
  const workers = new Set<Worker>();
  const keep = (worker: Worker) => (workers.add(worker), worker);
  let doing = 'Getting ready';
  let fraction = 0;
  const tell = () => onUpdate({ doing, fraction, report: structuredClone(report) });
  /** Between any two things: stop if asked, and let the page draw. */
  const next = async (what: string) => {
    signal.throwIfAborted();
    doing = what;
    tell();
    await tools.nextPicture();
    signal.throwIfAborted();
  };
  const orStop = <T,>(work: Promise<T>): Promise<T> =>
    new Promise((resolve, reject) => {
      const stopped = () => reject(signal.reason);
      if (signal.aborted) return stopped();
      signal.addEventListener('abort', stopped, { once: true });
      work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stopped));
    });

  /** Work with storage goes on for a moment after the test was stopped. Clearing up waits for it, or it would come back. */
  const storing = new Set<Promise<unknown>>();
  const stored = <T,>(work: Promise<T>): Promise<T> => {
    storing.add(work);
    return orStop(work);
  };

  let current: () => ProjectDocument | null = () => null;
  const load = createSimulationService({ capabilities: SYNTHETIC, createWorker: () => keep(tools.createLoadWorker()) }, tools.resources, () => current());
  const startLoad = async (doc: ProjectDocument, seconds: number) => {
    // A budget of its own: this measures the phone, not the profile's limits.
    const job = load.start({ snapshot: await takeSnapshot(doc, false), configuration: { analysis: 'transient', startSeconds: 0, stopSeconds: seconds, maxStepSeconds: seconds / 1000 }, outputs: [], faults: [] }, { budget: { maxRunMs: 60_000 } });
    const asked = now();
    const running = new Promise<number>((resolve, reject) => {
      const quietly = job.subscribe((p) => {
        // The first sign that the load itself is running, and not only its worker.
        if (p.stage !== 'Synthetic load') return;
        quietly();
        resolve(now() - asked);
      });
      void job.outcome.then((o) => reject(new Error(`The synthetic load ended early. ${o.diagnostics.map((d) => d.message).join(' ')}`)));
    });
    // Somebody may stop listening before it settles.
    running.catch(() => undefined);
    signal.addEventListener('abort', job.cancel, { once: true });
    return { job, running, done: () => signal.removeEventListener('abort', job.cancel) };
  };
  const checks = (validation: ValidationService, doc: ProjectDocument) =>
    orStop(
      new Promise<{ first: number; all: number }>((resolve) => {
        const start = now();
        let first: number | null = null;
        const quietly = validation.watch(doc, (r) => {
          first ??= now() - start;
          if (r.partial && !r.stopped) return;
          queueMicrotask(() => quietly());
          resolve({ first, all: now() - start });
        });
        signal.addEventListener('abort', () => quietly(), { once: true });
      }),
    );
  /** The longest time without a new picture while `work` runs. */
  const pauses = async <T,>(work: () => Promise<T>): Promise<[T, number]> => {
    let [longest, before, on] = [0, await tools.nextPicture(), true];
    const watching = (async () => {
      while (on) {
        const at = await tools.nextPicture();
        longest = Math.max(longest, at - before);
        before = at;
      }
    })();
    try {
      return [await work(), longest] as const as [T, number];
    } finally {
      on = false;
      await watching;
    }
  };

  const measure = async (step: BenchmarkStep, store: ProjectStore, validation: ValidationService): Promise<StepResult> => {
    const name = stepName(step);
    await next(`${name}: making a project`);
    const made = scaleBoard(step.parts, { dense: step.dense === true, id: `bench${step.parts}${step.dense ? 'd' : ''}` });
    await stored(store.getState().add(made));
    current = () => store.getState().current;

    await next(`${name}: opening it`);
    let start = now();
    const opened = await stored(store.getState().open(made.id));
    if (!opened.ok) throw new Error(opened.error);
    const loadMs = now() - start;

    const edits: number[] = [];
    const saves: number[] = [];
    const editOnce = async (n: number) => {
      const at = now();
      const done = store.getState().transact({
        label: 'Move a part',
        run: (tx) => tx.update('pcb', (pcb) => ({ ...pcb, footprints: pcb.footprints.map((f, i) => (i === n % pcb.footprints.length ? { ...f, position: { x: f.position.x + 1000, y: f.position.y } } : f)) })),
      });
      edits.push(now() - at);
      storing.add(store.getState().retrySave());
      if (!done.ok) throw new Error(done.error.message);
      const saveStart = now();
      await stored(store.getState().retrySave());
      saves.push(now() - saveStart);
    };
    await next(`${name}: editing and checking`);
    await checks(validation, store.getState().current!);
    const [timed, longestPause] = await pauses(async () => {
      let last = { first: 0, all: 0 };
      for (let n = 0; n < 5; n++) {
        await editOnce(n);
        last = await checks(validation, store.getState().current!);
      }
      return last;
    });

    await next(`${name}: working beside a synthetic load`);
    const beside = await startLoad(store.getState().current!, 20);
    await orStop(beside.running);
    const [busy, pauseBesideLoad] = await pauses(async () => {
      await editOnce(5);
      return checks(validation, store.getState().current!);
    });
    start = now();
    beside.job.cancel();
    await beside.job.outcome;
    const cancelLoad = now() - start;
    beside.done();

    let draw: StepResult['draw'] = null;
    if (tools.draw && box) {
      await next(`${name}: drawing it in 3D`);
      const budget = tools.resources.budget();
      const { buildMs, frameMs } = await tools.draw(box, store.getState().current!, { frames: 40, mostMs: 6000, pixelRatio: Math.min(budget.maxPixelRatio, globalThis.devicePixelRatio || 1), quality: budget.renderQuality === 'full' ? 'full' : 'reduced', signal });
      draw = { build: buildMs, middle: middle(frameMs), worst: Math.max(...frameMs) };
    }
    const { pcb } = made;
    current = () => null;
    await stored(store.getState().remove(made.id));
    return {
      ...step,
      pads: step.parts * 16,
      tracks: pcb.tracks.length,
      vias: pcb.vias.length,
      layers: pcb.layers.filter((l) => l.kind === 'copper').length,
      load: loadMs,
      edit: middle(edits),
      worstEdit: Math.max(...edits),
      save: middle(saves),
      firstChecks: timed.first,
      allChecks: timed.all,
      longestPause,
      allChecksBesideLoad: busy.all,
      pauseBesideLoad,
      cancelLoad,
      draw,
    };
  };

  try {
    signal.throwIfAborted();
    const store = await tools.openStore();
    const validation = createValidationService(() => keep(tools.createValidationWorker()), tools.resources);
    const total = steps.reduce((n, s) => n + s.parts + 100, 100);
    let passed = 0;
    for (const step of steps) {
      report.steps.push(await measure(step, store, validation));
      report.missing.shift();
      passed += step.parts + 100;
      fraction = passed / total;
      tell();
    }
    await next('Starting and stopping ten loads');
    const doc = scaleBoard(25, { id: 'benchlast' });
    current = () => doc;
    const before = tools.memoryMb();
    const starts: number[] = [];
    for (let n = 0; n < 10; n++) {
      signal.throwIfAborted();
      const { job, running, done } = await startLoad(doc, 20);
      starts.push(await orStop(running));
      job.cancel();
      await job.outcome;
      done();
    }
    report.workerStart = middle(starts);
    const after = tools.memoryMb();
    if (before !== null && after !== null) report.memoryMb = { before, after };
  } catch (error) {
    report.ending = signal.reason instanceof Ended ? signal.reason.ending : 'failed';
    if (report.ending === 'failed') report.problem = error instanceof Error ? error.message : String(error);
  } finally {
    clearTimeout(late);
    quiet();
    cancelled.removeEventListener('abort', onCancel);
    // Stops whatever is still running, also after a problem.
    if (!signal.aborted) stop.abort(new Ended('complete'));
    for (const worker of workers) worker.terminate();
    await Promise.allSettled([...storing]);
    report.cleanedUp = await tools.removeStorage().catch(() => false);
  }
  doing = 'Finished';
  fraction = report.ending === 'complete' ? 1 : fraction;
  tell();
  return report;
}
