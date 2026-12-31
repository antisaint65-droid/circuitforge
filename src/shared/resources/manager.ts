/**
 * One place that decides how much work the phone does at once. Studios ask it
 * to run heavy jobs and follow its budget, instead of each starting workers.
 *
 * What exists today: two queues with priorities, cancellation and time limits,
 * and a simple policy. Simulations have a queue of their own, one at a time, so
 * a long one never holds up an import, an export or a 3D model. The numbers in
 * `budgetFor` are starting points, not measurements.
 */

import { runFor, TimeLimitError } from './clock';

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

/** What one simulation may use. A request can ask for more or less, up to `SIMULATION_CEILING`. */
export interface SimulationResourceBudget {
  /** Time at work. Time the phone was asleep does not count. */
  maxRunMs: number;
  /** How long a run may go on while the app is out of sight. */
  maxHiddenMs: number;
  /** Checked in the worker, before anything is sent to the page. */
  maxResultBytes: number;
  /** For a WebAssembly engine, which can be given a hard limit. Ordinary code cannot. */
  maxMemoryMb: number;
  /** For intermediate data. */
  maxScratchBytes: number;
}

/**
 * No profile and no request goes past these. They protect the phone from one
 * run, and say nothing about how large a project may be: a longer analysis can
 * be split into parts.
 */
export const SIMULATION_CEILING: SimulationResourceBudget = { maxRunMs: 600_000, maxHiddenMs: 600_000, maxResultBytes: 256e6, maxMemoryMb: 1024, maxScratchBytes: 512e6 };

export interface ResourceBudget {
  /** How many normal and background jobs may run together. */
  maxJobs: number;
  /** Background jobs wait while this is true. */
  backgroundPaused: boolean;
  /** What a 3D view should aim for. `paused` means draw nothing: the page is not visible. */
  renderQuality: 'full' | 'reduced' | 'paused';
  /** The sharpest picture a 3D view should draw, in dots for each point of the screen. */
  maxPixelRatio: 1 | 2 | 3;
  /**
   * Heavy work is running, so a 3D view should draw less for now. It follows
   * the work itself, so it ends with it however that ends. Settings never change.
   */
  renderEased: boolean;
  /** The app is out of sight. */
  pageHidden: boolean;
  simulation: SimulationResourceBudget;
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
  /** The caller's own estimate. Recorded for planning; a page cannot enforce it. */
  estimatedMemoryMb?: number;
  /** Stops the job after this much time at work. Waiting in the queue and sleep do not count. */
  maxRunMs?: number;
}

export interface DeviceResourceManager {
  /**
   * Runs `work` when the budget allows. The slot stays taken until `work`
   * settles, so work must stop when `signal` aborts. Work that does not is left
   * behind after a few seconds, so it cannot keep others waiting. WebAssembly
   * cannot be interrupted from outside: run it in a worker and terminate that.
   *
   * Simulations wait in their own queue, whatever their priority.
   */
  run<T>(job: Job, work: (signal: AbortSignal) => Promise<T>): Promise<T>;
  budget(): ResourceBudget;
  subscribe(onChange: (budget: ResourceBudget) => void): () => void;
  activity(): { running: number; queued: number; simulations: { running: number; queued: number } };
}

const LOW_BATTERY = 0.2;

/** What the person asked for in Settings. */
export interface ResourcePreferences {
  rendering: 'auto' | 'full' | 'reduced';
  profile: ResourceProfile;
}
/** How much the app may ask of the phone. It never changes what is checked, or how exactly anything is computed. */
export type ResourceProfile = 'performance' | 'balanced' | 'high_fidelity';

/** Provisional until results from a real phone have been reviewed. See docs/SIMULATION.md. */
const SIMULATION_BUDGETS: Record<ResourceProfile, SimulationResourceBudget> = {
  performance: { maxRunMs: 30_000, maxHiddenMs: 30_000, maxResultBytes: 16e6, maxMemoryMb: 128, maxScratchBytes: 32e6 },
  balanced: { maxRunMs: 60_000, maxHiddenMs: 120_000, maxResultBytes: 64e6, maxMemoryMb: 256, maxScratchBytes: 128e6 },
  high_fidelity: { maxRunMs: 180_000, maxHiddenMs: 300_000, maxResultBytes: 128e6, maxMemoryMb: 512, maxScratchBytes: 256e6 },
};

export function budgetFor(
  conditions: DeviceConditions,
  preferences: ResourcePreferences = { rendering: 'auto', profile: 'balanced' },
): ResourceBudget {
  const { battery, pageHidden } = conditions;
  const strained = conditions.thermal === 'hot' || (battery !== null && !battery.charging && battery.level <= LOW_BATTERY);
  const eased = strained || preferences.profile === 'performance';
  const automatic = eased ? 'reduced' : 'full';
  const quality = preferences.rendering === 'auto' ? automatic : preferences.rendering;
  // A low battery or a hot phone comes before any profile.
  const profile = eased ? 'performance' : preferences.profile;
  return {
    // One core is left for the interface.
    maxJobs: eased ? 1 : Math.min(4, Math.max(1, conditions.cores - 1)),
    backgroundPaused: eased || pageHidden,
    renderQuality: pageHidden ? 'paused' : quality,
    maxPixelRatio: quality === 'reduced' ? 1 : profile === 'high_fidelity' ? 3 : 2,
    renderEased: false,
    pageHidden,
    simulation: SIMULATION_BUDGETS[profile],
  };
}

interface Waiting {
  priority: 'normal' | 'background';
  start: () => void;
}
/** Work that makes the picture stutter. Checks are short, and must not make it blink. */
const HEAVY: readonly Job['kind'][] = ['simulation', 'import', 'export'];

export interface ResourceTiming {
  /** How long heavy work must last before the picture is eased. */
  easeAfter: number;
  /** How long stopped work may take to end before its place is given away. */
  grace: number;
}

export function createResourceManager(
  source: DeviceConditionSource,
  policy: (conditions: DeviceConditions) => ResourceBudget = budgetFor,
  { easeAfter, grace }: ResourceTiming = { easeAfter: 300, grace: 5000 },
): DeviceResourceManager {
  let budget = policy(source.read());
  const general = { running: 0, queue: [] as Waiting[], most: () => budget.maxJobs };
  // Its own place, beside the others. One at a time, for now.
  const simulations = { running: 0, queue: [] as Waiting[], most: () => 1 };
  const listeners = new Set<(budget: ResourceBudget) => void>();
  let heavy = 0;
  let easing: ReturnType<typeof setTimeout> | undefined;

  const pump = () => {
    for (const lane of [general, simulations]) {
      while (lane.running < lane.most()) {
        const next =
          lane.queue.find((w) => w.priority === 'normal') ??
          (budget.backgroundPaused ? undefined : lane.queue.find((w) => w.priority === 'background'));
        if (!next) break;
        lane.queue = lane.queue.filter((w) => w !== next);
        next.start();
      }
    }
  };
  const announce = (eased: boolean) => {
    budget = { ...policy(source.read()), renderEased: eased };
    // Waiting work first, so a listener that fails cannot hold it up.
    pump();
    for (const listener of [...listeners]) listener(budget);
  };
  source.subscribe(() => announce(budget.renderEased));
  const heavier = (by: 1 | -1) => {
    heavy += by;
    if (heavy === 1 && by === 1) easing = setTimeout(() => announce(true), easeAfter);
    if (heavy > 0) return;
    clearTimeout(easing);
    if (budget.renderEased) announce(false);
  };

  return {
    run(job, work) {
      const asked = job.signal ?? new AbortController().signal;
      const lane = job.kind === 'simulation' ? simulations : job.priority === 'interactive' ? null : general;
      return new Promise((resolve, reject) => {
        const begin = () => {
          asked.removeEventListener('abort', cancelQueued);
          const own = new AbortController();
          const stop = () => own.abort(asked.reason);
          asked.addEventListener('abort', stop, { once: true });
          if (asked.aborted) stop();
          const clock = job.maxRunMs === undefined ? null : runFor(job.maxRunMs, () => own.abort(new TimeLimitError(job.maxRunMs!)));
          const isHeavy = HEAVY.includes(job.kind);
          if (lane) lane.running++;
          if (isHeavy) heavier(1);
          let left = false;
          let giveUp: ReturnType<typeof setTimeout> | undefined;
          const leave = () => {
            if (left) return;
            left = true;
            clock?.stop();
            clearTimeout(giveUp);
            asked.removeEventListener('abort', stop);
            if (lane) lane.running--;
            if (isHeavy) heavier(-1);
            pump();
          };
          own.signal.addEventListener('abort', () => {
            giveUp = setTimeout(() => {
              reject(own.signal.reason);
              leave();
            }, grace);
          }, { once: true });
          // Through a promise, so work that throws at once still frees its slot.
          Promise.resolve()
            .then(() => work(own.signal))
            .then(resolve, reject)
            .finally(leave);
        };
        const waiting: Waiting = { priority: job.priority === 'background' ? 'background' : 'normal', start: begin };
        const cancelQueued = () => {
          if (lane) lane.queue = lane.queue.filter((w) => w !== waiting);
          reject(asked.reason);
        };
        if (asked.aborted) return reject(asked.reason);
        if (!lane) return begin();
        asked.addEventListener('abort', cancelQueued, { once: true });
        lane.queue.push(waiting);
        pump();
      });
    },
    budget: () => budget,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    activity: () => ({ running: general.running, queued: general.queue.length, simulations: { running: simulations.running, queued: simulations.queue.length } }),
  };
}
