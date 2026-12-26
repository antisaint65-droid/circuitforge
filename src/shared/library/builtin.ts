import { BUILTIN_COMPONENTS } from '../components/catalog';
import type { Characteristic } from '../components/characteristics';
import type { ComponentDefinition, Pin } from '../components/model';
import { shapeRef } from '../components/ownership';
import type { Provenance } from '../components/provenance';
import { deepFreeze } from '../core/immutable';
import { mm } from '../core/units';
import type { Footprint, Graphic, SymbolShape } from '../shapes/model';
import { makeBoxSymbol, makeFootprint } from './makers';
import type { LibraryBundle } from './model';

/**
 * Parts that come with the app. Four are generic. Three are real products,
 * whose figures were read from the maker's datasheet by software while this
 * version was written. No person has confirmed them, so they are never called
 * manufacturer-verified. A published version here never changes: add a new one.
 */
const READ_AT = Date.UTC(2026, 11, 26, 18);

const software = { by: 'CircuitForge, automated reading', at: READ_AT, method: 'software', where: 'here' } as const;
const datasheet = (manufacturer: string, document: string, url: string) => (location: string): Provenance => ({ basis: 'manufacturer', manufacturer, document, url, location, check: software });
const NE555 = datasheet('Texas Instruments', 'NE555 datasheet, SLFS022K, revised March 2026', 'https://www.ti.com/lit/ds/symlink/ne555.pdf');
const HC00 = datasheet('Texas Instruments', 'SN74HC00 datasheet, SCLS181H, revised August 2021', 'https://www.ti.com/lit/ds/symlink/sn74hc00.pdf');
const CRCW = datasheet('Vishay', 'D/CRCW e3 datasheet, document 20035, 14 April 2026', 'https://www.vishay.com/docs/20035/dcrcwe3.pdf');
/** The size came from the document, but which measurement is which had to be worked out from the drawing's numbers. */
const inferred = (source: Provenance, note: string): Provenance => {
  const { check: _check, ...rest } = source;
  return { ...rest, note };
};

type Values = Pick<Characteristic, 'min' | 'typ' | 'max' | 'conditions' | 'packageId'>;
const rating = (property: string, limit: Characteristic['limit'], unit: string, provenance: Provenance, values: Values): Characteristic => ({ property, limit, unit, ...values, provenance });

const OWN: Provenance = { basis: 'user', enteredBy: 'CircuitForge', note: 'A generic drawing made for this app.' };
const pen = mm(0.254);
const symbol = (base: string, name: string, shape: Pick<SymbolShape, 'pins' | 'graphics' | 'width' | 'height'> & Partial<SymbolShape>): SymbolShape => ({ id: shapeRef(base, 1), version: 1, name, source: 'builtin', provenance: OWN, ...shape });
const p = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
/** Two wires on one line, ending at the drawing. */
const inline = (left: string, right: string, length: number): SymbolShape['pins'] => [
  { pinId: left, unit: 1, position: p(-5.08, 0), side: 'left', length: mm(length) },
  { pinId: right, unit: 1, position: p(5.08, 0), side: 'right', length: mm(length) },
];
const lines = (...points: [number, number][]): Graphic => ({ kind: 'polyline', points: points.map(([x, y]) => p(x, y)), stroke: pen });

const SYMBOLS = {
  resistor: symbol('cf-sym-resistor', 'Resistor', {
    width: mm(10.16), height: mm(2.54), pins: inline('p1', 'p2', 2.54), hidePinNames: true, hidePinNumbers: true,
    graphics: [{ kind: 'rect', points: [p(-2.54, -1.016), p(2.54, 1.016)], stroke: pen }],
  }),
  capacitor: symbol('cf-sym-capacitor', 'Capacitor', {
    width: mm(10.16), height: mm(4.064), pins: inline('p1', 'p2', 4.318), hidePinNames: true, hidePinNumbers: true,
    graphics: [lines([-0.762, -2.032], [-0.762, 2.032]), lines([0.762, -2.032], [0.762, 2.032])],
  }),
  led: symbol('cf-sym-led', 'LED', {
    width: mm(10.16), height: mm(7.62), pins: inline('p1', 'p2', 3.81), hidePinNames: true, hidePinNumbers: true,
    graphics: [
      lines([-1.27, -1.27], [-1.27, 1.27]),
      { ...lines([1.27, -1.27], [1.27, 1.27], [-1.27, 0], [1.27, -1.27]), fill: 'body' },
      lines([0, -1.905], [-1.524, -3.429], [-0.762, -3.429], [-1.524, -3.429], [-1.524, -2.667]),
      lines([1.27, -1.905], [-0.254, -3.429], [0.508, -3.429], [-0.254, -3.429], [-0.254, -2.667]),
    ],
  }),
};

const generic = (id: string, change: (seed: ComponentDefinition) => Partial<ComponentDefinition>): ComponentDefinition => {
  const seed = BUILTIN_COMPONENTS.find((d) => d.id === id)!;
  // The seed's footprint was only a KiCad name with no shape behind it.
  const { footprintRef: _name, ...rest } = structuredClone(seed) as ComponentDefinition;
  return { ...rest, version: seed.version + 1, ...change(seed) };
};
const pinNote: Provenance = { basis: 'user', enteredBy: 'CircuitForge', note: 'Usual numbering for this kind of part. Check the part you buy.' };
const drawn = (s: SymbolShape) => ({ symbolRef: s.id, symbols: [{ ref: s.id, name: s.name }] });

const pin = (number: number, name: string, type: Pin['type'], more: Partial<Pin> = {}): Pin => ({ id: `p${number}`, number: String(number), name, type, required: true, ...more });

function soic(base: string, name: string, count: number, source: Provenance, length: number, width: number): Footprint {
  return {
    id: shapeRef(base, 1), version: 1, name, source: 'builtin', provenance: source,
    ...makeFootprint({ layout: 'dual_row', mount: 'smd', count, pitch: mm(1.27), span: mm(5.4), padLength: mm(1.55), padWidth: mm(0.6), body: { length, width } }),
  };
}
const SOIC_NOTE = 'Pad sizes 1.55 and 0.6 mm, pitch 1.27 mm and span 5.4 mm are printed on the drawing. Reading them as pad length, pad width and centre distance fits the 6.2 mm lead span, but compare it with the drawing.';

const TIMER_PINS: Pin[] = [
  pin(1, 'GND', 'power_in', { role: 'ground' }),
  pin(2, 'TRIG', 'input', { function: 'Starts the timing cycle' }),
  pin(3, 'OUT', 'output', { function: 'Timer output' }),
  pin(4, 'RESET', 'input', { active: 'low', inverted: true, function: 'Forces the output low' }),
  pin(5, 'CONT', 'bidirectional', { required: false, function: 'Sets the comparator thresholds' }),
  pin(6, 'THRES', 'input', { function: 'Ends the timing cycle' }),
  pin(7, 'DISCH', 'open_collector', { required: false, function: 'Discharges the timing capacitor' }),
  pin(8, 'VCC', 'power_in', { role: 'power', voltageRange: { min: 4.5, max: 16 } }),
];
const timerSymbol = symbol('cf-sym-ne555', 'NE555 timer', makeBoxSymbol(TIMER_PINS));
const timerFootprint = soic('cf-fp-ti-d0008a', 'TI D0008A (SOIC-8)', 8, inferred(NE555('Drawing 4214825/C, example board layout'), SOIC_NOTE), mm(5), mm(3.98));

const GATE_PINS: Pin[] = [
  ...[[1, 2, 3], [4, 5, 6], [9, 10, 8], [12, 13, 11]].flatMap(([a, b, y], i) => [
    pin(a!, `${i + 1}A`, 'input', { unit: i + 1 }),
    pin(b!, `${i + 1}B`, 'input', { unit: i + 1 }),
    pin(y!, `${i + 1}Y`, 'output', { unit: i + 1, inverted: true }),
  ]),
  pin(7, 'GND', 'power_in', { role: 'ground', unit: 5 }),
  pin(14, 'VCC', 'power_in', { role: 'power', unit: 5, voltageRange: { min: 2, max: 6 } }),
].sort((a, b) => Number(a.number) - Number(b.number));
/** Four NAND gates, and the supply as a fifth section. */
const gateSymbol = symbol('cf-sym-quad-nand', 'Quad 2-input NAND', {
  width: mm(20.32), height: mm(15.24),
  unitNames: ['Gate 1', 'Gate 2', 'Gate 3', 'Gate 4', 'Supply'],
  pins: GATE_PINS.map((x): SymbolShape['pins'][number] => {
    const at = { pinId: x.id, unit: x.unit! };
    if (x.role) return { ...at, position: p(0, x.role === 'power' ? -7.62 : 7.62), side: x.role === 'power' ? 'top' : 'bottom', length: mm(2.54) };
    if (x.type === 'output') return { ...at, position: p(7.62, 0), side: 'right', length: mm(3.81) };
    return { ...at, position: p(-7.62, x.name.endsWith('A') ? -2.54 : 2.54), side: 'left', length: mm(3.81) };
  }),
  graphics: [
    ...[1, 2, 3, 4].flatMap((unit): Graphic[] => [
      { ...lines([0, -3.81], [-3.81, -3.81], [-3.81, 3.81], [0, 3.81]), unit },
      { kind: 'arc', points: [p(0, -3.81), p(3.81, 0), p(0, 3.81)], stroke: pen, unit },
    ]),
    { kind: 'rect', points: [p(-5.08, -5.08), p(5.08, 5.08)], stroke: pen, fill: 'body', unit: 5 },
  ],
});
const gateFootprint = soic('cf-fp-ti-d0014a', 'TI D0014A (SOIC-14)', 14, inferred(HC00('Drawing 4220718/A, example board layout'), SOIC_NOTE), mm(8.75), mm(4));

const chipFootprint: Footprint = {
  id: shapeRef('cf-fp-crcw0805', 1), version: 1, name: 'Vishay CRCW0805 reflow pads', source: 'builtin',
  provenance: inferred(CRCW('Page 11, recommended solder pads'), 'G 1.00, Y 0.95, X 1.45 and Z 2.90 mm are printed. Reading G as the gap, Y as pad length and X as pad width fits, because 1.00 + 2 × 0.95 = 2.90.'),
  ...makeFootprint({ layout: 'two_pad', mount: 'smd', count: 2, pitch: 0, span: mm(1.95), padLength: mm(0.95), padWidth: mm(1.45), body: { length: mm(2), width: mm(1.25) } }),
};

const powerSeed = BUILTIN_COMPONENTS.find((d) => d.id === 'cf-power-input-2')!;
const powerSymbol = symbol('cf-sym-power-input-2', 'Power input, 2-pin', {
  width: mm(12.7), height: mm(10.16),
  pins: powerSeed.pins.map((x, i) => ({ pinId: x.id, unit: 1, position: p(6.35, i * 2.54), side: 'right' as const, length: mm(2.54) })),
  graphics: [{ kind: 'rect', points: [p(-3.81, -2.54), p(3.81, 5.08)], stroke: pen, fill: 'body' }],
});

const WE_LED = datasheet('Würth Elektronik', 'WL-SMCW 150080RS75000 datasheet, revision 003.000', 'https://www.we-online.com/components/products/datasheet/150080RS75000.pdf');
const WE_PIN = datasheet('Würth Elektronik', 'WR-PHD 61300211121 datasheet, revision 003.000', 'https://www.we-online.com/components/products/datasheet/61300211121.pdf');
const KEMET_PADS = datasheet('KEMET', 'C0G ceramic chip capacitors, C1003_C0G, 21 July 2016', 'https://www.datasheetq.com/ja/pdf-html/880724/ETC/10page/C0603C101F1GACTU.html');
const KEMET_SIZE = datasheet('KEMET', 'X7R ceramic chip capacitors, C1002_X7R_SMD, 22 June 2015', 'https://docs.rs-online.com/9d72/0900766b8144b59e.pdf');
/** A generic part borrows one maker's drawing. Another maker's part may want other pads. */
const EXAMPLE_ONLY = 'One maker\'s drawing, used for the generic part. Check the pads for the part you buy.';

const capacitorFootprint: Footprint = {
  id: shapeRef('cf-fp-c0805', 1), version: 1, name: 'KEMET 0805 pads, density B', source: 'builtin',
  provenance: { ...KEMET_PADS('Page 10, table 3, 0805, density level B: C 0.90, Y 1.15, X 1.45 mm'), note: EXAMPLE_ONLY },
  ...makeFootprint({ layout: 'two_pad', mount: 'smd', count: 2, pitch: 0, span: mm(1.8), padLength: mm(1.15), padWidth: mm(1.45), body: { length: mm(2), width: mm(1.25) } }),
};
const ledFootprint: Footprint = {
  id: shapeRef('cf-fp-led0805', 1), version: 1, name: 'Würth 0805 LED pads', source: 'builtin',
  provenance: { ...WE_LED('Page 1, recommended land pattern: 3.2 overall, 1.0 gap, 1.3 mm wide'), note: `${EXAMPLE_ONLY} Pad 1 is the cathode.` },
  ...makeFootprint({ layout: 'two_pad', mount: 'smd', count: 2, pitch: 0, span: mm(2.1), padLength: mm(1.1), padWidth: mm(1.3), body: { length: mm(2), width: mm(1.25) } }),
};
const headerFootprint: Footprint = {
  id: shapeRef('cf-fp-header-1x02', 1), version: 1, name: 'Pin header 1×2, 2.54 mm', source: 'builtin',
  provenance: { ...WE_PIN('Page 1, recommended hole pattern: 1.10 mm holes, 2.54 mm apart'), note: `${EXAMPLE_ONLY} The drawing gives no copper size, so CircuitForge chose 1.7 mm pads.` },
  ...makeFootprint({ layout: 'single_row', mount: 'through_hole', count: 2, pitch: mm(2.54), span: 0, padLength: mm(1.7), padWidth: mm(1.7), drill: mm(1.1), body: { length: mm(5.08), width: mm(2.54) } }),
};

const PARTS: { definition: ComponentDefinition; symbols: SymbolShape[]; footprints: Footprint[]; note: string }[] = [
  { definition: generic('cf-resistor', () => ({ categoryId: 'resistors', tags: ['generic'], provenance: { pins: pinNote }, ...drawn(SYMBOLS.resistor) })), symbols: [SYMBOLS.resistor], footprints: [], note: 'Category and symbol' },
  { definition: generic('cf-capacitor', () => ({ categoryId: 'capacitors', tags: ['generic'], provenance: { pins: pinNote }, ...drawn(SYMBOLS.capacitor) })), symbols: [SYMBOLS.capacitor], footprints: [], note: 'Category and symbol' },
  { definition: generic('cf-led', () => ({ categoryId: 'leds', tags: ['generic'], provenance: { pins: pinNote }, ...drawn(SYMBOLS.led) })), symbols: [SYMBOLS.led], footprints: [], note: 'Category and symbol' },
  { definition: generic('cf-power-input-2', () => ({ categoryId: 'connectors', tags: ['generic'], provenance: { pins: pinNote }, ...drawn(powerSymbol) })), symbols: [powerSymbol], footprints: [], note: 'Category and symbol' },
  {
    note: 'First version',
    symbols: [SYMBOLS.resistor],
    footprints: [chipFootprint],
    definition: {
      id: 'cf-vishay-crcw0805', version: 1, name: 'CRCW0805 series', description: 'Thick film chip resistor, 0805. Choose the resistance when you place it.',
      category: 'passive', categoryId: 'resistors', subcategory: 'Thick film chip', tags: ['0805', 'smd'], referencePrefix: 'R', source: 'builtin', specifications: [],
      manufacturer: 'Vishay', partNumber: 'CRCW0805', datasheets: [{ title: 'D/CRCW e3, document 20035', url: CRCW('').url!, revision: '14 April 2026' }],
      pins: [pin(1, '1', 'passive'), pin(2, '2', 'passive')],
      ...drawn(SYMBOLS.resistor),
      footprintRef: chipFootprint.id,
      packages: [{ id: '0805', name: '0805', footprintRef: chipFootprint.id, body: { length: mm(2), width: mm(1.25), height: mm(0.5), provenance: CRCW('Page 11, dimensions, nominal') } }],
      simulationModel: { kind: 'primitive', ref: 'R' },
      provenance: { identity: CRCW('Page 1'), pins: { ...pinNote, note: 'A resistor has no polarity, so the numbers are only labels.' } },
      characteristics: [
        rating('resistance', 'characteristic', 'Ω', CRCW('Page 1'), { min: 1, max: 10e6, conditions: 'Values offered. A 0 Ω jumper also exists.' }),
        rating('power_dissipation', 'recommended', 'W', CRCW('Page 2'), { max: 0.125, conditions: 'At 70 °C, standard operation' }),
        rating('power_dissipation', 'recommended', 'W', CRCW('Pages 1 and 2'), { max: 0.25, conditions: 'At 70 °C, extended operation' }),
        rating('working_voltage', 'recommended', 'V', CRCW('Page 1'), { max: 150, conditions: 'DC, or AC RMS' }),
        rating('tolerance', 'nominal', '%', CRCW('Page 1'), { typ: 1, conditions: 'Ordering option' }),
        rating('tolerance', 'nominal', '%', CRCW('Page 1'), { typ: 5, conditions: 'Ordering option' }),
        rating('ambient_temperature', 'recommended', '°C', CRCW('Page 1'), { min: -55, max: 155 }),
      ],
    },
  },
  {
    note: 'First version',
    symbols: [timerSymbol],
    footprints: [timerFootprint],
    definition: {
      id: 'cf-ti-ne555', version: 1, name: 'NE555', description: 'Precision timer for delays and oscillators',
      category: 'integrated_circuit', categoryId: 'logic-timing', subcategory: 'Timers', tags: ['timer', '555', 'oscillator'], referencePrefix: 'U', source: 'builtin', specifications: [],
      manufacturer: 'Texas Instruments', partNumber: 'NE555', datasheets: [{ title: 'NE555, SLFS022K', url: NE555('').url!, revision: 'March 2026' }],
      pins: TIMER_PINS,
      ...drawn(timerSymbol),
      footprintRef: timerFootprint.id,
      packages: [{ id: 'd', name: 'SOIC-8', partNumber: 'NE555D', footprintRef: timerFootprint.id, body: { length: mm(5), width: mm(3.98), height: mm(1.75), provenance: NE555('Drawing 4214825/C, largest sizes') } }],
      provenance: { identity: NE555('Page 1'), pins: NE555('Section 4, table 4-1, page 3') },
      characteristics: [
        rating('supply_voltage', 'absolute_maximum', 'V', NE555('Section 5.1, page 4'), { max: 18 }),
        rating('supply_voltage', 'recommended', 'V', NE555('Section 5.3, page 4'), { min: 4.5, max: 16 }),
        rating('output_current', 'absolute_maximum', 'A', NE555('Section 5.1, page 4'), { min: -0.225, max: 0.225 }),
        rating('output_current', 'recommended', 'A', NE555('Section 5.3, page 4'), { min: -0.2, max: 0.2 }),
        rating('ambient_temperature', 'recommended', '°C', NE555('Section 5.3, page 4'), { min: 0, max: 70 }),
        rating('junction_temperature', 'absolute_maximum', '°C', NE555('Section 5.1, page 4'), { max: 150 }),
        rating('storage_temperature', 'absolute_maximum', '°C', NE555('Section 5.1, page 4'), { min: -65, max: 150 }),
        rating('thermal_resistance_ja', 'characteristic', '°C/W', { basis: 'unknown', document: 'NE555 datasheet, SLFS022K', location: 'Section 5.4, page 5', note: 'The table could not be read reliably by software, so no figure is given. Look it up there.' }, { packageId: 'd' }),
      ],
    },
  },
  {
    note: 'First version',
    symbols: [gateSymbol],
    footprints: [gateFootprint],
    definition: {
      id: 'cf-ti-sn74hc00', version: 1, name: 'SN74HC00', description: 'Four 2-input NAND gates in one package',
      category: 'integrated_circuit', categoryId: 'logic-timing', subcategory: 'Logic gates', tags: ['nand', 'gate', 'logic', '74hc00'], referencePrefix: 'U', source: 'builtin', specifications: [],
      manufacturer: 'Texas Instruments', partNumber: 'SN74HC00', datasheets: [{ title: 'SN74HC00, SCLS181H', url: HC00('').url!, revision: 'August 2021' }],
      pins: GATE_PINS,
      ...drawn(gateSymbol),
      footprintRef: gateFootprint.id,
      packages: [{ id: 'd', name: 'SOIC-14', partNumber: 'SN74HC00D', footprintRef: gateFootprint.id, body: { length: mm(8.75), width: mm(4), height: mm(1.75), provenance: HC00('Drawing 4220718/A, largest sizes') } }],
      provenance: { identity: HC00('Page 1'), pins: HC00('Section 5, table 5-1, page 3') },
      characteristics: [
        rating('supply_voltage', 'absolute_maximum', 'V', HC00('Section 6.1, page 4'), { min: -0.5, max: 7 }),
        rating('supply_voltage', 'recommended', 'V', HC00('Section 6.3, page 4'), { min: 2, typ: 5, max: 6 }),
        rating('output_current', 'absolute_maximum', 'A', HC00('Section 6.1, page 4'), { min: -0.025, max: 0.025, conditions: 'Continuous, output between 0 V and VCC' }),
        rating('supply_current', 'absolute_maximum', 'A', HC00('Section 6.1, page 4'), { min: -0.05, max: 0.05, conditions: 'Continuous, through VCC or GND' }),
        rating('ambient_temperature', 'recommended', '°C', HC00('Section 6.3, page 4'), { min: -40, max: 85 }),
        rating('junction_temperature', 'absolute_maximum', '°C', HC00('Section 6.1, page 4'), { max: 150 }),
        rating('storage_temperature', 'absolute_maximum', '°C', HC00('Section 6.1, page 4'), { min: -65, max: 150 }),
        rating('thermal_resistance_ja', 'characteristic', '°C/W', HC00('Section 6.4, page 5'), { typ: 133.6, packageId: 'd' }),
      ],
    },
  },
];

type Body = NonNullable<NonNullable<ComponentDefinition['packages']>[number]['body']>;
/** The next version of a generic part: the same part, now with a footprint and so a place on the board. */
const withFootprint = (id: string, footprint: Footprint, packageName: string, body: Body): (typeof PARTS)[number] => {
  const last = PARTS.findLast((p) => p.definition.id === id)!;
  return {
    note: 'Footprint and body size',
    symbols: last.symbols,
    footprints: [footprint],
    definition: { ...last.definition, version: last.definition.version + 1, footprintRef: footprint.id, packages: [{ id: 'standard', name: packageName, footprintRef: footprint.id, body }] },
  };
};
PARTS.push(
  withFootprint('cf-resistor', chipFootprint, '0805', { length: mm(2), width: mm(1.25), height: mm(0.5), provenance: { ...CRCW('Page 11, dimensions, nominal'), note: EXAMPLE_ONLY } }),
  // No height: it depends on the capacitance and voltage, so any figure would be a guess.
  withFootprint('cf-capacitor', capacitorFootprint, '0805', { length: mm(2), width: mm(1.25), provenance: { ...KEMET_SIZE('Page 3, dimensions, 0805'), note: EXAMPLE_ONLY } }),
  withFootprint('cf-led', ledFootprint, '0805', { length: mm(2), width: mm(1.25), height: mm(0.7), provenance: { ...WE_LED('Page 1, dimensions'), note: EXAMPLE_ONLY } }),
  withFootprint('cf-power-input-2', headerFootprint, '1×2 pin header', { length: mm(5.08), width: mm(2.54), height: mm(8.54), provenance: { ...WE_PIN('Page 1, dimensions: 11.54 mm overall, less 3.0 mm below the board'), note: EXAMPLE_ONLY } }),
);

export interface BuiltinPart extends LibraryBundle {
  note: string;
}
/** Every published version, oldest first. The seeds are what the project templates use. */
export const BUILTIN_PARTS: readonly BuiltinPart[] = deepFreeze([
  ...BUILTIN_COMPONENTS.map((definition) => ({ definition, symbols: [], footprints: [], note: 'First version' })),
  ...PARTS,
]);
export const BUILTIN_PUBLISHED_AT = READ_AT;
