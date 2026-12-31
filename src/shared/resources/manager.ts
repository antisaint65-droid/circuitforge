/**
 * One place that decides how much work the phone does at once. Studios ask it
 * to run heavy jobs and follow its budget, instead of each starting workers.
 *
 * What exists today: a job queue with priorities and cancellation, and a simple
 * policy. The numbers in `budgetFor` are starting points, not measurements.
 */

export type ThermalState = 'unknown' | 'nominal' | 'hot';

/** What the platform can tell us. `null` or `unknown` means it does not say; never read that as "fine". */
export interface DeviceConditions {
  cores: number;
  memoryGb: number | null;
  pageHidden: boolean;
  battery: { level: number; charging: boolean } | null;
  thermal: ThermalState;
}

/** The port to the platform. A browser source ships; a Capacitor plugin can add real thermal data. */
export interface DeviceConditionSource {
  read(): DeviceConditions;
  subscribe(onChange: () => void): () => void;
}

export interface ResourceBudget {
  /** How many normal and background jobs may run together. */
  maxJobs: number;
  /** Background jobs wait while this is true. */
  backgroundPaused: boolean;
  /** What a 3D view should aim for. `paused` means draw nothing: the page is not visible. */
  renderQuality: 'full' | 'reduced' | 'paused';
}

export type JobPriority =
  /** Someone is waiting, or it is an engineering check. Never queued behind other work. */
  | 'interactive'
  | 'normal'
  /** May be held back to save battery or heat. */
  | 'background';

export interface Job {
  kind: 'validation' | 'simulation' | 'import' | 'export' | 'library' | 'render' | 'other';
  priority: JobPriority;
  /** Stops the job. A queued job never starts; a running one is told through its own signal. */
  signal?: AbortSignal;
  /** The caller's own estimate. Recorded for planning; not enforced yet. */
  estimatedMemoryMb?: number;
}

export interface DeviceResourceManager {
  /**
   * Runs `work` when the budget allows. The slot stays taken until `work`
   * settles, so work must stop when `signal` aborts. WebAssembly cannot be
   * interrupted from outside: run it in a worker and terminate that.
   */
  run<T>(job: Job, work: (signal: AbortSignal) => Promise<T>): Promise<T>;
  budget(): ResourceBudget;
  subscribe(onChange: (budget: ResourceBudget) => void): () => void;
  activity(): { running: number; queued: number };
}

const LOW_BATTERY = 0.2;

/** What the person asked for in Settings. */
export interface ResourcePreferences {
  rendering: 'auto' | 'full' | 'reduced';
  performance: 'balanced' | 'saver';
}

export function budgetFor(
  conditions: DeviceConditions,
  preferences: ResourcePreferences = { rendering: 'auto', performance: 'balanced' },
): ResourceBudget {
  const { battery } = conditions;
  const strained = conditions.thermal === 'hot' || (battery !== null && !battery.charging && battery.level <= LOW_BATTERY);
  const eased = strained || preferences.performance === 'saver';
  const automatic = eased ? 'reduced' : 'full';
  return {
    // One core is left for the interface.
    maxJobs: eased ? 1 : Math.min(4, Math.max(1, conditions.cores - 1)),
    backgroundPaused: eased || conditions.pageHidden,
    renderQuality: conditions.pageHidden ? 'paused' : preferences.rendering === 'auto' ? automatic : preferences.rendering,
  };
}

interface Waiting {
  priority: 'normal' | 'background';
  start: () => void;
}

export function createResourceManager(source: DeviceConditionSource, policy: (conditions: DeviceConditions) => ResourceBudget = budgetFor): DeviceResourceManager {
  let budget = policy(source.read());
  let running = 0;
  let queue: Waiting[] = [];
  const listeners = new Set<(budget: ResourceBudget) => void>();

  const pump = () => {
    while (running < budget.maxJobs) {
      const next =
        queue.find((w) => w.priority === 'normal') ??
        (budget.backgroundPaused ? undefined : queue.find((w) => w.priority === 'background'));
      if (!next) return;
      queue = queue.filter((w) => w !== next);
      next.start();
    }
  };
  source.subscribe(() => {
    budget = policy(source.read());
    // Waiting work first, so a listener that fails cannot hold it up.
    pump();
    for (const listener of [...listeners]) listener(budget);
  });

  return {
    run(job, work) {
      const signal = job.signal ?? new AbortController().signal;
      return new Promise((resolve, reject) => {
        const begin = (counts: boolean) => {
          signal.removeEventListener('abort', cancelQueued);
          if (counts) running++;
          // Through a promise, so work that throws at once still frees its slot.
          Promise.resolve()
            .then(() => work(signal))
            .then(resolve, reject)
            .finally(() => {
              if (counts) running--;
              pump();
            });
        };
        const waiting: Waiting = { priority: job.priority === 'background' ? 'background' : 'normal', start: () => begin(true) };
        const cancelQueued = () => {
          queue = queue.filter((w) => w !== waiting);
          reject(signal.reason);
        };
        if (signal.aborted) return reject(signal.reason);
        if (job.priority === 'interactive') return begin(false);
        signal.addEventListener('abort', cancelQueued, { once: true });
        queue.push(waiting);
        pump();
      });
    },
    budget: () => budget,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    activity: () => ({ running, queued: queue.length }),
  };
}
