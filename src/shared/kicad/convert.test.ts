import { describe, expect, it } from 'vitest';
import { KICAD_FOOTPRINT, KICAD_SYMBOLS } from '../../../tests/fixtures/library';
import { mm } from '../core/units';
import { exportFootprint, exportSymbolLibrary } from './export';
import { importFootprint } from './footprintImport';
import { readKicadFile } from './interop';
import { importSymbolLibrary } from './symbolImport';

const rootOf = (text: string) => {
  const file = readKicadFile(text);
  if (!file.ok) throw new Error(file.error);
  return file.value.root;
};
const symbols = (text = KICAD_SYMBOLS) => importSymbolLibrary(rootOf(text), 'gates.kicad_sym', 5);
const footprint = (text = KICAD_FOOTPRINT) => importFootprint(rootOf(text), 'SOIC-14.kicad_mod', 5);
const part = (name: string) => symbols().parts.find((p) => p.definition.name === name)!;
const said = (notes: { level: string; message: string }[], text: string) => notes.filter((n) => n.message.includes(text)).map((n) => n.level);

describe('KiCad symbols', () => {
  it('keep pin numbers, types and sections', () => {
    const { definition: d } = part('HC00');
    expect(d.pins.map((p) => [p.number, p.name, p.type, p.unit]).sort((a, b) => Number(a[0]) - Number(b[0]))).toEqual([
      ['1', '1A', 'input', 1], ['2', '1B', 'input', 1], ['3', '1Y', 'output', 1], ['4', '2A', 'input', 2], ['5', '2B', 'input', 2], ['6', '2Y', 'output', 2], ['7', 'GND', 'power_in', 5],
      ['8', '3Y', 'output', 3], ['9', '3A', 'input', 3], ['10', '3B', 'input', 3], ['11', '4Y', 'output', 4], ['12', '4A', 'input', 4], ['13', '4B', 'input', 4], ['14', 'VCC', 'power_in', 5],
    ]);
    expect(d.pins.find((p) => p.number === '3')).toMatchObject({ inverted: true, active: 'low' });
  });
  it('keep the drawing, with Y turned the right way up', () => {
    const [symbol] = part('HC00').symbols;
    expect(symbol!.pins.find((p) => p.pinId === 'p1')).toEqual({ pinId: 'p1', unit: 1, position: { x: mm(-7.62), y: mm(-2.54) }, side: 'left', length: mm(2.54) });
    expect(symbol!.pins.find((p) => p.pinId === 'p14')!.side).toBe('top');
    expect(symbol!.graphics).toHaveLength(9);
    expect(symbol!.graphics![0]).toEqual({ kind: 'arc', points: [{ x: 0, y: mm(3.81) }, { x: mm(3.81), y: 0 }, { x: 0, y: mm(-3.81) }], stroke: mm(0.254), fill: 'body', unit: 1 });
  });
  it('keep names, numbers, links, tags and fields with no place of their own', () => {
    expect(part('HC00').definition).toMatchObject({
      manufacturer: 'Texas Instruments', partNumber: 'SN74HC00D', description: 'Quad NAND', tags: ['nand', 'gate'], footprintRef: 'Package_SO:SOIC-14',
      datasheets: [{ title: 'Datasheet', url: 'https://www.ti.com/lit/ds/symlink/sn74hc00.pdf' }], fields: { Shelf: 'B12' }, source: 'kicad',
    });
  });
  it('are third-party data, whatever they say about themselves', () => {
    expect(part('HC00').definition.provenance!.pins).toEqual({ basis: 'third_party', document: 'gates.kicad_sym', enteredBy: 'KiCad import', enteredAt: 5 });
  });
  it('take the pins of the symbol they extend, and their own name', () => {
    expect(part('HCT00').definition.pins).toHaveLength(14);
    expect(part('HCT00').definition.id).not.toBe(part('HC00').definition.id);
  });
  it('read bars, hidden pins, other functions and stacked pads', () => {
    const { definition: d } = part('TAB');
    expect(d.pins[0]).toMatchObject({ name: 'RESET', active: 'low', hidden: true, alternates: ['SDA'], type: 'open_collector' });
    expect(d.pins[0]).not.toHaveProperty('inverted');
    expect([d.pins[1]!.number, d.packages![0]!.pads]).toEqual(['2', { p2: ['2', '4'] }]);
  });
  it('say what was refused, changed or left out', () => {
    const { notes } = symbols();
    expect(said(notes, 'power label')).toEqual(['refused']);
    expect(said(notes, 'joined to pads 2, 4')).toEqual(['changed']);
    expect(said(notes, '"bezier"')).toEqual(['left_out']);
  });
  it('are refused one at a time when damaged, never half converted', () => {
    const one = (body: string) => symbols(`(kicad_symbol_lib (symbol "X" (property "Reference" "U") (symbol "X_1_1" ${body})) (symbol "Fine" (symbol "Fine_1_1")))`);
    const pin = (type: string, at: string, n: string, name = 'A') => `(pin ${type} line (at ${at}) (length 1) (name "${name}") (number "${n}"))`;
    for (const [body, reason] of [
      [pin('laser', '0 0 0', '1'), 'unknown type'],
      [pin('input', '0 0 45', '1'), 'right angle'],
      [pin('input', '0 x 0', '1'), 'not a number'],
      [pin('input', '0 0 0', ''), 'no number'],
      [pin('input', '99999 0 0', '1'), 'over 10 metres'],
      [pin('input', '0 0 0', '1') + pin('output', '0 0 0', '1', 'B'), 'two different pins'],
      [pin('input', '0 0 0', '[1-99999]'), 'makes no sense'],
    ] as const) {
      const { parts, notes } = one(body);
      expect([reason, parts.map((p) => p.definition.name), notes.some((n) => n.level === 'refused' && n.message.includes(reason))]).toEqual([reason, ['Fine'], true]);
    }
    const loop = symbols('(kicad_symbol_lib (symbol "A" (extends "B")) (symbol "B" (extends "A")))');
    expect([loop.parts.length, loop.notes.length]).toEqual([0, 2]);
  });
});

describe('KiCad footprints', () => {
  it('keep every pad number, position, size and shape', () => {
    const { footprint: f } = footprint();
    expect(f!.pads.map((p) => p.number)).toEqual(Array.from({ length: 14 }, (_, i) => String(i + 1)));
    expect(f!.pads[0]).toEqual({ id: 'pad1', number: '1', shape: 'roundrect', mount: 'smd', position: { x: mm(-2.7), y: mm(-3.81) }, width: mm(1.55), height: mm(0.6), rotation: 0, cornerRatio: 0.25 });
    expect(f!.pads[7]!.position).toEqual({ x: mm(2.7), y: mm(3.81) });
    expect(f!.graphics!.map((g) => g.layer)).toEqual(['silkscreen', 'courtyard']);
  });
  it('say that the 3D model and other layers were left out', () => {
    expect(said(footprint().notes, 'SOIC-14.step')).toEqual(['left_out']);
    expect(said(footprint().notes, 'Dwgs.User')).toEqual(['left_out']);
  });
  const withPad = (pad: string, more = '') => footprint(`(footprint "T" (layer "F.Cu") ${more} ${pad})`);
  it('read holes, slots, offsets, bare holes, paste openings and the other side', () => {
    const pads = withPad(`(pad "1" thru_hole oval (at 1 2 90) (size 3 2) (drill oval 1 1.5 (offset 0.5 0)) (layers "*.Cu" "*.Mask"))
      (pad "" np_thru_hole circle (at 0 0) (size 1 1) (drill 1) (layers "*.Cu" "*.Mask"))
      (pad "" smd rect (at 0 5) (size 1 1) (layers "F.Paste"))
      (pad "2" smd rect (at 0 9) (size 1 1) (layers "B.Cu" "B.Mask" "B.Paste") (solder_mask_margin 0.1))`).footprint!.pads;
    // Turned a quarter anticlockwise, the copper's shift to the right becomes a shift up.
    expect(pads[0]).toMatchObject({ position: { x: mm(1), y: mm(1.5) }, drill: mm(1), drillHeight: mm(1.5), drillOffset: { x: mm(-0.5), y: 0 } });
    expect(pads[1]).toMatchObject({ plated: false, drill: mm(1) });
    expect(pads[2]).toMatchObject({ copper: false, mask: false, paste: true });
    expect(pads[3]).toMatchObject({ side: 'opposite', maskMargin: mm(0.1) });
  });
  it('are refused whole when something would change their copper', () => {
    const plain = '(pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu"))';
    for (const [pad, more, reason] of [
      [plain.replace('rect', 'custom'), '', 'custom shape'],
      [plain.replace('rect', 'trapezoid'), '', 'trapezoid shape'],
      [plain.replace('(size 1 1)', '(size 0 1)'), '', 'not above zero'],
      [plain.replace('smd', 'thru_hole'), '', 'no hole size'],
      [plain, '(fp_poly (pts (xy 0 0) (xy 1 0) (xy 1 1)) (layer "F.Cu"))', 'copper drawn as a graphic'],
      [plain, '(net_tie_pad_groups "1, 2")', 'net tie'],
      [plain, '(zone (net 0))', 'copper zone'],
    ] as const) {
      const { footprint: f, notes } = withPad(pad, more);
      expect([reason, f, notes.some((n) => n.level === 'refused' && n.message.includes(reason))]).toEqual([reason, null, true]);
    }
  });
  it('from KiCad 5 have their arcs turned into three points', () => {
    const { footprint: f } = footprint('(module Old (layer F.Cu) (fp_arc (start 0 0) (end 1 0) (angle 90) (layer F.SilkS) (width 0.12)) (pad 1 smd rect (at 0 0) (size 1 1) (layers F.Cu F.Mask F.Paste)))');
    const [begin, , end] = f!.graphics![0]!.points;
    expect([begin, end]).toEqual([{ x: mm(1), y: 0 }, { x: 0, y: mm(1) }]);
  });
});

describe('writing KiCad files', () => {
  const plain = <T extends object>(value: T) => JSON.parse(JSON.stringify(value, (key, v: unknown) => (['id', 'ref', 'symbolRef', 'provenance'].includes(key) ? undefined : v))) as unknown;
  it('brings a symbol back unchanged', () => {
    for (const name of ['HC00', 'TAB']) {
      const before = part(name);
      const { text } = exportSymbolLibrary([before], 'Mine');
      const after = symbols(text).parts[0]!;
      // Stacked pads belong to the package, which a KiCad symbol cannot say.
      if (name === 'TAB') before.definition.packages = undefined;
      expect(plain(after.definition)).toEqual(plain(before.definition));
      const sorted = (s: typeof before) => s.symbols[0]!.pins.toSorted((a, b) => a.pinId.localeCompare(b.pinId));
      expect(sorted(after)).toEqual(sorted(before));
      expect(after.symbols[0]!.graphics).toEqual(before.symbols[0]!.graphics);
    }
  });
  it('brings a footprint back unchanged', () => {
    const before = footprint().footprint!;
    const after = footprint(exportFootprint(before).text).footprint!;
    expect(plain(after)).toEqual(plain(before));
  });
  it('keeps filled shapes to their exact edge, and open paths open', () => {
    const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
    const base = footprint().footprint!;
    const solid = { kind: 'polyline' as const, points: [at(0, 0), at(1, 0), at(1, 1), at(0, 0)], fill: 'ink' as const, layer: 'silkscreen' as const };
    const path = { kind: 'polyline' as const, points: [at(0, 0), at(1, 0), at(1, 1)], stroke: mm(0.1), layer: 'fabrication' as const };
    let shape = { ...base, graphics: [solid, path] };
    // Twice, because a point added each time would only show on the second trip.
    for (let i = 0; i < 2; i++) shape = footprint(exportFootprint(shape).text).footprint! as typeof shape;
    expect(shape.graphics).toEqual([
      solid,
      { kind: 'line', points: [at(0, 0), at(1, 0)], stroke: mm(0.1), layer: 'fabrication' },
      { kind: 'line', points: [at(1, 0), at(1, 1)], stroke: mm(0.1), layer: 'fabrication' },
    ] as unknown as typeof shape.graphics);
  });
  it('lists what KiCad has no place for', () => {
    const p = part('HC00');
    const { notes } = exportSymbolLibrary([{ ...p, definition: { ...p.definition, characteristics: [{ property: 'supply_voltage', limit: 'recommended', unit: 'V', max: 6, provenance: { basis: 'user' } }], pins: p.definition.pins.map((x) => ({ ...x, type: 'open_drain' as const })) } }], 'Mine');
    expect(said(notes, 'ratings and their sources')).toEqual(['left_out']);
    expect(said(notes, 'open collector')).toEqual(['changed']);
  });
});
