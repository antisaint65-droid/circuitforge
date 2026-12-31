import type { BenchmarkReport, BenchmarkService, DeviceFacts } from './model';
import type { BenchmarkTools } from './run';

const DIARY = 'circuitforge:benchmark';
export interface BenchmarkHost {
  /** Finishes at once, so it is still there if the app is stopped a moment later. */
  diary: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined;
  /** Runs `work` only if no other tab is testing. Null when one is. */
  alone<T>(work: () => Promise<T>): Promise<T | null>;
  tools(): Promise<BenchmarkTools>;
  device(): DeviceFacts;
  removeStorage(): Promise<boolean>;
}

/** Starts the test, and keeps a diary of it, so that a test that was cut off can be reported and cleared up later. */
export function createBenchmarkService(host: BenchmarkHost): BenchmarkService {
  const write = (report: BenchmarkReport | null) => {
    try {
      if (report) host.diary?.setItem(DIARY, JSON.stringify(report));
      else host.diary?.removeItem(DIARY);
    } catch {
      // A full phone. The test still works; only the diary is missing.
    }
  };
  return {
    start(level, box, onUpdate) {
      const stop = new AbortController();
      const failed = (problem: string): BenchmarkReport => ({ level, startedAt: Date.now(), ending: 'failed', problem, steps: [], missing: [], workerStart: null, memoryMb: null, cleanedUp: null, device: host.device() });
      const done = host
        .alone(async () => {
          const [{ runBenchmark }, tools] = await Promise.all([import('./run'), host.tools()]);
          try {
            return await runBenchmark(level, tools, box, stop.signal, (update) => {
              write(update.report);
              onUpdate(update);
            });
          } finally {
            write(null);
          }
        })
        .then(
          (report) => report ?? failed('A test is already running in another tab.'),
          (error: unknown) => failed(error instanceof Error ? error.message : String(error)),
        );
      return { done, cancel: () => stop.abort(new Error('Cancelled')) };
    },
    async leftOver() {
      let kept: string | null = null;
      try {
        kept = host.diary?.getItem(DIARY) ?? null;
      } catch {
        return null;
      }
      if (!kept) return null;
      // If another tab is in the middle of one, it is not left over.
      return host.alone(async () => {
        write(null);
        const cleanedUp = await host.removeStorage().catch(() => false);
        try {
          const report = JSON.parse(kept) as BenchmarkReport;
          return Array.isArray(report.steps) && Array.isArray(report.missing) ? { ...report, ending: 'interrupted' as const, cleanedUp } : null;
        } catch {
          return null;
        }
      });
    },
  };
}
