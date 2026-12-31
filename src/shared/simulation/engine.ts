import type { SimulationResourceBudget } from '../resources/manager';
import type { Fault } from './fault';
import type { CircuitSnapshot, SnapshotIdentity } from './snapshot';

/**
 * The port a simulator plugs into, whatever it is made of. NO ENGINE SHIPS YET.
 * The first is expected to be a WebAssembly solver. An engine runs in a worker
 * of its own (`host.ts`), and the page starts it through `service.ts`.
 */
export interface SimulationEngine {
  readonly capabilities: EngineCapabilities;
  /** Finishes, or throws a `WorkerError`. It is stopped by ending its worker, so it need not listen for that. */
  run(request: SimulationRequest, tools: EngineTools): Promise<SimulationOutput> | SimulationOutput;
}
export interface EngineTools {
  budget: Readonly<SimulationResourceBudget>;
  /** From 0 to 1, or null when there is no telling. Also a sign of life. */
  progress(fraction: number | null, stage?: string): void;
}

export interface EngineCapabilities {
  id: string;
  name: string;
  version: string;
  analyses: readonly AnalysisKind[];
  /** For later engines. False means the engine cannot, and must refuse. */
  digitalLogic: boolean;
  behavioralModels: boolean;
}
/** What this app can simulate, here and now. */
export type SimulationCapabilityReport =
  | { available: false; reason: string; engine: null }
  | { available: true; engine: EngineCapabilities; budget: SimulationResourceBudget; ceiling: SimulationResourceBudget };

/** SI base units throughout: seconds, hertz, volts, amperes. */
export type SimulationConfiguration =
  | { analysis: 'operating_point' }
  | { analysis: 'dc_sweep'; sourceId: string; from: number; to: number; step: number }
  | { analysis: 'transient'; startSeconds: number; stopSeconds: number; maxStepSeconds: number }
  | { analysis: 'ac_sweep'; fromHz: number; toHz: number; pointsPerDecade: number };
export type AnalysisKind = SimulationConfiguration['analysis'];

export interface SimulationRequest {
  snapshot: CircuitSnapshot;
  configuration: SimulationConfiguration;
  /** What to report. Asking for less makes a smaller result. */
  outputs: readonly RequestedOutput[];
  /** Faults to imagine during this run. The circuit stays as designed. */
  faults: readonly Fault[];
}
export interface RequestedOutput {
  quantity: 'node_voltage' | 'branch_current' | 'component_power';
  /** A net for a voltage, a part for the others. */
  subjectId: string;
}

/** What an engine returns. Numbers stay in typed arrays all the way, and are handed over, not copied. */
export interface SimulationOutput {
  axis: { quantity: 'none' | 'time' | 'frequency' | 'sweep'; unit: 's' | 'Hz' | 'V' | 'A' | ''; values: Float64Array<ArrayBuffer> };
  traces: SimulationTrace[];
  /** Convergence trouble and missing models are reported, never hidden. */
  warnings: string[];
}
export interface SimulationTrace {
  /** `synthetic` marks numbers from a test load. They describe no circuit. */
  quantity: RequestedOutput['quantity'] | 'synthetic';
  subjectId: string;
  unit: 'V' | 'A' | 'W' | '';
  /** An AC figure is an amplitude, and must say which. Everything else is the value at that moment. */
  meaning: 'instantaneous' | 'dc' | 'ac_peak_phasor' | 'ac_rms_phasor' | 'synthetic';
  /** The net that voltages are measured against. Null when the engine does not say. */
  referenceNetId: string | null;
  /** The real part, for a complex value. */
  values: Float64Array<ArrayBuffer>;
  imaginary?: Float64Array<ArrayBuffer>;
}

export interface SimulationResult extends SimulationOutput {
  jobId: string;
  identity: SnapshotIdentity;
  configuration: SimulationConfiguration;
  engine: Pick<EngineCapabilities, 'id' | 'name' | 'version'>;
  /** Time at work, without waiting or sleep. */
  runMs: number;
  bytes: number;
}

export interface SimulationProgress {
  jobId: string;
  state: 'waiting' | 'running' | 'finished';
  fraction: number | null;
  stage: string | null;
}

export type SimulationDiagnosticCode =
  | 'no-engine'
  | 'not-supported'
  | 'bad-request'
  | 'budget-lowered'
  | 'result-too-large'
  | 'out-of-time'
  | 'hidden-too-long'
  | 'cancelled'
  | 'circuit-changed'
  | 'bad-result'
  | 'worker-stopped'
  | 'engine-failed'
  | 'engine-warning';
/** What a person can do about it. A screen turns these into buttons. */
export type SimulationRemedy = 'smaller_scope' | 'larger_budget' | 'run_again' | 'run_later' | 'cancel';
export interface SimulationDiagnostic {
  code: SimulationDiagnosticCode;
  severity: 'error' | 'warning' | 'info';
  message: string;
  remedies: readonly SimulationRemedy[];
}

/** How a job ended. Only `done` has numbers, and only while the circuit is still the one they describe. */
export type SimulationOutcome =
  | { status: 'done'; result: SimulationResult; diagnostics: SimulationDiagnostic[] }
  | { status: 'refused' | 'failed' | 'cancelled' | 'stopped' | 'outdated'; diagnostics: SimulationDiagnostic[] };
export interface SimulationJob {
  readonly id: string;
  readonly identity: SnapshotIdentity;
  readonly budget: Readonly<SimulationResourceBudget>;
  /** Always settles, and never fails: a failure is an outcome. */
  readonly outcome: Promise<SimulationOutcome>;
  progress(): SimulationProgress;
  subscribe(onChange: (progress: SimulationProgress) => void): () => void;
  cancel(): void;
}

const finite = (...values: number[]) => values.every(Number.isFinite);
/** Why this cannot be run, or null. */
export function configurationProblem(c: SimulationConfiguration): string | null {
  switch (c.analysis) {
    case 'operating_point':
      return null;
    case 'dc_sweep':
      if (!finite(c.from, c.to, c.step)) return 'A sweep needs numbers for its start, end and step.';
      return c.step > 0 && c.to >= c.from ? null : 'A sweep must go upwards, in steps larger than zero.';
    case 'transient':
      if (!finite(c.startSeconds, c.stopSeconds, c.maxStepSeconds)) return 'A run over time needs numbers for its start, end and step.';
      return c.startSeconds >= 0 && c.stopSeconds > c.startSeconds && c.maxStepSeconds > 0 ? null : 'A run over time must end after it starts, in steps larger than zero.';
    case 'ac_sweep':
      if (!finite(c.fromHz, c.toHz, c.pointsPerDecade)) return 'A frequency sweep needs numbers for its start, end and points.';
      return c.fromHz > 0 && c.toHz >= c.fromHz && c.pointsPerDecade >= 1 ? null : 'A frequency sweep must go upwards from above 0 Hz, with at least one point for each decade.';
  }
}
/** The fewest points this gives. An engine may add more where the circuit needs it, and never leaves any out to save room. */
export function pointsIn(c: SimulationConfiguration): number {
  switch (c.analysis) {
    case 'operating_point':
      return 1;
    case 'dc_sweep':
      return Math.floor((c.to - c.from) / c.step + 1e-9) + 1;
    case 'transient':
      return Math.ceil((c.stopSeconds - c.startSeconds) / c.maxStepSeconds) + 1;
    case 'ac_sweep':
      return Math.floor(Math.log10(c.toHz / c.fromHz) * c.pointsPerDecade + 1e-9) + 1;
  }
}
/** The least room the result takes. */
export function leastBytes({ configuration, outputs }: Pick<SimulationRequest, 'configuration' | 'outputs'>): number {
  const each = configuration.analysis === 'ac_sweep' ? 16 : 8;
  return pointsIn(configuration) * (8 + outputs.length * each);
}
export const bytesOf = ({ axis, traces }: SimulationOutput): number => traces.reduce((n, t) => n + t.values.byteLength + (t.imaginary?.byteLength ?? 0), axis.values.byteLength);

/** Reads an engine's answer as something untrusted. Why it is not usable, or null. */
export function outputProblem(output: unknown): string | null {
  const o = output as Partial<SimulationOutput> | null;
  const array = (v: unknown): v is Float64Array => v instanceof Float64Array;
  if (!o || !array(o.axis?.values) || !Array.isArray(o.traces) || !Array.isArray(o.warnings) || !o.warnings.every((w) => typeof w === 'string')) return 'It is not in the agreed form.';
  const length = o.axis.values.length;
  for (const t of o.traces) {
    if (!t || !array(t.values) || (t.imaginary !== undefined && !array(t.imaginary))) return 'It is not in the agreed form.';
    if (t.values.length !== length || (t.imaginary && t.imaginary.length !== length)) return 'It has a different number of values and points.';
    // A solver that broke down gives these. Drawn as a line, they would look like an answer.
    for (const list of [t.values, t.imaginary]) if (list?.some((v) => !Number.isFinite(v))) return 'It has values that are not numbers.';
  }
  return null;
}
