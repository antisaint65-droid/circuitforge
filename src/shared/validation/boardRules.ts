import type { Point } from '../core/geometry';
import { formatLength } from '../core/units';
import type { NetClass } from '../connectivity/model';
import { areasOverlap, type Body, collectBodies, middleOf, overlapDepth } from '../pcb/bodies';
import { type Box, boxOf, cutOutline, isInside, stackupOf } from '../pcb/board';
import { closestSpot, collectCopper, type Copper, MET, outlineDistance } from '../pcb/copper';
import { limitFor } from '../pcb/designRules';
import { collectHoles, type Hole } from '../pcb/holes';
import { countCopperLayers } from '../pcb/model';
import { nearPairs } from '../pcb/nearby';
import { type Airwire, routingOf } from '../pcb/ratsnest';
import type { ProjectDocument } from '../project/model';
import { kindOf } from './facts';
import type { Hit, ProjectRule, Subject } from './model';

/** Checks of the board itself: its holes, edge, parts and copper areas. Lengths are measured from the project, never assumed. */

const mmOf = (nm: number) => formatLength(Math.max(0, nm), 'mm');
const by = (setBy: string | null) => (setBy ? `, set by ${setBy}` : '');
const start = (label: string) => label.replace(/^a /, 'A ');

function memo<T>(make: (doc: ProjectDocument) => T): (doc: ProjectDocument) => T {
  const kept = new WeakMap<ProjectDocument, T>();
  return (doc) => {
    // Only a frozen document is certain not to change under a remembered answer.
    const known = Object.isFrozen(doc) ? kept.get(doc) : undefined;
    if (known !== undefined) return known;
    const made = make(doc);
    if (Object.isFrozen(doc)) kept.set(doc, made);
    return made;
  };
}
const copperOf = memo(collectCopper);
const holesOf = memo(collectHoles);
const bodiesOf = memo(collectBodies);
const classesOf = memo((doc) => {
  const byId = new Map(doc.connectivity.netClasses.map((c) => [c.id, c]));
  return new Map<string, NetClass | undefined>(doc.connectivity.nets.map((n) => [n.id, byId.get(n.netClassId)]));
});
const edgeOf = memo((doc) => cutOutline(doc.pcb));
const targetOf = (doc: ProjectDocument, item: { netId: string | null; layerIds?: readonly string[] }) => ({
  netId: item.netId,
  netClass: item.netId ? classesOf(doc).get(item.netId) : undefined,
  layerIds: item.layerIds ?? doc.pcb.layers.filter((l) => l.kind === 'copper').map((l) => l.id),
});

const ofCopper = ({ id, kind, label }: Copper): Subject => ({ kind, id, label });
const ofHole = (h: Hole): Subject => ({ kind: h.kind === 'mounting' ? 'item' : h.kind, id: h.id, label: h.label });
const ofBody = (b: Body): Subject => ({ kind: 'component', id: b.component.id, label: b.component.reference });

/** The placed part a pad belongs to. */
const placementOf = (c: Copper) => c.id.slice(0, c.id.indexOf('/'));

/** Parts whose every pad lies outside the board. */
const strayParts = memo((doc) => {
  const edge = edgeOf(doc);
  if (edge.length < 3) return new Set<string>();
  const padsOf = Map.groupBy(copperOf(doc).filter((c) => c.kind === 'pad'), placementOf);
  return new Set(
    bodiesOf(doc)
      .filter((b) => {
        const pads = padsOf.get(b.placed.id) ?? [];
        const spots = pads.length ? pads.map((p) => middleOf(p.outline)) : [b.placed.position];
        return spots.every((p) => !isInside(p, edge));
      })
      .map((b) => b.placed.id),
  );
});

const boxOfHole = (h: Hole): Box => {
  const box = boxOf(h.outline)!;
  return { minX: box.minX - h.radius, minY: box.minY - h.radius, maxX: box.maxX + h.radius, maxY: box.maxY + h.radius };
};
const namesOf = memo((doc) => new Map(doc.connectivity.nets.map((n) => [n.id, n.name])));

/** How a count of missing connections is reported: once, with the nets it concerns. */
const linksHit = (doc: ProjectDocument, wires: readonly Airwire[], message: (count: number) => string): Hit[] =>
  wires.length ? [{ message: message(wires.length), subjects: [...new Set(wires.map((w) => w.netId))].map((id): Subject => ({ kind: 'net', id, label: namesOf(doc).get(id) ?? 'net' })), at: { point: wires[0]!.from } }] : [];

export const BOARD_RULES: readonly ProjectRule[] = [
  {
    id: 'via-too-small',
    title: 'Via too small',
    domain: 'drc',
    severity: 'error',
    assessment: 'definite',
    explanation: 'Compares the width of each via with the strictest limit that applies to it.',
    why: 'A factory may refuse a via this small, or make it unreliable.',
    remedy: 'Make the via wider, or change the limit if your factory allows less.',
    check: (doc) =>
      doc.pcb.vias.flatMap((via): Hit[] => {
        const limit = limitFor(doc, 'via_diameter', targetOf(doc, via));
        const name = namesOf(doc).get(via.netId) ?? 'via';
        return limit && via.diameter < limit.minimum - MET
          ? [{ message: `A ${name} via is ${mmOf(via.diameter)} across; the minimum is ${mmOf(limit.minimum)}${by(limit.setBy)}.`, subjects: [{ kind: 'via', id: via.id, label: name }] }]
          : [];
      }),
  },
  {
    id: 'hole-too-small',
    title: 'Hole too small',
    domain: 'drc',
    severity: 'error',
    assessment: 'definite',
    explanation: 'Compares holes in pads and mounting holes with the smallest hole of the chosen profile and your own rules. Vias have a check of their own.',
    why: 'A factory cannot drill a hole smaller than its finest drill.',
    remedy: 'Use a footprint with a larger hole, or a factory that drills finer ones.',
    check: (doc) => {
      // The board's own limit is for vias, so only a profile or a rule speaks for these.
      const own = { pcb: { ...doc.pcb, designRules: { ...doc.pcb.designRules, minViaDrill: 0 } }, designRules: doc.designRules, guardrails: doc.guardrails };
      return holesOf(doc)
        .filter((h) => h.kind !== 'via')
        .flatMap((h): Hit[] => {
          const limit = limitFor(own, 'via_drill', { ...targetOf(doc, h), netClass: undefined });
          return limit && h.size < limit.minimum - MET
            ? [{ message: `The hole in ${h.label} is ${mmOf(h.size)}; the minimum is ${mmOf(limit.minimum)}${by(limit.setBy)}.`, subjects: [ofHole(h)], at: { point: middleOf(h.outline) } }]
            : [];
        });
    },
  },
  {
    id: 'annular-ring',
    title: 'Copper ring too thin',
    domain: 'drc',
    severity: 'error',
    assessment: 'definite',
    explanation: 'Measures the copper left around each plated hole at its thinnest. Without a limit from a profile or a rule, it reports only a via with no ring at all.',
    why: 'Drills wander a little. With too little copper around it, a hole can break out of its pad and lose the connection.',
    remedy: 'Make the pad or via wider, or the hole smaller.',
    check: (doc) =>
      holesOf(doc).flatMap((h): Hit[] => {
        if (h.ring === null) return [];
        const limit = limitFor(doc, 'annular_ring', targetOf(doc, h));
        const at = { point: middleOf(h.outline) };
        if (h.kind === 'via' && h.ring <= 0) return [{ message: `${start(h.label)} has a hole as wide as its copper, so no ring is left.`, subjects: [ofHole(h)], at }];
        return limit && h.ring < limit.minimum - MET ? [{ message: `The copper ring of ${h.label} is ${mmOf(h.ring)}; the minimum is ${mmOf(limit.minimum)}${by(limit.setBy)}.`, subjects: [ofHole(h)], at }] : [];
      }),
  },
  {
    id: 'holes-too-close',
    title: 'Holes too close together',
    domain: 'drc',
    severity: 'error',
    assessment: 'definite',
    heavy: true,
    explanation: 'Measures from the rim of one hole to the next. Without a limit from a profile or a rule, it reports only holes that run into each other. Overlapping holes inside one footprint are taken for a slot.',
    why: 'The strip between two close holes can crack or tear, and a drill can break when it cuts into another hole.',
    remedy: 'Move the holes apart.',
    check: (doc) => {
      const limit = limitFor(doc, 'hole_spacing', { netId: null, netClass: undefined, layerIds: targetOf(doc, { netId: null }).layerIds });
      const least = limit?.minimum ?? 0;
      const hits: Hit[] = [];
      nearPairs(holesOf(doc), boxOfHole, least, (a, b) => {
        const gap = outlineDistance(a.outline, b.outline) - a.radius - b.radius;
        if (gap > 0 && gap >= least - MET) return;
        const samePart = a.placementId !== null && a.placementId === b.placementId;
        if (gap <= 0 && samePart) return;
        const at = { point: closestSpot(a.outline, b.outline) };
        const subjects = [ofHole(a), ofHole(b)];
        if (gap <= 0) hits.push({ message: `The holes of ${a.label} and ${b.label} run into each other.`, subjects, at });
        else hits.push({ message: `The holes of ${a.label} and ${b.label} are ${mmOf(gap)} apart; the minimum is ${mmOf(least)}${by(limit!.setBy)}.`, subjects, at });
      });
      return hits;
    },
  },
  {
    id: 'copper-near-hole',
    title: 'Copper too close to a bare hole',
    domain: 'drc',
    severity: 'error',
    assessment: 'definite',
    heavy: true,
    explanation: 'Measures from tracks, vias and pads to holes that have no copper in them. Without a limit from a profile or a rule, it reports only copper that the hole cuts into. A hole is not compared with its own footprint.',
    why: 'The drill cuts or frays copper that is too close, and a metal screw in the hole can touch it.',
    remedy: 'Move the copper away from the hole.',
    check: (doc) => {
      const bare = holesOf(doc).filter((h) => !h.plated).map((hole, order) => ({ hole, order, box: boxOfHole(hole) })).sort((a, b) => a.box.minX - b.box.minX);
      if (!bare.length) return [];
      const widest = Math.max(...bare.map((h) => h.box.maxX - h.box.minX));
      const hits: Hit[] = [];
      for (const c of copperOf(doc)) {
        const limit = limitFor(doc, 'hole_clearance', targetOf(doc, c));
        const least = limit?.minimum ?? 0;
        // Sorted by left edge: skip to the first hole that could reach this far.
        let [low, high] = [0, bare.length];
        while (low < high) {
          const half = (low + high) >> 1;
          if (bare[half]!.box.minX < c.box.minX - least - widest) low = half + 1;
          else high = half;
        }
        const close: typeof bare = [];
        for (let i = low; i < bare.length && bare[i]!.box.minX <= c.box.maxX + least; i++) {
          const { box } = bare[i]!;
          if (box.maxX >= c.box.minX - least && box.minY <= c.box.maxY + least && box.maxY >= c.box.minY - least) close.push(bare[i]!);
        }
        for (const { hole: h } of close.sort((a, b) => a.order - b.order)) {
          if (h.placementId !== null && c.kind === 'pad' && placementOf(c) === h.placementId) continue;
          const gap = outlineDistance(c.outline, h.outline) - c.radius - h.radius;
          if (gap >= 0 && gap >= least - MET) continue;
          const at = { point: closestSpot(c.outline, h.outline), ...(c.layerIds.length === 1 && { layerId: c.layerIds[0]! }) };
          hits.push({
            message: gap < 0 ? `${h.kind === 'mounting' ? 'A mounting hole' : `The bare hole of ${h.label}`} cuts into ${c.label}.` : `${start(c.label)} is ${mmOf(gap)} from ${h.kind === 'mounting' ? h.label : `the bare hole of ${h.label}`}; the minimum is ${mmOf(least)}${by(limit!.setBy)}.`,
            subjects: [ofCopper(c), ofHole(h)],
            at,
          });
        }
      }
      return hits;
    },
  },
  {
    id: 'copper-near-edge',
    title: 'Copper too close to the board edge',
    domain: 'drc',
    severity: 'error',
    assessment: 'definite',
    heavy: true,
    explanation: 'Measures from tracks, vias and pads to the cut edge, corners included. Cut-outs inside the board are not modelled. A connector that is meant to reach the edge is reported too.',
    why: 'Cutting the board can tear or expose copper at the edge, where it can then touch a case or another board.',
    remedy: 'Move the copper inward, or make the board larger. If a connector belongs at the edge, ask the factory and lower this check.',
    check: (doc) => {
      const edge = edgeOf(doc);
      if (edge.length < 3) return [];
      const stray = strayParts(doc);
      const sides = edge.map((a, i) => {
        const b = edge[(i + 1) % edge.length]!;
        return { line: [a, b], box: boxOf([a, b])! };
      });
      return copperOf(doc).flatMap((c): Hit[] => {
        if (c.kind === 'pad' && stray.has(placementOf(c))) return [];
        const limit = limitFor(doc, 'edge_clearance', targetOf(doc, c))!;
        let gap = Number.POSITIVE_INFINITY;
        let point: Point | null = null;
        for (const { line, box } of sides) {
          if (box.minX > c.box.maxX + limit.minimum || box.maxX < c.box.minX - limit.minimum || box.minY > c.box.maxY + limit.minimum || box.maxY < c.box.minY - limit.minimum) continue;
          const far = outlineDistance(c.outline, line) - c.radius;
          if (far < gap) [gap, point] = [far, closestSpot(c.outline, line)];
        }
        const outside = !isInside(c.outline[0]!, edge);
        if (!outside && gap >= limit.minimum - MET) return [];
        const layer = c.layerIds.length === 1 ? { layerId: c.layerIds[0]! } : {};
        const subjects = [ofCopper(c)];
        if (outside || gap <= 0) return [{ message: `${start(c.label)} ${outside && gap > 0 ? 'is outside the board' : 'crosses the board edge'}.`, subjects, at: { point: point ?? middleOf(c.outline), ...layer } }];
        return [{ message: `${start(c.label)} is ${mmOf(gap)} from the board edge; the minimum is ${mmOf(limit.minimum)}${by(limit.setBy)}.`, subjects, at: { point: point!, ...layer } }];
      });
    },
  },
  {
    id: 'part-off-board',
    title: 'Part off the board',
    domain: 'drc',
    severity: 'error',
    assessment: 'definite',
    heavy: true,
    explanation: 'Reports a part when all of its pads are outside the edge. A body that only hangs over the edge is a recommendation, and connectors are left out of it because they often do.',
    why: 'A part with no board under it cannot be soldered. One that hangs over the edge can be knocked off or stop the board fitting its case.',
    remedy: 'Move the part onto the board, or make the board larger.',
    check: (doc) => {
      const edge = edgeOf(doc);
      if (edge.length < 3) return [];
      const stray = strayParts(doc);
      return bodiesOf(doc).flatMap((b): Hit[] => {
        const at = { point: b.placed.position };
        if (stray.has(b.placed.id)) return [{ message: `${b.component.reference} is off the board.`, subjects: [ofBody(b)], at }];
        if (kindOf(b.definition) === 'connector' || b.basis === 'estimated' || b.component.doNotPopulate) return [];
        // A hair of slack, for a body drawn flush with the edge.
        const middle = middleOf(b.body);
        const over = b.body.some((p) => !isInside({ x: p.x + (middle.x - p.x) * 0.02, y: p.y + (middle.y - p.y) * 0.02 }, edge));
        return over ? [{ message: `The body of ${b.component.reference} hangs over the board edge.`, subjects: [ofBody(b)], severity: 'warning', assessment: 'heuristic', at }] : [];
      });
    },
  },
  {
    id: 'parts-overlap',
    title: 'Parts overlap',
    domain: 'drc',
    severity: 'error',
    assessment: 'definite',
    heavy: true,
    explanation: 'Compares bodies and courtyards seen from above, on the same side of the board. An overlap of less than 0.01 mm is not counted. Heights are not compared, so a low part under a tall one is reported too. Parts marked as not fitted are left out. It is an error only when both parts state their size. Where a size comes from a drawing or an estimate, the finding is a recommendation.',
    why: 'Two parts cannot be in the same place. When only their courtyards overlap, there may be too little room to place or solder them.',
    remedy: 'Move them apart, or put one on the other side.',
    check: (doc) => {
      const hits: Hit[] = [];
      const bodies = bodiesOf(doc).filter((b) => !b.component.doNotPopulate );
      // One pad and no known size is a test point or a mark, with nothing standing on it. It may still ask for room.
      const hasBody = (b: Body) => !(b.basis === 'estimated' && b.footprint.pads.length < 2);
      const shapeOf = (b: Body) => [...b.body, ...(b.courtyard?.hull ?? [])];
      nearPairs(bodies, (b) => boxOf(shapeOf(b))!, 0, (a, b) => {
        if (a.placed.side !== b.placed.side) return;
        const names = `${a.component.reference} and ${b.component.reference}`;
        const subjects = [ofBody(a), ofBody(b)];
        const at = { point: { x: Math.round((middleOf(a.body).x + middleOf(b.body).x) / 2), y: Math.round((middleOf(a.body).y + middleOf(b.body).y) / 2) } };
        const depth = hasBody(a) && hasBody(b) ? overlapDepth(a.body, b.body) : 0;
        const guessed = a.basis === 'estimated' || b.basis === 'estimated';
        if (depth > 10_000 && !guessed) {
          const stated = a.basis === 'stated' && b.basis === 'stated';
          // A drawing may show a board or shield that sits above its neighbours. Stated dimensions are the part itself.
          hits.push({ message: `${names} overlap by ${mmOf(depth)}${stated ? '' : ', going by the bodies their footprints draw'}.`, subjects, at, ...(!stated && { severity: 'warning' as const, assessment: 'heuristic' as const }) });
          return;
        }
        const [p, q] = [a.courtyard, b.courtyard];
        const yards = p && q ? overlapDepth(p.hull, q.hull) : 0;
        // The hulls say how far at most. Whether the shapes themselves meet is another question when they have inward corners.
        const meet = p && q && yards > 0 && areasOverlap(p.outline, q.outline);
        if (p && q && meet && yards > 10_000) {
          const plain = p.outline.length === p.hull.length && q.outline.length === q.hull.length;
          if (p.exact && q.exact) hits.push({ message: `The courtyards of ${names} overlap${plain ? ` by ${mmOf(yards)}` : ''}.`, subjects, at, severity: 'warning' });
          else hits.push({ message: `The room that ${names} ask for may overlap. Not every courtyard here is drawn as one closed shape.`, subjects, at, severity: 'warning', assessment: 'heuristic' });
        }
        else if (depth > 10_000 && !(p && q)) hits.push({ message: `${names} seem to overlap. The size of ${[a, b].filter((x) => x.basis === 'estimated').map((x) => x.component.reference).join(' and ')} is estimated from its pads.`, subjects, at, severity: 'warning', assessment: 'heuristic' });
      });
      return hits;
    },
  },
  {
    id: 'zones-overlap',
    title: 'Copper areas overlap',
    domain: 'drc',
    severity: 'warning',
    assessment: 'definite',
    explanation: 'Compares the outlines of copper areas of different nets on one layer. Which one gives way is not stated in the project, so the finding stands even where the overlap is meant.',
    why: 'If both areas were filled as drawn, they would join two nets.',
    remedy: 'Draw the outlines so they do not overlap.',
    check: (doc) => {
      const hits: Hit[] = [];
      const names = namesOf(doc);
      const zones = doc.pcb.zones.filter((z) => z.outline.length >= 3);
      zones.forEach((a, i) => {
        for (const b of zones.slice(i + 1)) {
          if (a.netId === b.netId || a.layerId !== b.layerId) continue;
          const [p, q] = [boxOf(a.outline)!, boxOf(b.outline)!];
          if (p.minX > q.maxX || q.minX > p.maxX || p.minY > q.maxY || q.minY > p.maxY) continue;
          const point = areasOverlap(a.outline, b.outline);
          if (!point) continue;
          const [one, two] = [names.get(a.netId) ?? 'one', names.get(b.netId) ?? 'another'];
          hits.push({
            message: `The ${one} and ${two} copper areas overlap.`,
            subjects: [{ kind: 'item', id: a.id, label: `${one} area` }, { kind: 'item', id: b.id, label: `${two} area` }, { kind: 'net', id: a.netId, label: one }, { kind: 'net', id: b.netId, label: two }],
            at: { point, layerId: a.layerId },
          });
        }
      });
      return hits;
    },
  },
  {
    id: 'zone-crosses-edge',
    title: 'Copper area crosses the edge',
    domain: 'drc',
    severity: 'info',
    assessment: 'definite',
    explanation: 'Compares the outline of each copper area with the board edge, before its corners are rounded or cut. Drawing an area past the edge is common, because most tools trim it.',
    why: 'If it were not trimmed, copper would reach the cut edge.',
    remedy: 'Draw the area inside the board, or check that it is trimmed before you order.',
    check: (doc) => {
      // Before its corners are cut: an area drawn to a square corner that is then rounded is no surprise.
      const edge = doc.pcb.outline;
      if (edge.length < 3) return [];
      return doc.pcb.zones.flatMap((z): Hit[] => {
        const out = z.outline.length >= 3 ? z.outline.find((p) => !isInside(p, edge) && outlineDistance([p], edge) > 1000) : undefined;
        if (!out) return [];
        const name = namesOf(doc).get(z.netId) ?? 'A';
        return [{ message: `The ${name} copper area reaches past the board edge.`, subjects: [{ kind: 'item', id: z.id, label: `${name} area` }, { kind: 'net', id: z.netId, label: name }], at: { point: out, layerId: z.layerId } }];
      });
    },
  },
  {
    id: 'outside-profile',
    title: 'Board does not suit the profile',
    domain: 'drc',
    severity: 'error',
    assessment: 'definite',
    explanation: 'Compares the number of copper layers and the board’s size with the chosen manufacturing profile.',
    why: 'The factory service you chose would not make this board as it is.',
    remedy: 'Choose another profile, or change the board.',
    check: (doc) => {
      const { profile } = doc.guardrails;
      if (!profile) return [];
      const hits: Hit[] = [];
      const say = (message: string) => hits.push({ message, subjects: [{ kind: 'item', id: 'profile', label: profile.name }] });
      const count = countCopperLayers(doc.pcb);
      if (profile.copperLayers && !profile.copperLayers.includes(count)) say(`The board has ${count} copper layers, and ${profile.name} is for ${profile.copperLayers.join(' or ')}.`);
      const box = boxOf(doc.pcb.outline);
      if (box && doc.pcb.outline.length >= 3) {
        const [short, long] = [box.maxX - box.minX, box.maxY - box.minY].sort((a, b) => a - b) as [number, number];
        const size = `The board is ${mmOf(short)} by ${mmOf(long)}`;
        if (profile.smallest && (short < profile.smallest.width || long < profile.smallest.height)) say(`${size}, and the smallest for ${profile.name} is ${mmOf(profile.smallest.width)} by ${mmOf(profile.smallest.height)}.`);
        if (profile.largest && (short > profile.largest.width || long > profile.largest.height)) say(`${size}, and the largest for ${profile.name} is ${mmOf(profile.largest.width)} by ${mmOf(profile.largest.height)}.`);
      }
      return hits;
    },
  },
  {
    id: 'not-routed',
    title: 'Connections with no copper yet',
    domain: 'drc',
    severity: 'info',
    assessment: 'definite',
    heavy: true,
    explanation: 'Counts connections between placed pads that no track or via joins, and that no copper area could join either. Those that depend on a copper area are counted apart.',
    why: 'A board made now would leave these connections open.',
    remedy: 'Add the missing tracks, or place the board in KiCad and route it there.',
    check: (doc) => linksHit(doc, routingOf(doc).open, (n) => `${n} ${n === 1 ? 'connection is' : 'connections are'} not routed yet.`),
  },
  {
    id: 'joined-by-area',
    title: 'Connections that depend on a copper area',
    domain: 'drc',
    severity: 'info',
    assessment: 'unverified',
    heavy: true,
    explanation: 'Counts connections that no track or via completes and that only the outline of a copper area seems to join. The fill inside the outline is not worked out, so this shows neither that they are joined nor that they are open.',
    why: 'Tracks and gaps can cut a fill into pieces or keep it away from a pad. The connection would then be open, although the outline covers it.',
    remedy: 'Fill the areas and run the board checks in KiCad, or join these with tracks.',
    check: (doc) => linksHit(doc, routingOf(doc).unproven, (n) => `${n} ${n === 1 ? 'connection depends' : 'connections depend'} on a copper area whose fill is not worked out, so ${n === 1 ? 'it is' : 'they are'} not confirmed.`),
  },
  {
    id: 'track-current',
    title: 'Track may be too narrow for its current',
    domain: 'drc',
    severity: 'warning',
    assessment: 'heuristic',
    explanation: 'Uses the current you entered for the net and the IPC-2221 formula, for a rise of 20 °C. The formula is an old, rough estimate. It ignores copper areas, vias, nearby heat and airflow.',
    why: 'A track with too much current heats up. It can lift, discolour the board or burn through.',
    remedy: 'Make the track wider, use a copper area, or correct the net’s expected current.',
    check: (doc) => {
      const loaded = doc.connectivity.nets.filter((n) => (n.maxCurrent ?? 0) > 0);
      if (!loaded.length) return [];
      const stack = stackupOf(doc.pcb);
      const coppers = doc.pcb.layers.filter((l) => l.kind === 'copper').map((l) => l.id);
      const tracksOf = Map.groupBy(doc.pcb.tracks, (t) => t.netId);
      return loaded.flatMap((net): Hit[] => {
        const worst = (tracksOf.get(net.id) ?? [])
          .filter((t) => coppers.includes(t.layerId))
          .map((track) => {
            const i = coppers.indexOf(track.layerId);
            const outer = i === 0 || i === coppers.length - 1;
            const squareMils = (track.width / 25_400) * (stack.copper[i]! / 25_400);
            return { track, carries: (outer ? 0.048 : 0.024) * 20 ** 0.44 * squareMils ** 0.725 };
          })
          .sort((a, b) => a.carries - b.carries)[0];
        if (!worst || worst.carries >= net.maxCurrent!) return [];
        const amps = (a: number) => `${Number(a.toPrecision(2))} A`;
        return [
          {
            message: `${net.name} is expected to carry ${amps(net.maxCurrent!)}, and its narrowest track, ${mmOf(worst.track.width)}, suits about ${amps(worst.carries)}.${stack.stated ? '' : ' The copper’s thickness is assumed.'}`,
            subjects: [{ kind: 'track', id: worst.track.id, label: net.name }, { kind: 'net', id: net.id, label: net.name }],
          },
        ];
      });
    },
  },
];
