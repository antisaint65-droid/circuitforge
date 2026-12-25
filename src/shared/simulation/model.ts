import { type Infer, list, num, object, oneOf, record, str } from '../core/schema';

/** A saved Test Bench setup. Results are not stored here: they can always be recomputed. */
export const simulationSetupSchema = object({
  id: str,
  name: str,
  analysis: oneOf('operating_point', 'dc_sweep', 'ac_sweep', 'transient'),
  /** SI base units: seconds, hertz, volts, amps. */
  parameters: record(num),
  probes: list(object({ id: str, netId: str, quantity: oneOf('voltage', 'current') })),
});
export type SimulationSetup = Infer<typeof simulationSetupSchema>;

export const simulationSchema = object({ setups: list(simulationSetupSchema) });
export type Simulation = Infer<typeof simulationSchema>;
