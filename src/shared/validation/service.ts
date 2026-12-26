import { DESIGN_SLICES, type ProjectDocument } from '../project/model';
import type { DeviceResourceManager } from '../resources/manager';
import { connectRpc } from '../workers/rpc';
import { validateProject } from './engine';
import type { ValidationReport } from './model';

export interface ValidationService {
  /** The whole answer for this exact design. */
  run(doc: ProjectDocument): Promise<ValidationReport>;
  /**
   * For a screen that follows the design as it is edited: the quick checks
   * first, then everything. Watching a newer design of the same project stops
   * work on the older one, unless someone still waits for it through `run`.
   * Returns how to stop watching.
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

/** How long to wait before starting over, so a burst of edits makes one run and not one each. */
const PAUSE = 80;

/**
 * Checks run in a worker. If one cannot start, they run here instead: slower,
 * never skipped. They count as interactive work, so no budget holds them back.
 */
export function createValidationService(createWorker: () => Worker, resources?: DeviceResourceManager): ValidationService {
  let worker: Worker | null = null;
  let remote: ReturnType<typeof connectRpc> | null = null;
  let broken = false;
  const connect = () => {
    if (remote || broken) return;
    try {
      worker = createWorker();
      remote = connectRpc(worker);
    } catch {
      broken = true;
    }
  };
  connect();
  const drop = () => {
    worker?.terminate?.();
    [worker, remote] = [null, null];
  };

  const check = async (doc: ProjectDocument, signal: AbortSignal, onQuick: (report: ValidationReport) => void): Promise<ValidationReport> => {
    signal.throwIfAborted();
    connect();
    if (remote) {
      // A worker cannot be interrupted, so an unwanted run ends with its worker.
      const stopped = new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => {
          drop();
          reject(signal.reason as Error);
        }, { once: true });
      });
      try {
        return (await Promise.race([remote.call('validate', doc, (value) => signal.aborted || onQuick(value as ValidationReport)), stopped])) as ValidationReport;
      } catch (error) {
        if (signal.aborted) throw error;
        // It failed by itself. Another would too.
        broken = true;
        drop();
      }
    }
    return validateProject(doc);
  };

  // Several parts of the screen show the same checks, and a save changes only the revision number.
  let last: Job | null = null;
  const sameDesign = (a: ProjectDocument, b: ProjectDocument) => a.id === b.id && DESIGN_SLICES.every((slice) => a[slice] === b[slice]);
  const start = (doc: ProjectDocument, delay: number): Job => {
    const stop = new AbortController();
    const job: Job = { doc, partial: null, watchers: new Set(), kept: false, settled: false, stop, report: Promise.resolve(null as never) };
    const onQuick = (report: ValidationReport) => {
      job.partial = report;
      for (const tell of job.watchers) tell(report);
    };
    const work = async (signal: AbortSignal) => {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      return check(doc, signal, onQuick);
    };
    job.report = resources ? resources.run({ kind: 'validation', priority: 'interactive', signal: stop.signal }, work) : work(stop.signal);
    // Watching is told below; a stopped run is nobody's failure.
    job.report.then(
      (report) => {
        job.settled = true;
        for (const tell of job.watchers) tell(report);
      },
      () => {
        job.settled = true;
      },
    );
    return job;
  };
  const jobFor = (doc: ProjectDocument, watching: boolean): Job => {
    // Only a frozen project is certain not to change under a remembered answer.
    if (!Object.isFrozen(doc)) return start(doc, 0);
    if (last && !last.stop.signal.aborted && sameDesign(last.doc, doc)) return last;
    const stale = last && watching && !last.settled && !last.kept && last.doc.id === doc.id;
    if (stale) last!.stop.abort(new DOMException('A newer design is being checked.', 'AbortError'));
    last = start(doc, stale ? PAUSE : 0);
    return last;
  };
  return {
    run(doc) {
      const job = jobFor(doc, false);
      job.kept = true;
      return job.report;
    },
    watch(doc, onReport) {
      const job = jobFor(doc, true);
      job.watchers.add(onReport);
      if (job.settled) void job.report.then((report) => job.watchers.has(onReport) && onReport(report), () => {});
      else if (job.partial) onReport(job.partial);
      return () => void job.watchers.delete(onReport);
    },
  };
}
