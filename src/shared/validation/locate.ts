import type { Point } from '../core/geometry';
import type { ProjectDocument } from '../project/model';
import type { Finding, Place, Subject } from './model';

/**
 * Turns what a finding is about into somewhere to go: one spot on a sheet and
 * one on the board, where they exist. It looks things up and judges nothing.
 */
export function createLocator(doc: ProjectDocument): (finding: Finding) => Finding {
  const { schematic, pcb, connectivity, components } = doc;
  let maps: ReturnType<typeof build> | null = null;
  const build = () => {
    const first = <K, V>(rows: Iterable<readonly [K, V]>) => {
      const map = new Map<K, V>();
      for (const [k, v] of rows) if (!map.has(k)) map.set(k, v);
      return map;
    };
    const spots = schematic.sheets.flatMap((sheet) => {
      const spot = (at: Point, more: { symbolId?: string } = {}): Place => ({ view: 'schematic', sheetId: sheet.id, sheet: sheet.name, at, ...more });
      return [
        ...sheet.symbols.map((s) => ({ id: s.id, componentId: s.componentId, netId: null, place: spot(s.position, { symbolId: s.id }) })),
        ...[...sheet.labels, ...(sheet.powers ?? []), ...(sheet.junctions ?? [])].map((x) => ({ id: x.id, componentId: null, netId: x.netId, place: spot(x.position) })),
        ...sheet.wires.flatMap((w) => (w.points.length ? [{ id: w.id, componentId: null, netId: w.netId, place: spot(w.points[Math.floor((w.points.length - 1) / 2)]!) }] : [])),
      ];
    });
    const layers = new Map(pcb.layers.map((l) => [l.id, l.name]));
    const copper = [
      ...pcb.tracks.map((t) => ({ id: t.id, netId: t.netId, at: { x: (t.start.x + t.end.x) / 2, y: (t.start.y + t.end.y) / 2 }, layerId: t.layerId as string | undefined })),
      ...pcb.vias.map((v) => ({ id: v.id, netId: v.netId, at: v.position, layerId: undefined })),
      ...pcb.zones.flatMap((z) => (z.outline[0] ? [{ id: z.id, netId: z.netId, at: z.outline[0], layerId: z.layerId as string | undefined }] : [])),
    ];
    return {
      layers,
      component: new Map(components.map((c) => [c.id, c])),
      net: new Map(connectivity.nets.map((n) => [n.id, n])),
      netOfPin: new Map(connectivity.nets.flatMap((n) => n.pins.map((p) => [`${p.componentId}/${p.pinId}`, n] as const))),
      drawn: new Map(spots.map((s) => [s.id, s.place])),
      drawnPart: first(spots.flatMap((s) => (s.componentId ? [[s.componentId, s.place] as const] : []))),
      drawnNet: first(spots.flatMap((s) => (s.netId ? [[s.netId, s.place] as const] : []))),
      copper: new Map(copper.map((c) => [c.id, c])),
      copperNet: first(copper.map((c) => [c.netId, c] as const)),
      placed: new Map(pcb.footprints.map((f) => [f.componentId, f])),
      placement: new Map(pcb.footprints.map((f) => [f.id, f])),
      holes: new Map(doc.mechanical.mountingHoles.map((h) => [h.id, h.position])),
    };
  };

  return (finding) => {
    const m = (maps ??= build());
    const parts = new Map<string, Subject>();
    const nets = new Map<string, Subject>();
    const addPart = (id: string | undefined) => {
      const c = id === undefined ? undefined : m.component.get(id);
      if (c) parts.set(c.id, { kind: 'component', id: c.id, label: c.reference });
    };
    const addNet = (id: string | null | undefined) => {
      const n = id ? m.net.get(id) : undefined;
      if (n) nets.set(n.id, { kind: 'net', id: n.id, label: n.name });
    };
    let sheet: Place | undefined;
    let board: Place | undefined = finding.places?.find((p) => p.view === 'board');
    const onBoard = (at: Point, layerId?: string, componentId?: string): Place => ({ view: 'board', at, ...(layerId !== undefined && { layerId }), ...(componentId !== undefined && { componentId }) });
    const partPlace = (id: string) => {
      const f = m.placed.get(id);
      return f && onBoard(f.position, undefined, id);
    };
    for (const s of finding.subjects) {
      switch (s.kind) {
        case 'component':
          addPart(s.id);
          sheet ??= m.drawnPart.get(s.id);
          board ??= partPlace(s.id);
          break;
        case 'net': {
          addNet(s.id);
          const net = m.net.get(s.id);
          const pin = net?.pins.find((p) => m.component.has(p.componentId));
          sheet ??= m.drawnNet.get(s.id) ?? (pin && m.drawnPart.get(pin.componentId));
          const copper = m.copperNet.get(s.id);
          board ??= copper ? onBoard(copper.at, copper.layerId) : pin && partPlace(pin.componentId);
          break;
        }
        case 'pad': {
          const f = m.placement.get(s.id.split('/')[0]!);
          addPart(f?.componentId);
          if (f) {
            sheet ??= m.drawnPart.get(f.componentId);
            board ??= onBoard(f.position, undefined, f.componentId);
          }
          break;
        }
        case 'definition':
          for (const c of components) if (c.definitionId === s.id) addPart(c.id);
          break;
        default: {
          const copper = m.copper.get(s.id);
          if (copper) {
            addNet(copper.netId);
            sheet ??= m.drawnNet.get(copper.netId);
            board ??= onBoard(copper.at, copper.layerId);
          }
          sheet ??= m.drawn.get(s.id);
          const hole = m.holes.get(s.id);
          if (hole) board ??= onBoard(hole);
          const placement = m.placement.get(s.id);
          if (placement) {
            addPart(placement.componentId);
            board ??= onBoard(placement.position, undefined, placement.componentId);
          }
        }
      }
    }
    const [part] = parts.keys();
    if (part !== undefined) {
      sheet ??= m.drawnPart.get(part);
      board ??= partPlace(part);
    }
    if (board?.view === 'board' && board.layerId !== undefined) board = { ...board, layer: m.layers.get(board.layerId) ?? board.layerId };
    return { ...finding, affects: { components: [...parts.values()], nets: [...nets.values()] }, places: [sheet, board].filter((p) => p !== undefined) };
  };
}
