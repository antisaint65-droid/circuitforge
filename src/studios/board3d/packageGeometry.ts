import type { BufferGeometry } from 'three';
import type { Lead, PackageShape } from '@/shared/pcb/packageShape';
import { Assembly, rectangle, type XYZ } from './solids';

/** What a generated body can be made of. The scene decides how each one looks. */
export type PartMaterial = 'mould' | 'metal' | 'gold' | 'solder' | 'ceramic' | 'resistor' | 'white' | 'lens' | 'ink' | 'plastic' | 'can' | 'beige';

/** Draws one package. `detail` is 0 on phones that are saving power and 1 otherwise. */
export function buildPackage(shape: PackageShape, detail: 0 | 1): Map<PartMaterial, BufferGeometry> {
  const a = new Assembly<PartMaterial>();
  const steps = detail ? 28 : 12;
  const { kind, width: w, depth: d, height: h } = shape;
  // The footprint's Y runs down the board; the scene's runs up.
  const [cx, cy] = [shape.x, -shape.y];
  const leads = shape.leads.map((l) => ({ ...l, y: -l.y }));
  const pins = leads.filter((l) => l.drill !== null);
  const lying = w >= d ? 'x' : 'y';

  /** A moulded body: widest at the split line, a little narrower above and below, like the real tooling leaves it. */
  const mould = (material: PartMaterial, z0: number, z1: number, bw = w, bd = d, x = cx, y = cy) => {
    const lean = Math.min(bw, bd, z1 - z0) * 0.09;
    const [full, less, split] = [rectangle(x, y, bw, bd), rectangle(x, y, bw - 2 * lean, bd - 2 * lean), z0 + (z1 - z0) * 0.45];
    a.faces(material).prism(less, z0, split, full);
    a.faces(material).prism(full, split, z1, less);
  };
  /** A bent strip: a path in (out, up), swept sideways. `out` points from the body toward the pad. */
  const strip = (material: PartMaterial, path: [number, number][], thick: number, wide: number, at: { x: number; y: number }, out: readonly [number, number]) => {
    const side = [-out[1], out[0]] as const;
    const to = ([r, z]: [number, number], s: number): XYZ => [at.x + out[0] * r + side[0] * s, at.y + out[1] * r + side[1] * s, z];
    const normals = path.map((_, i) => {
      const [p, q] = [path[Math.max(0, i - 1)]!, path[Math.min(path.length - 1, i + 1)]!];
      const far = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      return [-(q[1] - p[1]) / far, (q[0] - p[0]) / far] as const;
    });
    const edge = (i: number, k: 1 | -1): [number, number] => [path[i]![0] + (normals[i]![0] * thick * k) / 2, path[i]![1] + (normals[i]![1] * thick * k) / 2];
    const f = a.faces(material);
    const half = wide / 2;
    for (let i = 0; i < path.length - 1; i++) {
      const [t0, t1, b0, b1] = [edge(i, 1), edge(i + 1, 1), edge(i, -1), edge(i + 1, -1)];
      f.quad(to(t0, -half), to(t1, -half), to(t1, half), to(t0, half));
      f.quad(to(b0, half), to(b1, half), to(b1, -half), to(b0, -half));
      f.quad(to(b0, -half), to(b1, -half), to(t1, -half), to(t0, -half));
      f.quad(to(t0, half), to(t1, half), to(b1, half), to(b0, half));
    }
    const [t, b] = [edge(path.length - 1, 1), edge(path.length - 1, -1)];
    f.quad(to(t, half), to(t, -half), to(b, -half), to(b, half));
  };
  const outward = (l: Lead): readonly [number, number] => {
    // How far past each side of the body the pad lies, compared with the body's own size.
    const [dx, dy] = [Math.abs(l.x - cx) - w / 2, Math.abs(l.y - cy) - d / 2];
    return dx >= dy ? [Math.sign(l.x - cx) || 1, 0] : [0, Math.sign(l.y - cy) || 1];
  };
  /** A wetted slope from the pad up to the metal. For looks only. */
  const fillet = (l: Lead, rise: number, reach = 0.55) => {
    if (detail) a.faces('solder').prism(rectangle(l.x, l.y, l.width * 0.94, l.height * 0.94), 0, rise, rectangle(l.x, l.y, l.width * reach, l.height * reach));
  };
  const joint = (l: Lead, radius: number) => {
    if (detail && l.drill) a.post('solder', l.x, l.y, 0, Math.min(0.8, l.drill * 0.7), Math.min(l.width, l.height) * 0.46, 16, radius * 1.05);
  };
  const first = leads.find((l) => l.number === '1' || l.number === 'A1');
  const dot = (z: number, inset = 0.16) => {
    if (!first) return;
    const size = Math.min(w, d);
    const [x, y] = [cx + (Math.sign(first.x - cx) || -1) * (w / 2 - size * inset - 0.1), cy + (Math.sign(first.y - cy) || 1) * (d / 2 - size * inset - 0.1)];
    a.post('ink', x, y, z, z + 0.012, Math.min(0.5, size * 0.08), 16);
  };

  switch (kind) {
    case 'chip':
    case 'led_chip': {
      const along = signedAxis(leads, lying);
      const long = lying === 'x' ? w : d;
      const across = lying === 'x' ? d : w;
      const cap = long * 0.2;
      const box = (material: PartMaterial, from: number, to: number, z0: number, z1: number, wide = across) => {
        const [mid, len] = [(from + to) / 2, to - from];
        if (lying === 'x') a.box(material, cx + mid, cy, z0, z1, len, wide);
        else a.box(material, cx, cy + mid, z0, z1, wide, len);
      };
      if (kind === 'chip') {
        const ceramic = shape.look === 'resistor' ? 'white' : shape.look === 'inductor' ? 'can' : 'ceramic';
        box(ceramic, -long / 2 + cap, long / 2 - cap, 0.02, h * 0.96, across * 0.98);
        if (shape.look === 'resistor') box('resistor', -long / 2 + cap * 1.1, long / 2 - cap * 1.1, h * 0.96, h, across * 0.9);
        box('metal', -long / 2, -long / 2 + cap, 0, h);
        box('metal', long / 2 - cap, long / 2, 0, h);
      } else {
        box('white', -long / 2 + cap * 0.6, long / 2 - cap * 0.6, 0.02, h * 0.4, across * 0.98);
        box('gold', -long / 2, -long / 2 + cap, 0, h * 0.42);
        box('gold', long / 2 - cap, long / 2, 0, h * 0.42);
        const [bw, bd] = lying === 'x' ? [long * 0.66, across * 0.92] : [across * 0.92, long * 0.66];
        a.faces('lens').prism(rectangle(cx, cy, bw, bd), h * 0.4, h, rectangle(cx, cy, bw * 0.92, bd * 0.92));
        // A mark at the end where pad 1 is. On a two-pad LED that is the cathode by this library's numbering.
        box('ink', along * (long / 2 - cap * 0.75) - cap * 0.18, along * (long / 2 - cap * 0.75) + cap * 0.18, h * 0.42, h * 0.43);
      }
      for (const l of leads) fillet(l, h * 0.4, 0.5);
      break;
    }
    case 'gull_wing': {
      const lift = Math.min(0.12, h * 0.1);
      mould('mould', lift, h);
      const thick = Math.min(0.2, h * 0.14);
      for (const l of leads) {
        const out = outward(l);
        const alongX = out[0] !== 0;
        const wide = (alongX ? l.height : l.width) * 0.66;
        const toPad = alongX ? Math.abs(l.x - cx) : Math.abs(l.y - cy);
        const edge = (alongX ? w : d) / 2;
        const foot = toPad + (alongX ? l.width : l.height) * 0.28;
        // A pad under the body is a thermal pad: a plate, not a lead.
        if (toPad < edge * 0.6) {
          a.box('metal', l.x, l.y, 0.01, lift + 0.02, l.width * 0.9, l.height * 0.9);
          continue;
        }
        const knee = Math.max(edge + 0.05, Math.min(edge + Math.max(0.15, (foot - edge) * 0.35), foot - 0.1));
        const top = lift + (h - lift) * 0.45;
        const base = { x: alongX ? cx : l.x, y: alongX ? l.y : cy };
        strip('metal', [[edge - 0.05, top], [knee, top], [knee + (foot - knee) * 0.4, thick / 2 + 0.01], [foot, thick / 2 + 0.01]], thick, wide, base, out);
        fillet(l, thick * 1.3, 0.7);
      }
      dot(h);
      break;
    }
    case 'no_lead':
    case 'ball_grid': {
      const lift = kind === 'ball_grid' ? Math.min(0.4, h * 0.3) : 0.02;
      mould('mould', lift, h);
      for (const l of leads) {
        if (kind === 'ball_grid') a.ball('solder', l.x, l.y, lift / 2, Math.min(l.width, l.height) * 0.55, detail ? 12 : 8);
        else {
          a.box('metal', l.x, l.y, 0, Math.min(0.2, h * 0.3), l.width * 0.9, l.height * 0.9);
          fillet(l, 0.06, 0.9);
        }
      }
      dot(h);
      break;
    }
    case 'dip': {
      const lift = Math.min(0.5, h * 0.15);
      mould('mould', lift, h);
      for (const l of pins) {
        const out = outward(l);
        const alongX = out[0] !== 0;
        const edge = (alongX ? w : d) / 2;
        const reach = alongX ? Math.abs(l.x - cx) : Math.abs(l.y - cy);
        const base = { x: alongX ? cx : l.x, y: alongX ? l.y : cy };
        const top = lift + (h - lift) * 0.5;
        const thin = 0.5;
        // Wide shoulder above the board, narrow tail through the hole.
        strip('metal', [[edge - 0.1, top], [reach, top], [reach, 0.4]], 0.25, 1.3, base, out);
        a.box('metal', l.x, l.y, -3.2, 0.5, alongX ? 0.25 : thin, alongX ? thin : 0.25);
        joint(l, 0.3);
      }
      dot(h);
      break;
    }
    case 'header': {
      const base = Math.min(2.54, h * 0.4);
      // One notched block for each pin, as header strips are moulded.
      for (const l of pins) {
        const [bx, by] = [pins.length > 1 && spanOf(pins, 'x') > 0 ? 2.5 : w, pins.length > 1 && spanOf(pins, 'y') > 0 ? 2.5 : d];
        const cut = 0.45;
        const [x0, x1, y0, y1] = [l.x - bx / 2, l.x + bx / 2, l.y - by / 2, l.y + by / 2];
        a.faces('plastic').prism([[x0 + cut, y0], [x1 - cut, y0], [x1, y0 + cut], [x1, y1 - cut], [x1 - cut, y1], [x0 + cut, y1], [x0, y1 - cut], [x0, y0 + cut]], 0.02, base);
        a.box('gold', l.x, l.y, -3, h - 0.25, 0.64, 0.64);
        a.faces('gold').prism(rectangle(l.x, l.y, 0.64, 0.64), h - 0.25, h, rectangle(l.x, l.y, 0.3, 0.3));
        joint(l, 0.32);
      }
      break;
    }
    case 'connector': {
      mould('plastic', 0.02, h);
      // A shallow opening on top, so it does not read as a plain block.
      const [iw, id] = [w * 0.8, d * 0.7];
      a.box('resistor', cx, cy, h, h + 0.01, iw, id);
      for (const l of leads) {
        if (l.drill) {
          a.post('metal', l.x, l.y, -3, 0.3, l.drill * 0.35, 12);
          joint(l, l.drill * 0.35);
        } else {
          const out = outward(l);
          a.box('metal', l.x, l.y, 0, 0.25, l.width * (out[0] ? 0.95 : 0.6), l.height * (out[0] ? 0.6 : 0.95));
          fillet(l, 0.2, 0.8);
        }
        a.box('gold', cx + (l.x - cx) * 0.7, cy + (l.y - cy) * 0.5, h - 0.4, h + 0.02, 0.4, 0.4);
      }
      break;
    }
    case 'axial': {
      const [long, thick] = lying === 'x' ? [w, d] : [d, w];
      const radius = thick / 2;
      const z = Math.max(radius + 0.1, h - radius);
      const wire = Math.min(0.3, Math.max(0.2, (pins[0]?.drill ?? 0.8) * 0.35));
      const color: PartMaterial = shape.look === 'resistor' ? 'beige' : shape.look === 'inductor' ? 'can' : 'resistor';
      a.bar(color, lying, cx, cy, z, long * 0.72, radius * 0.86, steps);
      for (const s of [-1, 1]) {
        const at = s * long * 0.36;
        a.bar(color, lying, lying === 'x' ? cx + at : cx, lying === 'x' ? cy : cy + at, z, long * 0.28, radius, steps);
      }
      if (shape.look === 'mould' && first) {
        const at = (Math.sign(lying === 'x' ? first.x - cx : first.y - cy) || 1) * long * 0.36;
        a.bar('ink', lying, lying === 'x' ? cx + at : cx, lying === 'x' ? cy : cy + at, z, long * 0.08, radius * 1.02, steps);
      }
      for (const l of pins) {
        const reach = lying === 'x' ? l.x - cx : l.y - cy;
        const from = Math.sign(reach) * (long / 2 - 0.05);
        const length = Math.abs(reach - from);
        a.bar('metal', lying, lying === 'x' ? cx + (reach + from) / 2 : cx, lying === 'x' ? cy : cy + (reach + from) / 2, z, length + wire, wire, 10);
        a.post('metal', l.x, l.y, -2.5, z, wire, 10);
        joint(l, wire);
      }
      break;
    }
    case 'radial_can': {
      const radius = Math.min(w, d) / 2;
      a.post('resistor', cx, cy, 0.1, 0.5, radius * 0.96, steps);
      a.post('can', cx, cy, 0.4, h - 0.12, radius, steps);
      a.post('metal', cx, cy, h - 0.12, h, radius * 0.94, steps, radius * 0.9);
      wires(0.3);
      break;
    }
    case 'radial_disc': {
      const [long, thick] = lying === 'x' ? [w, d] : [d, w];
      const radius = Math.min(long, h - 1) / 2;
      a.add(shape.look === 'capacitor' ? 'ceramic' : 'can', discBody(radius, thick, lying, steps, cx, cy, h - radius));
      wires(h - radius);
      break;
    }
    case 'led_round': {
      const radius = Math.min(w, d) / 2;
      const base = Math.max(1, h - radius - 5);
      a.post('lens', cx, cy, base, base + 1, radius * 1.12, steps);
      a.post('lens', cx, cy, base + 1, h - radius, radius, steps);
      a.dome('lens', cx, cy, h - radius, radius, steps);
      wires(base + 0.2);
      break;
    }
    case 'leaded_block': {
      const base = Math.min(1, h * 0.15);
      mould('mould', base, h);
      wires(base + 0.1);
      dot(h);
      break;
    }
  }

  function wires(top: number): void {
    for (const l of pins) {
      const radius = Math.min(0.32, (l.drill ?? 0.8) * 0.35);
      a.post('metal', l.x, l.y, -2.5, top, radius, 10);
      joint(l, radius);
    }
    // Surface pads on the same part, such as a tab.
    for (const l of leads) if (l.drill === null) a.box('metal', l.x, l.y, 0, 0.2, l.width * 0.9, l.height * 0.9);
  }
  return a.build();
}

const spanOf = (leads: readonly { x: number; y: number }[], axis: 'x' | 'y') => Math.max(...leads.map((l) => l[axis])) - Math.min(...leads.map((l) => l[axis]));
/** Which end pad 1 is at: 1 or -1. */
const signedAxis = (leads: readonly { number: string; x: number; y: number }[], axis: 'x' | 'y') => {
  const one = leads.find((l) => l.number === '1') ?? leads[0];
  const other = leads.find((l) => l !== one);
  return one && other ? Math.sign(one[axis] - other[axis]) || -1 : -1;
};

function discBody(radius: number, thick: number, lying: 'x' | 'y', steps: number, x: number, y: number, z: number): BufferGeometry {
  const a = new Assembly<'body'>();
  // Domed on both faces, so it reads as dipped ceramic.
  a.bar('body', lying === 'x' ? 'y' : 'x', x, y, z, thick * 0.6, radius, steps);
  a.bar('body', lying === 'x' ? 'y' : 'x', x, y, z, thick, radius * 0.82, steps);
  return a.build().get('body')!;
}
