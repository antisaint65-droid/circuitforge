import { DESIGN_SLICES, type ProjectDocument } from '../project/model';
import type { DeviceResourceManager } from '../resources/manager';
import { connectRpc, type RpcConnection } from '../workers/rpc';
import { checkInSteps, unfinished } from './engine';
import type { ValidationReport } from './model';

export interface ValidationService {
  /** The whole answer for this exact design. It is seen through, whatever is edited meanwhile. */
  run(doc: ProjectDocument): Promise<ValidationReport>;
  /**
   * For a screen that follows the design as it is edited: the quick checks
   * first, then everything. Work that nobody watches or waits for any more is
   * stopped. Returns how to stop watching.
   */
  watch(doc: ProjectDocument, onReport: (report: ValidationReport) => void): () => void;
}

interface Job {
  doc: ProjectDocument;
  report: Promise<ValidationReport>;
  /** The quick half, once it is there. */
  partial: ValidationReport | null;
  watchers: Set<(report: ValidationReport) => void>;
  /** Someone asked for the full answer, so it is seen through. */
  kept: boolean;
  settled: boolean;
  stop: AbortController;
}

export interface ValidationTiming {
  /** How long to wait before starting over, so a burst of edits makes one run and not one each. */
  pause: number;
  /**
   * How long a worker may show no sign of life before it is given up, for the
   * first try and the second. It reports after every check, so this limits one
   * silent check and never the size of a project.
   */
  patience: readonly [number, number];
}
const TIMING: ValidationTiming = { pause: 80, patience: [30_000, 90_000] };
/** On the page, how long to work before letting it draw and answer touches. */
const SLICE = 8;

class WorkerSilent extends Error {}
const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal.addEventListener('abort', stop, { once: true });
  });

/**
 * Checks run in one worker, one job at a time. A worker cannot be interrupted,
 * so stopping a job ends its worker; the next job gets a new one. Because no
 * two jobs ever share a worker at once, stopping one cannot lose another.
 *
 * A worker that fails is replaced once. If that fails too, the checks run here,
 * giving way to the page between them. They count as interactive work, so no
 * budget holds them back.
 */
export function createValidationService(createWorker: () => Worker, resources?: DeviceResourceManager, { pause, patience }: ValidationTiming = TIMING): ValidationService {
  let open: { worker: Worker; remote: RpcConnection } | null = null;
  /** The last job had to run here, so the next one tries a worker once and not twice. */
  let doubtful = false;
  const connect = () => {
    if (!open) {
      const worker = createWorker();
      open = { worker, remote: connectRpc(worker) };
    }
    return open;
  };
  const drop = (which: NonNullable<typeof open>, reason: Error) => {
    if (open === which) open = null;
    which.remote.close(reason);
    which.worker.terminate?.();
  };
  // Started early, so the first checks need not wait for it. If it fails, the first job finds out.
  try {
    connect();
  } catch {
    open = null;
  }

  const inWorker = async (doc: ProjectDocument, signal: AbortSignal, limit: number, onQuick: (report: ValidationReport) => void): Promise<ValidationReport> => {
    const mine = connect();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const listen = () => {
      clearTimeout(timer);
      const due = Date.now() + limit;
      timer = setTimeout(() => {
        // A phone that was asleep wakes timers late, and slept its workers too. That is not silence.
        if (Date.now() - due > 1000) listen();
        else mine.remote.close(new WorkerSilent('The background checks stopped answering'));
      }, limit);
    };
    const stop = () => drop(mine, signal.reason as Error);
    signal.addEventListener('abort', stop, { once: true });
    listen();
    try {
      return (await mine.remote.call('validate', doc, (quick) => {
        listen();
        if (quick) onQuick(quick as ValidationReport);
      })) as ValidationReport;
    } catch (error) {
      drop(mine, error as Error);
      throw error;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    }
  };
  const here = async (doc: ProjectDocument, signal: AbortSignal, onQuick: (report: ValidationReport) => void): Promise<ValidationReport> => {
    const steps = checkInSteps(doc);
    let since = performance.now();
    for (;;) {
      const step = steps.next();
      if (step.done) return step.value;
      if (step.value) onQuick(step.value);
      if (performance.now() - since < SLICE) continue;
      await wait(0, signal);
      since = performance.now();
    }
  };
  const check = async (job: Job, signal: AbortSignal, onQuick: (report: ValidationReport) => void): Promise<ValidationReport> => {
    let silent = false;
    for (const limit of doubtful ? patience.slice(0, 1) : patience) {
      signal.throwIfAborted();
      try {
        const report = await inWorker(job.doc, signal, limit, onQuick);
        doubtful = false;
        return report;
      } catch (error) {
        signal.throwIfAborted();
        silent = error instanceof WorkerSilent;
      }
    }
    doubtful = true;
    // What a worker could not finish in that time would freeze the page. Say so instead.
    return silent ? unfinished(job.partial) : here(job.doc, signal, onQuick);
  };

  // One job at a time, in the order they were asked for.
  let busy = false;
  const line: (() => void)[] = [];
  const inTurn = async <T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> => {
    if (busy) {
      await new Promise<void>((resolve, reject) => {
        const leave = () => {
          line.splice(line.indexOf(go), 1);
          reject(signal.reason);
        };
        const go = () => {
          signal.removeEventListener('abort', leave);
          resolve();
        };
        signal.addEventListener('abort', leave, { once: true });
        line.push(go);
      });
    } else busy = true;
    try {
      signal.throwIfAborted();
      return await work();
    } finally {
      const next = line.shift();
      if (next) next();
      else busy = false;
    }
  };

  // Several parts of the screen show the same checks, and a save changes only the revision number.
  const running = new Set<Job>();
  let last: Job | null = null;
  const sameDesign = (a: ProjectDocument, b: ProjectDocument) => a.id === b.id && DESIGN_SLICES.every((slice) => a[slice] === b[slice]);
  const unwanted = (job: Job) => !job.settled && !job.kept && job.watchers.size === 0;
  const abandon = (job: Job) => {
    running.delete(job);
    job.stop.abort(new DOMException('Nobody is waiting for these checks any more.', 'AbortError'));
  };
  const start = (doc: ProjectDocument, delay: number): Job => {
    const stop = new AbortController();
    const job: Job = { doc, partial: null, watchers: new Set(), kept: false, settled: false, stop, report: Promise.resolve(null as never) };
    const onQuick = (report: ValidationReport) => {
      if (stop.signal.aborted) return;
      job.partial = report;
      for (const tell of [...job.watchers]) tell(report);
    };
    const work = async (signal: AbortSignal) => {
      if (delay) await wait(delay, signal);
      return inTurn(signal, () => check(job, signal, onQuick));
    };
    running.add(job);
    job.report = resources ? resources.run({ kind: 'validation', priority: 'interactive', signal: stop.signal }, work) : work(stop.signal);
    job.report.then(
      (report) => {
        job.settled = true;
        running.delete(job);
        // An answer that is not whole is given, and not remembered: the next one to ask gets another try.
        if (report.partial && last === job) last = null;
        if (!stop.signal.aborted) for (const tell of [...job.watchers]) tell(report);
      },
      // Only a stopped job ends here, and only when nobody was waiting for it.
      () => {
        job.settled = true;
        running.delete(job);
        if (last === job) last = null;
      },
    );
    return job;
  };
  const jobFor = (doc: ProjectDocument): Job => {
    // Only a frozen project is certain not to change under a remembered answer.
    if (!Object.isFrozen(doc)) return start(doc, 0);
    const known = [...running, ...(last ? [last] : [])].find((job) => !job.stop.signal.aborted && sameDesign(job.doc, doc));
    if (known) return (last = known);
    const stale = [...running].filter((job) => job.doc.id === doc.id && unwanted(job));
    stale.forEach(abandon);
    return (last = start(doc, stale.length ? pause : 0));
  };
  return {
    run(doc) {
      const job = jobFor(doc);
      job.kept = true;
      return job.report;
    },
    watch(doc, onReport) {
      const job = jobFor(doc);
      // A listener of its own, so that the same function watching twice counts as two.
      const tell = (report: ValidationReport) => onReport(report);
      job.watchers.add(tell);
      if (job.settled) void job.report.then((report) => job.watchers.has(tell) && tell(report), () => {});
      else if (job.partial) tell(job.partial);
      return () => {
        if (!job.watchers.delete(tell)) return;
        // Not at once: a screen that is redrawn stops watching and starts again straight away.
        if (unwanted(job)) setTimeout(() => unwanted(job) && !job.stop.signal.aborted && abandon(job), pause);
      };
    },
  };
}
