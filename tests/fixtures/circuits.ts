import type { Characteristic } from '@/shared/components/characteristics';
import type { ComponentDefinition, Pin } from '@/shared/components/model';
import type { Net } from '@/shared/connectivity/model';
import { mm } from '@/shared/core/units';
import { rectangleOutline } from '@/shared/pcb/board';
import type { Placement } from '@/shared/pcb/model';
import { createLayers } from '@/shared/pcb/model';
import { FAB_PROFILES } from '@/shared/pcb/profiles';
import { createProjectDocument, type ProjectDocument } from '@/shared/project/model';
import type { Graphic, Pad } from '@/shared/shapes/model';

/**
 * Small designs in pairs: one with a fault a rule must find, and one that
 * differs only in having it put right, where the rule must stay silent.
 * The figures on these parts are made up for the test and belong to no product.
 */

type PinPlan = [name: string, type: Pin['type'], more?: Partial<Pin>];
interface PartPlan {
  kind: string;
  prefix: string;
  pins: PinPlan[];
  value?: string;
  ratings?: Characteristic[];
  more?: Partial<ComponentDefinition>;
  fitted?: false;
}
type NetPlan = { pins: string } & Partial<Omit<Net, 'pins' | 'id' | 'name'>>;

export function circuit(parts: Record<string, PartPlan>, nets: Record<string, NetPlan>, change: (doc: ProjectDocument) => void = () => {}): ProjectDocument {
  const doc = structuredClone(createProjectDocument({ name: 'Case' }, 1));
  for (const [reference, plan] of Object.entries(parts)) {
    doc.definitions.push({
      id: `def-${reference}`, version: 1, name: plan.kind, description: '', category: 'other', referencePrefix: plan.prefix, source: 'user', specifications: [],
      pins: plan.pins.map(([name, type, more], i) => ({ id: `p${i + 1}`, number: String(i + 1), name, type, required: true, ...more })),
      ...(plan.ratings && { characteristics: plan.ratings }),
      ...plan.more,
    });
    doc.components.push({ id: reference, definitionId: `def-${reference}`, reference, value: plan.value ?? '', parameters: {}, doNotPopulate: plan.fitted === false });
  }
  for (const [name, { pins, ...more }] of Object.entries(nets)) {
    doc.connectivity.nets.push({ id: name, name, netClassId: 'default', kind: 'unspecified', ...more, pins: pins.split(' ').filter(Boolean).map((p) => ({ componentId: p.split('.')[0]!, pinId: `p${p.split('.')[1]}` })) });
  }
  change(doc);
  return doc;
}

const two = (a = '1', b = '2'): PinPlan[] => [[a, 'passive'], [b, 'passive']];
export const resistor = (value: string, ratings?: Characteristic[]): PartPlan => ({ kind: 'Resistor', prefix: 'R', pins: two(), value, ratings });
export const capacitor = (ratings?: Characteristic[]): PartPlan => ({ kind: 'Capacitor', prefix: 'C', pins: two(), value: '100 nF', ratings });
const polarised: PartPlan = { kind: 'Electrolytic capacitor', prefix: 'C', pins: two('+', '-'), value: '10 µF' };
export const led = (ratings?: Characteristic[]): PartPlan => ({ kind: 'LED', prefix: 'D', pins: two('K', 'A'), ratings });
const supply: PartPlan = { kind: 'Supply', prefix: 'J', pins: [['V+', 'power_out', { role: 'power' }], ['GND', 'power_out', { role: 'ground' }]] };
/** Pins 1 and 2 are power and ground; the rest are given. */
export const chip = (pins: PinPlan[] = [], ratings?: Characteristic[]): PartPlan => ({ kind: 'Chip', prefix: 'U', pins: [['VCC', 'power_in', { role: 'power' }], ['GND', 'power_in', { role: 'ground' }], ...pins], ratings });

export const rating = (property: string, limit: Characteristic['limit'], unit: string, values: Pick<Characteristic, 'min' | 'typ' | 'max' | 'conditions'>, basis: Characteristic['provenance']['basis'] = 'user'): Characteristic => ({ property, limit, unit, ...values, provenance: { basis } });

const V5 = { kind: 'power', nominalVoltage: 5 } as const;
const V3 = { kind: 'power', nominalVoltage: 3.3 } as const;
const GND = { kind: 'ground' } as const;

// ── Boards ────────────────────────────────────────────────────────────────

type PadPlan = Partial<Pad> & { x: number; y: number };
interface OnBoard {
  x: number;
  y: number;
  rotation?: number;
  side?: Placement['side'];
  pads?: PadPlan[];
  body?: [number, number];
  courtyard?: [number, number];
  prefix?: string;
  fitted?: false;
}
const chipPads: PadPlan[] = [{ x: -1, y: 0 }, { x: 1, y: 0 }];

/** A 40 × 30 mm board with two nets, A and B, and whatever is put on it. */
export function board(placed: Record<string, OnBoard> = {}, change: (doc: ProjectDocument) => void = () => {}): ProjectDocument {
  return circuit(Object.fromEntries(Object.entries(placed).map(([ref, p]) => [ref, { ...resistor('1 kΩ'), prefix: p.prefix ?? 'X9', ...(p.fitted === false && { fitted: false as const }) }])), { A: { pins: '' }, B: { pins: '' } }, (doc) => {
    doc.pcb.outline = rectangleOutline(mm(40), mm(30));
    for (const [ref, p] of Object.entries(placed)) {
      const definition = doc.definitions.find((d) => d.id === `def-${ref}`)!;
      const graphics: Graphic[] = p.courtyard ? [{ kind: 'rect', layer: 'courtyard', points: [{ x: mm(-p.courtyard[0] / 2), y: mm(-p.courtyard[1] / 2) }, { x: mm(p.courtyard[0] / 2), y: mm(p.courtyard[1] / 2) }] }] : [];
      doc.shapes.footprints.push({
        id: `fp-${ref}`, version: 1, name: ref, source: 'user', graphics,
        pads: (p.pads ?? chipPads).map(({ x, y, ...pad }, i) => ({ id: `d${i}`, number: String(i + 1), shape: 'rect', mount: 'smd', position: { x: mm(x), y: mm(y) }, width: mm(0.8), height: mm(1), rotation: 0, ...pad })),
      });
      definition.footprintRef = `fp-${ref}`;
      if (p.body) definition.packages = [{ id: 'k', name: 'k', footprintRef: `fp-${ref}`, body: { length: mm(p.body[0]), width: mm(p.body[1]), provenance: { basis: 'user' } } }];
      doc.pcb.footprints.push({ id: `on-${ref}`, componentId: ref, position: { x: mm(p.x), y: mm(p.y) }, rotation: p.rotation ?? 0, side: p.side ?? 'front', locked: false });
    }
    change(doc);
  });
}
const track = (doc: ProjectDocument, netId: string, from: [number, number], to: [number, number], width = 0.25, layerId = 'f-cu') =>
  doc.pcb.tracks.push({ id: `t${doc.pcb.tracks.length}`, netId, layerId, width: mm(width), start: { x: mm(from[0]), y: mm(from[1]) }, end: { x: mm(to[0]), y: mm(to[1]) } });
const via = (doc: ProjectDocument, netId: string, x: number, y: number, diameter = 0.6, drill = 0.3) => doc.pcb.vias.push({ id: `v${doc.pcb.vias.length}`, netId, position: { x: mm(x), y: mm(y) }, diameter: mm(diameter), drill: mm(drill) });
const area = (doc: ProjectDocument, netId: string, [x, y, w, h]: [number, number, number, number], layerId = 'f-cu') => doc.pcb.zones.push({ id: `z${doc.pcb.zones.length}`, netId, layerId, outline: rectangleOutline(mm(w), mm(h), { x: mm(x), y: mm(y) }) });
const JOINED: [[number, number], [number, number]] = [[11, 10], [19, 10]];
/** One pad of each part on net A. */
const joinPads = (doc: ProjectDocument) => doc.connectivity.nets[0]!.pins.push({ componentId: 'X1', pinId: 'p2' }, { componentId: 'X2', pinId: 'p1' });
const drilled = (size: number, hole: number): PadPlan[] => [{ x: 0, y: 0, mount: 'through_hole', shape: 'circle', width: mm(size), height: mm(size), drill: mm(hole) }];
const oshPark = (doc: ProjectDocument) => void (doc.guardrails.profile = structuredClone(FAB_PROFILES[0]!));

// ── The pairs ─────────────────────────────────────────────────────────────

export interface Pair {
  rule: string;
  /** What is wrong, in a few words. */
  fault: string;
  bad: ProjectDocument;
  good: ProjectDocument;
  says: string | RegExp;
}
const pair = (rule: string, fault: string, bad: ProjectDocument, good: ProjectDocument, says: Pair['says']): Pair => ({ rule, fault, bad, good, says });

const powered = (pins: PinPlan[], nets: Record<string, NetPlan>, parts: Record<string, PartPlan> = {}) => circuit({ J1: supply, U1: chip(pins), C1: capacitor(), ...parts }, { '+5V': { pins: 'J1.1 U1.1 C1.1', ...V5 }, GND: { pins: 'J1.2 U1.2 C1.2', ...GND }, ...nets });
const limits = [rating('supply_voltage', 'absolute_maximum', 'V', { max: 6 }), rating('supply_voltage', 'recommended', 'V', { min: 2, max: 5.5 })];
const fedWith = (nominalVoltage: number, ratings = limits) => circuit({ J1: supply, U1: chip([], ratings) }, { VIN: { pins: 'J1.1 U1.1', kind: 'power', nominalVoltage }, GND: { pins: 'J1.2 U1.2', ...GND } });
const lamp = (value: string, ratings?: Characteristic[]) => circuit({ J1: supply, R1: resistor(value), D1: led(ratings) }, { '+5V': { pins: 'J1.1 R1.1', ...V5 }, LED: { pins: 'R1.2 D1.2' }, GND: { pins: 'J1.2 D1.1', ...GND } });
const levels = (vb: number, more?: Partial<Pin>) => circuit({ U1: chip([['OUT', 'output']]), U2: chip([['IN', 'input', more]]) }, { VA: { pins: 'U1.1', ...V5 }, VB: { pins: 'U2.1', kind: 'power', nominalVoltage: vb }, GND: { pins: 'U1.2 U2.2', ...GND }, DATA: { pins: 'U1.3 U2.3' } });
const domains = (range: { min: number; max: number }) => circuit({ R1: resistor('1 kΩ') }, { IO: { pins: 'R1.1', ...V5, domainId: 'd' } }, (doc) => void doc.connectivity.domains.push({ id: 'd', name: '3.3 V logic', isolated: false, voltageRange: range }));
const barrier = (isolated: boolean) => circuit({ R1: resistor('1 MΩ') }, { HOT: { pins: 'R1.1', domainId: 'm' }, COLD: { pins: 'R1.2', domainId: 's' } }, (doc) => void doc.connectivity.domains.push({ id: 'm', name: 'Mains', isolated }, { id: 's', name: 'Logic', isolated: false }));

export const PAIRS: readonly Pair[] = [
  pair('over-absolute-maximum', 'a 5.5 V chip on 12 V', fedWith(12), fedWith(5), 'U1 has a supply of 12 V. That is above its absolute maximum, 6 V'),
  pair('over-absolute-maximum', 'a 16 V capacitor across 24 V', circuit({ C1: capacitor([rating('working_voltage', 'absolute_maximum', 'V', { max: 16 })]) }, { V: { pins: 'C1.1', kind: 'power', nominalVoltage: 24 }, G: { pins: 'C1.2', ...GND } }), circuit({ C1: capacitor([rating('working_voltage', 'absolute_maximum', 'V', { max: 50 })]) }, { V: { pins: 'C1.1', kind: 'power', nominalVoltage: 24 }, G: { pins: 'C1.2', ...GND } }), '24 V across it'),
  pair('outside-recommended', 'a supply below the recommended range', fedWith(1.8), fedWith(3.3), 'below its recommended limit, 2 V'),
  pair('outside-recommended', 'a quarter-watt resistor asked for more', circuit({ R1: resistor('47 Ω', [rating('power_dissipation', 'recommended', 'W', { max: 0.25 })]) }, { V: { pins: 'R1.1', ...V5 }, G: { pins: 'R1.2', ...GND } }), circuit({ R1: resistor('470 Ω', [rating('power_dissipation', 'recommended', 'W', { max: 0.25 })]) }, { V: { pins: 'R1.1', ...V5 }, G: { pins: 'R1.2', ...GND } }), /531\.915 mW to get rid of, from 5 V across 47 Ω/),
  pair('outside-recommended', 'too much current through a rated LED', lamp('22 Ω', [rating('forward_voltage', 'characteristic', 'V', { typ: 2 }), rating('forward_current', 'recommended', 'A', { max: 0.02 })]), lamp('330 Ω', [rating('forward_voltage', 'characteristic', 'V', { typ: 2 }), rating('forward_current', 'recommended', 'A', { max: 0.02 })]), 'through it, from 5 V and R1'),
  pair('outside-recommended', 'a 1 A connector expected to carry 3 A', circuit({ J1: { ...supply, ratings: [rating('rated_current', 'nominal', 'A', { max: 1 })] } }, { V: { pins: 'J1.1', ...V5, maxCurrent: 3 } }), circuit({ J1: { ...supply, ratings: [rating('rated_current', 'nominal', 'A', { max: 5 })] } }, { V: { pins: 'J1.1', ...V5, maxCurrent: 3 } }), '3 A expected on V'),
  pair('rating-not-available', 'a chip with no figures on record', fedWith(5, []), fedWith(5), 'No supply voltage limits on record for Chip, so U1 could not be checked'),
  pair('supply-pin-open', 'a chip with no ground', circuit({ J1: supply, U1: chip() }, { V: { pins: 'J1.1 U1.1', ...V5 }, G: { pins: 'J1.2', ...GND } }), circuit({ J1: supply, U1: chip() }, { V: { pins: 'J1.1 U1.1', ...V5 }, G: { pins: 'J1.2 U1.2', ...GND } }), 'U1 pin 2 (GND) is a ground pin and is not connected'),
  pair('undriven-input', 'two inputs and nothing else', powered([['A', 'input'], ['B', 'input']], { X: { pins: 'U1.3 U1.4' } }), powered([['A', 'input'], ['B', 'input']], { X: { pins: 'U1.3 U1.4 R1.1' } }, { R1: resistor('10 kΩ') }), 'X joins only inputs'),
  pair('voltage-outside-domain', '5 V in a 3.3 V domain', domains({ min: 0, max: 3.6 }), domains({ min: 0, max: 5.5 }), 'IO is 5 V, and 3.3 V logic allows 0 V to 3.6 V'),
  pair('isolation-bridged', 'a resistor across the barrier', barrier(true), barrier(false), 'R1 connects Mains and Logic'),
  pair('logic-level-mismatch', '5 V logic into a 3.3 V chip', levels(3.3), levels(5), 'U1 runs on 5 V and drives U2, which runs on 3.3 V'),
  pair('logic-level-mismatch', '5 V logic into a pin that says 3.6 V', levels(3.3, { voltageRange: { min: 0, max: 3.6 } }), levels(3.3, { voltageRange: { min: 0, max: 5.5 } }), 'too high'),
  pair('reversed-polarity', 'a chip with its supply swapped', circuit({ U1: chip() }, { V: { pins: 'U1.2', kind: 'unspecified', nominalVoltage: 5 }, Z: { pins: 'U1.1', kind: 'unspecified', nominalVoltage: 0 } }), circuit({ U1: chip() }, { V: { pins: 'U1.1', nominalVoltage: 5 }, Z: { pins: 'U1.2', nominalVoltage: 0 } }), 'U1 has its supply reversed: 0 V on its power pin and 5 V on its ground pin'),
  pair('reversed-polarity', 'an LED the wrong way round', circuit({ R1: resistor('330 Ω'), D1: led() }, { V: { pins: 'R1.1', ...V5 }, M: { pins: 'R1.2 D1.1' }, G: { pins: 'D1.2', ...GND } }), circuit({ R1: resistor('330 Ω'), D1: led() }, { V: { pins: 'R1.1', ...V5 }, M: { pins: 'R1.2 D1.2' }, G: { pins: 'D1.1', ...GND } }), 'its anode is on the 0 V side'),
  pair('reversed-polarity', 'an electrolytic capacitor backwards', circuit({ C1: polarised }, { V: { pins: 'C1.2', ...V5 }, G: { pins: 'C1.1', ...GND } }), circuit({ C1: polarised }, { V: { pins: 'C1.1', ...V5 }, G: { pins: 'C1.2', ...GND } }), 'its + pin is on the 0 V side'),
  pair('led-without-resistor', 'an LED straight across the supply', circuit({ J1: supply, D1: led() }, { V: { pins: 'J1.1 D1.2', ...V5 }, G: { pins: 'J1.2 D1.1', ...GND } }), lamp('330 Ω'), 'D1 has no resistor between'),
  pair('led-without-resistor', 'an LED straight on an output', powered([['OUT', 'output']], { X: { pins: 'U1.3 D1.2' }, G2: { pins: 'D1.1', ...GND } }, { D1: led() }), powered([['OUT', 'output']], { X: { pins: 'U1.3 R1.1' }, Y: { pins: 'R1.2 D1.2' }, G2: { pins: 'D1.1', ...GND } }, { D1: led(), R1: resistor('330 Ω') }), 'D1 has no resistor'),
  pair('missing-pull-up', 'an open-drain output with no pull-up', powered([['INT', 'open_drain'], ['IRQ', 'input']], { X: { pins: 'U1.3 U1.4' } }), powered([['INT', 'open_drain'], ['IRQ', 'input']], { X: { pins: 'U1.3 U1.4 R1.1' }, P: { pins: 'R1.2', ...V5 } }, { R1: resistor('10 kΩ') }), 'U1 pin 3 (INT) can only pull it low'),
  pair('missing-pull-up', 'an I²C bus with no pull-ups', powered([['SDA', 'bidirectional']], { SDA: { pins: 'U1.3 U2.3' } }, { U2: chip([['SDA', 'bidirectional']]) }), powered([['SDA', 'bidirectional']], { SDA: { pins: 'U1.3 U2.3 R1.1' }, P: { pins: 'R1.2', ...V3 } }, { U2: chip([['SDA', 'bidirectional']]), R1: resistor('4.7 kΩ') }), 'SDA has no pull-up resistor'),
  pair('missing-decoupling', 'a chip with no capacitor on its supply', fedWith(5), powered([], {}), 'VIN feeds U1 and has no capacitor on it'),
  pair('suspicious-pin', 'a ground pin on a supply', circuit({ U1: { ...chip(), pins: [['VDD', 'passive'], ['GND', 'passive']] } }, { V: { pins: 'U1.1 U1.2', ...V5 } }), circuit({ U1: { ...chip(), pins: [['VDD', 'passive'], ['GND', 'passive']] } }, { V: { pins: 'U1.1', ...V5 }, G: { pins: 'U1.2', ...GND } }), 'U1 pin 2 (GND) looks like a ground pin and is on V'),
  pair('suspicious-pin', 'transmit joined to transmit', circuit({ U1: chip([['TXD', 'output'], ['RXD', 'input']]), U2: chip([['TX', 'bidirectional'], ['RX', 'input']]) }, { S: { pins: 'U1.3 U2.3' } }), circuit({ U1: chip([['TXD', 'output'], ['RXD', 'input']]), U2: chip([['TX', 'bidirectional'], ['RX', 'input']]) }, { S: { pins: 'U1.3 U2.4' }, T: { pins: 'U1.4 U2.3' } }), 'are both transmit pins'),

  pair('via-too-small', 'a 0.4 mm via where 0.6 mm is asked for', board({}, (d) => via(d, 'A', 10, 10, 0.4, 0.3)), board({}, (d) => via(d, 'A', 10, 10, 0.6, 0.3)), 'A A via is 0.4 mm across; the minimum is 0.6 mm'),
  pair('hole-too-small', 'a 0.2 mm hole in a pad', board({ T1: { x: 10, y: 10, pads: drilled(0.6, 0.2) } }, oshPark), board({ T1: { x: 10, y: 10, pads: drilled(1.6, 0.8) } }, oshPark), 'the minimum is 0.254 mm, set by OSH Park, 2 layers'),
  pair('annular-ring', 'a thin ring around a pad', board({ T1: { x: 10, y: 10, pads: drilled(1, 0.8) } }, oshPark), board({ T1: { x: 10, y: 10, pads: drilled(1.6, 0.8) } }, oshPark), 'is 0.1 mm; the minimum is 0.127 mm'),
  pair('annular-ring', 'a via that is all hole', board({}, (d) => via(d, 'A', 10, 10, 0.6, 0.6)), board({}, (d) => via(d, 'A', 10, 10, 0.8, 0.6)), 'no ring is left'),
  pair('holes-too-close', 'two vias in one place', board({}, (d) => (via(d, 'A', 10, 10), via(d, 'A', 10.2, 10))), board({}, (d) => (via(d, 'A', 10, 10), via(d, 'A', 11, 10))), 'run into each other'),
  pair('holes-too-close', 'holes 0.1 mm apart for a factory that needs 0.127 mm', board({}, (d) => (oshPark(d), via(d, 'A', 10, 10), via(d, 'A', 10.4, 10))), board({}, (d) => (oshPark(d), via(d, 'A', 10, 10), via(d, 'A', 10.45, 10))), '0.1 mm apart; the minimum is 0.127 mm'),
  pair('copper-near-hole', 'a track through a mounting hole', board({}, (d) => (track(d, 'A', [5, 10], [20, 10]), d.mechanical.mountingHoles.push({ id: 'h', position: { x: mm(12), y: mm(11) }, diameter: mm(3.2) }))), board({}, (d) => (track(d, 'A', [5, 10], [20, 10]), d.mechanical.mountingHoles.push({ id: 'h', position: { x: mm(12), y: mm(13) }, diameter: mm(3.2) }))), 'A mounting hole cuts into a A track'),
  pair('copper-near-edge', 'a track 0.1 mm from the edge', board({}, (d) => track(d, 'A', [5, 0.225], [20, 0.225])), board({}, (d) => track(d, 'A', [5, 0.5], [20, 0.5])), 'is 0.1 mm from the board edge; the minimum is 0.3 mm'),
  pair('copper-near-edge', 'a track that leaves the board', board({}, (d) => track(d, 'A', [35, 10], [45, 10])), board({}, (d) => track(d, 'A', [30, 10], [39, 10])), 'crosses the board edge'),
  pair('part-off-board', 'a part beside the board', board({ X1: { x: 60, y: 10 } }), board({ X1: { x: 20, y: 10 } }), 'X1 is off the board'),
  pair('part-off-board', 'a body hanging over the edge', board({ X1: { x: 37, y: 10, body: [10, 4] } }), board({ X1: { x: 34, y: 10, body: [10, 4] } }), 'hangs over the board edge'),
  pair('parts-overlap', 'two bodies in one place', board({ X1: { x: 10, y: 10, body: [4, 2] }, X2: { x: 13, y: 10, body: [4, 2] } }), board({ X1: { x: 10, y: 10, body: [4, 2] }, X2: { x: 14, y: 10, body: [4, 2] } }), 'X1 and X2 overlap by 1 mm'),
  pair('parts-overlap', 'courtyards that overlap', board({ X1: { x: 10, y: 10, body: [4, 2], courtyard: [5, 3] }, X2: { x: 14.5, y: 10, body: [4, 2], courtyard: [5, 3] } }), board({ X1: { x: 10, y: 10, body: [4, 2], courtyard: [5, 3] }, X2: { x: 14.5, y: 10, body: [4, 2], courtyard: [5, 3], side: 'back' } }), 'The courtyards of X1 and X2 overlap by 0.5 mm'),
  pair('zones-overlap', 'two pours on one layer', board({}, (d) => (area(d, 'A', [2, 2, 20, 20]), area(d, 'B', [15, 5, 20, 10]))), board({}, (d) => (area(d, 'A', [2, 2, 20, 20]), area(d, 'B', [22, 5, 10, 10]))), 'The A and B copper areas overlap'),
  pair('zone-crosses-edge', 'a pour drawn past the edge', board({}, (d) => area(d, 'A', [-1, -1, 42, 32])), board({}, (d) => area(d, 'A', [0, 0, 40, 30])), 'reaches past the board edge'),
  pair('outside-profile', 'four layers for a two-layer service', board({}, (d) => (oshPark(d), (d.pcb.layers = createLayers(4)))), board({}, oshPark), 'The board has 4 copper layers, and OSH Park, 2 layers is for 2'),
  pair('not-routed', 'two pads with nothing between them', board({ X1: { x: 10, y: 10 }, X2: { x: 20, y: 10 } }, (d) => void d.connectivity.nets[0]!.pins.push({ componentId: 'X1', pinId: 'p2' }, { componentId: 'X2', pinId: 'p1' })), board({ X1: { x: 10, y: 10 }, X2: { x: 20, y: 10 } }, (d) => (d.connectivity.nets[0]!.pins.push({ componentId: 'X1', pinId: 'p2' }, { componentId: 'X2', pinId: 'p1' }), track(d, 'A', [11, 10], [19, 10]))), '1 connection is not routed yet'),
  pair('joined-by-area', 'two pads that only a copper area joins', board({ X1: { x: 10, y: 10 }, X2: { x: 20, y: 10 } }, (d) => void (joinPads(d), area(d, 'A', [2, 2, 30, 20]))), board({ X1: { x: 10, y: 10 }, X2: { x: 20, y: 10 } }, (d) => (joinPads(d), area(d, 'A', [2, 2, 30, 20]), track(d, 'A', JOINED[0], JOINED[1]))), '1 connection depends on a copper area whose fill is not worked out, so it is not confirmed'),
  pair('track-current', '3 A down a 0.25 mm track', board({}, (d) => (track(d, 'A', [5, 10], [20, 10]), (d.connectivity.nets[0]!.maxCurrent = 3))), board({}, (d) => (track(d, 'A', [5, 10], [20, 10], 2), (d.connectivity.nets[0]!.maxCurrent = 3))), 'A is expected to carry 3 A'),
];
