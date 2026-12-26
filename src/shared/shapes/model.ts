import { pointSchema, rotationSchema } from '../core/geometry';
import { provenanceSchema } from '../components/provenance';
import { bool, type Infer, int, list, num, object, oneOf, optional, positiveInt, str } from '../core/schema';

/**
 * How parts look: symbols for the schematic, footprints for the board. Like
 * definitions, they are versioned copies owned by the project. They draw a
 * part; which pins connect is decided only by nets.
 */

/**
 * A drawn mark. It never carries electrical meaning.
 * Points: line 2, rect 2 opposite corners, circle 1 centre, arc 3 (start, on the way, end), polyline 2 or more, text 1.
 */
export const graphicSchema = object({
  kind: oneOf('line', 'rect', 'circle', 'arc', 'polyline', 'text'),
  points: list(pointSchema),
  radius: optional(positiveInt),
  /** Line width. Absent means the default pen. */
  stroke: optional(positiveInt),
  /** `ink` is solid. `body` is the pale fill behind a symbol. */
  fill: optional(oneOf('ink', 'body')),
  text: optional(str),
  /** Text height. */
  size: optional(positiveInt),
  rotation: optional(rotationSchema),
  /** Symbols: the section it belongs to. Absent means every section. */
  unit: optional(positiveInt),
  /** Footprints: which layer it is on, on the part's own side of the board. */
  layer: optional(oneOf('silkscreen', 'fabrication', 'courtyard')),
});
export type Graphic = Infer<typeof graphicSchema>;

export const padSchema = object({
  id: str,
  /** Matches a pin's `number`. Several pads may share one, and a mounting pad may match none. */
  number: str,
  shape: oneOf('circle', 'rect', 'oval', 'roundrect'),
  /** `through_hole` pads have copper on every copper layer. */
  mount: oneOf('smd', 'through_hole'),
  /** Centre, relative to the footprint's origin, seen from the front. */
  position: pointSchema,
  width: positiveInt,
  height: positiveInt,
  rotation: rotationSchema,
  drill: optional(positiveInt),
  /** The other size of a slotted hole; `drill` is then its width along X. */
  drillHeight: optional(positiveInt),
  /** Hole centre from the pad's centre, before rotation. */
  drillOffset: optional(pointSchema),
  /** False for a hole with no copper in it. */
  plated: optional(bool),
  /** Corner radius as a share of the shorter side, 0 to 0.5. For `roundrect`. */
  cornerRatio: optional(num),
  /** False for an opening in the paste or mask alone. */
  copper: optional(bool),
  /** Absent means the usual: mask open over copper, paste on surface pads. */
  mask: optional(bool),
  paste: optional(bool),
  maskMargin: optional(int),
  pasteMargin: optional(int),
  /** Set when a surface pad is on the opposite side from the part. */
  side: optional(oneOf('opposite')),
});
export type Pad = Infer<typeof padSchema>;

export const footprintSchema = object({
  /** What a definition's `footprintRef` names. */
  id: str,
  version: positiveInt,
  name: str,
  source: oneOf('builtin', 'user', 'kicad', 'imported'),
  pads: list(padSchema),
  graphics: optional(list(graphicSchema)),
  description: optional(str),
  maskMargin: optional(int),
  pasteMargin: optional(int),
  provenance: optional(provenanceSchema),
});
export type Footprint = Infer<typeof footprintSchema>;

export const symbolSchema = object({
  /** What a definition's `symbolRef` names. */
  id: str,
  version: positiveInt,
  name: str,
  source: oneOf('builtin', 'user', 'kicad', 'imported'),
  width: positiveInt,
  height: positiveInt,
  /** Where each pin's wire attaches. `pinId` is the definition's pin id. */
  pins: list(
    object({
      pinId: str,
      unit: positiveInt,
      position: pointSchema,
      side: oneOf('left', 'right', 'top', 'bottom'),
      /** From the wire end to the body. */
      length: optional(int),
    }),
  ),
  graphics: optional(list(graphicSchema)),
  unitNames: optional(list(str)),
  hidePinNames: optional(bool),
  hidePinNumbers: optional(bool),
  provenance: optional(provenanceSchema),
});
export type SymbolShape = Infer<typeof symbolSchema>;

export const shapesSchema = object({ symbols: list(symbolSchema), footprints: list(footprintSchema) });
export type Shapes = Infer<typeof shapesSchema>;
