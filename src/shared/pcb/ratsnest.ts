import type { Point } from '../core/geometry';
import type { ProjectDocument } from '../project/model';
import { isInside } from './board';
import { collectCopper, type Copper, outlineDistance } from './copper';

/** Pads that belong to one net but that no copper joins yet. Drawn as a thin straight line. */
export interface Airwire {
  netId: string;
  from: Point;
  to: Point;
}

const results = new WeakMap<ProjectDocument, Airwire[]>();
const middle = ({ outline }: Copper): Point => ({ x: outline.reduce((n, p) => n + p.x, 0) / outline.length, y: outline.reduce((n, p) => n + p.y, 0) / outline.length });

/**
 * What is left to route. A zone counts as joining the pads and vias of its own
 * net inside its outline; the real pour may be cut into pieces, which this
 * cannot see. It reads connectivity and never changes it.
 */
export function findAirwires(doc: ProjectDocument): Airwire[] {
  const cached = Object.isFrozen(doc) ? results.get(doc) : undefined;
  if (cached) return cached;
  const byNet = Map.groupBy(collectCopper(doc), (item) => item.netId);
  const wires: Airwire[] = [];
  for (const [netId, items] of byNet) {
    if (netId === null || items.filter((i) => i.kind === 'pad').length < 2) continue;
    const parent = items.map((_, i) => i);
    const root = (i: number): number => {
      while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
      return i;
    };
    const join = (a: number, b: number) => (parent[root(a)] = root(b));
    const order = items.map((_, i) => i).sort((a, b) => items[a]!.box.minX - items[b]!.box.minX);
    order.forEach((i, at) => {
      const a = items[i]!;
      for (const j of order.slice(at + 1)) {
        const b = items[j]!;
        if (b.box.minX > a.box.maxX) break;
        if (b.box.minY > a.box.maxY || a.box.minY > b.box.maxY || root(i) === root(j)) continue;
        if (a.layerIds.some((l) => b.layerIds.includes(l)) && outlineDistance(a.outline, b.outline) - a.radius - b.radius <= 1) join(i, j);
      }
    });
    for (const zone of doc.pcb.zones) {
      if (zone.netId !== netId) continue;
      const within = items.flatMap((item, i) => (item.layerIds.includes(zone.layerId) && item.outline.some((p) => isInside(p, zone.outline)) ? [i] : []));
      within.forEach((i) => join(i, within[0]!));
    }
    // One point for each pad; stray copper with no pad has nothing to be joined to.
    const pads = items.flatMap((item, i) => (item.kind === 'pad' ? [{ at: middle(item), group: root(i) }] : []));
    const left = new Set(pads.map((p) => p.group));
    const reached = new Set([pads[0]!.group]);
    // Nearest first, until every island is reached.
    while (reached.size < left.size) {
      let best: { from: Point; to: Point; group: number; far: number } | null = null;
      for (const a of pads) {
        if (!reached.has(a.group)) continue;
        for (const b of pads) {
          if (reached.has(b.group)) continue;
          const far = Math.hypot(a.at.x - b.at.x, a.at.y - b.at.y);
          if (!best || far < best.far) best = { from: a.at, to: b.at, group: b.group, far };
        }
      }
      wires.push({ netId, from: best!.from, to: best!.to });
      reached.add(best!.group);
    }
  }
  if (Object.isFrozen(doc)) results.set(doc, wires);
  return wires;
}
