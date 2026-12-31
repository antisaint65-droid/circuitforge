import { newId } from '../core/id';
import type { ProjectDocument } from '../project/model';
import { runFor, TimeLimitError } from '../resources/clock';
import { type DeviceResourceManager, SIMULATION_CEILING, type SimulationResourceBudget } from '../resources/manager';
import { connectRpc, type RpcConnection, WorkerError } from '../workers/rpc';
import {
  bytesOf,
  configurationProblem,
  type EngineCapabilities,
  leastBytes,
  outputProblem,
  type SimulationCapabilityReport,
  type SimulationDiagnostic,
  type SimulationDiagnosticCode,
  type SimulationJob,
  type SimulationOutcome,
  type SimulationOutput,
  type SimulationProgress,
  type SimulationRemedy,
  type SimulationRequest,
} from './engine';
import { megabytes } from './host';
import { isSameCircuit } from './snapshot';

export interface SimulationService {
  capabilities(): SimulationCapabilityReport;
  /** Never throws. What is wrong with a request comes back as the outcome of its job. */
  start(request: SimulationRequest, options?: SimulationOptions): SimulationJob;
}
export interface SimulationOptions {
  /** More or less than the profile gives, up to the ceiling. */
  budget?: Partial<SimulationResourceBudget>;
  priority?: 'normal' | 'background';
}
export interface InstalledEngine {
  capabilities: EngineCapabilities;
  /** Called for each run, and not before. Each run gets a worker of its own, which ends with it and takes its memory along. */
  createWorker: () => Worker;
}

/** How long an engine may take to load. */
const LOAD_LIMIT = 60_000;
const problem = (code: SimulationDiagnosticCode, message: string, remedies: SimulationRemedy[] = [], severity: SimulationDiagnostic['severity'] = 'error'): SimulationDiagnostic => ({ code, severity, message, remedies });
class Stopped extends Error {
  constructor(readonly status: 'cancelled' | 'stopped', readonly diagnostic: SimulationDiagnostic) {
    super(diagnostic.message);
  }
}

/**
 * Runs simulations through the shared resource manager, one at a time and
 * apart from every other job. It shares nothing with the checks, so neither
 * can stop or delay the other.
 *
 * `current` gives the open project, so that a result for a circuit that has
 * since changed is dropped and not shown.
 */
export function createSimulationService(engine: InstalledEngine | null, resources: DeviceResourceManager, current: () => ProjectDocument | null): SimulationService {
  const budgetFor = (asked: Partial<SimulationResourceBudget> = {}) => {
    const budget = { ...resources.budget().simulation };
    const lowered: string[] = [];
    for (const key of Object.keys(SIMULATION_CEILING) as (keyof SimulationResourceBudget)[]) {
      const wanted = asked[key];
      if (wanted === undefined) continue;
      if (!Number.isFinite(wanted) || wanted <= 0) lowered.push(key);
      else budget[key] = Math.min(wanted, SIMULATION_CEILING[key]);
      if (wanted > SIMULATION_CEILING[key]) lowered.push(key);
    }
    return { budget: Object.freeze(budget), notes: lowered.length ? [problem('budget-lowered', `More was asked than one run may use, so the most allowed was given (${lowered.join(', ')}).`, [], 'warning')] : [] };
  };

  /** Everything that can be known without starting anything. */
  const refusal = (request: SimulationRequest, budget: SimulationResourceBudget): SimulationDiagnostic | null => {
    if (!engine) return problem('no-engine', 'CircuitForge has no simulation engine yet, so nothing was calculated.');
    const { analysis } = request.configuration;
    if (!engine.capabilities.analyses.includes(analysis)) return problem('not-supported', `${engine.capabilities.name} cannot do this kind of analysis.`);
    const wrong = configurationProblem(request.configuration);
    if (wrong) return problem('bad-request', wrong);
    const least = leastBytes(request);
    if (least > budget.maxResultBytes) {
      return problem('result-too-large', `This would give at least ${megabytes(least)} of numbers, and one run may give ${megabytes(budget.maxResultBytes)}. It was not started.`, ['smaller_scope', 'larger_budget', 'cancel']);
    }
    return null;
  };

  const inWorker = async (request: SimulationRequest, budget: SimulationResourceBudget, signal: AbortSignal, report: (p: Partial<SimulationProgress>) => void): Promise<{ output: SimulationOutput; runMs: number }> => {
    let worker: Worker | null = null;
    let remote: RpcConnection | null = null;
    let clock: ReturnType<typeof runFor> | null = null;
    let hiddenSince: number | null = null;
    let hiddenTimer: ReturnType<typeof setInterval> | undefined;
    const end = (reason: Error) => {
      remote?.close(reason);
      worker?.terminate();
    };
    const stop = () => end(signal.reason as Error);
    signal.addEventListener('abort', stop, { once: true });
    const watchHidden = () => {
      if (!resources.budget().pageHidden) return void (hiddenSince = null);
      hiddenSince ??= Date.now();
      if (Date.now() - hiddenSince <= budget.maxHiddenMs) return;
      end(new Stopped('stopped', problem('hidden-too-long', 'The app was out of sight for too long, so this run was stopped to save the battery. Nothing was kept.', ['run_again', 'larger_budget'])));
    };
    // Both when the page hides or comes back, and while it stays hidden.
    const quiet = resources.subscribe(watchHidden);
    hiddenTimer = setInterval(watchHidden, Math.min(5000, budget.maxHiddenMs / 2));
    watchHidden();
    const limited = async (method: string, payload: unknown, limit: number, onProgress?: (p: unknown) => void) => {
      clock = runFor(limit, () => end(new TimeLimitError(limit)));
      try {
        return await remote!.call(method, payload, onProgress);
      } finally {
        clock.stop();
      }
    };
    try {
      signal.throwIfAborted();
      worker = engine!.createWorker();
      remote = connectRpc(worker);
      report({ state: 'running', stage: 'Getting ready' });
      await limited('ready', null, LOAD_LIMIT);
      const answer = await limited('run', { request, budget }, budget.maxRunMs, (p) => {
        const { fraction, stage } = (p ?? {}) as { fraction?: unknown; stage?: unknown };
        report({ fraction: typeof fraction === 'number' && fraction >= 0 && fraction <= 1 ? fraction : null, stage: typeof stage === 'string' ? stage.slice(0, 120) : null });
      });
      signal.throwIfAborted();
      const wrong = outputProblem(answer);
      if (wrong) throw new WorkerError(`The engine gave a result that cannot be used. ${wrong}`, 'bad-result');
      const output = answer as SimulationOutput;
      if (bytesOf(output) > budget.maxResultBytes) throw new WorkerError('The result is larger than this run was allowed. It was not kept.', 'result-too-large');
      return { output, runMs: clock!.spent() };
    } finally {
      signal.removeEventListener('abort', stop);
      quiet();
      clearInterval(hiddenTimer);
      end(new WorkerError('This run has ended', 'worker-stopped'));
    }
  };

  /** What went wrong, in words, with what can be done about it. */
  const explain = (error: unknown): SimulationOutcome => {
    if (error instanceof Stopped) return { status: error.status, diagnostics: [error.diagnostic] };
    if (error instanceof TimeLimitError) return { status: 'stopped', diagnostics: [problem('out-of-time', `${error.message} Nothing was kept, because half an answer can mislead.`, ['smaller_scope', 'larger_budget', 'run_later', 'cancel'])] };
    const code = error instanceof WorkerError ? error.code : 'failed';
    const message = error instanceof Error ? error.message : String(error);
    if (code === 'result-too-large') return { status: 'stopped', diagnostics: [problem(code, message, ['smaller_scope', 'larger_budget', 'cancel'])] };
    if (code === 'bad-result') return { status: 'failed', diagnostics: [problem(code, message)] };
    if (code === 'worker-stopped') return { status: 'failed', diagnostics: [problem(code, 'The simulation engine stopped without an answer. The phone may have run out of memory for it. Your project was not touched.', ['smaller_scope', 'run_again', 'run_later'])] };
    return { status: 'failed', diagnostics: [problem('engine-failed', `The simulation engine reported a problem: ${message.slice(0, 500)}`, ['run_again'])] };
  };

  return {
    capabilities: () =>
      engine
        ? { available: true, engine: engine.capabilities, budget: resources.budget().simulation, ceiling: SIMULATION_CEILING }
        : { available: false, reason: 'CircuitForge has no simulation engine yet.', engine: null },
    start(request, { budget: asked, priority = 'normal' } = {}) {
      const id = newId('sim');
      const { identity } = request.snapshot;
      const { budget, notes } = budgetFor(asked);
      const stop = new AbortController();
      const listeners = new Set<(p: SimulationProgress) => void>();
      let now: SimulationProgress = { jobId: id, state: 'waiting', fraction: null, stage: null };
      const report = (change: Partial<SimulationProgress>) => {
        if (now.state === 'finished') return;
        now = { ...now, ...change };
        for (const tell of [...listeners]) tell(now);
      };
      const run = async (): Promise<SimulationOutcome> => {
        const refused = refusal(request, budget);
        if (refused) return { status: 'refused', diagnostics: [...notes, refused] };
        try {
          const { output, runMs } = await resources.run({ kind: 'simulation', priority, signal: stop.signal }, (signal) => inWorker(request, budget, signal, report));
          // The last thing before the numbers get out: are they still about this circuit?
          if (!isSameCircuit(identity, current())) {
            return { status: 'outdated', diagnostics: [...notes, problem('circuit-changed', 'The circuit changed while this ran, so the result was dropped. It would describe a circuit that is no longer there.', ['run_again'])] };
          }
          const { id: engineId, name, version } = engine!.capabilities;
          return {
            status: 'done',
            result: { ...output, jobId: id, identity, configuration: request.configuration, engine: { id: engineId, name, version }, runMs, bytes: bytesOf(output) },
            diagnostics: [...notes, ...output.warnings.map((w) => problem('engine-warning', w, [], 'warning'))],
          };
        } catch (error) {
          const ended = explain(error);
          return { ...ended, diagnostics: [...notes, ...ended.diagnostics] };
        }
      };
      const outcome = run().then((result) => {
        report({ state: 'finished', fraction: result.status === 'done' ? 1 : now.fraction, stage: null });
        listeners.clear();
        return result;
      });
      return {
        id,
        identity,
        budget,
        outcome,
        progress: () => now,
        subscribe(onChange) {
          if (now.state !== 'finished') listeners.add(onChange);
          return () => listeners.delete(onChange);
        },
        cancel: () => stop.abort(new Stopped('cancelled', problem('cancelled', 'This run was cancelled. Nothing was kept.', ['run_again'], 'info'))),
      };
    },
  };
}
