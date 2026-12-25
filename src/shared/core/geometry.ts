import { type Infer, int, num, object } from './schema';

/** A position in nanometres. X grows right and Y grows down, as in KiCad files. */
export const pointSchema = object({ x: int, y: int });
export type Point = Infer<typeof pointSchema>;

/** Rotation in degrees, counter-clockwise. */
export const rotationSchema = num;
