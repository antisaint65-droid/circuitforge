import { WorkerError } from '../workers/rpc';
import type { EngineCapabilities, SimulationEngine } from '../simulation/engine';

/**
 * A MADE-UP LOAD, not a simulator. It keeps a worker busy for as long as it is
 * told and returns numbers that mean nothing, so that queues, limits and
 * cancelling can be tried before a real engine exists. It never looks at the
 * circuit. Its speed says nothing about the speed of SPICE.
 */
export const SYNTHETIC: EngineCapabilities = { id: 'synthetic-load', name: 'Synthetic test load', version: '1', analyses: ['transient'], digitalLogic: false, behavioralModels: false };

/** `stopSeconds` is how long to stay busy, and the number of steps is how many numbers to return. */
export const syntheticEngine: SimulationEngine = {
  capabilities: SYNTHETIC,
  run({ configuration, outputs }, { progress }) {
    if (configuration.analysis !== 'transient') throw new WorkerError('The test load knows one kind of work.', 'not-supported');
    const busyMs = configuration.stopSeconds * 1000;
    const points = Math.ceil(configuration.stopSeconds / configuration.maxStepSeconds) + 1;
    const start = performance.now();
    let told = start;
    let x = 0.5;
    for (let now = start; now - start < busyMs; now = performance.now()) {
      for (let i = 0; i < 20_000; i++) x = Math.sin(x * 1.7 + i) * 0.5 + 0.5;
      if (now - told < 100) continue;
      told = now;
      progress((now - start) / busyMs, 'Synthetic load');
    }
    const list = (seed: number) => Float64Array.from({ length: points }, (_, i) => (i * seed) % 1 + x * 0);
    return {
      axis: { quantity: 'none', unit: '', values: list(1) },
      traces: outputs.map(({ subjectId }, i) => ({ quantity: 'synthetic', subjectId, unit: '', meaning: 'synthetic', referenceNetId: null, values: list(0.1 + i / 100) })),
      warnings: ['These numbers come from a test load and describe no circuit.'],
    };
  },
};
