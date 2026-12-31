import type { Point } from '../core/geometry';
import type { ProjectDocument } from '../project/model';
import { isInside } from './board';
import { collectCopper, type Copper, outlineDistance } from './copper';
import { nearPairs } from './nearby';

/** Pads that belong to one net but that no copper joins yet. Drawn as a thin straight line. */
export interface Airwire {
  netId: string;
  from: Point;
  to: Point;
}
export interface Routing {
  /** No track, via or pad joins these, and they lie in no copper area that could. */
  open: Airwire[];
  /**
   * Only a copper area's outline joins these. Nobody has worked out its fill,
   * which can be cut into pieces or miss a pad, so they may be open too.
   */
  unproven: Airwire[];
}

const results = new WeakMap<ProjectDocument, Routing>();
const middle = ({ outline }: Copper): Point => ({ x: outline.reduce((n, p) => n + p.x, 0) / outline.length, y: outline.reduce((n, p) => n + p.y, 0) / outline.length });

interface Spot {
  at: Point;
  group: number;
}
/** The shortest lines that join every group, nearest first from the first pad's. Each pad is looked at once for each pad reached. */
function shortestLinks(netId: string, pads: readonly Spot[]): Airwire[] {
  const members = Map.groupBy(pads.keys(), (i) => pads[i]!.group);
  if (members.size < 2) return [];
  const wires: Airwire[] = [];
  const far = new Float64Array(pads.length).fill(Infinity);
  const from = new Int32Array(pads.length);
  const reach = (group: number) => {
    const inside = members.get(group)!;
    members.delete(group);
    for (const i of inside) far[i] = -1;
    for (const i of inside) {
      const { x, y } = pads[i]!.at;
      for (let j = 0; j < pads.length; j++) {
        if (far[j]! < 0) continue;
        const d = (pads[j]!.at.x - x) ** 2 + (pads[j]!.at.y - y) ** 2;
        if (d < far[j]!) [far[j], from[j]] = [d, i];
      }
    }
  };
  reach(pads[0]!.group);
  while (members.size) {
    let best = -1;
    for (let j = 0; j < pads.length; j++) if (far[j]! >= 0 && (best < 0 || far[j]! < far[best]!)) best = j;
    wires.push({ netId, from: pads[from[best]!]!.at, to: pads[best]!.at });
    reach(pads[best]!.group);
  }
  return wires;
}

/**
 * What is left to route, and what cannot be told. It reads connectivity and
 * never changes it.
 */
export function routingOf(doc: ProjectDocument): Routing {
  const cached = Object.isFrozen(doc) ? results.get(doc) : undefined;
  if (cached) return cached;
  const byNet = Map.groupBy(collectCopper(doc), (item) => item.netId);
  const zonesOf = Map.groupBy(doc.pcb.zones, (z) => z.netId);
  const routing: Routing = { open: [], unproven: [] };
  for (const [netId, items] of byNet) {
    if (netId === null || items.filter((i) => i.kind === 'pad').length < 2) continue;
    const parent = items.map((_, i) => i);
    const root = (i: number): number => {
      while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
      return i;
    };
    const join = (a: number, b: number) => (parent[root(a)] = root(b));
    nearPairs([...items.keys()], (i) => items[i]!.box, 0, (i, j) => {
      const [a, b] = [items[i]!, items[j]!];
      if (root(i) !== root(j) && a.layerIds.some((l) => b.layerIds.includes(l)) && outlineDistance(a.outline, b.outline) - a.radius - b.radius <= 1) join(i, j);
    });
    // One point for each pad; stray copper with no pad has nothing to be joined to.
    const pads = items.flatMap((item, i) => (item.kind === 'pad' ? [{ i, at: middle(item) }] : []));
    const spots = () => pads.map(({ i, at }): Spot => ({ at, group: root(i) }));
    const proven = spots();
    for (const zone of zonesOf.get(netId) ?? []) {
      const within = items.flatMap((item, i) => (item.layerIds.includes(zone.layerId) && item.outline.some((p) => isInside(p, zone.outline)) ? [i] : []));
      within.forEach((i) => join(i, within[0]!));
    }
    const perhaps = spots();
    routing.open.push(...shortestLinks(netId, perhaps));
    if (!zonesOf.has(netId)) continue;
    // Within each piece that the areas would make, the lines that join its proven pieces.
    for (const piece of Map.groupBy(proven.keys(), (i) => perhaps[i]!.group).values()) routing.unproven.push(...shortestLinks(netId, piece.map((i) => proven[i]!)));
  }
  if (Object.isFrozen(doc)) results.set(doc, routing);
  return routing;
}
