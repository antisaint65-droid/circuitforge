import { mm } from '../core/units';
import { rectangleOutline } from '../pcb/board';
import { createLayers } from '../pcb/model';
import { createProjectDocument, type ProjectDocument } from '../project/model';

/**
 * A made-up board of any size, for measuring. `parts` chips stand in a square
 * grid. Each has 16 pads, four signals to its neighbour with 12 tracks and 8
 * vias, and a share of two power nets that reach it through inner copper areas.
 * It is regular on purpose, so that twice the parts means twice the work.
 *
 * `dense` cuts the long tracks into ten pieces, adds vias, and uses eight layers.
 */
export function scaleBoard(parts: number, options: { routed?: boolean; pour?: boolean; dense?: boolean; id?: string } = {}): ProjectDocument {
  const { routed = true, pour = true, dense = false, id = 'prjscale' } = options;
  const doc = structuredClone(createProjectDocument({ name: `Scale ${parts}` }, 1));
  doc.id = id;
  const pins = 16;
  const pitch = 10;
  const across = Math.ceil(Math.sqrt(parts));
  doc.pcb.layers = createLayers(dense ? 8 : 4);
  doc.pcb.outline = rectangleOutline(mm(across * pitch + 4), mm(across * pitch + 4));
  doc.definitions.push({
    id: 'chip', version: 1, name: 'Chip', description: '', category: 'integrated_circuit', referencePrefix: 'U', source: 'user', specifications: [], footprintRef: 'fp',
    pins: Array.from({ length: pins }, (_, i) => ({ id: `p${i}`, number: String(i + 1), name: i === 0 ? 'VCC' : i === 1 ? 'GND' : `IO${i}`, type: i < 2 ? ('power_in' as const) : ('bidirectional' as const), required: i < 2, ...(i < 2 && { role: i === 0 ? ('power' as const) : ('ground' as const) }) })),
  });
  doc.shapes.footprints.push({
    id: 'fp', version: 1, name: 'SO16', source: 'user',
    graphics: [{ kind: 'rect', layer: 'courtyard', points: [{ x: mm(-3), y: mm(-3) }, { x: mm(3), y: mm(3) }] }],
    pads: Array.from({ length: pins }, (_, i) => ({ id: `d${i}`, number: String(i + 1), shape: 'rect' as const, mount: 'smd' as const, position: { x: mm(((i % 8) - 3.5) * 0.65), y: mm(i < 8 ? -2.2 : 2.2) }, width: mm(0.35), height: mm(1), rotation: 0 })),
  });
  const net = (netId: string, kind: 'power' | 'ground' | 'signal', more = {}) => {
    const made = { id: netId, name: netId, netClassId: 'default', kind, pins: [] as { componentId: string; pinId: string }[], ...more };
    doc.connectivity.nets.push(made);
    return made;
  };
  const vcc = net('VCC', 'power', { nominalVoltage: 3.3 });
  const gnd = net('GND', 'ground');
  for (let n = 0; n < parts; n++) {
    const chip = n;
    const [x, y] = [(n % across) * pitch + pitch / 2 + 2, Math.floor(n / across) * pitch + pitch / 2 + 2];
    const cid = `c${n}`;
    doc.components.push({ id: cid, definitionId: 'chip', reference: `U${n + 1}`, value: '', parameters: {}, doNotPopulate: false });
    doc.pcb.footprints.push({ id: `f${n}`, componentId: cid, position: { x: mm(x), y: mm(y) }, rotation: 0, side: 'front', locked: false });
    vcc.pins.push({ componentId: cid, pinId: 'p0' });
    gnd.pins.push({ componentId: cid, pinId: 'p1' });
    if (routed) {
      doc.pcb.vias.push({ id: `vv${n}`, netId: 'VCC', position: { x: mm(x - 2.275), y: mm(y - 3.2) }, diameter: mm(0.6), drill: mm(0.3) });
      doc.pcb.tracks.push({ id: `tv${n}`, netId: 'VCC', layerId: 'f-cu', width: mm(0.25), start: { x: mm(x - 2.275), y: mm(y - 2.2) }, end: { x: mm(x - 2.275), y: mm(y - 3.2) } });
      doc.pcb.vias.push({ id: `vg${n}`, netId: 'GND', position: { x: mm(x - 1.4), y: mm(y - 3.2) }, diameter: mm(0.6), drill: mm(0.3) });
      doc.pcb.tracks.push({ id: `tg${n}`, netId: 'GND', layerId: 'f-cu', width: mm(0.25), start: { x: mm(x - 1.625), y: mm(y - 2.2) }, end: { x: mm(x - 1.4), y: mm(y - 3.2) } });
    }
    if (routed && dense) for (let k = 0; k < 4; k++) doc.pcb.vias.push({ id: `vs${n}_${k}`, netId: 'GND', position: { x: mm(x + k * 0.9), y: mm(y - 3.2) }, diameter: mm(0.6), drill: mm(0.3) });
    // Four signals to the right-hand neighbour, with a bend in each.
    if ((n + 1) % across === 0 || n + 1 >= parts) continue;
    for (let s = 0; s < 4; s++) {
      const signal = net(`S${n}_${s}`, 'signal');
      signal.pins.push({ componentId: cid, pinId: `p${12 + s}` }, { componentId: `c${n + 1}`, pinId: `p${8 + s}` });
      if (!routed) continue;
      const [from, to, lane] = [x + (0.5 + s) * 0.65, x + pitch + (s - 3.5) * 0.65, y + 3.2 + s * 0.7];
      const points = [[from, y + 2.2], [from, lane], [to, lane], [to, y + 2.2]] as const;
      points.slice(1).forEach(([ex, ey], i) => {
        const [sx, sy] = points[i]!;
        const pieces = dense && i === 1 ? 10 : 1;
        const at = (n: number) => ({ x: mm(sx + ((ex - sx) * n) / pieces), y: mm(sy + ((ey - sy) * n) / pieces) });
        for (let n = 0; n < pieces; n++) doc.pcb.tracks.push({ id: `t${chip}_${s}_${i}${pieces > 1 ? `_${n}` : ''}`, netId: signal.id, layerId: i === 1 ? 'b-cu' : 'f-cu', width: mm(0.25), start: at(n), end: at(n + 1) });
      });
      for (const px of [from, to]) doc.pcb.vias.push({ id: `v${n}_${s}_${px === from ? 'a' : 'b'}`, netId: signal.id, position: { x: mm(px), y: mm(lane) }, diameter: mm(0.6), drill: mm(0.3) });
    }
  }
  if (pour) for (const [netId, layerId] of [['GND', doc.pcb.layers.filter((l) => l.kind === 'copper')[1]!.id], ['VCC', doc.pcb.layers.filter((l) => l.kind === 'copper')[2]!.id]] as const) doc.pcb.zones.push({ id: `z${netId}`, netId, layerId, outline: rectangleOutline(mm(across * pitch + 2), mm(across * pitch + 2), { x: mm(1), y: mm(1) }) });
  return doc;
}
