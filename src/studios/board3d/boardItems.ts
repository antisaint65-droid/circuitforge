import { footprintRefOf, packageOf, pinsByPad } from '@/shared/components/packages';
import type { Component, ComponentDefinition, Footprint, PartPackage } from '@/shared/engineering/models';
import type { Point } from '@/shared/core/geometry';
import { boxOf, type Box } from '@/shared/pcb/board';
import { padOutline, placePoint } from '@/shared/pcb/copper';
import type { Placement } from '@/shared/pcb/model';
import type { ProjectDocument } from '@/shared/project/model';
import type { Graphic, Pad } from '@/shared/shapes/model';

/** The project's own parts and pads, looked up once and placed on the board. Nothing here is stored. */
export interface PlacedPart {
  placement: Placement;
  component: Component;
  definition: ComponentDefinition;
  package: PartPackage | undefined;
  footprint: Footprint;
}
export interface PlacedPad {
  part: PlacedPart;
  pad: Pad;
  netId: string | null;
  /** On the board, in nanometres: a convex outline grown by a radius. */
  outline: Point[];
  radius: number;
  side: 'front' | 'back';
  hole: { center: Point; width: number; height: number; rotation: number } | null;
}
export interface BoardItems {
  parts: PlacedPart[];
  /** On the board, but with no shape to draw. */
  shapeless: { placement: Placement; component: Component | undefined }[];
  pads: PlacedPad[];
}

export function collectItems(doc: ProjectDocument): BoardItems {
  const components = new Map(doc.components.map((c) => [c.id, c]));
  const definitions = new Map(doc.definitions.map((d) => [d.id, d]));
  const footprints = new Map(doc.shapes.footprints.map((f) => [f.id, f]));
  const netOfPin = new Map(doc.connectivity.nets.flatMap((n) => n.pins.map((p) => [`${p.componentId}/${p.pinId}`, n.id] as const)));
  const items: BoardItems = { parts: [], shapeless: [], pads: [] };
  for (const placement of doc.pcb.footprints) {
    const component = components.get(placement.componentId);
    const definition = component && definitions.get(component.definitionId);
    const footprint = definition && footprints.get(footprintRefOf(definition, component) ?? '');
    if (!component || !definition || !footprint) {
      items.shapeless.push({ placement, component });
      continue;
    }
    const chosen = packageOf(definition, component.packageId);
    const part: PlacedPart = { placement, component, definition, package: chosen, footprint };
    items.parts.push(part);
    const pins = pinsByPad(definition, chosen);
    const flip = placement.side === 'back' ? -1 : 1;
    for (const pad of footprint.pads) {
      const { points, radius } = padOutline(pad);
      const pin = pins.get(pad.number);
      const angle = (pad.rotation * Math.PI) / 180;
      const { x: ox, y: oy } = pad.drillOffset ?? { x: 0, y: 0 };
      items.pads.push({
        part,
        pad,
        netId: (pin && netOfPin.get(`${component.id}/${pin.id}`)) ?? null,
        outline: points.map((p) => placePoint(placement, p)),
        radius,
        side: (placement.side === 'back') !== (pad.side === 'opposite') ? 'back' : 'front',
        hole: pad.drill
          ? {
              center: placePoint(placement, { x: pad.position.x + ox * Math.cos(angle) + oy * Math.sin(angle), y: pad.position.y + oy * Math.cos(angle) - ox * Math.sin(angle) }),
              width: pad.drill,
              height: pad.drillHeight ?? pad.drill,
              rotation: placement.rotation + flip * pad.rotation,
            }
          : null,
      });
    }
  }
  return items;
}

/** Everything there is to look at, so the camera has something to frame before an outline exists. */
export function contentBox(doc: ProjectDocument, items: BoardItems): Box | null {
  if (doc.pcb.outline.length >= 3) return boxOf(doc.pcb.outline);
  return boxOf([...items.pads.flatMap((p) => p.outline), ...doc.pcb.tracks.flatMap((t) => [t.start, t.end]), ...doc.pcb.vias.map((v) => v.position), ...doc.pcb.zones.flatMap((z) => z.outline), ...doc.mechanical.mountingHoles.map((h) => h.position)]);
}

/** An arc through three points, as short straight pieces. */
export function arcPoints(a: Point, b: Point, c: Point, steps = 24): Point[] {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < 1) return [a, b, c];
  const [a2, b2, c2] = [a, b, c].map((p) => p.x * p.x + p.y * p.y) as [number, number, number];
  const o = { x: (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d, y: (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d };
  const radius = Math.hypot(a.x - o.x, a.y - o.y);
  const angle = (p: Point) => Math.atan2(p.y - o.y, p.x - o.x);
  const turn = (from: number, to: number) => (((to - from) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const [from, through, to] = [angle(a), angle(b), angle(c)];
  const forward = turn(from, to);
  // Go round the way that passes the middle point.
  const sweep = turn(from, through) <= forward ? forward : forward - 2 * Math.PI;
  return Array.from({ length: steps + 1 }, (_, i) => ({ x: o.x + radius * Math.cos(from + (sweep * i) / steps), y: o.y + radius * Math.sin(from + (sweep * i) / steps) }));
}

/** The words a footprint asks for, with its own names for the reference filled in. */
export const silkText = (text: string, part: PlacedPart): string =>
  text.replace(/\$\{REFERENCE\}|%R|REF\*\*/g, part.component.reference).replace(/\$\{VALUE\}|%V/g, part.component.value || part.definition.name);

/** Marks printed on the board. A mark that names no layer is taken as printed. */
export const isPrinted = (g: Graphic): boolean => g.layer === undefined || g.layer === 'silkscreen';
