import { BufferAttribute, BufferGeometry, CylinderGeometry, Matrix4, SphereGeometry } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/** Small building blocks for generated shapes. Millimetres, with X right, Y up the screen and Z away from the board. */
export type XY = readonly [number, number];
export type XYZ = readonly [number, number, number];

/** Flat-shaded triangles, written straight into one list. */
export class Triangles {
  private readonly at: number[] = [];
  get empty(): boolean {
    return this.at.length === 0;
  }
  tri(a: XYZ, b: XYZ, c: XYZ): void {
    this.at.push(...a, ...b, ...c);
  }
  quad(a: XYZ, b: XYZ, c: XYZ, d: XYZ): void {
    this.tri(a, b, c);
    this.tri(a, c, d);
  }
  /** A convex, counter-clockwise outline raised from z0 to z1. `top` may be another outline of the same length. */
  prism(points: readonly XY[], z0: number, z1: number, top: readonly XY[] = points): void {
    const n = points.length;
    for (let i = 1; i < n - 1; i++) {
      this.tri([...top[0]!, z1], [...top[i]!, z1], [...top[i + 1]!, z1]);
      this.tri([...points[0]!, z0], [...points[i + 1]!, z0], [...points[i]!, z0]);
    }
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      this.quad([...points[i]!, z0], [...points[j]!, z0], [...top[j]!, z1], [...top[i]!, z1]);
    }
  }
  /** The same outline with a hole through it. `inner` has one point for each outer one. */
  ring(outer: readonly XY[], inner: readonly XY[], z0: number, z1: number): void {
    outer.forEach((a, i) => {
      const j = (i + 1) % outer.length;
      const [b, c, d] = [outer[j]!, inner[j]!, inner[i]!];
      this.quad([...a, z1], [...b, z1], [...c, z1], [...d, z1]);
      this.quad([...a, z0], [...d, z0], [...c, z0], [...b, z0]);
      this.quad([...a, z0], [...b, z0], [...b, z1], [...a, z1]);
    });
  }
  build(): BufferGeometry {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(Float32Array.from(this.at), 3));
    geometry.computeVertexNormals();
    return geometry;
  }
}

export const rectangle = (x: number, y: number, w: number, d: number): XY[] => [
  [x - w / 2, y - d / 2],
  [x + w / 2, y - d / 2],
  [x + w / 2, y + d / 2],
  [x - w / 2, y + d / 2],
];
export const circle = (x: number, y: number, radius: number, steps: number): XY[] =>
  Array.from({ length: steps }, (_, i) => [x + radius * Math.cos((2 * Math.PI * i) / steps), y + radius * Math.sin((2 * Math.PI * i) / steps)]);

/** Collects shapes by what they are made of, and joins each material into one geometry. */
export class Assembly<M extends string> {
  private readonly parts = new Map<M, BufferGeometry[]>();
  private readonly flat = new Map<M, Triangles>();
  /** Flat-sided shapes of one material. */
  faces(material: M): Triangles {
    let found = this.flat.get(material);
    if (!found) this.flat.set(material, (found = new Triangles()));
    return found;
  }
  add(material: M, geometry: BufferGeometry, place = new Matrix4()): void {
    const plain = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    geometry.dispose();
    plain.deleteAttribute('uv');
    plain.applyMatrix4(place);
    this.parts.set(material, [...(this.parts.get(material) ?? []), plain]);
  }
  box(material: M, x: number, y: number, z0: number, z1: number, w: number, d: number): void {
    this.faces(material).prism(rectangle(x, y, w, d), z0, z1);
  }
  /** An upright cylinder, or a cone when the top is a different size. */
  post(material: M, x: number, y: number, z0: number, z1: number, radius: number, steps: number, top = radius): void {
    this.add(material, new CylinderGeometry(top, radius, z1 - z0, steps), new Matrix4().makeRotationX(Math.PI / 2).setPosition(x, y, (z0 + z1) / 2));
  }
  /** A cylinder lying along X or Y. */
  bar(material: M, along: 'x' | 'y', x: number, y: number, z: number, length: number, radius: number, steps: number): void {
    this.add(material, new CylinderGeometry(radius, radius, length, steps), (along === 'x' ? new Matrix4().makeRotationZ(Math.PI / 2) : new Matrix4()).setPosition(x, y, z));
  }
  dome(material: M, x: number, y: number, z: number, radius: number, steps: number): void {
    this.add(material, new SphereGeometry(radius, steps, Math.ceil(steps / 3), 0, 2 * Math.PI, 0, Math.PI / 2), new Matrix4().makeRotationX(Math.PI / 2).setPosition(x, y, z));
  }
  ball(material: M, x: number, y: number, z: number, radius: number, steps: number): void {
    this.add(material, new SphereGeometry(radius, steps, Math.ceil(steps / 2)), new Matrix4().setPosition(x, y, z));
  }
  build(): Map<M, BufferGeometry> {
    const built = new Map<M, BufferGeometry>();
    for (const material of new Set([...this.parts.keys(), ...this.flat.keys()])) {
      const all = [...(this.parts.get(material) ?? [])];
      const faces = this.flat.get(material);
      if (faces && !faces.empty) all.push(faces.build());
      const joined = all.length === 1 ? all[0]! : mergeGeometries(all);
      if (all.length > 1) for (const g of all) g.dispose();
      if (joined) built.set(material, joined);
    }
    return built;
  }
}
