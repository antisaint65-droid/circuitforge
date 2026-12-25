import { pointSchema, rotationSchema } from '../core/geometry';
import { bool, type Infer, list, object, oneOf, positiveInt, str } from '../core/schema';

/** The drawing of the circuit. Electrical meaning lives in connectivity, referenced by id. */
export const schematicSheetSchema = object({
  id: str,
  name: str,
  symbols: list(
    object({
      id: str,
      componentId: str,
      /** Multi-unit parts (a quad op-amp, say) place one symbol per unit. */
      unit: positiveInt,
      position: pointSchema,
      rotation: rotationSchema,
      mirrored: bool,
    }),
  ),
  wires: list(object({ id: str, netId: str, points: list(pointSchema) })),
  labels: list(object({ id: str, netId: str, position: pointSchema, scope: oneOf('local', 'global') })),
});
export type SchematicSheet = Infer<typeof schematicSheetSchema>;

export const schematicSchema = object({ sheets: list(schematicSheetSchema) });
export type Schematic = Infer<typeof schematicSchema>;
