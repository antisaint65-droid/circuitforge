import type { Component, ComponentDefinition } from '@/shared/engineering/models';
import { footprintRefOf, packageOf } from '@/shared/components/packages';
import type { Point } from '@/shared/core/geometry';
import { mm } from '@/shared/core/units';
import { boxOf, type Box, isInside, rectangleOutline } from '@/shared/pcb/board';
import { placePoint } from '@/shared/pcb/copper';
import type { ProjectDocument } from '@/shared/project/model';
import type { Footprint } from '@/shared/shapes/model';
import { describePackage } from './packageShape';

/** The room a part takes on the board, pads and body together, from its own middle. */
export function roomOf(definition: ComponentDefinition, footprint: Footprint, packageId?: string): Box {
  const shape = describePackage(definition, packageOf(definition, packageId), footprint);
  const edges = [...shape.leads.map((l) => [l.x, l.y, l.width, l.height] as const), [shape.x, shape.y, shape.width, shape.depth] as const];
  return boxOf(edges.flatMap(([x, y, w, h]) => [{ x: mm(x - w / 2), y: mm(y - h / 2) }, { x: mm(x + w / 2), y: mm(y + h / 2) }]))!;
}
const corners = (b: Box): Point[] => [{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.minY }, { x: b.maxX, y: b.maxY }, { x: b.minX, y: b.maxY }];

const footprintOf = (doc: ProjectDocument, component: Component) => {
  const definition = doc.definitions.find((d) => d.id === component.definitionId);
  const footprint = definition && doc.shapes.footprints.find((f) => f.id === footprintRefOf(definition, component));
  return definition && footprint ? { definition, footprint } : null;
};

/** Parts in the project that are not on the board, and whether they could be. */
export function waitingParts(doc: ProjectDocument): { component: Component; definition: ComponentDefinition | undefined; footprint: Footprint | null }[] {
  const placed = new Set(doc.pcb.footprints.map((f) => f.componentId));
  return doc.components
    .filter((c) => !placed.has(c.id))
    .map((component) => ({ component, definition: doc.definitions.find((d) => d.id === component.definitionId), footprint: footprintOf(doc, component)?.footprint ?? null }));
}

/**
 * Finds empty board for new parts, working from the top left. It only avoids
 * other parts on the front. It is somewhere to start, not a judged layout.
 */
export function findRoom(doc: ProjectDocument, rooms: readonly Box[], grid = mm(0.5)): Point[] {
  const gap = mm(1);
  const taken = doc.pcb.footprints.flatMap((placement) => {
    const component = doc.components.find((c) => c.id === placement.componentId);
    const found = component && footprintOf(doc, component);
    return found && placement.side === 'front' ? [boxOf(corners(roomOf(found.definition, found.footprint, component.packageId)).map((p) => placePoint(placement, p)))!] : [];
  });
  for (const h of doc.mechanical.mountingHoles) taken.push({ minX: h.position.x - h.diameter / 2, maxX: h.position.x + h.diameter / 2, minY: h.position.y - h.diameter / 2, maxY: h.position.y + h.diameter / 2 });
  const { outline } = doc.pcb;
  const board = outline.length >= 3 ? boxOf(outline)! : null;
  const up = (v: number) => Math.ceil(v / grid) * grid;
  return rooms.map((room) => {
    const at = (p: Point): Box => ({ minX: p.x + room.minX, maxX: p.x + room.maxX, minY: p.y + room.minY, maxY: p.y + room.maxY });
    const free = (box: Box) => !taken.some((t) => box.minX < t.maxX + gap && box.maxX > t.minX - gap && box.minY < t.maxY + gap && box.maxY > t.minY - gap);
    const settle = (p: Point) => {
      taken.push(at(p));
      return p;
    };
    if (board) {
      const step = Math.max(grid, up(Math.max(board.maxX - board.minX, board.maxY - board.minY) / 80));
      for (let y = up(board.minY + gap - room.minY); y + room.maxY <= board.maxY - gap; y += step) {
        for (let x = up(board.minX + gap - room.minX); x + room.maxX <= board.maxX - gap; x += step) {
          const box = at({ x, y });
          if (free(box) && corners(box).every((c) => isInside(c, outline))) return settle({ x, y });
        }
      }
    }
    // No room, or no board yet: a row to the right of everything else.
    const right = Math.max(board?.maxX ?? 0, ...taken.map((t) => t.maxX));
    return settle({ x: up(right + 2 * gap - room.minX), y: up((board?.minY ?? 0) + gap - room.minY) });
  });
}

/** A first outline that goes round whatever is already placed, or a common small board. */
export function firstOutline(doc: ProjectDocument): Point[] {
  const parts = doc.pcb.footprints.flatMap((placement) => {
    const component = doc.components.find((c) => c.id === placement.componentId);
    const found = component && footprintOf(doc, component);
    return found ? corners(roomOf(found.definition, found.footprint, component.packageId)).map((p) => placePoint(placement, p)) : [];
  });
  const around = boxOf([...parts, ...doc.pcb.tracks.flatMap((t) => [t.start, t.end]), ...doc.pcb.vias.map((v) => v.position)]);
  if (!around) return rectangleOutline(mm(50), mm(40));
  const down = (v: number) => Math.floor((v - mm(3)) / mm(1)) * mm(1);
  const up = (v: number) => Math.ceil((v + mm(3)) / mm(1)) * mm(1);
  const [x, y] = [down(around.minX), down(around.minY)];
  return rectangleOutline(up(around.maxX) - x, up(around.maxY) - y, { x, y });
}
