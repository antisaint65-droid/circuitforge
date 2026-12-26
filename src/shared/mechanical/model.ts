import { pointSchema } from '../core/geometry';
import { type Infer, list, nullable, object, positiveInt, str } from '../core/schema';

export const mountingHoleSchema = object({ id: str, position: pointSchema, diameter: positiveInt });
export type MountingHole = Infer<typeof mountingHoleSchema>;

export const mechanicalSchema = object({
  enclosure: nullable(
    object({ name: str, width: positiveInt, depth: positiveInt, height: positiveInt, wallThickness: positiveInt }),
  ),
  /** Hole positions share the PCB's coordinate system. */
  mountingHoles: list(mountingHoleSchema),
});
export type Mechanical = Infer<typeof mechanicalSchema>;
