import type { ComponentDefinition } from '../components/model';
import type { NetlistEntry } from '../connectivity/operations';
import type { Result } from '../core/result';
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
  run(request: SimulationRequest, options: SimulationRunOptions): Promise<Result<SimulationResult>>;
}

export interface SimulationRequest {
  netlist: NetlistEntry[];
  definitions: ComponentDefinition[];
  setup: SimulationSetup;
}

export interface SimulationRunOptions {
  signal: AbortSignal;
  onProgress?: (fraction: number) => void;
}

export interface SimulationResult {
  axis: { name: string; unit: string; values: Float64Array };
  traces: { probeId: string; unit: string; values: Float64Array }[];
  /** Convergence trouble and missing models are reported, never hidden. */
  warnings: string[];
}
