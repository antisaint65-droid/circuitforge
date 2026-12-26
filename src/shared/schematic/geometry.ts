import type { ComponentDefinition, ComponentInstance } from '../components/model';
import type { Point } from '../core/geometry';
import { mm } from '../core/units';
import { makeBoxSymbol } from '../library/makers';
import { rotate } from '../pcb/copper';
import type { ProjectDocument } from '../project/model';
import type { SymbolShape } from '../shapes/model';
import type { NetLabel, PlacedSymbol, Schematic, SchematicSheet, Wire, WireEnd } from './model';

/** Where things are on a sheet. Nothing here decides what is connected. */

/** 50 mil: wire ends of KiCad's and this app's symbols all land on it. */
export const SHEET_GRID = mm(1.27);
export const snap = ({ x, y }: Point, grid = SHEET_GRID): Point => ({ x: Math.round(x / grid) * grid || 0, y: Math.round(y / grid) * grid || 0 });

const drawnBoxes = new WeakMap<ComponentDefinition, SymbolShape>();
/** The part's own symbol, or a plain box with its pins when it has none. */
export function symbolFor(doc: Pick<ProjectDocument, 'shapes'>, definition: ComponentDefinition): SymbolShape {
  const own = doc.shapes.symbols.find((s) => s.id === definition.symbolRef);
  if (own) return own;
  const known = drawnBoxes.get(definition);
  if (known) return known;
  const box: SymbolShape = { id: `box-${definition.id}`, version: 1, name: definition.name, source: 'builtin', ...makeBoxSymbol(definition.pins) };
  drawnBoxes.set(definition, box);
  return box;
}
export const unitCount = (shape: SymbolShape): number => Math.max(1, shape.unitNames?.length ?? 1, ...shape.pins.map((p) => p.unit), ...(shape.graphics ?? []).map((g) => g.unit ?? 1));

type Placing = Pick<PlacedSymbol, 'position' | 'rotation' | 'mirrored'>;
const turned = (placed: Pick<Placing, 'rotation' | 'mirrored'>, p: Point): Point => {
  const { x, y } = rotate({ x: placed.mirrored ? -p.x : p.x, y: p.y }, placed.rotation);
  return { x: Math.round(x) || 0, y: Math.round(y) || 0 };
};
/** From a symbol's own drawing to the sheet. */
export function toSheet(placed: Placing, p: Point): Point {
  const t = turned(placed, p);
  return { x: t.x + placed.position.x, y: t.y + placed.position.y };
}

const OUTWARD = { left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 } } as const;
export interface PinSpot {
  pinId: string;
  position: Point;
  /** Away from the body, where a wire would leave. */
  out: Point;
}
export const pinSpots = (placed: PlacedSymbol, shape: SymbolShape): PinSpot[] =>
  shape.pins.filter((p) => p.unit === placed.unit).map((p) => ({ pinId: p.pinId, position: toSheet(placed, p.position), out: turned(placed, OUTWARD[p.side]) }));

const SIDES = ['left', 'right', 'top', 'bottom'] as const;
const turnedShapes = new WeakMap<SymbolShape, Map<string, SymbolShape>>();
/** The same drawing as it looks once turned, so its text can stay upright. */
export function turnedShape(shape: SymbolShape, placed: Pick<Placing, 'rotation' | 'mirrored'>): SymbolShape {
  if (!placed.rotation && !placed.mirrored) return shape;
  let known = turnedShapes.get(shape);
  if (!known) turnedShapes.set(shape, (known = new Map()));
  const key = `${placed.rotation}/${placed.mirrored}`;
  let result = known.get(key);
  if (!result) {
    const side = (from: SymbolShape['pins'][number]['side']) => {
      const out = turned(placed, OUTWARD[from]);
      return SIDES.find((s) => OUTWARD[s].x === out.x && OUTWARD[s].y === out.y)!;
    };
    result = {
      ...shape,
      pins: shape.pins.map((p) => ({ ...p, position: turned(placed, p.position), side: side(p.side) })),
      ...(shape.graphics && { graphics: shape.graphics.map((g) => ({ ...g, points: g.points.map((p) => turned(placed, p)), ...(g.kind === 'text' && { rotation: ((g.rotation ?? 0) + placed.rotation) % 180 }) })) }),
    };
    known.set(key, result);
  }
  return result;
}

/** Lookups for one version of a project. Drawing and checking ask the same questions many times. */
export interface SheetIndex {
  component(id: string): ComponentInstance | undefined;
  definition(componentId: string): ComponentDefinition | undefined;
  shape(componentId: string): SymbolShape | undefined;
}
const indexes = new WeakMap<object, WeakMap<object, WeakMap<object, SheetIndex>>>();
export function sheetIndex(doc: Pick<ProjectDocument, 'components' | 'definitions' | 'shapes'>): SheetIndex {
  let byDefinitions = indexes.get(doc.components);
  if (!byDefinitions) indexes.set(doc.components, (byDefinitions = new WeakMap()));
  let byShapes = byDefinitions.get(doc.definitions);
  if (!byShapes) byDefinitions.set(doc.definitions, (byShapes = new WeakMap()));
  const known = byShapes.get(doc.shapes);
  if (known) return known;
  const components = new Map(doc.components.map((c) => [c.id, c]));
  const definitions = new Map(doc.definitions.map((d) => [d.id, d]));
  const symbols = new Map(doc.shapes.symbols.map((s) => [s.id, s]));
  const index: SheetIndex = {
    component: (id) => components.get(id),
    definition: (id) => definitions.get(components.get(id)?.definitionId ?? ''),
    shape(id) {
      const definition = index.definition(id);
      return definition && (symbols.get(definition.symbolRef ?? '') ?? symbolFor(doc, definition));
    },
  };
  byShapes.set(doc.shapes, index);
  return index;
}

export interface PortSpot {
  id: string;
  netId: string;
  position: Point;
  side: NonNullable<NetLabel['port']>['side'];
  out: Point;
}
/** Where a sheet's connections sit on its block. */
export function portSpots(child: SchematicSheet): PortSpot[] {
  const { block } = child;
  if (!block) return [];
  const { x, y } = block.position;
  return child.labels.flatMap((l) => {
    if (l.scope !== 'sheet' || !l.port) return [];
    const { side, offset } = l.port;
    const position = side === 'left' || side === 'right' ? { x: side === 'left' ? x : x + block.width, y: y + offset } : { x: x + offset, y: side === 'top' ? y : y + block.height };
    return [{ id: l.id, netId: l.netId, side, position, out: OUTWARD[side] }];
  });
}

/** Where a wire's end is, and which way it should leave. Null when what it was joined to is not drawn. */
export function endSpot(doc: ProjectDocument, sheet: SchematicSheet, end: WireEnd): { position: Point; out?: Point } | null {
  if (end.kind === 'pin') {
    const placed = sheet.symbols.find((s) => s.id === end.id);
    const shape = placed && sheetIndex(doc).shape(placed.componentId);
    return (shape && pinSpots(placed, shape).find((p) => p.pinId === end.pinId)) ?? null;
  }
  if (end.kind === 'port') {
    const spot = doc.schematic.sheets.filter((s) => s.parentId === sheet.id).flatMap(portSpots).find((p) => p.id === end.id);
    return spot ?? null;
  }
  const list = end.kind === 'junction' ? sheet.junctions : end.kind === 'power' ? sheet.powers : sheet.labels;
  const found = list?.find((item) => item.id === end.id);
  return found ? { position: found.position } : null;
}

const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y;
/** Drops repeated points and points in the middle of a straight run. */
export function tidy(points: readonly Point[]): Point[] {
  const out: Point[] = [];
  for (const p of points) {
    if (out.length && same(out.at(-1)!, p)) continue;
    const [a, b] = [out.at(-2), out.at(-1)];
    if (a && b && ((a.x === b.x && b.x === p.x && b.y > Math.min(a.y, p.y) && b.y < Math.max(a.y, p.y)) || (a.y === b.y && b.y === p.y && b.x > Math.min(a.x, p.x) && b.x < Math.max(a.x, p.x)))) out.pop();
    out.push(p);
  }
  return out.length > 1 ? out : [points[0]!, points.at(-1)!];
}

/** A neat right-angled path. `out` says which way each end faces, when it matters. */
export function route(from: { position: Point; out?: Point }, to: { position: Point; out?: Point }, via: readonly Point[] = []): Point[] {
  const [a, b] = [from.position, to.position];
  if (via.length) {
    const points = [a];
    for (const next of [...via, b]) {
      const last = points.at(-1)!;
      // Leaves a pin the way it faces, then turns once for each bend.
      if (last.x !== next.x && last.y !== next.y) points.push(points.length === 1 && from.out?.y ? { x: last.x, y: next.y } : { x: next.x, y: last.y });
      points.push(next);
    }
    return tidy(points);
  }
  if (a.x === b.x || a.y === b.y) return [a, b];
  const [aSideways, bSideways] = [from.out ? from.out.x !== 0 : null, to.out ? to.out.x !== 0 : null];
  const half = (m: number, n: number) => Math.round((m + n) / 2 / SHEET_GRID) * SHEET_GRID;
  if (aSideways === true && bSideways === true) return tidy([a, { x: half(a.x, b.x), y: a.y }, { x: half(a.x, b.x), y: b.y }, b]);
  if (aSideways === false && bSideways === false) return tidy([a, { x: a.x, y: half(a.y, b.y) }, { x: b.x, y: half(a.y, b.y) }, b]);
  const sidewaysFirst = aSideways ?? (bSideways === null ? Math.abs(b.x - a.x) >= Math.abs(b.y - a.y) : !bSideways);
  return [a, sidewaysFirst ? { x: b.x, y: a.y } : { x: a.x, y: b.y }, b];
}

/** A wire after one or both of its ends moved. Short ones are drawn afresh; longer ones keep the shape someone gave them. */
export function refit(wire: Wire, from: { position: Point; out?: Point }, to: { position: Point; out?: Point }): Point[] {
  const { points } = wire;
  if (points.length && same(points[0]!, from.position) && same(points.at(-1)!, to.position)) return points;
  if (points.length <= 4) return route(from, to);
  const next = points.map((p) => ({ ...p }));
  const pull = (end: number, beside: number, target: Point) => {
    // Slides the neighbouring corner along, so the wire stays square.
    if (next[beside]!.x === next[end]!.x) next[beside]!.x = target.x;
    else next[beside]!.y = target.y;
    next[end] = target;
  };
  pull(0, 1, from.position);
  pull(next.length - 1, next.length - 2, to.position);
  return tidy(next);
}

/** The nearest place on a wire, for joining it part-way. */
export function nearestOnWire(points: readonly Point[], p: Point): { at: Point; leg: number; far: number } {
  let best = { at: points[0]!, leg: 0, far: Infinity };
  for (let i = 0; i + 1 < points.length; i++) {
    const [a, b] = [points[i]!, points[i + 1]!];
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const t = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    const at = { x: Math.round(a.x + t * dx), y: Math.round(a.y + t * dy) };
    const far = Math.hypot(p.x - at.x, p.y - at.y);
    if (far < best.far) best = { at, leg: i, far };
  }
  return best;
}

/** Redraws wires whose ends may have moved. A wire whose end can no longer be found on the drawing is dropped; its net is not touched. */
export function refitted(doc: ProjectDocument, only?: ReadonlySet<string>): Schematic {
  let changedAny = false;
  const sheets = doc.schematic.sheets.map((sheet) => {
    let changed = false;
    const wires = sheet.wires.flatMap((wire): Wire[] => {
      if (!wire.from || !wire.to || (only && !only.has(wire.from.id) && !only.has(wire.to.id))) return [wire];
      const [from, to] = [endSpot(doc, sheet, wire.from), endSpot(doc, sheet, wire.to)];
      const points = from && to && refit(wire, from, to);
      if (points === wire.points) return [wire];
      changed = true;
      return points ? [{ ...wire, points }] : [];
    });
    changedAny ||= changed;
    return changed ? { ...sheet, wires } : sheet;
  });
  return changedAny ? { ...doc.schematic, sheets } : doc.schematic;
}

/** Shifts things on a sheet, blocks of inner sheets included, and brings their wires along. Also draws a move before it is made. */
export function moveDrawing(doc: ProjectDocument, sheetId: string, ids: ReadonlySet<string>, by: Point): Schematic {
  const to = <T extends { id: string; position: Point }>(item: T): T => (ids.has(item.id) ? { ...item, position: { x: item.position.x + by.x, y: item.position.y + by.y } } : item);
  const moved = new Set(ids);
  const sheets = doc.schematic.sheets.map((s) => {
    if (s.id === sheetId) return { ...s, symbols: s.symbols.map(to), labels: s.labels.map(to), ...(s.powers && { powers: s.powers.map(to) }), ...(s.junctions && { junctions: s.junctions.map(to) }) };
    if (s.parentId !== sheetId || !s.block || !ids.has(s.id)) return s;
    for (const l of s.labels) moved.add(l.id);
    return { ...s, block: { ...s.block, position: { x: s.block.position.x + by.x, y: s.block.position.y + by.y } } };
  });
  return refitted({ ...doc, schematic: { ...doc.schematic, sheets } }, moved);
}
