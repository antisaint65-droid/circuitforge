import { serveRpc, Transfer, WorkerError } from '../workers/rpc';
import { bytesOf, outputProblem, type SimulationEngine, type SimulationOutput, type SimulationRequest } from './engine';
import type { SimulationResourceBudget } from '../resources/manager';

export const megabytes = (bytes: number) => `${bytes < 1e6 ? (bytes / 1e6).toFixed(2) : Math.round(bytes / 1e6)} MB`;
export interface HostRequest {
  request: SimulationRequest;
  budget: SimulationResourceBudget;
}

/**
 * The worker's side: loads one engine, and answers for it. The size of a
 * result is checked here, before any of it is sent. `ready` is asked first, so
 * loading an engine is not counted as running it.
 */
export function serveEngine(port: Pick<Worker, 'postMessage' | 'addEventListener'>, load: () => Promise<SimulationEngine>): void {
  let loading: Promise<SimulationEngine> | null = null;
  const engine = () => (loading ??= load());
  serveRpc(port, {
    ready: async () => (await engine()).capabilities,
    async run({ request, budget }: HostRequest, progress) {
      const output = await (await engine()).run(request, {
        budget,
        progress: (fraction, stage) => progress({ fraction: fraction === null || !Number.isFinite(fraction) ? null : Math.min(1, Math.max(0, fraction)), stage: stage ?? null }),
      });
      const problem = outputProblem(output);
      if (problem) throw new WorkerError(`The engine gave a result that cannot be used. ${problem}`, 'bad-result');
      const bytes = bytesOf(output);
      if (bytes > budget.maxResultBytes) throw new WorkerError(`The result is ${megabytes(bytes)}, and this run was allowed ${megabytes(budget.maxResultBytes)}. It was not kept.`, 'result-too-large');
      return handOver(output);
    },
  });
}

/** An array that shares its memory with something else, such as WebAssembly, is copied out first. That memory cannot be given away. */
function handOver(output: SimulationOutput): Transfer<SimulationOutput> {
  const buffers = new Set<ArrayBuffer>();
  const own = (values: Float64Array): Float64Array<ArrayBuffer> => {
    const whole = values.buffer instanceof ArrayBuffer && values.byteLength === values.buffer.byteLength && !buffers.has(values.buffer);
    const kept = whole ? (values as Float64Array<ArrayBuffer>) : new Float64Array(values);
    buffers.add(kept.buffer);
    return kept;
  };
  const value: SimulationOutput = {
    ...output,
    axis: { ...output.axis, values: own(output.axis.values) },
    traces: output.traces.map((t) => ({ ...t, values: own(t.values), ...(t.imaginary && { imaginary: own(t.imaginary) }) })),
  };
  return new Transfer(value, [...buffers]);
}
