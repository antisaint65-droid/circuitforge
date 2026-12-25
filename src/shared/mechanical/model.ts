import { pointSchema } from '../core/geometry';
import { type Infer, list, nullable, object, positiveInt, str } from '../core/schema';

export const mechanicalSchema = object({
  enclosure: nullable(
    object({ name: str, width: positiveInt, depth: positiveInt, height: positiveInt, wallThickness: positiveInt }),
  ),
  /** Hole positions share the PCB's coordinate system. */
  mountingHoles: list(object({ id: str, position: pointSchema, diameter: positiveInt })),
});
export type Mechanical = Infer<typeof mechanicalSchema>;
