import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RedFormat, UnsignedByteType } from 'three';
import type { Point } from '@/shared/core/geometry';
import { boxOf, type Box } from '@/shared/pcb/board';
import { placePoint } from '@/shared/pcb/copper';
import { arcPoints, type BoardItems, isPrinted, silkText } from './boardItems';

/**
 * Solder mask, print and copper pours are flat sheets full of openings that may
 * overlap. Painting where each sheet is solid, one byte for each dot, copes
 * with any overlap and costs one flat shape to draw.
 */
export interface Sheet {
  box: Box;
  /** Longest side in dots. */
  dots: number;
}
type Pen = CanvasRenderingContext2D;

/** One canvas, used again for every sheet. A fresh one each time costs a phone a second of tidying up. */
let scratch: HTMLCanvasElement | null = null;
/** Hands the canvas's memory back once a view closes. */
export function dropScratch(): void {
  if (scratch) scratch.width = scratch.height = 0;
  scratch = null;
}
const STRIP = 64;

export function paintSheet({ box, dots }: Sheet, draw: (pen: Pen, dotsPerNm: number) => void): DataTexture | null {
  // Tests without a browser have no canvas. The scene then simply has no sheets.
  if (typeof document === 'undefined') return null;
  const [w, h] = [box.maxX - box.minX, box.maxY - box.minY];
  const scale = Math.min(dots / Math.max(w, h), 40 / 1e6);
  const canvas = (scratch ??= document.createElement('canvas'));
  const [across, down] = [Math.max(2, Math.ceil(w * scale)), Math.max(2, Math.ceil(h * scale))];
  // Setting a size also clears the canvas and everything set on its pen.
  canvas.width = across;
  canvas.height = down;
  const pen = canvas.getContext('2d', { willReadFrequently: true });
  if (!pen) return null;
  pen.setTransform(across / w, 0, 0, down / h, (-box.minX * across) / w, (-box.minY * down) / h);
  pen.fillStyle = pen.strokeStyle = '#fff';
  pen.lineJoin = pen.lineCap = 'round';
  draw(pen, scale);
  const solid = new Uint8Array(across * down);
  for (let top = 0; top < down; top += STRIP) {
    const { data } = pen.getImageData(0, top, across, Math.min(STRIP, down - top));
    for (let i = 3, at = top * across; i < data.length; i += 4) solid[at++] = data[i]!;
  }
  const texture = new DataTexture(solid, across, down, RedFormat, UnsignedByteType);
  texture.unpackAlignment = 1;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

const trace = (pen: Pen, points: readonly Point[], close = true) => {
  pen.beginPath();
  for (const p of points) pen.lineTo(p.x, p.y);
  if (close) pen.closePath();
};
/** A convex outline grown by a radius, as every pad, track and via is. */
export function dab(pen: Pen, outline: readonly Point[], radius: number): void {
  if (radius <= 0 && outline.length < 3) return;
  if (outline.length === 1) {
    pen.beginPath();
    pen.arc(outline[0]!.x, outline[0]!.y, radius, 0, 2 * Math.PI);
    pen.fill();
    return;
  }
  trace(pen, outline);
  if (outline.length > 2) pen.fill();
  if (radius > 0) {
    pen.lineWidth = 2 * radius;
    pen.stroke();
  }
}
export function erase(pen: Pen, draw: () => void): void {
  pen.save();
  pen.globalCompositeOperation = 'destination-out';
  draw();
  pen.restore();
}
export const fillShape = (pen: Pen, points: readonly Point[]): void => {
  trace(pen, points);
  pen.fill();
};
export const clipTo = (pen: Pen, points: readonly Point[]): void => {
  trace(pen, points);
  pen.clip();
};

const PRINT_WIDTH = 120_000;
const TEXT_SIZE = 1_000_000;

/** Reference names and part outlines on one side. */
export function paintPrint(pen: Pen, items: BoardItems, side: 'front' | 'back'): void {
  const write = (text: string, at: Point, size: number, align: 'center' | 'start' = 'center') => {
    pen.save();
    pen.translate(at.x, at.y);
    // Read from behind, so written backwards as seen from the front.
    if (side === 'back') pen.scale(-1, 1);
    // Canvas text sizes are awkward at nanometre scale, so draw it at 100 and scale down.
    pen.scale(size / 100, size / 100);
    pen.font = '600 125px ui-sans-serif, system-ui, sans-serif';
    pen.textAlign = align === 'start' && side === 'front' ? 'left' : align === 'start' ? 'right' : 'center';
    pen.textBaseline = 'middle';
    pen.fillText(text, 0, 0);
    pen.restore();
  };
  for (const part of items.parts) {
    const { placement, footprint, component } = part;
    if (placement.side !== side) continue;
    let named = false;
    const reach: Point[] = [];
    const put = (p: Point) => placePoint(placement, p);
    for (const g of footprint.graphics ?? []) {
      if (g.layer === 'courtyard' || g.layer === 'fabrication') reach.push(...g.points.map(put));
      if (!isPrinted(g)) continue;
      const [a, b, c] = g.points;
      if (!a) continue;
      if (g.kind === 'text') {
        const text = silkText(g.text ?? '', part);
        named ||= text.includes(component.reference);
        write(text, put(a), g.size ?? TEXT_SIZE);
        continue;
      }
      const points =
        g.kind === 'circle' ? [a]
        : g.kind === 'rect' && b ? [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }]
        : g.kind === 'arc' && b && c ? arcPoints(a, b, c)
        : g.points;
      const placed = points.map(put);
      if (g.kind === 'circle') {
        pen.beginPath();
        pen.arc(placed[0]!.x, placed[0]!.y, g.radius ?? 0, 0, 2 * Math.PI);
      } else trace(pen, placed, g.kind === 'rect');
      if (g.fill) pen.fill();
      pen.lineWidth = g.stroke ?? PRINT_WIDTH;
      pen.stroke();
    }
    // A library footprint without a name on it still needs one, or the board cannot be read.
    if (!named) {
      const box = boxOf(reach.length ? reach : [placement.position, ...footprint.pads.map((p) => put(p.position))])!;
      const [w, h] = [box.maxX - box.minX, box.maxY - box.minY];
      // Beside a small upright part, so a column of them stays readable. Otherwise above.
      if (h > w * 1.2 && w < 4e6) write(component.reference, { x: box.maxX + 300_000, y: (box.minY + box.maxY) / 2 }, TEXT_SIZE, 'start');
      else write(component.reference, { x: placement.position.x, y: box.minY - TEXT_SIZE * 0.75 }, TEXT_SIZE);
    }
  }
}
