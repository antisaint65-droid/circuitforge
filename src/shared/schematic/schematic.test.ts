import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { type Bench, builtin, openBench } from '../../../tests/fixtures/studio';
import type { Point } from '../core/geometry';
import { mm } from '../core/units';
import type { EngineeringCommand } from '../engineering/commands';
import type { WireTarget } from '../engineering/schematicCommands';
import { compareBoard } from '../pcb/annotation';
import { importProject } from '../project/exchange';
import { createFromTemplate } from '../project/templates';
import { validateProject } from '../validation/engine';
import { endSpot, nearestOnWire, pinSpots, route, sheetIndex, symbolFor, tidy } from './geometry';
import { drawingFaults, notDrawn, pinKey, wireIslands } from './graph';

let bench: Bench;
let main: string;
beforeEach(async () => {
  bench = await openBench('schematic');
  main = bench.project().schematic.sheets[0]!.id;
});
const at = (x: number, y: number): Point => ({ x: mm(1.27) * x, y: mm(1.27) * y });
const sheet = (id = main) => bench.project().schematic.sheets.find((s) => s.id === id)!;
const nets = () => bench.project().connectivity.nets;
/** Draws a part and returns the id of its symbol. */
function draw(part: string, position: Point, sheetId = main): string {
  const { id } = bench.run({ type: 'component.add', ...builtin(part), draw: { sheetId, position } });
  return sheet(sheetId).symbols.find((s) => s.componentId === id)!.id;
}
const pin = (id: string, pinId = 'p1'): WireTarget => ({ kind: 'pin', id, pinId });
const wire = (from: WireTarget, to: WireTarget, more: Partial<Extract<EngineeringCommand, { type: 'wire.add' }>> = {}) => bench.run({ type: 'wire.add', sheetId: main, from, to, ...more }).id;
const remove = (...ids: string[]) => bench.run({ type: 'drawing.remove', sheetId: main, ids });
const reference = (componentId: string) => bench.project().components.find((c) => c.id === componentId)!.reference;
/** Nets as sorted lists of pins, without their names. */
const joined = () => nets().map((n) => n.pins.map((p) => `${reference(p.componentId)}.${p.pinId}`).sort().join(' ')).filter(Boolean).sort();
const honest = () => expect(drawingFaults(bench.project())).toEqual([]);

describe('wires', () => {
  it('connect the two pins they are drawn between', () => {
    const [a, b] = [draw('cf-resistor', at(0, 0)), draw('cf-resistor', at(20, 6))];
    const id = wire(pin(a, 'p2'), pin(b, 'p1'));
    expect(joined()).toEqual(['R1.p2 R2.p1']);
    expect(nets()[0]).toMatchObject({ name: 'N1', autoNamed: true });
    const { points } = sheet().wires.find((w) => w.id === id)!;
    const doc = bench.project();
    expect([points[0], points.at(-1)]).toEqual([endSpot(doc, sheet(), pin(a, 'p2') as never)!.position, endSpot(doc, sheet(), pin(b, 'p1') as never)!.position]);
    for (let i = 1; i < points.length; i++) expect(points[i]!.x === points[i - 1]!.x || points[i]!.y === points[i - 1]!.y).toBe(true);
    honest();
  });
  it('never connect by crossing, touching or lying on top of each other', () => {
    const [a, b, c, d] = [draw('cf-resistor', at(0, 0)), draw('cf-resistor', at(20, 0)), draw('cf-resistor', at(0, 10)), draw('cf-resistor', at(20, 10))];
    // Both wires run through the same places.
    wire(pin(a, 'p2'), pin(b, 'p1'), { via: [at(10, 5)] });
    wire(pin(c, 'p2'), pin(d, 'p1'), { via: [at(10, 5)] });
    expect(joined()).toEqual(['R1.p2 R2.p1', 'R3.p2 R4.p1']);
    // A part dropped exactly onto another, pin on pin.
    const e = draw('cf-resistor', at(0, 0));
    expect(joined()).toEqual(['R1.p2 R2.p1', 'R3.p2 R4.p1']);
    bench.run({ type: 'drawing.move', sheetId: main, ids: [c], by: at(0, -10) });
    expect(joined()).toEqual(['R1.p2 R2.p1', 'R3.p2 R4.p1']);
    expect(e).toBeTruthy();
    honest();
  });
  it('join part-way along another wire with a junction, and heal when it is taken away', () => {
    const [a, b, c] = [draw('cf-resistor', at(0, 0)), draw('cf-resistor', at(20, 0)), draw('cf-resistor', at(10, 12))];
    const first = wire(pin(a, 'p2'), pin(b, 'p1'));
    const branch = wire(pin(c, 'p1'), { kind: 'wire', id: first, at: at(10, 0) });
    expect(joined()).toEqual(['R1.p2 R2.p1 R3.p1']);
    expect([sheet().junctions!.length, sheet().wires.length]).toEqual([1, 3]);
    honest();
    remove(branch);
    expect(joined()).toEqual(['R1.p2 R2.p1']);
    expect([sheet().junctions!.length, sheet().wires.length]).toEqual([0, 1]);
    honest();
  });
  it('split the net when one is deleted, keeping the name with the larger side', () => {
    const parts = [0, 1, 2, 3].map((i) => draw('cf-resistor', at(i * 20, 0)));
    wire(pin(parts[0]!, 'p2'), pin(parts[1]!, 'p1'));
    const middle = wire(pin(parts[1]!, 'p1'), pin(parts[2]!, 'p1'));
    wire(pin(parts[2]!, 'p1'), pin(parts[3]!, 'p1'));
    wire(pin(parts[3]!, 'p1'), pin(parts[3]!, 'p2'));
    remove(middle);
    expect(joined()).toEqual(['R1.p2 R2.p1', 'R3.p1 R4.p1 R4.p2']);
    expect(nets().find((n) => n.pins.length === 3)!.name).toBe('N1');
    honest();
    bench.studio.undo();
    expect(joined()).toEqual(['R1.p2 R2.p1 R3.p1 R4.p1 R4.p2']);
  });
  it('leave pins on their net when the connection was made elsewhere', async () => {
    bench = await openBench('schematic', createFromTemplate('led-indicator', { name: 'Old' }));
    main = bench.project().schematic.sheets[0]!.id;
    const before = joined();
    expect(notDrawn(bench.project())).toMatchObject({ parts: ['j1', 'r1', 'd1'] });
    const spots = ['j1', 'r1', 'd1'].map((componentId, i) => bench.run({ type: 'symbol.place', componentId, sheetId: main, position: at(i * 20, 0) }).id);
    expect(notDrawn(bench.project()).parts).toEqual([]);
    expect(notDrawn(bench.project()).nets.length).toBe(nets().length);
    const id = wire(pin(spots[0]!, 'p1'), pin(spots[1]!, 'p1'));
    expect(joined()).toEqual(before);
    expect(notDrawn(bench.project()).nets.length).toBe(nets().length - 1);
    // Taking the wire away again breaks what the wire showed, and nothing else. The net keeps its settings.
    remove(id);
    expect(joined()).toEqual(before.filter((n) => n !== 'J1.p1 R1.p1'));
    expect(nets().find((n) => n.name === '+5V')).toMatchObject({ nominalVoltage: 5, pins: [] });
    honest();
  });
  it('ask before joining two named nets, and never join power to ground', () => {
    const [a, b] = [draw('cf-resistor', at(0, 0)), draw('cf-resistor', at(20, 0))];
    for (const [id, name] of [[a, 'SDA'], [b, 'SCL']] as const) bench.run({ type: 'label.add', sheetId: main, name, position: at(10, 10), on: pin(id) });
    const add = { type: 'wire.add', sheetId: main, from: pin(a), to: pin(b) } as const;
    expect(bench.refusal(add)).toContain('SDA and SCL are two different nets');
    const asked = bench.studio.execute(add);
    expect(!asked.ok && asked.error.diagnostics[0]).toMatchObject({ decision: 'merge', level: 'needs_decision' });
    bench.run({ ...add, approve: ['merge'], keep: nets().find((n) => n.name === 'SCL')!.id });
    expect(nets().map((n) => n.name)).toEqual(['SCL']);
    honest();
    bench.run({ type: 'power.add', sheetId: main, name: '+5V', style: 'power', position: at(0, -10), on: pin(a, 'p2') });
    bench.run({ type: 'power.add', sheetId: main, name: 'GND', style: 'ground', position: at(20, 10), on: pin(b, 'p2') });
    expect(bench.refusal({ type: 'wire.add', sheetId: main, from: pin(a, 'p2'), to: pin(b, 'p2') })).toContain('short circuit');
  });
  it('refuse to join a thing to itself, twice, or to nothing', () => {
    const [a, b] = [draw('cf-resistor', at(0, 0)), draw('cf-resistor', at(20, 0))];
    expect(bench.refusal({ type: 'wire.add', sheetId: main, from: pin(a), to: pin(a) })).toContain('two different ends');
    wire(pin(a), pin(b));
    expect(bench.refusal({ type: 'wire.add', sheetId: main, from: pin(b), to: pin(a) })).toContain('already joined');
    expect(bench.refusal({ type: 'wire.add', sheetId: main, from: pin(a), to: pin('gone') })).toContain('not on this sheet');
    expect(bench.refusal({ type: 'wire.add', sheetId: main, from: pin(a), to: pin(b, 'p9') })).toContain('not on this sheet');
    expect(bench.refusal({ type: 'wire.add', sheetId: main, from: pin(a), to: { kind: 'junction', id: 'x' } })).toContain('not on this sheet');
  });
});

describe('names', () => {
  it('join everything that carries them, on any sheet', () => {
    const [a, b] = [draw('cf-resistor', at(0, 0)), draw('cf-resistor', at(20, 0))];
    const other = bench.run({ type: 'sheet.add', name: 'Power' }).id;
    const c = draw('cf-resistor', at(0, 0), other);
    bench.run({ type: 'label.add', sheetId: main, name: 'OUT', position: at(4, 4), on: pin(a) });
    bench.run({ type: 'label.add', sheetId: main, name: 'OUT', position: at(24, 4), on: pin(b) });
    bench.run({ type: 'label.add', sheetId: other, name: 'OUT', scope: 'global', position: at(4, 4), on: pin(c) });
    expect(joined()).toEqual(['R1.p1 R2.p1 R3.p1']);
    expect(notDrawn(bench.project()).nets).toEqual([]);
    honest();
  });
  it('placed on a wire name its net; taking the label away leaves the wire whole', () => {
    const [a, b] = [draw('cf-resistor', at(0, 0)), draw('cf-resistor', at(20, 0))];
    const id = wire(pin(a, 'p2'), pin(b, 'p1'));
    const label = bench.run({ type: 'label.add', sheetId: main, name: 'MID', position: at(10, 0), on: { kind: 'wire', id, at: at(10, 0) } }).id;
    expect([nets().map((n) => n.name), sheet().wires.length]).toEqual([['MID'], 2]);
    honest();
    remove(label);
    expect([joined(), sheet().wires.length, sheet().labels.length]).toEqual([['R1.p2 R2.p1'], 1, 0]);
    honest();
  });
  it('find a net again by its name after its last label is gone', () => {
    const [a, b, c] = [draw('cf-resistor', at(0, 0)), draw('cf-resistor', at(20, 0)), draw('cf-resistor', at(40, 0))];
    const id = wire(pin(a, 'p2'), pin(b, 'p1'));
    remove(bench.run({ type: 'label.add', sheetId: main, name: 'MID', position: at(10, 0), on: { kind: 'wire', id, at: at(10, 0) } }).id);
    bench.run({ type: 'label.add', sheetId: main, name: 'MID', position: at(40, 9), on: pin(c) });
    expect(joined()).toEqual(['R1.p2 R2.p1 R3.p1']);
    // Connected, but the paper drawing does not show how. The studio says so.
    expect(notDrawn(bench.project()).nets).toEqual([{ netId: nets()[0]!.id, pins: 1 }]);
  });
  it('say what a power sign stands for, and refuse one that contradicts the net', () => {
    const a = draw('cf-resistor', at(0, 0));
    bench.run({ type: 'power.add', sheetId: main, name: 'VCC', style: 'power', position: at(0, -6), on: pin(a) });
    expect(nets()[0]).toMatchObject({ name: 'VCC', kind: 'power' });
    expect(bench.refusal({ type: 'power.add', sheetId: main, name: 'VCC', style: 'ground', position: at(9, 9) })).toContain('power net');
  });
});

describe('sheets inside sheets', () => {
  it('connect through a sheet label and the block outside', () => {
    const inside = bench.run({ type: 'sheet.add', name: 'Amp', parentId: main, position: at(40, 0) }).id;
    const [a, b] = [draw('cf-resistor', at(0, 0)), draw('cf-resistor', at(0, 0), inside)];
    const label = bench.run({ type: 'label.add', sheetId: inside, name: 'IN', scope: 'sheet', position: at(-6, 0), on: pin(b) }).id;
    wire(pin(a, 'p2'), { kind: 'port', id: label });
    expect(joined()).toEqual(['R1.p2 R2.p1']);
    honest();
    const end = () => sheet().wires[0]!.points.at(-1)!;
    const before = end();
    bench.run({ type: 'drawing.move', sheetId: main, ids: [inside], by: at(4, 4) });
    expect(end()).toEqual({ x: before.x + at(4, 4).x, y: before.y + at(4, 4).y });
    honest();
    expect(bench.refusal({ type: 'sheet.remove', sheetId: main })).toContain('has sheets inside it');
    expect(bench.run({ type: 'sheet.remove', sheetId: inside }).notices.join()).toContain('1 part drawn on it is still in the project');
    expect([joined(), sheet().wires.length]).toEqual([['R1.p2 R2.p1'], 0]);
    honest();
    expect(bench.refusal({ type: 'sheet.remove', sheetId: main })).toContain('at least one sheet');
  });
  it('take the outside wire away with the label it ends at', () => {
    const inside = bench.run({ type: 'sheet.add', name: 'Amp', parentId: main, position: at(40, 0) }).id;
    const [a, b] = [draw('cf-resistor', at(0, 0)), draw('cf-resistor', at(0, 0), inside)];
    const label = bench.run({ type: 'label.add', sheetId: inside, name: 'IN', scope: 'sheet', position: at(-6, 0), on: pin(b) }).id;
    wire(pin(a, 'p2'), { kind: 'port', id: label });
    bench.run({ type: 'drawing.remove', sheetId: inside, ids: [label] });
    expect([sheet().wires, sheet(inside).wires]).toEqual([[], []]);
    honest();
  });
});

describe('parts on the drawing', () => {
  it('take their wires with them when deleted, and undo brings all of it back', () => {
    const [a, b, c] = [draw('cf-resistor', at(0, 0)), draw('cf-resistor', at(20, 0)), draw('cf-resistor', at(40, 0))];
    wire(pin(a, 'p2'), pin(b, 'p1'));
    wire(pin(b, 'p1'), pin(c, 'p1'));
    const before = bench.project();
    bench.run({ type: 'component.remove', componentId: sheet().symbols.find((s) => s.id === b)!.componentId });
    // Wires that met at the lost pin stay joined to each other.
    expect(joined()).toEqual(['R1.p2 R3.p1']);
    honest();
    bench.studio.undo();
    expect([bench.project().schematic, bench.project().connectivity]).toEqual([before.schematic, before.connectivity]);
  });
  it('keep their connections when only the drawing of them goes', () => {
    const [a, b] = [draw('cf-resistor', at(0, 0)), draw('cf-resistor', at(20, 0))];
    wire(pin(a, 'p2'), pin(b, 'p1'));
    expect(bench.run({ type: 'symbol.remove', sheetId: main, symbolId: a }).notices.join()).toContain('keeps its connections');
    expect([joined(), sheet().wires.length]).toEqual([['R1.p2 R2.p1'], 0]);
    expect(notDrawn(bench.project()).parts.length).toBe(1);
    honest();
  });
  it('turn and mirror with their wires still on the pins', () => {
    const [a, b] = [draw('cf-resistor', at(0, 0)), draw('cf-led', at(20, 7))];
    wire(pin(a, 'p2'), pin(b, bench.project().definitions.find((d) => d.id === 'cf-led')!.pins[0]!.id));
    for (const change of [{ rotation: 90 }, { rotation: 270, mirrored: true }, { rotation: 0, mirrored: false }]) {
      bench.run({ type: 'symbol.turn', sheetId: main, id: a, ...change });
      const w = sheet().wires[0]!;
      expect(w.points[0]).toEqual(endSpot(bench.project(), sheet(), w.from!)!.position);
    }
    expect(bench.refusal({ type: 'symbol.turn', sheetId: main, id: a, rotation: 45 })).toContain('90°');
  });
  it('are drawn once for each section', () => {
    const a = draw('cf-resistor', at(0, 0));
    const { componentId } = sheet().symbols.find((s) => s.id === a)!;
    expect(bench.refusal({ type: 'symbol.place', componentId, sheetId: main, position: at(9, 9) })).toContain('already drawn');
  });
  it('can have pins marked open, which quiets the check and blocks wiring', () => {
    const { id } = bench.run({ type: 'component.add', ...builtin('cf-ti-ne555'), draw: { sheetId: main, position: at(0, 0) } });
    const symbol = sheet().symbols[0]!;
    const open = () => validateProject(bench.project()).findings.filter((f) => ['unconnected-pin', 'supply-pin-open'].includes(f.ruleId)).length;
    const required = bench.project().definitions[0]!.pins.find((p) => p.required)!;
    const before = open();
    const mark = bench.run({ type: 'no_connect.add', sheetId: main, symbolId: symbol.id, pinId: required.id }).id;
    expect(open()).toBe(before - 1);
    const r = draw('cf-resistor', at(40, 0));
    expect(bench.refusal({ type: 'wire.add', sheetId: main, from: pin(symbol.id, required.id), to: pin(r) })).toContain('marked no-connect');
    const net = bench.run({ type: 'net.create', name: 'X' }).id;
    expect(bench.refusal({ type: 'pin.connect', netId: net, pin: { componentId: id, pinId: required.id } })).toContain('marked no-connect');
    remove(mark);
    // The resistor brought two more.
    expect(open()).toBe(before + 2);
    wire(pin(symbol.id, required.id), pin(r));
    expect(bench.refusal({ type: 'no_connect.add', sheetId: main, symbolId: symbol.id, pinId: required.id })).toContain('is connected to');
  });
});

describe('two nets that get joined', () => {
  it('are checked pin by pin, whatever was approved', () => {
    const chip = (role: 'power' | 'ground') => {
      const { definition, symbols, footprints } = builtin('cf-resistor');
      const part = { ...definition, id: `only-${role}`, pins: definition.pins.map((p) => (p.id === 'p1' ? { ...p, role } : p)) };
      const { id } = bench.run({ type: 'component.add', definition: part, symbols, footprints, draw: { sheetId: main, position: at(role === 'power' ? 0 : 40, 20) } });
      return sheet().symbols.find((s) => s.componentId === id)!.id;
    };
    const [supply, ground] = [chip('power'), chip('ground')];
    const [r, q] = [draw('cf-resistor', at(0, 0)), draw('cf-resistor', at(40, 0))];
    wire(pin(supply), pin(r));
    wire(pin(ground), pin(q));
    const joining = { type: 'wire.add', sheetId: main, from: pin(r), to: pin(q), approve: ['merge', 'move', 'voltage', 'second_driver'] } as const;
    expect(bench.refusal({ ...joining, approve: [...joining.approve] })).toContain('short circuit');
  });
});

describe('edits from outside the drawing', () => {
  it('never leave a wire that says something else', () => {
    const [a, b] = [draw('cf-resistor', at(0, 0)), draw('cf-resistor', at(20, 0))];
    wire(pin(a, 'p2'), pin(b, 'p1'));
    const { componentId } = sheet().symbols.find((s) => s.id === a)!;
    bench.run({ type: 'pin.disconnect', pin: { componentId, pinId: 'p2' } });
    expect([sheet().wires, joined()]).toEqual([[], []]);
    wire(pin(a, 'p2'), pin(b, 'p1'));
    const other = bench.run({ type: 'net.create', name: 'OTHER' }).id;
    bench.run({ type: 'pin.connect', netId: other, pin: { componentId, pinId: 'p2' }, approve: ['move'] });
    expect([sheet().wires, joined()]).toEqual([[], ['R1.p2']]);
    honest();
    // A slice edit that skips the commands is refused by the integrity check.
    wire(pin(a, 'p1'), pin(b, 'p2'));
    const slipped = bench.store.getState().transact({ label: 'Slip', run: (tx) => tx.update('connectivity', (c) => ({ ...c, nets: c.nets.map((n) => ({ ...n, pins: [] })) })) });
    expect(slipped.ok).toBe(false);
  });
  it('are held against every end of a wire, and every no-connect mark', () => {
    const [a, b] = [draw('cf-resistor', at(0, 0)), draw('cf-resistor', at(20, 0))];
    bench.run({ type: 'label.add', sheetId: main, name: 'A', position: at(4, 4), on: pin(a) });
    const mark = bench.run({ type: 'no_connect.add', sheetId: main, symbolId: b, pinId: 'p2' }).id;
    honest();
    const doc = bench.project();
    const other = { ...doc.connectivity.nets[0]!, id: 'other', name: 'OTHER', pins: [{ componentId: sheet().symbols.find((s) => s.id === b)!.componentId, pinId: 'p2' }] };
    const connectivity = { ...doc.connectivity, nets: [...doc.connectivity.nets, other] };
    expect(drawingFaults({ ...doc, connectivity })).toEqual([{ id: mark, message: 'A pin is marked no-connect but is connected.' }]);
    const moved = { ...doc, schematic: { ...doc.schematic, sheets: doc.schematic.sheets.map((s) => ({ ...s, labels: s.labels.map((l) => ({ ...l, netId: 'other' })) })) } };
    expect(drawingFaults(moved)).toEqual([{ id: sheet().wires[0]!.id, message: 'A wire and the label it ends at are on different nets.' }]);
  });
  it('merge nets with everything drawn on them', () => {
    const [a, b] = [draw('cf-resistor', at(0, 0)), draw('cf-resistor', at(20, 0))];
    bench.run({ type: 'label.add', sheetId: main, name: 'A', position: at(4, 4), on: pin(a) });
    const w = sheet().wires[0]!.id;
    wire(pin(a, 'p2'), { kind: 'wire', id: w, at: at(2, 2) });
    bench.run({ type: 'power.add', sheetId: main, name: 'B', style: 'power', position: at(24, 4), on: pin(b) });
    const [one, two] = [nets().find((n) => n.name === 'A')!, nets().find((n) => n.name === 'B')!];
    bench.run({ type: 'net.merge', intoId: one.id, fromId: two.id });
    honest();
    const kept = bench.studio.execute({ type: 'net.remove', netId: one.id });
    expect(!kept.ok && kept.error.details.join()).toContain('power signs: 1');
  });
});

/** Two pins are on one net exactly when wires, or names shared by labels and power signs, lead from one to the other. */
function reached(): string[] {
  const doc = bench.project();
  const groups: Set<string>[] = [];
  const add = (nodes: string[]) => {
    const touching = groups.filter((g) => nodes.some((n) => g.has(n)));
    const all = new Set([...nodes, ...touching.flatMap((g) => [...g])]);
    for (const g of touching) groups.splice(groups.indexOf(g), 1);
    groups.push(all);
  };
  for (const s of doc.schematic.sheets) {
    const key = (e: { kind: string; id: string; pinId?: string }) => (e.kind === 'pin' ? `${reference(s.symbols.find((x) => x.id === e.id)!.componentId)}.${e.pinId}` : e.id);
    for (const w of s.wires) add([key(w.from!), key(w.to!)]);
    for (const l of [...s.labels, ...(s.powers ?? [])]) add([l.id, `name ${l.netId}`]);
  }
  return groups.map((g) => [...g].filter((n) => /^R\d+\./.test(n)).sort().join(' ')).filter(Boolean).sort();
}

describe('any mix of edits', () => {
  it.each(Array.from({ length: 12 }, (_, i) => i + 1))('keeps nets equal to what is drawn, run %i', (seed) => {
    let state = seed * 7919;
    const random = (n: number) => (state = (state * 48271) % 2147483647) % n;
    const pick = <T,>(list: readonly T[]): T | undefined => list[random(Math.max(1, list.length))];
    for (let i = 0; i < 6; i++) draw('cf-resistor', at(i * 16, (i % 3) * 12));
    const end = (): WireTarget => {
      const s = sheet();
      const w = pick(s.wires);
      if (w && random(4) === 0) return { kind: 'wire', id: w.id, at: w.points[1]! };
      const named = pick([...s.labels.map((l) => ({ kind: 'label' as const, id: l.id })), ...(s.powers ?? []).map((l) => ({ kind: 'power' as const, id: l.id })), ...(s.junctions ?? []).map((l) => ({ kind: 'junction' as const, id: l.id }))]);
      return named && random(4) === 0 ? named : pin(pick(s.symbols)?.id ?? 'none', `p${random(2) + 1}`);
    };
    /** A net keeps its name when its last label goes, and a new label of that name joins it. That is tested by itself. */
    const unseen = (name: string) => nets().some((n) => n.name === name && ![...sheet().labels, ...(sheet().powers ?? [])].some((l) => l.netId === n.id));
    let done = 0;
    for (let step = 0; step < 220; step++) {
      const s = sheet();
      const roll = random(20);
      const command: EngineeringCommand | null =
        roll < 9 ? { type: 'wire.add', sheetId: main, from: end(), to: end(), approve: ['merge'] }
        : roll < 13 ? { type: 'drawing.remove', sheetId: main, ids: [pick([...s.wires, ...s.labels, ...(s.powers ?? []), ...(s.junctions ?? [])])?.id ?? 'none'] }
        : roll < 15 ? { type: 'label.add', sheetId: main, name: `L${random(3)}`, position: at(random(90), random(40)), on: end(), approve: ['merge'] }
        : roll < 16 ? { type: 'power.add', sheetId: main, name: 'VCC', style: 'power', position: at(random(90), random(40)), on: end(), approve: ['merge'] }
        : roll < 18 ? { type: 'drawing.move', sheetId: main, ids: [pick(s.symbols)?.id ?? 'none'], by: at(random(9) - 4, random(9) - 4) }
        : roll < 19 ? { type: 'component.remove', componentId: pick(s.symbols)?.componentId ?? 'none' }
        : { type: 'component.add', ...builtin('cf-resistor'), draw: { sheetId: main, position: at(random(90), random(40)) } };
      if (command && 'name' in command && unseen(command.name!)) continue;
      const before = bench.project();
      const result = bench.studio.execute(command);
      if (!result.ok) {
        expect(bench.project()).toBe(before);
        continue;
      }
      done++;
      expect(drawingFaults(bench.project())).toEqual([]);
      expect([step, command.type, joined()]).toEqual([step, command.type, reached()]);
      for (const w of sheet().wires) expect([endSpot(bench.project(), sheet(), w.from!)!.position, endSpot(bench.project(), sheet(), w.to!)!.position]).toEqual([w.points[0], w.points.at(-1)]);
      if (step % 10 === 0 && result.value.changed.length) {
        const after = bench.project();
        bench.studio.undo();
        expect(bench.project().connectivity).toEqual(before.connectivity);
        bench.studio.redo();
        expect(bench.project().schematic).toEqual(after.schematic);
      }
    }
    expect(done).toBeGreaterThan(100);
  });
});

describe('a project saved by 0.6.0', () => {
  const text = readFileSync('tests/fixtures/format5-project.cforge.json', 'utf8');
  it('opens with nothing changed but the format number', () => {
    const raw = JSON.parse(text).project;
    expect(raw.formatVersion).toBe(5);
    expect(importProject(text)).toEqual({ ok: true, value: { ...raw, formatVersion: 7, guardrails: { severities: [] } } });
  });
  it('lists everything as not drawn, and can be drawn, wired and updated', async () => {
    const opened = importProject(text);
    if (!opened.ok) throw new Error(opened.error);
    bench = await openBench('schematic', opened.value);
    main = bench.project().schematic.sheets[0]!.id;
    const before = joined();
    expect(notDrawn(bench.project()).parts).toHaveLength(bench.project().components.length);
    bench.project().components.forEach((c, i) => bench.run({ type: 'symbol.place', componentId: c.id, sheetId: main, position: at((i % 4) * 30, Math.floor(i / 4) * 24) }));
    expect(joined()).toEqual(before);
    const { ready } = compareBoard(bench.project());
    expect(ready.map(reference)).toEqual(['R4']);
    bench.run({ type: 'board.sync', place: ready, accept: [] });
    expect(compareBoard(bench.project()).settled).toBe(true);
    honest();
  });
});

describe('geometry', () => {
  it('puts pins where the turned symbol has them', () => {
    const a = draw('cf-resistor', at(0, 0));
    const placed = sheet().symbols.find((s) => s.id === a)!;
    const shape = sheetIndex(bench.project()).shape(placed.componentId)!;
    const [left] = pinSpots(placed, shape);
    const [turned] = pinSpots({ ...placed, rotation: 180 }, shape);
    expect(turned!.position).toEqual({ x: -left!.position.x || 0, y: -left!.position.y || 0 });
    const [mirrored] = pinSpots({ ...placed, mirrored: true }, shape);
    expect(mirrored!.position).toEqual({ x: -left!.position.x || 0, y: left!.position.y });
  });
  it('draws a box for a part without a symbol, the same one every time', () => {
    const definition = { ...builtin('cf-resistor').definition, symbolRef: undefined };
    const doc = bench.project();
    const box = symbolFor(doc, definition);
    expect(box.pins.map((p) => p.pinId)).toEqual(['p1', 'p2']);
    expect(symbolFor(doc, definition)).toBe(box);
  });
  it('routes square and tidies straight runs', () => {
    expect(tidy([at(0, 0), at(0, 0), at(4, 0), at(9, 0), at(9, 3)])).toEqual([at(0, 0), at(9, 0), at(9, 3)]);
    const path = route({ position: at(0, 0), out: { x: 1, y: 0 } }, { position: at(10, 6), out: { x: -1, y: 0 } });
    expect(path).toEqual([at(0, 0), at(5, 0), at(5, 6), at(10, 6)]);
    expect(nearestOnWire(path, at(5, 4))).toMatchObject({ at: at(5, 4), leg: 1, far: 0 });
  });
  it('groups points by wires of one net only', () => {
    const [a, b] = [draw('cf-resistor', at(0, 0)), draw('cf-resistor', at(20, 0))];
    wire(pin(a, 'p2'), pin(b, 'p1'));
    const ids = sheet().symbols.map((s) => s.componentId);
    expect(wireIslands(bench.project(), nets()[0]!.id)).toEqual([new Set([pinKey(ids[0]!, 'p2'), pinKey(ids[1]!, 'p1')])]);
  });
});
