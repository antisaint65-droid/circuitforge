import { type Infer, int, num, object } from './schema';

/** A position in nanometres. X grows right and Y grows down, as in KiCad files. */
export const pointSchema = object({ x: int, y: int });
export type Point = Infer<typeof pointSchema>;

/** Nanometres. */
export const point3Schema = object({ x: int, y: int, z: int });
export const vector3Schema = object({ x: num, y: num, z: num });
export type Vector3 = Infer<typeof vector3Schema>;

/** Rotation in degrees, counter-clockwise. */
export const rotationSchema = num;
