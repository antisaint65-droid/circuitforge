import {
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  EdgesGeometry,
  BoxGeometry,
  ExtrudeGeometry,
  Group,
  InstancedMesh,
  LineBasicMaterial,
  LineDashedMaterial,
  LineSegments,
  type Material,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  type Object3D,
  Path,
  RingGeometry,
  type Raycaster,
  Shape,
  ShapeGeometry,
  type Texture,
  Vector2,
  Vector3,
} from 'three';
import type { Point } from '@/shared/core/geometry';
import { boxOf, cutOutline, isInside, stackupOf } from '@/shared/pcb/board';
import { collectCopper, type Copper } from '@/shared/pcb/copper';
import { DEFAULT_APPEARANCE, type Placement } from '@/shared/pcb/model';
import { minimumFor } from '@/shared/pcb/designRules';
import { type Airwire, routingOf } from '@/shared/pcb/ratsnest';
import type { ProjectDocument } from '@/shared/project/model';
import { type BoardItems, collectItems, contentBox, type PlacedPart } from './boardItems';
import { buildPackage, type PartMaterial } from './packageGeometry';
import { describePackage, ledColor, type PackageShape } from '@/shared/pcb/packageShape';
import { clipTo, dab, dropScratch, erase, fillShape, paintPrint, paintSheet, type Sheet } from './paint';
import { Triangles, type XY } from './solids';

/**
 * The board as Three.js objects, built from the project and nothing else.
 *
 * It never changes the project and keeps no design data of its own: hand it a
 * new document and it draws that. The scene uses millimetres with the middle of
 * the board at the origin, X right, Y up the screen, Z toward the front, and the
 * board's front copper at half its thickness.
 */
export type Quality = 'full' | 'reduced';

export interface LayerLook {
  visible: boolean;
  opacity: number;
}
export interface BoardView {
  layers: Readonly<Record<string, LayerLook>>;
  /** Only this layer is drawn. */
  solo: string | null;
  /** 0 is a real board. 1 is fully apart. */
  exploded: number;
  substrate: number;
  parts: number;
  airwires: boolean;
  /** Connections that only a copper area's outline seems to join. */
  unproven: boolean;
  netId: string | null;
}
export type Target = { kind: 'part'; componentId: string } | { kind: 'net'; netId: string } | { kind: 'hole'; holeId: string };
/** A library model, ready to place: board millimetres, already turned and scaled as the part says. */
export type ModelSource = (part: PlacedPart) => Object3D | null;

const MASK = { green: '#00582e', black: '#0c0e10', blue: '#0a2f72', red: '#8a1013', white: '#dfe1da' } as const;
// Real solder mask is a tinted film: copper shows through it as a lighter shade.
const MASK_OPACITY = { green: 0.92, black: 0.96, blue: 0.93, red: 0.92, white: 0.95 } as const;
const FINISH = { enig: ['#e0b04e', 0.28], hasl: ['#cfd2d4', 0.22], lead_free_hasl: ['#bfc4c8', 0.36] } as const;
const COPPER = '#c8743c';
export const ACCENT = '#39c5ff';
/** Copper and mask are far thinner than a screen dot. These gaps keep sheets from flickering through each other. */
const LIFT = { mask: 0.03, print: 0.045, part: 0.035 } as const;
const MOST_REAL_HOLES = { full: 900, reduced: 160 } as const;

const PART_LOOK: Record<PartMaterial, { color: string; metal: number; rough: number; opacity?: number }> = {
  mould: { color: '#1d1f22', metal: 0, rough: 0.62 },
  plastic: { color: '#17181a', metal: 0, rough: 0.5 },
  metal: { color: '#d3d6d8', metal: 1, rough: 0.28 },
  gold: { color: '#e3b757', metal: 1, rough: 0.25 },
  solder: { color: '#b9bec2', metal: 0.9, rough: 0.35 },
  ceramic: { color: '#b98f5c', metal: 0, rough: 0.55 },
  resistor: { color: '#17181b', metal: 0, rough: 0.45 },
  white: { color: '#eeeee8', metal: 0, rough: 0.5 },
  beige: { color: '#cdb48a', metal: 0, rough: 0.55 },
  can: { color: '#3a4250', metal: 0.3, rough: 0.35 },
  ink: { color: '#dfe3e4', metal: 0, rough: 0.8 },
  lens: { color: '#ffffff', metal: 0, rough: 0.12, opacity: 0.78 },
};

/** Everything that holds graphics memory, so all of it can be handed back at once. */
class Bin {
  private readonly items = new Set<{ dispose(): void }>();
  keep<T extends { dispose(): void }>(item: T): T {
    this.items.add(item);
    return item;
  }
  get size(): number {
    return this.items.size;
  }
  empty(): void {
    for (const item of this.items) item.dispose();
    this.items.clear();
  }
}

interface Level {
  object: Object3D;
  /** Counted from the middle of the board; higher is further back. */
  level: number;
  layerId?: string;
  role: 'copper' | 'mask' | 'print' | 'dielectric' | 'parts';
}

interface Drawn {
  part: PlacedPart;
  shape: PackageShape;
  /** What stands for the part: a library model or a generated shape. */
  source: 'model' | 'generated';
}

export class BoardScene {
  readonly root = new Group();
  /** Rebuilt with each new document. */
  private readonly bin = new Bin();
  private readonly selectionBin = new Bin();
  private readonly highlightBin = new Bin();
  private readonly markBin = new Bin();
  private marked: Mesh | null = null;
  /** Generated shapes outlive a rebuild: moving a part must not build it again. */
  private readonly packages = new Map<string, Map<PartMaterial, BufferGeometry>>();
  private readonly partMaterials = new Map<string, MeshStandardMaterial>();
  /** Slow shapes that most edits leave alone: the board with its holes, and each layer's tracks. */
  private readonly lasting = new Map<string, { made: readonly unknown[]; shape: BufferGeometry }>();
  /** What moves together when the board is pulled apart, with its place from the front. */
  private levels: Level[] = [];
  private barrels: Group | null = null;
  private wires: LineSegments | null = null;
  private maybes: LineSegments | null = null;
  private doc: ProjectDocument | null = null;
  private items: BoardItems = { parts: [], shapeless: [], pads: [] };
  private drawn = new Map<string, Drawn>();
  private view: BoardView | null = null;
  private selected: { id: string; group: Group } | null = null;
  private highlighted: { netId: string; copper: Map<string, Mesh>; group: Group } | null = null;
  private center = { x: 0, y: 0 };
  private thickness = 1.6;
  private copperIds: string[] = [];

  constructor(
    private readonly quality: Quality,
    private readonly models: ModelSource = () => null,
  ) {}

  get size(): { width: number; depth: number; thickness: number } {
    const box = this.doc && contentBox(this.doc, this.items);
    return { width: box ? (box.maxX - box.minX) / 1e6 : 60, depth: box ? (box.maxY - box.minY) / 1e6 : 40, thickness: this.thickness };
  }
  /** Geometries, materials and textures held right now. */
  get held(): number {
    return this.bin.size + this.selectionBin.size + this.highlightBin.size + this.markBin.size + this.lasting.size + this.partMaterials.size + [...this.packages.values()].reduce((n, p) => n + p.size, 0);
  }
  /** Distance between neighbouring layers: enough to see between them, whatever the board's size. */
  stepFor(exploded: number): number {
    const { width, depth } = this.size;
    const layers = Math.max(1, this.copperIds.length - 1);
    return exploded * Math.max(1.5, Math.min(9, Math.max(width, depth) / 3 / layers));
  }
  /** From the back parts to the front ones when pulled apart. */
  heightFor(exploded: number): number {
    return this.thickness + 6 + this.stepFor(exploded) * 2 * (this.copperIds.length + 1.4);
  }
  drawnAs(componentId: string): Drawn | null {
    return this.drawn.get(componentId) ?? null;
  }

  toScene({ x, y }: Point): XY {
    return [x / 1e6 - this.center.x, this.center.y - y / 1e6];
  }
  toBoard({ x, y }: { x: number; y: number }): Point {
    return { x: Math.round((x + this.center.x) * 1e6), y: Math.round((this.center.y - y) * 1e6) };
  }

  setProject(doc: ProjectDocument): void {
    const { view, selected } = this;
    this.clear();
    this.doc = doc;
    this.items = collectItems(doc);
    const box = contentBox(doc, this.items);
    // A board that grows to one side should not slide under the person's finger, so the middle is kept on whole millimetres.
    this.center = box ? { x: Math.round((box.minX + box.maxX) / 2e6), y: Math.round((box.minY + box.maxY) / 2e6) } : { x: 0, y: 0 };
    this.thickness = doc.pcb.thickness / 1e6;
    this.copperIds = doc.pcb.layers.filter((l) => l.kind === 'copper').map((l) => l.id);
    this.buildBoard(doc);
    this.buildParts();
    this.buildAirwires(doc);
    if (view) this.setView(view);
    if (selected) this.select(selected.id);
  }

  // ── The board itself ────────────────────────────────────────────────────

  private buildBoard(doc: ProjectDocument): void {
    const { pcb } = doc;
    const { items, quality } = this;
    const stack = stackupOf(pcb);
    const look = pcb.appearance ?? DEFAULT_APPEARANCE;
    const outline = pcb.outline.length >= 3 ? cutOutline(pcb, quality === 'full' ? 10 : 5) : [];
    const steps = quality === 'full' ? 28 : 12;
    const top = this.thickness / 2;
    const middleLevel = (stack.copper.length * 2 - 2) / 2;

    const copper = collectCopper(doc);
    const holes = [
      ...doc.mechanical.mountingHoles.map((h) => ({ center: h.position, width: h.diameter, height: h.diameter, rotation: 0, plated: false, id: h.id as string | null })),
      ...items.pads.flatMap((p) => (p.hole ? [{ ...p.hole, plated: p.pad.plated !== false, id: null }] : [])),
      ...pcb.vias.map((v) => ({ center: v.position, width: v.drill, height: v.drill, rotation: 0, plated: true, id: null })),
    ];

    if (outline.length) {
      const board = new Shape(outline.map((p) => new Vector2(...this.toScene(p))));
      // Triangulating copes only with separate holes inside the edge. The rest are still drawn, as dark plugs.
      const cut: { x: number; y: number; r: number }[] = [];
      const real = holes
        .filter((h) => isInside(h.center, outline))
        .sort((a, b) => b.width * b.height - a.width * a.height)
        .slice(0, MOST_REAL_HOLES[quality])
        .filter((h) => {
          const [x, y] = this.toScene(h.center);
          const r = Math.max(h.width, h.height) / 2e6;
          if (cut.some((c) => Math.hypot(c.x - x, c.y - y) <= c.r + r + 0.01)) return false;
          const clear = outline.every((a, i) => {
            const b = outline[(i + 1) % outline.length]!;
            const [ax, ay] = this.toScene(a);
            const [bx, by] = this.toScene(b);
            const t = Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2 || 1)));
            return Math.hypot(x - ax - t * (bx - ax), y - ay - t * (by - ay)) > r + 0.01;
          });
          if (clear) cut.push({ x, y, r });
          return clear;
        });
      board.holes.push(...real.map((h) => new Path(this.holeOutline(h, h.width > 1e6 ? steps : 10).map((p) => new Vector2(...p)))));
      const slab = this.reuse('board', [pcb.outline, pcb.corners, this.center.x, this.center.y, real.map((h) => [h.center.x, h.center.y, h.width, h.height, h.rotation].join()).join(';')], () => new ExtrudeGeometry(board, { depth: 1, bevelEnabled: false }));
      let z = top;
      stack.dielectrics.forEach((d, i) => {
        z -= stack.copper[i]! / 1e6;
        const material = this.material({ color: d.kind === 'core' ? '#b9a46a' : '#cbbb86', rough: 0.8, side: true });
        const mesh = new Mesh(slab, material);
        const height = d.thickness / 1e6;
        mesh.scale.z = height;
        mesh.position.z = -height / 2;
        mesh.receiveShadow = true;
        this.level(mesh, i * 2 + 1 - middleLevel, z - height / 2, { role: 'dielectric' });
        z -= height;
      });
      this.buildSheets(doc, outline, holes, copper, look);
    }

    let z = top;
    this.copperIds.forEach((layerId, i) => {
      const height = stack.copper[i]! / 1e6;
      const outer = i === 0 ? 1 : i === this.copperIds.length - 1 ? -1 : 0;
      const at = z - height / 2;
      z -= height + (stack.dielectrics[i]?.thickness ?? 0) / 1e6;
      const [bare, plated] = [new Triangles(), new Triangles()];
      const half = Math.max(height / 2, 0.012);
      for (const p of items.pads) {
        if (p.pad.copper === false || p.pad.plated === false) continue;
        if (p.pad.mount === 'smd' ? !(outer && (outer === 1) === (p.side === 'front')) : false) continue;
        const sheet = outer ? plated : bare;
        if (p.hole) sheet.ring(...this.ringOf(p, p.hole, steps), -half, half);
        else sheet.prism(this.grow(p, steps), -half, half);
      }
      const layer = new Group();
      const [color, rough] = outer ? FINISH[look.finish] : ([COPPER, 0.35] as const);
      if (pcb.tracks.some((t) => t.layerId === layerId)) {
        const tracks = this.reuse(`tracks ${layerId}`, [pcb.tracks, this.center.x, this.center.y, half], () => {
          const shapes = new Triangles();
          for (const c of copper) if (c.kind === 'track' && c.layerIds.includes(layerId)) shapes.prism(this.grow(c, steps / 2), -half, half);
          return shapes.build();
        });
        const mesh = new Mesh(tracks, this.material({ color: COPPER, metal: 1, rough: 0.35, side: true }));
        mesh.receiveShadow = quality === 'full';
        layer.add(mesh);
      }
      if (!bare.empty) this.solid(layer, bare, { color: COPPER, metal: 1, rough: 0.35, side: true });
      if (!plated.empty) this.solid(layer, plated, { color, metal: 1, rough, side: true });
      this.addVias(doc, layer, half, steps, outer ? FINISH[look.finish] : [COPPER, 0.35]);
      const pour = this.buildPour(doc, layerId, outline, copper, holes);
      if (pour) layer.add(pour);
      this.level(layer, i * 2 - middleLevel, at, { role: 'copper', layerId });
    });
    this.buildBarrels(holes, steps);
    this.buildHoleTargets(doc, steps);
  }

  /** Via pads repeat in their hundreds, so each size is one shape drawn many times. */
  private addVias(doc: ProjectDocument, layer: Group, half: number, steps: number, [color, rough]: readonly [string, number]): void {
    const sizes = Map.groupBy(doc.pcb.vias, (v) => `${v.diameter}/${v.drill}`);
    for (const vias of sizes.values()) {
      const { diameter, drill } = vias[0]!;
      const ring = new Triangles();
      const at = (r: number) => Array.from({ length: steps }, (_, i): XY => [r * Math.cos((2 * Math.PI * i) / steps), r * Math.sin((2 * Math.PI * i) / steps)]);
      ring.ring(at(diameter / 2e6), at(Math.min(drill, diameter * 0.98) / 2e6), -half, half);
      const mesh = this.instanced(this.bin.keep(ring.build()), this.material({ color, metal: 1, rough, side: true }), vias.length);
      vias.forEach((v, i) => mesh.setMatrixAt(i, new Matrix4().setPosition(...this.toScene(v.position), 0)));
      layer.add(mesh);
    }
  }

  /** The plated tubes that join the layers. They stretch when the board is pulled apart, so a via's whole path stays visible. */
  private buildBarrels(holes: readonly { center: Point; width: number; height: number; rotation: number; plated: boolean }[], steps: number): void {
    const group = new Group();
    const tube = this.bin.keep(new CylinderGeometry(0.5, 0.5, 1, Math.max(10, steps / 2), 1, true).rotateX(Math.PI / 2));
    for (const plated of [true, false]) {
      const some = holes.filter((h) => h.plated === plated);
      if (!some.length) continue;
      const mesh = this.instanced(tube, this.material(plated ? { color: COPPER, metal: 0.9, rough: 0.4, side: true } : { color: '#a39160', rough: 0.9, side: true }), some.length);
      const turn = new Matrix4();
      some.forEach((h, i) => {
        const [x, y] = this.toScene(h.center);
        mesh.setMatrixAt(i, new Matrix4().makeTranslation(x, y, 0).multiply(turn.makeRotationZ((h.rotation * Math.PI) / 180)).multiply(new Matrix4().makeScale(h.width / 1e6, h.height / 1e6, 1)));
      });
      group.add(mesh);
    }
    this.barrels = group;
    this.root.add(group);
  }

  /** Mounting holes can be tapped. An invisible plug catches the ray that would fall through. */
  private buildHoleTargets(doc: ProjectDocument, steps: number): void {
    const material = this.bin.keep(new MeshBasicMaterial({ visible: false }));
    for (const hole of doc.mechanical.mountingHoles) {
      const plug = new Mesh(this.bin.keep(new CylinderGeometry(hole.diameter / 2e6, hole.diameter / 2e6, this.thickness, steps).rotateX(Math.PI / 2)), material);
      plug.position.set(...this.toScene(hole.position), 0);
      plug.userData.target = { kind: 'hole', holeId: hole.id } satisfies Target;
      this.root.add(plug);
    }
  }

  private sheet(outline: readonly Point[], sheets: number): Sheet {
    // Many poured layers share the same memory between them.
    const most = this.quality === 'full' ? (sheets > 4 ? 1024 : 2048) : sheets > 4 ? 512 : 1024;
    return { box: boxOf(outline)!, dots: most };
  }
  /** One flat shape the size of the board, solid only where the painting is. */
  private flat(outline: readonly Point[], solid: Texture, look: { color: string; metal?: number; rough: number; opacity?: number }): Mesh {
    const box = boxOf(outline)!;
    const geometry = this.bin.keep(new ShapeGeometry(new Shape(outline.map((p) => new Vector2(...this.toScene(p))))));
    const [w, h] = [(box.maxX - box.minX) / 1e6, (box.maxY - box.minY) / 1e6];
    const [left, up] = this.toScene({ x: box.minX, y: box.minY });
    const at = geometry.getAttribute('position');
    const uv = new Float32Array(at.count * 2);
    // The painting's first row is the board's top edge.
    for (let i = 0; i < at.count; i++) uv.set([(at.getX(i) - left) / w, (up - at.getY(i)) / h], i * 2);
    geometry.setAttribute('uv', new BufferAttribute(uv, 2));
    const material = this.material({ ...look, side: true, sheet: true });
    material.alphaMap = this.bin.keep(solid);
    return new Mesh(geometry, material);
  }

  private buildSheets(doc: ProjectDocument, outline: Point[], holes: readonly { center: Point; width: number; height: number }[], copper: readonly Copper[], look: typeof DEFAULT_APPEARANCE): void {
    const pads = this.items.pads;
    const top = this.thickness / 2;
    const count = doc.pcb.layers.filter((l) => l.kind === 'copper').length;
    const middleLevel = count - 1;
    const sheet = this.sheet(outline, 4);
    const pierce = (pen: CanvasRenderingContext2D) => erase(pen, () => holes.forEach((h) => dab(pen, [h.center], Math.max(h.width, h.height) / 2)));
    for (const side of ['front', 'back'] as const) {
      const sign = side === 'front' ? 1 : -1;
      const maskId = doc.pcb.layers.find((l) => l.kind === 'mask' && l.id.startsWith(side[0]!))?.id;
      const printId = doc.pcb.layers.find((l) => l.kind === 'silkscreen' && l.id.startsWith(side[0]!))?.id;
      const layerId = (side === 'front' ? this.copperIds[0] : this.copperIds.at(-1))!;
      const open = paintSheet(sheet, (pen) => {
        fillShape(pen, outline);
        // Thinner over copper, so tracks and pours show through as they do on a real board.
        erase(pen, () => {
          pen.globalAlpha = 0.36;
          for (const c of copper) if (c.kind !== 'pad' && c.layerIds.includes(layerId)) dab(pen, c.outline, c.radius);
        });
        erase(pen, () => {
          for (const p of pads) {
            if (p.pad.mask === false || (p.pad.mount === 'smd' && p.side !== side)) continue;
            dab(pen, p.outline, p.radius + Math.max(0, p.pad.maskMargin ?? p.part.footprint.maskMargin ?? 50_000));
          }
        });
        pierce(pen);
      });
      if (open && maskId) {
        const mesh = this.flat(outline, open, { color: MASK[look.mask], rough: look.gloss === 'glossy' ? 0.4 : 0.9, opacity: MASK_OPACITY[look.mask] });
        mesh.receiveShadow = true;
        // Seen flat on, a glossy sheet would mirror the whole room and turn grey.
        (mesh.material as MeshStandardMaterial).envMapIntensity = look.gloss === 'glossy' ? 0.3 : 0.12;
        this.level(mesh, sign * -(middleLevel + 1), sign * (top + LIFT.mask), { role: 'mask', layerId: maskId });
      }
      const ink = paintSheet(sheet, (pen) => {
        clipTo(pen, outline);
        paintPrint(pen, this.items, side);
        // Nobody prints on bare pads.
        erase(pen, () => pads.forEach((p) => (p.pad.mount === 'through_hole' || p.side === side) && dab(pen, p.outline, p.radius + 50_000)));
        pierce(pen);
      });
      if (ink && printId) {
        const mesh = this.flat(outline, ink, { color: look.mask === 'white' ? '#1b1d1f' : '#f2f3ee', rough: 0.8 });
        this.level(mesh, sign * -(middleLevel + 1.6), sign * (top + LIFT.print), { role: 'print', layerId: printId });
      }
    }
  }

  /**
   * A preview of the copper a zone would leave: the zone, less a gap around
   * other nets, holes and the board's edge. Real pours also thin the copper
   * around their own pads and drop loose islands. This does neither.
   */
  private buildPour(doc: ProjectDocument, layerId: string, outline: readonly Point[], copper: readonly Copper[], holes: readonly { center: Point; width: number; height: number; plated: boolean }[]): Mesh | null {
    const zones = doc.pcb.zones.filter((z) => z.layerId === layerId && z.outline.length >= 3);
    if (!zones.length || !outline.length) return null;
    const { designRules } = doc.pcb;
    const classes = new Map(doc.connectivity.netClasses.map((c) => [c.id, c]));
    const poured = new Set(doc.pcb.zones.filter((z) => z.outline.length >= 3).map((z) => z.layerId)).size;
    const solid = paintSheet(this.sheet(outline, poured), (pen) => {
      clipTo(pen, outline);
      for (const zone of zones) {
        const net = doc.connectivity.nets.find((n) => n.id === zone.netId);
        const gap = minimumFor('clearance', { netId: zone.netId, netClass: net && classes.get(net.netClassId), layerIds: [layerId] }, doc);
        fillShape(pen, zone.outline);
        erase(pen, () => {
          for (const c of copper) if (c.netId !== zone.netId && c.layerIds.includes(layerId)) dab(pen, c.outline, c.radius + gap);
        });
      }
      erase(pen, () => {
        for (const h of holes) if (!h.plated) dab(pen, [h.center], Math.max(h.width, h.height) / 2 + designRules.minEdgeClearance);
        for (const h of holes) if (h.plated) dab(pen, [h.center], Math.max(h.width, h.height) / 2);
        pen.lineWidth = 2 * designRules.minEdgeClearance;
        pen.beginPath();
        for (const p of outline) pen.lineTo(p.x, p.y);
        pen.closePath();
        pen.stroke();
      });
    });
    if (!solid) return null;
    const mesh = this.flat(outline, solid, { color: COPPER, metal: 1, rough: 0.42 });
    mesh.userData.zones = zones.map((z) => z.netId);
    return mesh;
  }

  // ── Parts ───────────────────────────────────────────────────────────────

  private buildParts(): void {
    const groups = { front: new Group(), back: new Group() };
    const generated = new Map<string, Drawn[]>();
    for (const part of this.items.parts) {
      if (part.component.doNotPopulate) {
        this.drawn.set(part.component.id, { part, shape: describePackage(part.definition, part.package, part.footprint), source: 'generated' });
        continue;
      }
      const shape = describePackage(part.definition, part.package, part.footprint);
      const model = this.models(part);
      const drawn: Drawn = { part, shape, source: model ? 'model' : 'generated' };
      this.drawn.set(part.component.id, drawn);
      if (model) {
        const holder = new Group();
        holder.add(model);
        if (this.quality === 'full') model.traverse((o) => (o.castShadow = o.receiveShadow = true));
        this.place(holder, part.placement);
        holder.userData.target = { kind: 'part', componentId: part.component.id } satisfies Target;
        holder.userData.componentId = part.component.id;
        groups[part.placement.side].add(holder);
      } else {
        const key = `${part.placement.side}|${shape.key}|${shape.kind.startsWith('led') ? ledColor(part.component.value, part.definition.name) : ''}`;
        generated.set(key, [...(generated.get(key) ?? []), drawn]);
      }
    }
    for (const same of generated.values()) {
      const { part, shape } = same[0]!;
      for (const [name, geometry] of this.packageOf(shape)) {
        const mesh = this.instanced(geometry, this.partMaterial(name, part), same.length);
        mesh.castShadow = this.quality === 'full' && name !== 'solder';
        mesh.receiveShadow = this.quality === 'full';
        mesh.userData.parts = same.map((d) => d.part.component.id);
        same.forEach((d, i) => mesh.setMatrixAt(i, this.matrixOf(d.part.placement)));
        groups[part.placement.side].add(mesh);
      }
    }
    const top = this.thickness / 2 + LIFT.part;
    const middleLevel = this.copperIds.length - 1;
    this.level(groups.front, -(middleLevel + 2.4), top, { role: 'parts' });
    this.level(groups.back, middleLevel + 2.4, -top, { role: 'parts' });
  }

  private packageOf(shape: PackageShape): Map<PartMaterial, BufferGeometry> {
    let built = this.packages.get(shape.key);
    if (!built) this.packages.set(shape.key, (built = buildPackage(shape, this.quality === 'full' ? 1 : 0)));
    return built;
  }

  private partMaterial(name: PartMaterial, part: PlacedPart): MeshStandardMaterial {
    const color = name === 'lens' ? ledColor(part.component.value, part.definition.name) : PART_LOOK[name].color;
    const key = `${name}|${color}`;
    let found = this.partMaterials.get(key);
    if (!found) {
      const { metal, rough, opacity = 1 } = PART_LOOK[name];
      // Without surroundings to mirror, bare metal turns black.
      found = new MeshStandardMaterial({ color, metalness: this.quality === 'full' ? metal : metal * 0.35, roughness: rough, side: DoubleSide, transparent: opacity < 1, opacity });
      if (name === 'lens') found.emissive = new Color(color).multiplyScalar(0.18);
      found.userData.opacity = opacity;
      this.partMaterials.set(key, found);
    }
    return found;
  }

  /** Where a part's own shape goes: turned over for the back, turned, then moved. Height comes from its level. */
  private matrixOf({ position, rotation, side }: Pick<Placement, 'position' | 'rotation' | 'side'>): Matrix4 {
    const [x, y] = this.toScene(position);
    const turned = new Matrix4().makeTranslation(x, y, 0).multiply(new Matrix4().makeRotationZ((rotation * Math.PI) / 180));
    return side === 'back' ? turned.multiply(new Matrix4().makeRotationY(Math.PI)) : turned;
  }
  private place(object: Object3D, placement: Pick<Placement, 'position' | 'rotation' | 'side'>): void {
    this.matrixOf(placement).decompose(object.position, object.quaternion, object.scale);
  }

  private buildAirwires(doc: ProjectDocument): void {
    const { open, unproven } = routingOf(doc);
    this.wires = this.linesOf(open, new LineBasicMaterial({ color: '#fff27a', depthTest: false, transparent: true, opacity: 0.9 }));
    // Dashed and in another colour: nobody knows whether these are joined.
    this.maybes = this.linesOf(unproven, new LineDashedMaterial({ color: '#7fd4ff', depthTest: false, transparent: true, opacity: 0.9, dashSize: 0.6, gapSize: 0.5 }));
    this.maybes?.computeLineDistances();
  }
  private linesOf(wires: readonly Airwire[], look: LineBasicMaterial): LineSegments | null {
    this.bin.keep(look);
    if (!wires.length) return null;
    const z = this.thickness / 2 + 0.25;
    const points = wires.flatMap((w) => [...this.toScene(w.from), z, ...this.toScene(w.to), z]);
    const geometry = this.bin.keep(new BufferGeometry());
    geometry.setAttribute('position', new BufferAttribute(Float32Array.from(points), 3));
    const lines = new LineSegments(geometry, look);
    lines.renderOrder = 20;
    lines.raycast = () => undefined;
    this.root.add(lines);
    return lines;
  }

  // ── What the person is looking at ───────────────────────────────────────

  setView(view: BoardView): void {
    this.view = view;
    const { doc } = this;
    if (!doc) return;
    const step = this.stepFor(view.exploded);
    for (const { object, level, layerId, role } of this.levels) {
      object.position.z = (object.userData.z as number) - level * step;
      const look = layerId ? (view.layers[layerId] ?? { visible: true, opacity: 1 }) : { visible: true, opacity: role === 'parts' ? view.parts : view.substrate };
      const alone = view.solo !== null && view.solo !== layerId;
      object.visible = look.visible && look.opacity > 0.01 && !alone;
      object.traverse((o) => {
        // Generated parts share their materials, which are faded once below.
        if (o instanceof Mesh && !o.userData.parts) this.fade(o.material as Material, look.opacity, role === 'dielectric' ? 1 : 0);
      });
    }
    for (const material of this.partMaterials.values()) this.fade(material, view.parts, 0);
    if (this.barrels) {
      const reach = this.thickness + 2 * (this.copperIds.length - 1) * step;
      this.barrels.scale.z = reach;
      const seen = view.solo === null && this.copperIds.some((id) => view.layers[id]?.visible !== false);
      this.barrels.visible = seen;
    }
    if (this.wires) this.wires.visible = view.airwires && view.exploded < 0.02;
    if (this.maybes) this.maybes.visible = view.unproven && view.exploded < 0.02;
    this.highlight(view.netId);
    if (this.selected) this.selected.group.position.z = this.partLevel(this.selected.id);
  }

  private fade(material: Material, opacity: number, order: number): void {
    const own = (material.userData.opacity as number | undefined) ?? 1;
    const next = own * opacity;
    const clear = next < 0.995;
    if (material.transparent !== clear) {
      material.transparent = clear;
      material.needsUpdate = true;
    }
    material.opacity = next;
    // A see-through sheet must not hide what is behind it.
    material.depthWrite = next > 0.6 || order === 0 && next > 0.75;
  }

  private partLevel(componentId: string): number {
    const part = this.drawn.get(componentId)?.part;
    const parts = this.levels.filter((l) => l.role === 'parts');
    return (part?.placement.side === 'back' ? parts[1] : parts[0])?.object.position.z ?? 0;
  }

  /** Lights up every track, pad and via of a net, through anything in front of it. */
  private highlight(netId: string | null): void {
    if (this.highlighted?.netId !== netId) {
      if (this.highlighted) this.root.remove(this.highlighted.group);
      this.highlightBin.empty();
      this.highlighted = null;
      if (netId !== null && this.doc?.connectivity.nets.some((n) => n.id === netId)) {
        const group = new Group();
        const copper = new Map<string, Mesh>();
        const material = this.highlightBin.keep(new MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.85, depthTest: false, depthWrite: false }));
        const mine = collectCopper(this.doc).filter((c) => c.netId === netId);
        for (const layerId of this.copperIds) {
          const shapes = new Triangles();
          for (const c of mine) if (c.layerIds.includes(layerId)) shapes.prism(this.grow(c, 14, 0.04), -0.02, 0.02);
          if (shapes.empty) continue;
          const mesh = new Mesh(this.highlightBin.keep(shapes.build()), material);
          mesh.renderOrder = 15;
          mesh.raycast = () => undefined;
          group.add(mesh);
          copper.set(layerId, mesh);
        }
        this.highlighted = { netId, copper, group };
        this.root.add(group);
      }
    }
    if (!this.highlighted || !this.view) return;
    for (const [layerId, mesh] of this.highlighted.copper) {
      const layer = this.levels.find((l) => l.layerId === layerId && l.role === 'copper');
      mesh.position.z = layer?.object.position.z ?? 0;
      mesh.visible = layer?.object.visible ?? false;
    }
  }

  /** Marks one part, and lets it be dragged about before anything is saved. */
  select(componentId: string | null): void {
    if (this.selected) this.root.remove(this.selected.group);
    this.selectionBin.empty();
    this.selected = null;
    const drawn = componentId === null ? undefined : this.drawn.get(componentId);
    if (!drawn) return;
    const { shape, part } = drawn;
    const reach = [...shape.leads.map((l) => [l.x - l.width / 2, l.y - l.height / 2, l.x + l.width / 2, l.y + l.height / 2] as const), [shape.x - shape.width / 2, shape.y - shape.depth / 2, shape.x + shape.width / 2, shape.y + shape.depth / 2] as const];
    const [x0, y0, x1, y1] = [Math.min(...reach.map((r) => r[0])) - 0.3, Math.min(...reach.map((r) => r[1])) - 0.3, Math.max(...reach.map((r) => r[2])) + 0.3, Math.max(...reach.map((r) => r[3])) + 0.3];
    const box = this.selectionBin.keep(new BoxGeometry(x1 - x0, y1 - y0, shape.height + 0.3).translate((x0 + x1) / 2, -(y0 + y1) / 2, shape.height / 2));
    const body = new Mesh(box, this.selectionBin.keep(new MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.16, depthWrite: false })));
    const frame = new LineSegments(this.selectionBin.keep(new EdgesGeometry(box)), this.selectionBin.keep(new LineBasicMaterial({ color: ACCENT, depthTest: false, transparent: true })));
    frame.renderOrder = body.renderOrder = 18;
    body.userData.target = { kind: 'part', componentId: part.component.id } satisfies Target;
    frame.raycast = () => undefined;
    const group = new Group();
    const holder = new Group();
    holder.add(body, frame);
    this.place(holder, part.placement);
    group.add(holder);
    this.root.add(group);
    this.selected = { id: part.component.id, group };
    group.position.z = this.partLevel(part.component.id);
  }

  /** Rings a spot on both faces of the board. `null` takes the ring away. */
  mark(point: Point | null): void {
    if (this.marked) this.root.remove(this.marked);
    this.markBin.empty();
    this.marked = null;
    if (!point) return;
    const [x, y] = this.toScene(point);
    const ring = new Mesh(this.markBin.keep(new RingGeometry(1.7, 2.1, 40)), this.markBin.keep(new MeshBasicMaterial({ color: '#ffb020', side: DoubleSide, depthTest: false, transparent: true })));
    ring.position.set(x, y, 0);
    ring.renderOrder = 19;
    ring.raycast = () => undefined;
    this.root.add(ring);
    this.marked = ring;
  }

  /** Shows the selected part somewhere else without saving. `null` puts it back. */
  preview(position: Point | null): void {
    const { selected } = this;
    const drawn = selected && this.drawn.get(selected.id);
    if (!selected || !drawn) return;
    const placement = position ? { ...drawn.part.placement, position } : drawn.part.placement;
    this.place(selected.group.children[0]!, placement);
    const matrix = this.matrixOf(placement);
    for (const { object, role } of this.levels) {
      if (role !== 'parts') continue;
      object.traverse((o) => {
        if (o.userData.componentId === selected.id) this.place(o, placement);
        const at = (o.userData.parts as string[] | undefined)?.indexOf(selected.id) ?? -1;
        if (at >= 0 && o instanceof InstancedMesh) {
          o.setMatrixAt(at, matrix);
          o.instanceMatrix.needsUpdate = true;
          // Picking and culling use a stored size that this has just changed.
          o.boundingSphere = null;
        }
      });
    }
  }

  /** Height of the surface the selected part sits on. */
  get dragHeight(): number {
    return this.selected ? this.partLevel(this.selected.id) : this.thickness / 2;
  }

  /** What is under the ray: a part, then copper, then a mounting hole. */
  pick(ray: Raycaster): Target | null {
    const { doc, view } = this;
    if (!doc || !view) return null;
    for (const hit of ray.intersectObject(this.root, true)) {
      if (!isShown(hit.object)) continue;
      const parts = hit.object.userData.parts as string[] | undefined;
      if (parts && hit.instanceId !== undefined) return { kind: 'part', componentId: parts[hit.instanceId]! };
      for (let o: Object3D | null = hit.object; o; o = o.parent) if (o.userData.target) return o.userData.target as Target;
      const layer = this.levels.find((l) => l.role !== 'parts' && l.role !== 'dielectric' && l.role !== 'print' && holds(l.object, hit.object));
      if (!layer) {
        // The board itself stops the ray, unless it is being looked through.
        if (view.substrate > 0.6 && this.levels.some((l) => l.role === 'dielectric' && holds(l.object, hit.object))) return null;
        continue;
      }
      // Under the mask a track is still there to be tapped.
      const layerId = layer.role === 'mask' ? (layer.level < 0 ? this.copperIds[0]! : this.copperIds.at(-1)!) : layer.layerId!;
      const net = this.netAt(doc, layerId, this.toBoard(hit.point));
      if (net) return { kind: 'net', netId: net };
    }
    return null;
  }

  private netAt(doc: ProjectDocument, layerId: string, p: Point): string | null {
    // Fingers are wider than tracks.
    const slack = 250_000;
    let best: { netId: string; far: number } | null = null;
    for (const c of collectCopper(doc)) {
      if (!c.netId || !c.layerIds.includes(layerId)) continue;
      if (p.x < c.box.minX - slack || p.x > c.box.maxX + slack || p.y < c.box.minY - slack || p.y > c.box.maxY + slack) continue;
      const far = isInside(p, c.outline) ? 0 : Math.min(...c.outline.map((a, i) => toSegment(p, a, c.outline[(i + 1) % c.outline.length]!))) - c.radius;
      if (far < slack && (!best || far < best.far)) best = { netId: c.netId, far };
    }
    return best?.netId ?? null;
  }

  // ── Shapes and materials ────────────────────────────────────────────────

  /** A convex outline grown by a radius, counter-clockwise as the scene sees it. */
  private grow({ outline, radius }: { outline: readonly Point[]; radius: number }, steps: number, extra = 0): XY[] {
    const r = radius / 1e6 + extra;
    const points = outline.map((p) => this.toScene(p));
    if (r <= 0) return ccw(points);
    // Round every corner, then keep the outer hull. Few points, so the plain way is quick enough.
    const n = Math.max(8, steps);
    return hull(points.flatMap(([x, y]) => Array.from({ length: n }, (_, i): XY => [x + r * Math.cos((2 * Math.PI * i) / n), y + r * Math.sin((2 * Math.PI * i) / n)])));
  }
  private holeOutline(h: { center: Point; width: number; height: number; rotation: number }, steps: number): XY[] {
    const [x, y] = this.toScene(h.center);
    const angle = (h.rotation * Math.PI) / 180;
    const [a, b] = [h.width / 2e6, h.height / 2e6];
    // A slot has round ends the width of its short side.
    const [r, sx, sy] = [Math.min(a, b), Math.max(0, a - b), Math.max(0, b - a)];
    return Array.from({ length: steps }, (_, i): XY => {
      const t = (2 * Math.PI * (i + 0.5)) / steps;
      const [px, py] = [r * Math.cos(t) + Math.sign(Math.cos(t)) * sx, r * Math.sin(t) + Math.sign(Math.sin(t)) * sy];
      return [x + px * Math.cos(angle) - py * Math.sin(angle), y + px * Math.sin(angle) + py * Math.cos(angle)];
    });
  }
  /** Outer and inner edges of a drilled pad, matched point for point around the hole. */
  private ringOf(pad: { outline: Point[]; radius: number }, hole: { center: Point; width: number; height: number; rotation: number }, steps: number): [XY[], XY[]] {
    const outer = this.grow(pad, steps);
    const inner = this.holeOutline(hole, Math.max(steps, 16));
    const [cx, cy] = this.toScene(hole.center);
    const edge = inner.map(([x, y]): XY => {
      const [dx, dy] = [x - cx, y - cy];
      let far = 1;
      outer.forEach(([ax, ay], i) => {
        const [bx, by] = outer[(i + 1) % outer.length]!;
        const det = dx * (ay - by) - dy * (ax - bx);
        if (Math.abs(det) < 1e-12) return;
        const t = ((ax - cx) * (ay - by) - (ay - cy) * (ax - bx)) / det;
        const u = (dx * (ay - cy) - dy * (ax - cx)) / det;
        if (t > far && u >= -1e-6 && u <= 1 + 1e-6) far = t;
      });
      return [cx + dx * far, cy + dy * far];
    });
    return [edge, inner];
  }

  private material(look: { color: string; metal?: number; rough: number; opacity?: number; side?: boolean; sheet?: boolean }): MeshStandardMaterial {
    const { color, metal = 0, rough, opacity = 1, side, sheet } = look;
    const material = this.bin.keep(
      new MeshStandardMaterial({ color, metalness: this.quality === 'full' ? metal : metal * 0.35, roughness: rough, opacity, transparent: opacity < 1, ...(side && { side: DoubleSide }) }),
    );
    material.userData.opacity = opacity;
    if (sheet) {
      // The painting has one channel. Three.js reads an alpha map's green one, which is empty here.
      material.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace('#include <alphamap_fragment>', 'diffuseColor.a *= texture2D( alphaMap, vAlphaMapUv ).r > 0.4 ? texture2D( alphaMap, vAlphaMapUv ).r : 0.0;');
      };
      material.customProgramCacheKey = () => 'cf-sheet';
      material.alphaTest = 0.02;
    }
    return material;
  }
  /** Keeps a shape until something it was made from is different. */
  private reuse(name: string, made: readonly unknown[], build: () => BufferGeometry): BufferGeometry {
    const known = this.lasting.get(name);
    if (known && known.made.length === made.length && known.made.every((v, i) => Object.is(v, made[i]))) return known.shape;
    known?.shape.dispose();
    const shape = build();
    this.lasting.set(name, { made, shape });
    return shape;
  }
  private solid(into: Group, shapes: Triangles, look: Parameters<BoardScene['material']>[0]): void {
    const mesh = new Mesh(this.bin.keep(shapes.build()), this.material(look));
    mesh.receiveShadow = this.quality === 'full';
    into.add(mesh);
  }
  private instanced(geometry: BufferGeometry, material: Material, count: number): InstancedMesh {
    return this.bin.keep(new InstancedMesh(geometry, material, count));
  }
  private level(object: Object3D, level: number, z: number, rest: Pick<Level, 'role' | 'layerId'>): void {
    // Some shapes are drawn around their own middle and carry an offset already.
    const holder = new Group();
    holder.add(object);
    holder.userData.z = z;
    holder.position.z = z;
    this.levels.push({ object: holder, level, ...rest });
    this.root.add(holder);
  }

  private clear(): void {
    this.root.clear();
    this.levels = [];
    this.barrels = null;
    this.wires = null;
    this.maybes = null;
    this.drawn.clear();
    this.selected = null;
    this.highlighted = null;
    this.marked = null;
    this.markBin.empty();
    this.bin.empty();
    this.selectionBin.empty();
    this.highlightBin.empty();
  }
  dispose(): void {
    this.clear();
    for (const shapes of this.packages.values()) for (const g of shapes.values()) g.dispose();
    for (const m of this.partMaterials.values()) m.dispose();
    for (const { shape } of this.lasting.values()) shape.dispose();
    this.lasting.clear();
    this.packages.clear();
    this.partMaterials.clear();
    this.doc = null;
    dropScratch();
  }
}

const holds = (parent: Object3D, child: Object3D): boolean => {
  for (let o: Object3D | null = child; o; o = o.parent) if (o === parent) return true;
  return false;
};
const isShown = (object: Object3D): boolean => {
  for (let o: Object3D | null = object; o; o = o.parent) if (!o.visible) return false;
  return true;
};
const ccw = (points: XY[]): XY[] => (points.reduce((n, [x, y], i) => n + x * points[(i + 1) % points.length]![1] - points[(i + 1) % points.length]![0] * y, 0) < 0 ? [...points].reverse() : points);
function hull(points: XY[]): XY[] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list: XY[]) => {
    const out: XY[] = [];
    for (const p of list) {
      while (out.length > 1 && (out.at(-1)![0] - out.at(-2)![0]) * (p[1] - out.at(-2)![1]) - (out.at(-1)![1] - out.at(-2)![1]) * (p[0] - out.at(-2)![0]) <= 1e-12) out.pop();
      out.push(p);
    }
    return out.slice(0, -1);
  };
  return [...half(sorted), ...half(sorted.reverse())];
}
function toSegment(p: Point, a: Point, b: Point): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const t = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}
/** How far away a camera must be, looking along `from` at the middle, for a box to fill the view. */
export function distanceToFit(from: Vector3, size: { width: number; depth: number; height: number }, fov: number, aspect: number): number {
  const toward = from.clone().normalize();
  // Straight down has no sideways of its own, so the board's X is used.
  const right = Math.abs(toward.z) > 0.999 ? new Vector3(1, 0, 0) : new Vector3(0, 0, 1).cross(toward).normalize();
  const up = toward.clone().cross(right);
  const half = Math.tan((fov * Math.PI) / 360);
  let far = 1;
  for (const x of [-1, 1]) {
    for (const y of [-1, 1]) {
      for (const z of [-1, 1]) {
        const corner = new Vector3((x * size.width) / 2, (y * size.depth) / 2, (z * size.height) / 2);
        far = Math.max(far, corner.dot(toward) + Math.max(Math.abs(corner.dot(up)) / half, Math.abs(corner.dot(right)) / (half * aspect)));
      }
    }
  }
  return far * 1.08;
}
