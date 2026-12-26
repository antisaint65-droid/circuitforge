import { footprintRefOf } from '../components/packages';
import type { Point } from '../core/geometry';
import type { ProjectDocument } from '../project/model';
import { placePoint, rotate } from './copper';

/** Anything drilled. A slot is two points grown by half its width; a round hole is one. */
export interface Hole {
  id: string;
  kind: 'via' | 'pad' | 'mounting';
  label: string;
  /** False for a hole with no copper in it. */
  plated: boolean;
  outline: Point[];
  radius: number;
  /** The narrower way across. */
  size: number;
  netId: string | null;
  /** The part it belongs to, by its place on the board. */
  placementId: string | null;
  componentId: string | null;
  /** Copper left around it at its thinnest. Null where there is none by design. */
  ring: number | null;
}

/** Every hole on the board. */
export function collectHoles(doc: ProjectDocument): Hole[] {
  const names = new Map(doc.connectivity.nets.map((n) => [n.id, n.name]));
  const holes: Hole[] = doc.pcb.vias.map((v) => ({
    id: v.id,
    kind: 'via',
    label: `a ${names.get(v.netId) ?? 'unknown net'} via`,
    plated: true,
    outline: [v.position],
    radius: v.drill / 2,
    size: v.drill,
    netId: v.netId,
    placementId: null,
    componentId: null,
    ring: (v.diameter - v.drill) / 2,
  }));
  for (const h of doc.mechanical.mountingHoles) {
    holes.push({ id: h.id, kind: 'mounting', label: 'a mounting hole', plated: false, outline: [h.position], radius: h.diameter / 2, size: h.diameter, netId: null, placementId: null, componentId: null, ring: null });
  }
  const components = new Map(doc.components.map((c) => [c.id, c]));
  const definitions = new Map(doc.definitions.map((d) => [d.id, d]));
  const footprints = new Map(doc.shapes.footprints.map((f) => [f.id, f]));
  for (const placed of doc.pcb.footprints) {
    const component = components.get(placed.componentId);
    const definition = component && definitions.get(component.definitionId);
    const footprint = definition && footprints.get(footprintRefOf(definition, component) ?? '');
    if (!component || !footprint) continue;
    for (const pad of footprint.pads) {
      if (!pad.drill) continue;
      const [w, h] = [pad.drill, pad.drillHeight ?? pad.drill];
      const size = Math.min(w, h);
      const [reachX, reachY] = [(w - size) / 2, (h - size) / 2];
      const off = pad.drillOffset ?? { x: 0, y: 0 };
      const ends = reachX || reachY ? [{ x: off.x - reachX, y: off.y - reachY }, { x: off.x + reachX, y: off.y + reachY }] : [off];
      const plated = pad.plated !== false && pad.copper !== false;
      holes.push({
        id: `${placed.id}/${pad.id}`,
        kind: 'pad',
        label: `${component.reference} pad ${pad.number || '(unnumbered)'}`,
        plated,
        outline: ends.map((p) => {
          const turned = rotate(p, pad.rotation);
          return placePoint(placed, { x: turned.x + pad.position.x, y: turned.y + pad.position.y });
        }),
        radius: size / 2,
        size,
        netId: null,
        placementId: placed.id,
        componentId: component.id,
        ring: plated && pad.mount === 'through_hole' ? Math.min((pad.width - w) / 2 - Math.abs(off.x), (pad.height - h) / 2 - Math.abs(off.y)) : null,
      });
    }
  }
  return holes;
}
