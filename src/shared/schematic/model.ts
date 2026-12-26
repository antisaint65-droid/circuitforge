import { pointSchema, rotationSchema } from '../core/geometry';
import { bool, type Infer, int, list, object, oneOf, optional, positiveInt, str } from '../core/schema';

/**
 * What a wire's end is joined to. This, and never where the end happens to be
 * drawn, says what the wire connects. `id` is the drawn symbol for a pin, and
 * the thing itself otherwise. A `port` is a sheet's connection on its parent,
 * named by the label inside that sheet.
 */
export const wireEndSchema = object({ kind: oneOf('pin', 'junction', 'label', 'power', 'port'), id: str, pinId: optional(str) });
export type WireEnd = Infer<typeof wireEndSchema>;

export const placedSymbolSchema = object({
  id: str,
  componentId: str,
  /** Multi-unit parts (a quad op-amp, say) place one symbol per unit. */
  unit: positiveInt,
  position: pointSchema,
  /** Mirrored left to right first, then turned. */
  rotation: rotationSchema,
  mirrored: bool,
});
export type PlacedSymbol = Infer<typeof placedSymbolSchema>;

export const wireSchema = object({
  id: str,
  netId: str,
  points: list(pointSchema),
  /** Absent only on wires that are nothing but a drawing. */
  from: optional(wireEndSchema),
  to: optional(wireEndSchema),
});
export type Wire = Infer<typeof wireSchema>;

export const netLabelSchema = object({
  id: str,
  netId: str,
  position: pointSchema,
  /** `sheet` also shows as a connection on this sheet's block. One name is one net everywhere, whatever the scope. */
  scope: oneOf('local', 'global', 'sheet'),
  rotation: optional(rotationSchema),
  /** Where a `sheet` label shows on the block: distance along that side, from its top or left end. */
  port: optional(object({ side: oneOf('left', 'right', 'top', 'bottom'), offset: int })),
});
export type NetLabel = Infer<typeof netLabelSchema>;

export const junctionSchema = object({
  id: str,
  netId: str,
  position: pointSchema,
  /** A loose wire end, drawn without a dot. */
  open: optional(bool),
});
export type Junction = Infer<typeof junctionSchema>;

/** A supply or ground sign. It names a net, the way a label does. */
export const powerSymbolSchema = object({ id: str, netId: str, position: pointSchema, rotation: rotationSchema, style: oneOf('power', 'ground') });
export type PowerSymbol = Infer<typeof powerSymbolSchema>;

/** The drawing of the circuit. Electrical meaning lives in connectivity, referenced by id. */
export const schematicSheetSchema = object({
  id: str,
  name: str,
  symbols: list(placedSymbolSchema),
  wires: list(wireSchema),
  labels: list(netLabelSchema),
  junctions: optional(list(junctionSchema)),
  powers: optional(list(powerSymbolSchema)),
  /** Pins left open on purpose. */
  noConnects: optional(list(object({ id: str, symbolId: str, pinId: str }))),
  /** Bus lines from an imported drawing. They only show; the nets were worked out on import. */
  buses: optional(list(object({ id: str, points: list(pointSchema) }))),
  /** The sheet this one is drawn on as a block. Absent at the top. */
  parentId: optional(str),
  block: optional(object({ position: pointSchema, width: positiveInt, height: positiveInt })),
});
export type SchematicSheet = Infer<typeof schematicSheetSchema>;

export const schematicSchema = object({ sheets: list(schematicSheetSchema) });
export type Schematic = Infer<typeof schematicSchema>;
