import { pointSchema, rotationSchema } from '../core/geometry';
import { err, ok, type Result } from '../core/result';
import { bool, type Infer, list, object, oneOf, positiveInt, str } from '../core/schema';

export const layerSchema = object({ id: str, name: str, kind: oneOf('copper', 'mask', 'silkscreen', 'paste', 'outline') });
export type Layer = Infer<typeof layerSchema>;

/** Fabrication limits. Net classes may ask for more than these, never less. */
export const designRulesSchema = object({
  minTrackWidth: positiveInt,
  minClearance: positiveInt,
  minViaDrill: positiveInt,
  minEdgeClearance: positiveInt,
});
export type DesignRules = Infer<typeof designRulesSchema>;

export const pcbSchema = object({
  /** Ordered from front to back. */
  layers: list(layerSchema),
  thickness: positiveInt,
  /** Closed polygon. Empty until the board shape is drawn. */
  outline: list(pointSchema),
  designRules: designRulesSchema,
  footprints: list(
    object({
      id: str,
      componentId: str,
      position: pointSchema,
      rotation: rotationSchema,
      side: oneOf('front', 'back'),
      locked: bool,
    }),
  ),
  tracks: list(
    object({ id: str, netId: str, layerId: str, width: positiveInt, start: pointSchema, end: pointSchema }),
  ),
  vias: list(object({ id: str, netId: str, position: pointSchema, diameter: positiveInt, drill: positiveInt })),
  zones: list(object({ id: str, netId: str, layerId: str, outline: list(pointSchema) })),
});
export type Pcb = Infer<typeof pcbSchema>;

export type CopperLayerCount = 2 | 4;

export function createLayers(copperLayers: CopperLayerCount): Layer[] {
  const inner: Layer[] = Array.from({ length: copperLayers - 2 }, (_, i) => ({
    id: `in${i + 1}-cu`,
    name: `Inner copper ${i + 1}`,
    kind: 'copper',
  }));
  return [
    { id: 'f-silk', name: 'Front silkscreen', kind: 'silkscreen' },
    { id: 'f-mask', name: 'Front solder mask', kind: 'mask' },
    { id: 'f-cu', name: 'Front copper', kind: 'copper' },
    ...inner,
    { id: 'b-cu', name: 'Back copper', kind: 'copper' },
    { id: 'b-mask', name: 'Back solder mask', kind: 'mask' },
    { id: 'b-silk', name: 'Back silkscreen', kind: 'silkscreen' },
    { id: 'edge', name: 'Board outline', kind: 'outline' },
  ];
}

export const countCopperLayers = (pcb: Pcb): number => pcb.layers.filter((l) => l.kind === 'copper').length;

/** Refuses to drop a layer that still carries tracks or zones. */
export function setCopperLayerCount(pcb: Pcb, count: CopperLayerCount): Result<Pcb> {
  const layers = createLayers(count);
  const kept = new Set(layers.map((l) => l.id));
  if ([...pcb.tracks, ...pcb.zones].some((item) => !kept.has(item.layerId))) {
    return err('Move or delete the copper on the inner layers first.');
  }
  return ok({ ...pcb, layers });
}
