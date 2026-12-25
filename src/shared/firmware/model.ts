import { pinRefSchema } from '../connectivity/model';
import { type Infer, list, object, oneOf, optional, str } from '../core/schema';

export const firmwareSchema = object({
  /** One target per programmable part on the board. */
  targets: list(
    object({ id: str, name: str, componentId: optional(str), platform: str, language: oneOf('c', 'cpp', 'python', 'rust') }),
  ),
  files: list(object({ targetId: str, path: str, content: str })),
  /** Ties a name used in code to a real pin, so a schematic change can flag stale firmware. */
  pinMappings: list(
    object({ targetId: str, signal: str, pin: pinRefSchema, direction: oneOf('input', 'output', 'bidirectional') }),
  ),
});
export type Firmware = Infer<typeof firmwareSchema>;
