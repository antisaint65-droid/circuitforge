import { pointSchema, rotationSchema } from '../core/geometry';
import { type Infer, list, object, oneOf, optional, positiveInt, str } from '../core/schema';

/**
 * How parts look: symbols for the schematic, footprints for the board. Like
 * definitions, they are versioned copies owned by the project. They draw a
 * part; which pins connect is decided only by nets.
 */

export const padSchema = object({
  id: str,
  /** Matches a pin's `number`. Several pads may share one, and a mounting pad may match none. */
  number: str,
  shape: oneOf('circle', 'rect', 'oval'),
  /** `through_hole` pads have copper on every copper layer. */
  mount: oneOf('smd', 'through_hole'),
  /** Centre, relative to the footprint's origin, seen from the front. */
  position: pointSchema,
  width: positiveInt,
  height: positiveInt,
  rotation: rotationSchema,
  drill: optional(positiveInt),
});
export type Pad = Infer<typeof padSchema>;

export const footprintSchema = object({
  /** What a definition's `footprintRef` names. */
  id: str,
  version: positiveInt,
  name: str,
  source: oneOf('builtin', 'user', 'kicad'),
  pads: list(padSchema),
});
export type Footprint = Infer<typeof footprintSchema>;

export const symbolSchema = object({
  /** What a definition's `symbolRef` names. */
  id: str,
  version: positiveInt,
  name: str,
  source: oneOf('builtin', 'user', 'kicad'),
  width: positiveInt,
  height: positiveInt,
  /** Where each pin's wire attaches. `pinId` is the definition's pin id. */
  pins: list(object({ pinId: str, unit: positiveInt, position: pointSchema, side: oneOf('left', 'right', 'top', 'bottom') })),
});
export type SymbolShape = Infer<typeof symbolSchema>;

export const shapesSchema = object({ symbols: list(symbolSchema), footprints: list(footprintSchema) });
export type Shapes = Infer<typeof shapesSchema>;
