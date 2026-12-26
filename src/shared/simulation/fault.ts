import { pinRefSchema } from '../connectivity/model';
import { bool, type Infer, int, list, num, object, oneOf, optional, record, str } from '../core/schema';

/**
 * A fault to imagine in the Test Bench: "what if this pin came loose?". It is
 * an instruction to a simulator. It never changes the project's real nets.
 */
export const faultSchema = object({
  id: str,
  createdAt: int,
  updatedAt: int,
  name: str,
  kind: oneOf('open_pin', 'short', 'stuck_high', 'stuck_low', 'value_drift'),
  /** The pin, for `open_pin` and `stuck_*`. */
  pin: optional(pinRefSchema),
  /** The two nets joined by a `short`. */
  netIds: list(str),
  /** The part whose value moves, for `value_drift`. */
  componentId: optional(str),
  /** Such as `resistanceOhms` for a short or `percent` for a drift. */
  parameters: record(num),
  enabled: bool,
});
export type Fault = Infer<typeof faultSchema>;

/** Says what is missing for this kind of fault, or null if it is complete. */
export function faultProblem(fault: Pick<Fault, 'kind' | 'pin' | 'netIds' | 'componentId'>): string | null {
  switch (fault.kind) {
    case 'short':
      return new Set(fault.netIds).size === 2 && fault.netIds.length === 2 ? null : 'A short needs two different nets.';
    case 'value_drift':
      return fault.componentId ? null : 'A value drift needs a part.';
    default:
      return fault.pin ? null : 'This fault needs a pin.';
  }
}
