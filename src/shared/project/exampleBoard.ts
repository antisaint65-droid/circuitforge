import type { ComponentInstance } from '../components/model';
import type { Net } from '../connectivity/model';
import { mm } from '../core/units';
import { BUILTIN_PARTS } from '../library/builtin';
import { rectangleOutline } from '../pcb/board';
import { createLayers, type Placement, type Trace } from '../pcb/model';
import type { ProjectDocument } from './model';

/**
 * A small board that is already routed, so there are tracks, vias and planes to
 * look at. An NE555 blinks an LED about once a second. Drawn by hand for this
 * app and never built, so it shows how a layout looks, not a tested product.
 */
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });

/** Reference, library part, value, X, Y, rotation. */
const PLACED: readonly [string, string, string, number, number, number][] = [
  ['U1', 'cf-ti-ne555', 'NE555', 20, 15, 0],
  ['R1', 'cf-resistor', '10 kΩ', 28, 12, 270],
  ['R2', 'cf-resistor', '68 kΩ', 28, 16, 270],
  ['R3', 'cf-resistor', '330 Ω', 11, 15.635, 180],
  ['C1', 'cf-capacitor', '10 µF', 28, 20.5, 270],
  ['C2', 'cf-capacitor', '10 nF', 22.7, 20, 270],
  ['C3', 'cf-capacitor', '100 nF', 22.7, 9.5, 90],
  ['D1', 'cf-led', 'Red', 7, 15.635, 0],
  ['J1', 'cf-power-input-2', '5 V DC', 12, 25, 90],
];

const NETS: readonly { id: string; name: string; kind: Net['kind']; volts?: number; pins: string }[] = [
  { id: 'n-5v', name: '+5V', kind: 'power', volts: 5, pins: 'J1.1 U1.8 U1.4 R1.1 C3.1' },
  { id: 'n-gnd', name: 'GND', kind: 'ground', volts: 0, pins: 'J1.2 U1.1 C1.2 C2.2 C3.2 D1.1' },
  { id: 'n-disch', name: 'DISCH', kind: 'signal', pins: 'U1.7 R1.2 R2.1' },
  { id: 'n-timing', name: 'TIMING', kind: 'signal', pins: 'U1.2 U1.6 R2.2 C1.1' },
  { id: 'n-out', name: 'OUT', kind: 'signal', pins: 'U1.3 R3.1' },
  { id: 'n-led', name: 'LED_A', kind: 'signal', pins: 'R3.2 D1.2' },
  { id: 'n-cont', name: 'CONT', kind: 'signal', pins: 'U1.5 C2.1' },
];

/** Net, layer, width, then the points the track runs through. */
const ROUTES: readonly [string, string, number, ...[number, number][]][] = [
  ['n-disch', 'f-cu', 0.25, [22.7, 14.365], [28, 14.365]],
  ['n-disch', 'f-cu', 0.25, [28, 12.975], [28, 15.025]],
  ['n-timing', 'f-cu', 0.25, [22.7, 15.635], [25.2, 15.635], [26.54, 16.975], [28, 16.975], [28, 19.6]],
  ['n-timing', 'f-cu', 0.25, [25.2, 15.635], [25.2, 17.9]],
  ['n-timing', 'b-cu', 0.25, [25.2, 17.9], [16.6, 17.9], [15.2, 16.5], [15.2, 14.365]],
  ['n-timing', 'f-cu', 0.25, [15.2, 14.365], [17.3, 14.365]],
  ['n-out', 'f-cu', 0.25, [17.3, 15.635], [11.975, 15.635]],
  ['n-led', 'f-cu', 0.25, [10.025, 15.635], [8.05, 15.635]],
  ['n-cont', 'f-cu', 0.25, [22.7, 16.905], [22.7, 19.1]],
  ['n-5v', 'f-cu', 0.4, [22.7, 13.095], [22.7, 10.4], [24.6, 10.4]],
  ['n-5v', 'f-cu', 0.4, [17.3, 16.905], [13.6, 16.905]],
  ['n-5v', 'f-cu', 0.4, [28, 11.025], [30, 11.025]],
  ['n-gnd', 'f-cu', 0.4, [17.3, 13.095], [16.1, 13.095], [15.2, 12.2]],
  ['n-gnd', 'f-cu', 0.4, [22.7, 8.6], [24.6, 8.6]],
  ['n-gnd', 'f-cu', 0.4, [22.7, 20.9], [24.6, 20.9]],
  ['n-gnd', 'f-cu', 0.4, [28, 21.4], [30, 21.4]],
  ['n-gnd', 'f-cu', 0.4, [5.95, 15.635], [4.2, 15.635]],
];
const VIAS: readonly [string, number, number][] = [
  ['n-timing', 25.2, 17.9], ['n-timing', 15.2, 14.365],
  ['n-5v', 24.6, 10.4], ['n-5v', 13.6, 16.905], ['n-5v', 30, 11.025],
  ['n-gnd', 15.2, 12.2], ['n-gnd', 24.6, 8.6], ['n-gnd', 24.6, 20.9], ['n-gnd', 30, 21.4], ['n-gnd', 4.2, 15.635],
];

export function routedExample(doc: ProjectDocument): ProjectDocument {
  const used = [...new Set(PLACED.map(([, part]) => part))].map((id) => BUILTIN_PARTS.findLast((p) => p.definition.id === id)!);
  const unique = <T extends { id: string }>(items: T[]): T[] => [...new Map(items.map((item) => [item.id, item])).values()];
  const plane = (id: string, netId: string, layerId: string) => ({ id, netId, layerId, outline: rectangleOutline(mm(39), mm(29), at(0.5, 0.5)) });
  return {
    ...doc,
    definitions: structuredClone(used.map((p) => p.definition)),
    shapes: structuredClone({ symbols: unique(used.flatMap((p) => p.symbols)), footprints: unique(used.flatMap((p) => p.footprints)) }),
    components: PLACED.map(([reference, definitionId, value]): ComponentInstance => ({ id: reference.toLowerCase(), definitionId, reference, value, parameters: {}, doNotPopulate: false })),
    connectivity: {
      ...doc.connectivity,
      nets: NETS.map(({ id, name, kind, volts, pins }) => ({
        id, name, kind, netClassId: 'default',
        ...(volts !== undefined && { nominalVoltage: volts }),
        pins: pins.split(' ').map((pin) => {
          const [reference, number] = pin.split('.') as [string, string];
          return { componentId: reference.toLowerCase(), pinId: `p${number}` };
        }),
      })),
    },
    mechanical: { ...doc.mechanical, mountingHoles: [[4, 4], [36, 4], [4, 26], [36, 26]].map(([x, y], i) => ({ id: `hole-${i + 1}`, position: at(x!, y!), diameter: mm(3.2) })) },
    pcb: {
      ...doc.pcb,
      layers: createLayers(4),
      outline: rectangleOutline(mm(40), mm(30)),
      corners: { style: 'rounded', size: mm(3) },
      footprints: PLACED.map(([reference, , , x, y, rotation]): Placement => ({ id: `place-${reference.toLowerCase()}`, componentId: reference.toLowerCase(), position: at(x, y), rotation, side: 'front', locked: false })),
      tracks: ROUTES.flatMap(([netId, layerId, width, ...points], r) =>
        points.slice(1).map((end, i): Trace => ({ id: `track-${r + 1}-${i + 1}`, netId, layerId, width: mm(width), start: at(...points[i]!), end: at(...end) })),
      ),
      vias: VIAS.map(([netId, x, y], i) => ({ id: `via-${i + 1}`, netId, position: at(x, y), diameter: mm(0.6), drill: mm(0.3) })),
      zones: [plane('plane-gnd', 'n-gnd', 'in1-cu'), plane('plane-5v', 'n-5v', 'in2-cu'), plane('pour-back', 'n-gnd', 'b-cu')],
    },
  };
}
