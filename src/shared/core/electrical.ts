import { type Infer, num, object } from './schema';

/** Volts relative to ground. */
export const voltageRangeSchema = object({ min: num, max: num });
export type VoltageRange = Infer<typeof voltageRangeSchema>;
