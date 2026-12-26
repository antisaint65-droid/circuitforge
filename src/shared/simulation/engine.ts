import type { ComponentDefinition } from '../components/model';
import type { NetlistEntry } from '../connectivity/operations';
import type { Result } from '../core/result';
import type { Fault } from './fault';
import type { SimulationSetup } from './model';

/**
 * The port a simulator plugs into. No engine ships yet. The first is expected
 * to be a WebAssembly solver in a Web Worker, which is why the contract is
 * asynchronous, cancellable, and takes only structured-cloneable data.
 */
export interface SimulationEngine {
  readonly id: string;
  readonly name: string;
  readonly analyses: readonly SimulationSetup['analysis'][];
  run(request: SimulationRequest, options: SimulationRunOptions): Promise<Result<SimulationOutput>>;
}

export interface SimulationRequest {
  netlist: NetlistEntry[];
  definitions: ComponentDefinition[];
  setup: SimulationSetup;
  /** Faults to imagine during this run. The netlist stays as designed. */
  faults: Fault[];
}

export interface SimulationRunOptions {
  signal: AbortSignal;
  onProgress?: (fraction: number) => void;
}

/** What an engine returns. Stored as a SimulationResult record, which adds identity and origin. */
export interface SimulationOutput {
  axis: { name: string; unit: string; values: Float64Array };
  traces: { probeId: string; unit: string; values: Float64Array }[];
  /** Convergence trouble and missing models are reported, never hidden. */
  warnings: string[];
}
