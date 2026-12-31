import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { board, chip, circuit, led, PAIRS, rating, resistor } from '../../../tests/fixtures/circuits';
import { type Bench, openBench } from '../../../tests/fixtures/studio';
import { deepFreeze } from '../core/immutable';
import { mm } from '../core/units';
import { exportKicadProject } from '../kicad/projectExport';
import { readKicadProject } from '../kicad/projectImport';
import { importProject } from '../project/exchange';
import type { ProjectDocument } from '../project/model';
import { createFromTemplate, PROJECT_TEMPLATES } from '../project/templates';
import { FAB_PROFILES, isAsPublished, LIMIT_KINDS } from '../pcb/profiles';
import { limitFor } from '../pcb/designRules';
import { createResourceManager } from '../resources/manager';
import { connectRpc, serveRpc } from '../workers/rpc';
import { carryOver, validateProject } from './engine';
import { isLocked, type ValidationReport } from './model';
import { CORE_RULES } from './rules';
import { createValidationService } from './service';

const found = (doc: ProjectDocument, rule: string) => validateProject(doc).findings.filter((f) => f.ruleId === rule);

describe('good and bad designs', () => {
  for (const { rule, fault, bad, good, says } of PAIRS) {
    it(`${rule}: finds ${fault}, and is quiet once it is put right`, () => {
      const [finding, ...more] = found(bad, rule);
      expect(finding?.message).toMatch(says instanceof RegExp ? says : new RegExp(says.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      expect(more).toEqual([]);
      expect(found(good, rule)).toEqual([]);
    });
  }
  it('cover every rule added in 0.8.0', () => {
    const before = ['missing-definition', 'duplicate-id', 'duplicate-reference', 'dangling-pin', 'pin-on-two-nets', 'broken-link', 'output-conflict', 'unpowered-input', 'unconnected-pin', 'power-ground-short', 'shorted-part', 'pin-voltage-exceeded', 'voltage-outside-limits', 'track-too-narrow', 'via-drill-too-small', 'copper-short', 'copper-clearance', 'copper-not-checked', 'pin-without-pad', 'no-board-outline', 'unsourced-specification', 'hazardous-voltage', 'voltage-not-stated'];
    expect([...new Set([...before, ...PAIRS.map((p) => p.rule)])].sort()).toEqual(CORE_RULES.map((r) => r.id).sort());
  });
  it('never crash a rule', () => {
    for (const { bad, good } of PAIRS) for (const doc of [bad, good]) expect(validateProject(doc).failedRules).toEqual([]);
  });
  it('raise no error or warning in any starting design', () => {
    for (const { id } of PROJECT_TEMPLATES) {
      const { counts, failedRules } = validateProject(createFromTemplate(id, { name: 'x' }));
      expect([id, counts.error, counts.warning, failedRules]).toEqual([id, 0, 0, []]);
    }
  });
});

describe('every finding', () => {
  const all = PAIRS.flatMap((p) => validateProject(p.bad).findings);
  it('says what, why and what to do, in words', () => {
    for (const rule of CORE_RULES) {
      for (const text of [rule.title, rule.why, rule.remedy, rule.explanation]) expect([rule.id, text.length > 8]).toEqual([rule.id, true]);
      expect(rule.why).not.toMatch(new RegExp(rule.id));
    }
    for (const f of all) expect([f.ruleId, Boolean(f.title && f.why && f.remedy && f.affects && f.places)]).toEqual([f.ruleId, true]);
  });
  it('names the parts and nets it touches', () => {
    const [finding] = found(PAIRS.find((p) => p.rule === 'led-without-resistor')!.bad, 'led-without-resistor');
    expect(finding!.affects!.components.map((c) => c.label)).toEqual(['D1']);
    expect(finding!.affects!.nets.map((n) => n.label).sort()).toEqual(['G', 'V']);
  });
  it('points at the spot, on the sheet and on the board', async () => {
    const [near] = found(PAIRS.find((p) => p.fault === 'a track 0.1 mm from the edge')!.bad, 'copper-near-edge');
    expect(near!.places).toEqual([{ view: 'board', at: { x: mm(5), y: mm(0.1125) }, layerId: 'f-cu', layer: 'Front copper' }]);
    const bench = await openBench('schematic');
    const sheetId = bench.project().schematic.sheets[0]!.id;
    const library = (await import('../library/builtin')).BUILTIN_PARTS.find((p) => p.definition.id === 'cf-ti-ne555')!;
    bench.run({ type: 'component.add', definition: library.definition, symbols: library.symbols, footprints: library.footprints, draw: { sheetId, position: { x: mm(50), y: mm(40) } } });
    const symbol = bench.project().schematic.sheets[0]!.symbols[0]!;
    // A finding about the part's definition leads to where the part is.
    const lost = { ...bench.project(), shapes: { ...bench.project().shapes, footprints: bench.project().shapes.footprints.map((f) => ({ ...f, pads: [] })) } };
    expect(found(lost, 'pin-without-pad')[0]!.places).toMatchObject([{ view: 'schematic', symbolId: symbol.id }]);
    expect(found(bench.project(), 'supply-pin-open')[0]!.places).toEqual([{ view: 'schematic', sheetId, sheet: 'Main', at: symbol.position, symbolId: symbol.id }]);
  });
});

describe('what is certain and what is not', () => {
  const chipWith = (basis: 'manufacturer' | 'estimated' | 'unknown') => circuit({ U1: chip([], [rating('supply_voltage', 'absolute_maximum', 'V', { max: 6 }, basis)]) }, { V: { pins: 'U1.1', kind: 'power', nominalVoltage: 12 }, G: { pins: 'U1.2', kind: 'ground' } });
  it('calls a violation verified only when the figure can be vouched for', () => {
    expect(found(chipWith('manufacturer'), 'over-absolute-maximum')[0]!.assessment).toBe('definite');
    for (const basis of ['estimated', 'unknown'] as const) {
      const [finding] = found(chipWith(basis), 'over-absolute-maximum');
      expect([finding!.assessment, finding!.severity]).toEqual(['heuristic', 'error']);
      expect(finding!.message).toContain(basis === 'estimated' ? 'Estimate' : 'Source unknown');
    }
  });
  it('never swaps an absolute maximum for a recommended limit', () => {
    const only = (limit: 'absolute_maximum' | 'recommended', v: number) => circuit({ U1: chip([], [rating('supply_voltage', limit, 'V', { max: 6 })]) }, { V: { pins: 'U1.1', kind: 'power', nominalVoltage: v }, G: { pins: 'U1.2', kind: 'ground' } });
    const ids = (doc: ProjectDocument) => validateProject(doc).findings.map((f) => f.ruleId).filter((id) => /absolute|recommended|not-available/.test(id));
    expect(ids(only('absolute_maximum', 7))).toEqual(['over-absolute-maximum']);
    expect(ids(only('recommended', 7))).toEqual(['outside-recommended']);
    expect([ids(only('absolute_maximum', 6)), ids(only('recommended', 6))]).toEqual([[], []]);
  });
  it('reports a figure marked not available as missing, and never as zero or fine', () => {
    const doc = circuit({ U1: chip([], [rating('supply_voltage', 'absolute_maximum', 'V', {}, 'unknown')]) }, { V: { pins: 'U1.1', kind: 'power', nominalVoltage: 500 }, G: { pins: 'U1.2', kind: 'ground' } });
    expect(found(doc, 'over-absolute-maximum')).toEqual([]);
    expect(found(doc, 'rating-not-available')[0]).toMatchObject({ assessment: 'unverified', severity: 'info' });
  });
  it('says nothing about a voltage nobody stated', () => {
    const doc = circuit({ U1: chip([], [rating('supply_voltage', 'absolute_maximum', 'V', { max: 6 })]) }, { V: { pins: 'U1.1', kind: 'power' }, G: { pins: 'U1.2', kind: 'ground' } });
    expect(validateProject(doc).findings.filter((f) => /absolute|recommended|not-available/.test(f.ruleId))).toEqual([]);
    expect(found(doc, 'voltage-not-stated')).toHaveLength(1);
  });
  it('calls an overlap of guessed bodies a recommendation', () => {
    const doc = board({ X1: { x: 10, y: 10 }, X2: { x: 10.5, y: 10.5 } });
    expect(found(doc, 'parts-overlap')[0]).toMatchObject({ assessment: 'heuristic', severity: 'warning' });
  });
  it('leaves out parts that are not fitted, and signals that go to a connector', () => {
    expect(found(board({ X1: { x: 10, y: 10, body: [4, 2] }, X2: { x: 11, y: 10, body: [4, 2], fitted: false } }), 'parts-overlap')).toEqual([]);
    const off = circuit({ U1: chip([['SDA', 'bidirectional']]), J1: { kind: 'Header', prefix: 'J', pins: [['1', 'passive']] } }, { SDA: { pins: 'U1.3 J1.1' } });
    expect(found(off, 'missing-pull-up')[0]).toMatchObject({ severity: 'info', message: expect.stringContaining('beyond J1') });
  });
  it('does not cry wolf over ordinary practice', () => {
    const quiet = (rule: string, doc: ProjectDocument) => expect([rule, found(doc, rule)]).toEqual([rule, []]);
    // An output that switches one colour of an LED in a shared case, and one that pulls down a relay or a gate.
    quiet('missing-pull-up', circuit({ U1: chip([['LED0', 'open_drain']]), D1: { kind: 'RGB LED', prefix: 'D', pins: [['A', 'passive'], ['R', 'passive'], ['G', 'passive'], ['B', 'passive']] } }, { X: { pins: 'U1.3 D1.2' } }));
    quiet('missing-pull-up', circuit({ Q1: { kind: 'NPN', prefix: 'Q', pins: [['C', 'open_collector'], ['B', 'input'], ['E', 'open_emitter']] }, C1: { kind: 'Capacitor', prefix: 'C', pins: [['1', 'passive'], ['2', 'passive']] } }, { X: { pins: 'Q1.1 C1.1' } }));
    // Many legs do not make the output its own load.
    expect(found(circuit({ K1: { kind: 'Module', prefix: 'A', pins: [['ALERT', 'open_drain'], ['X', 'input'], ['Y', 'input']] }, U1: chip([['IN', 'input']]) }, { X: { pins: 'K1.1 U1.3' } }), 'missing-pull-up')).toHaveLength(1);
    // One input on two legs, and a power input that is really a reference resistor's pin.
    quiet('undriven-input', circuit({ U1: chip([['PHASE', 'input'], ['PHASE', 'input']]) }, { X: { pins: 'U1.3 U1.4' } }));
    quiet('missing-decoupling', circuit({ U1: { kind: 'RAM', prefix: 'U', pins: [['ZQ', 'power_in']] }, R1: resistor('240 Ω') }, { ZQ: { pins: 'U1.1 R1.1' } }));
    // Two supplies with one ground, and an output on two legs.
    const inlet = { kind: 'Supply', prefix: 'J', pins: [['V+', 'power_out', { role: 'power' as const }], ['GND', 'power_out', { role: 'ground' as const }]] as [string, 'power_out', object][] };
    quiet('output-conflict', circuit({ J1: inlet, J2: inlet }, { GND: { pins: 'J1.2 J2.2' } }));
    quiet('output-conflict', circuit({ U1: chip([['SW', 'output'], ['SW', 'output']]) }, { X: { pins: 'U1.3 U1.4' } }));
    // A test point under a connector.
    quiet('parts-overlap', board({ X1: { x: 10, y: 10, body: [8, 5] }, TP1: { x: 10, y: 10, pads: [{ x: 0, y: 0 }] } }));
  });
  it('follows an LED through other LEDs to a resistor, or to none', () => {
    const chain = (last: string) => circuit({ D1: led(), D2: led(), R1: resistor('100 Ω') }, { V: { pins: 'D1.2', kind: 'power', nominalVoltage: 12 }, M: { pins: 'D1.1 D2.2' }, ...(last === 'R1' ? { N: { pins: 'D2.1 R1.1' }, G: { pins: 'R1.2', kind: 'ground' as const } } : { G: { pins: 'D2.1', kind: 'ground' as const } }) });
    expect(found(chain('R1'), 'led-without-resistor')).toEqual([]);
    expect(found(chain('none'), 'led-without-resistor').map((f) => f.subjects[0]!.label)).toEqual(['D1', 'D2']);
  });
  it('takes the LED’s own voltage off before working out its current', () => {
    const lamp = (ohms: string) => circuit({ R1: resistor(ohms), D1: led([rating('forward_voltage', 'characteristic', 'V', { typ: 2 }), rating('forward_current', 'absolute_maximum', 'A', { max: 0.025 })]) }, { V: { pins: 'R1.1', kind: 'power', nominalVoltage: 5 }, M: { pins: 'R1.2 D1.2' }, G: { pins: 'D1.1', kind: 'ground' } });
    // 20 mA. Without the LED's 2 V it would look like 33 mA.
    expect(found(lamp('150 Ω'), 'over-absolute-maximum')).toEqual([]);
    expect(found(lamp('100 Ω'), 'over-absolute-maximum')[0]).toMatchObject({ assessment: 'heuristic', message: expect.stringContaining('about 30 mA') });
  });
  it('reports one figure once, and nothing for a part that is not fitted', () => {
    const { bad } = PAIRS.find((p) => p.fault === 'a 5.5 V chip on 12 V')!;
    expect(found(bad, 'over-absolute-maximum')).toHaveLength(1);
    expect(found(bad, 'outside-recommended')).toEqual([]);
    const absent = structuredClone(bad);
    absent.components.find((c) => c.id === 'U1')!.doNotPopulate = true;
    expect(found(absent, 'over-absolute-maximum')).toEqual([]);
  });
  it('sees copper that is nowhere near the board, and close holes within one footprint', () => {
    const far = board({}, (d) => d.pcb.tracks.push({ id: 't', netId: 'A', layerId: 'f-cu', width: 250_000, start: { x: mm(80), y: mm(5) }, end: { x: mm(90), y: mm(5) } }));
    expect(found(far, 'copper-near-edge')[0]!.message).toBe('A A track is outside the board.');
    const hole = { y: 0, mount: 'through_hole' as const, width: mm(0.6), height: mm(0.6), drill: mm(0.4) };
    const close = (gap: number) => board({ X1: { x: 10, y: 10, pads: [{ x: 0, ...hole }, { x: 0.4 + gap, ...hole }] } }, (d) => void (d.guardrails.profile = structuredClone(FAB_PROFILES[0]!)));
    expect(found(close(0.05), 'holes-too-close')).toHaveLength(1);
    // Overlapping ones are how some footprints draw a slot.
    expect(found(close(-0.1), 'holes-too-close')).toEqual([]);
  });
  it('follows a courtyard’s real shape, inward corners and all', () => {
    // An L, with a small part in its corner: apart, though a box around the L would cover it.
    const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
    const L = [at(-5, -5), at(-3, -5), at(-3, 3), at(5, 3), at(5, 5), at(-5, 5)];
    const scene = (x: number, y: number, open = false) => board({ X1: { x: 15, y: 15 }, X2: { x, y, courtyard: [2, 1.5] } }, (d) => {
      const edges = L.map((p, i) => ({ kind: 'line' as const, layer: 'courtyard' as const, points: [p, L[(i + 1) % L.length]!] }));
      d.shapes.footprints.find((f) => f.id === 'fp-X1')!.graphics = open ? edges.slice(1) : [edges[3]!, edges[0]!, edges[5]!, edges[1]!, edges[4]!, edges[2]!];
    });
    expect(found(scene(16, 14.5), 'parts-overlap')).toEqual([]);
    expect(found(scene(17, 17.5), 'parts-overlap')[0]).toMatchObject({ assessment: 'definite', message: 'The courtyards of X1 and X2 overlap.' });
    expect(found(scene(16, 14.5, true), 'parts-overlap')[0]).toMatchObject({ assessment: 'heuristic' });
  });
  it('lets courtyards touch, and brush past each other by a hair', () => {
    const near = (x: number) => found(board({ X1: { x: 10, y: 10, courtyard: [4, 2] }, X2: { x, y: 10, courtyard: [4, 2] } }), 'parts-overlap');
    expect([near(14), near(13.995)]).toEqual([[], []]);
    expect(near(13.98)).toHaveLength(1);
  });
  it('takes a gap within half a thousandth of a millimetre of its limit as met', () => {
    const apart = (gap: number) => board({}, (d) => [10e6, 10e6 + 250_000 + gap].forEach((y, i) => d.pcb.tracks.push({ id: `t${i}`, netId: 'AB'[i]!, layerId: 'f-cu', width: 250_000, start: { x: mm(5), y }, end: { x: mm(9), y } })));
    expect(found(apart(199_600), 'copper-clearance')).toEqual([]);
    expect(found(apart(199_400), 'copper-clearance')).toHaveLength(1);
  });
  it('does not call an unconnected thermal pad under its own chip a short', () => {
    const pads = [{ x: 0, y: 0 }, { x: 0.5, y: 0 }];
    const joined = (nets: [string, string][]) => board({ X1: { x: 10, y: 10, pads } }, (d) => nets.forEach(([n, pinId]) => d.connectivity.nets.find((x) => x.name === n)!.pins.push({ componentId: 'X1', pinId })));
    expect(found(joined([['A', 'p1']]), 'copper-short')).toEqual([]);
    expect(found(joined([['A', 'p1'], ['B', 'p2']]), 'copper-short')).toHaveLength(1);
  });
  it('tells joined outputs of one chip from two chips fighting', () => {
    const gates = (second: string) => circuit({ U1: chip([['1Y', 'output'], ['2Y', 'output']]), U2: chip([['1Y', 'output'], ['2Y', 'output']]) }, { X: { pins: `U1.3 ${second}` } });
    expect(found(gates('U1.4'), 'output-conflict')[0]).toMatchObject({ severity: 'warning', assessment: 'heuristic' });
    expect(found(gates('U2.4'), 'output-conflict')[0]).toMatchObject({ severity: 'error', assessment: 'definite' });
  });
  it('says the fill of copper areas was not checked, once for the board', () => {
    const doc = board({}, (d) => [1, 2, 3].forEach((n) => d.pcb.zones.push({ id: `z${n}`, netId: 'A', layerId: 'f-cu', outline: [{ x: 0, y: 0 }, { x: mm(n), y: 0 }, { x: 0, y: mm(n) }] })));
    const hits = found(doc, 'copper-not-checked');
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ assessment: 'unverified', message: expect.stringContaining('The fill of 3 copper areas is not worked out yet') });
  });
});

describe('limits and KiCad', () => {
  it('go out with a project and come back as rules for the board', async () => {
    const doc = board({}, (d) => {
      d.guardrails.profile = structuredClone(FAB_PROFILES[1]!);
      d.pcb.vias.push({ id: 'v', netId: 'A', position: { x: mm(10), y: mm(10) }, diameter: mm(0.6), drill: mm(0.3) });
    });
    const made = await exportKicadProject(doc, 1000);
    if (!made.ok) throw new Error(made.error);
    const files = made.value.files.map((f) => ({ path: f.path, data: new TextEncoder().encode(f.text) }));
    const settings = JSON.parse(made.value.files.find((f) => f.path.endsWith('.kicad_pro'))!.text).board.design_settings.rules;
    expect(settings).toMatchObject({ min_via_annular_width: 0.1016, min_via_diameter: 0.4572, min_hole_to_hole: 0.127, min_hole_clearance: 0.127, min_copper_edge_clearance: 0.381 });
    const read = await readKicadProject(files, 1000);
    if (!read.ok || read.value.kind !== 'done') throw new Error('not read');
    const { project } = read.value.result;
    // No profile is chosen for anyone. The figures arrive as what they are: limits of this board.
    expect(project.guardrails).toEqual({ severities: [] });
    expect(project.designRules.map((r) => [r.name, r.kind, r.minimum, r.scope])).toEqual([['Via size from KiCad', 'via_diameter', 457_200, 'board'], ['Copper ring from KiCad', 'annular_ring', 101_600, 'board'], ['Gap between holes from KiCad', 'hole_spacing', 127_000, 'board'], ['Copper to bare hole from KiCad', 'hole_clearance', 127_000, 'board']]);
  });
});

describe('manufacturing profiles', () => {
  it('are none until one is chosen', () => {
    for (const { id } of PROJECT_TEMPLATES) expect(createFromTemplate(id, { name: 'x' }).guardrails).toEqual({ severities: [] });
  });
  it('carry the published figures, where they came from and when', () => {
    const inMil = (nm: number | undefined) => nm! / 25_400;
    const [two, four] = FAB_PROFILES;
    expect(LIMIT_KINDS.map((k) => inMil(two!.limits[k]))).toEqual([6, 6, 10, 20, 5, 15, 5, 5]);
    expect(LIMIT_KINDS.map((k) => inMil(four!.limits[k]))).toEqual([5, 5, 10, 18, 4, 15, 5, 5]);
    for (const p of FAB_PROFILES) {
      expect(p.source!.urls.every((u) => u.startsWith('https://docs.oshpark.com/'))).toBe(true);
      expect(new Date(p.source!.readAt).toISOString().slice(0, 10)).toBe('2026-12-26');
      expect(isAsPublished(p)).toBe(true);
    }
    expect(isAsPublished({ ...two!, limits: { ...two!.limits, clearance: 1 } })).toBe(false);
  });
  it('tighten a limit and never loosen one, and say so', () => {
    const doc = board({}, (d) => void (d.guardrails.profile = structuredClone(FAB_PROFILES[1]!)));
    const target = { netId: 'A', netClass: doc.connectivity.netClasses[0], layerIds: ['f-cu'] };
    expect(limitFor(doc, 'track_width', target)).toEqual({ minimum: mm(0.25), setBy: null });
    expect(limitFor(doc, 'edge_clearance', target)).toEqual({ minimum: 381_000, setBy: 'OSH Park, 4 layers' });
    doc.designRules.push({ id: 'r', createdAt: 0, updatedAt: 0, name: 'Wide edge', kind: 'edge_clearance', minimum: mm(1), scope: 'net', targetId: 'A', enabled: true });
    expect(limitFor(doc, 'edge_clearance', target)).toEqual({ minimum: mm(1), setBy: 'your rule “Wide edge”' });
    expect(limitFor(doc, 'edge_clearance', { ...target, netId: 'B' })!.minimum).toBe(381_000);
  });
});

describe('severities', () => {
  let bench: Bench;
  const open = async (doc: ProjectDocument) => void (bench = await openBench('board3d', doc));
  const { bad } = PAIRS.find((p) => p.rule === 'missing-decoupling')!;
  it('can be changed or muted for one project, with what is hidden still counted', async () => {
    await open(bad);
    const report = () => validateProject(bench.project());
    const before = report();
    bench.run({ type: 'guardrails.severity', ruleId: 'missing-decoupling', severity: 'error' });
    expect(report().counts.error).toBe(before.counts.error + 1);
    bench.run({ type: 'guardrails.severity', ruleId: 'missing-decoupling', severity: 'muted' });
    expect(report().findings.some((f) => f.ruleId === 'missing-decoupling')).toBe(false);
    expect(report().muted).toEqual([{ ruleId: 'missing-decoupling', title: 'No capacitor on a chip’s supply', count: 1 }]);
    const { notices } = bench.run({ type: 'manufacturing_job.create', name: 'Run', outputs: ['gerber'], boardQuantity: 1, finish: 'enig' });
    expect(notices.join()).toContain('1 finding is muted');
    bench.run({ type: 'guardrails.severity', ruleId: 'missing-decoupling', severity: null });
    expect(report()).toEqual(before);
    bench.studio.undo();
    expect(report().muted).toHaveLength(1);
  });
  it('cannot touch a locked rule, by command or by a file', async () => {
    await open(createFromTemplate('led-indicator', { name: 'x' }));
    const locked = CORE_RULES.filter(isLocked).map((r) => r.id);
    expect(locked.sort()).toEqual(['broken-link', 'copper-short', 'dangling-pin', 'duplicate-id', 'duplicate-reference', 'hazardous-voltage', 'missing-definition', 'over-absolute-maximum', 'pin-on-two-nets', 'pin-voltage-exceeded', 'power-ground-short'].sort());
    for (const ruleId of locked) expect(bench.refusal({ type: 'guardrails.severity', ruleId, severity: 'muted' })).toContain('cannot be changed');
    const over = PAIRS.find((p) => p.rule === 'over-absolute-maximum')!.bad;
    const forced = { ...over, guardrails: { severities: CORE_RULES.map((r) => ({ ruleId: r.id, severity: 'muted' as const })) } };
    const report = validateProject(forced);
    expect(report.findings.map((f) => [f.ruleId, f.severity])).toEqual([['over-absolute-maximum', 'error']]);
    expect(report.muted!.some((m) => locked.includes(m.ruleId))).toBe(false);
  });
  it('do not raise a case the rule itself plays down', () => {
    const doc = circuit({ U1: chip(), J1: { kind: 'Header', prefix: 'J', pins: [['1', 'passive']] } }, { V: { pins: 'U1.1 J1.1', kind: 'power', nominalVoltage: 5 } }, (d) => void d.guardrails.severities.push({ ruleId: 'unpowered-input', severity: 'error' }));
    expect(found(doc, 'unpowered-input')[0]!.severity).toBe('info');
  });
});

describe('the commands', () => {
  it('manage domains, rules and profiles, each undone in one step', async () => {
    const bench = await openBench('board3d', board());
    const app = (command: Parameters<Bench['app']['execute']>[0]) => {
      const result = bench.app.execute(command);
      return result.ok ? result.value : result.error.message;
    };
    const created = app({ type: 'domain.create', name: 'Logic', isolated: false, voltageRange: { min: 0, max: 3.6 } });
    const domainId = typeof created === 'string' ? '' : created.createdId!;
    app({ type: 'net.update', netId: 'A', domainId, nominalVoltage: 5, maxCurrent: 2 });
    expect(found(bench.project(), 'voltage-outside-domain')).toHaveLength(1);
    expect(app({ type: 'domain.update', domainId, voltageRange: { min: 5, max: 1 } })).toContain('above the highest');
    app({ type: 'domain.update', domainId, voltageRange: null, nominalVoltage: 5 });
    expect(bench.project().connectivity.domains).toEqual([{ id: domainId, name: 'Logic', isolated: false, nominalVoltage: 5 }]);
    app({ type: 'domain.remove', domainId });
    expect(bench.project().connectivity.nets[0]).not.toHaveProperty('domainId');
    expect(app({ type: 'net.update', netId: 'A', maxCurrent: -1 })).toContain('without a sign');

    bench.run({ type: 'guardrails.profile', profile: 'oshpark-2' });
    expect(bench.project().guardrails.profile).toEqual(FAB_PROFILES[0]);
    bench.run({ type: 'guardrails.profile', profile: 'oshpark-4' });
    expect(bench.project().guardrails.profile).toEqual(FAB_PROFILES[1]);
    bench.run({ type: 'guardrails.profile', profile: 'oshpark-2' });
    expect(bench.refusal({ type: 'guardrails.profile', profile: { name: 'Mine', limits: {} } })).toContain('at least one limit');
    expect(bench.refusal({ type: 'guardrails.profile', profile: { name: 'Mine', limits: { clearance: -1 } } })).not.toBe('accepted');
    bench.run({ type: 'guardrails.profile', profile: { name: 'Mine', limits: { clearance: mm(0.5) } } });
    expect(bench.project().guardrails.profile).toEqual({ id: 'custom', name: 'Mine', limits: { clearance: mm(0.5) } });
    bench.studio.undo();
    expect(bench.project().guardrails.profile!.id).toBe('oshpark-2');
    bench.run({ type: 'guardrails.profile', profile: null });
    expect(bench.project().guardrails).toEqual({ severities: [] });

    const { id } = bench.run({ type: 'design_rule.create', name: 'Ring', kind: 'annular_ring', minimum: mm(0.2), scope: 'board' });
    bench.run({ type: 'design_rule.update', ruleId: id, enabled: false, minimum: mm(0.3) });
    expect(bench.project().designRules[0]).toMatchObject({ enabled: false, minimum: mm(0.3) });
    expect(limitFor(bench.project(), 'annular_ring', { netId: null, netClass: undefined, layerIds: [] })).toBeNull();
  });
  it('keep the larger expected current when nets join', async () => {
    const bench = await openBench('schematic', circuit({}, { A: { pins: '', maxCurrent: 1 }, B: { pins: '', maxCurrent: 3 } }));
    expect(bench.run({ type: 'net.merge', intoId: 'A', fromId: 'B' }).notices.join()).toContain('3 A');
    expect(bench.project().connectivity.nets).toMatchObject([{ name: 'A', maxCurrent: 3 }]);
  });
});

describe('checking while someone edits', () => {
  /** A worker that answers only when told to, and remembers being ended. */
  function slowWorkers() {
    const made: { ended: boolean; asked: ProjectDocument[]; quick(): void; finish(): void }[] = [];
    const create = () => {
      const port = new EventTarget() as unknown as Worker;
      const say = (data: unknown) => port.dispatchEvent(new MessageEvent('message', { data }));
      const waiting: { id: number; doc: ProjectDocument }[] = [];
      const it = {
        ended: false,
        asked: [] as ProjectDocument[],
        quick: () => waiting.forEach(({ id, doc }) => validateProject(doc, undefined, (progress) => say({ id, progress }))),
        finish: () => waiting.splice(0).forEach(({ id, doc }) => say({ id, ok: true, value: validateProject(doc) })),
      };
      port.postMessage = ({ id, payload }: { id: number; payload: ProjectDocument }) => {
        it.asked.push(payload);
        waiting.push({ id, doc: payload });
      };
      port.terminate = () => void (it.ended = true);
      made.push(it);
      return port;
    };
    return { made, create };
  }
  /** One project, at different moments. */
  const wide = (width: number) => deepFreeze(board({}, (d) => ((d.id = 'prj-one'), d.pcb.tracks.push({ id: 't', netId: 'A', layerId: 'f-cu', width, start: { x: mm(5), y: mm(0.2) }, end: { x: mm(9), y: mm(0.2) } }))));
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const tick = () => wait(0);

  it('gives the quick checks first, then everything', async () => {
    const { made, create } = slowWorkers();
    const service = createValidationService(create);
    const got: ValidationReport[] = [];
    service.watch(wide(mm(0.1)), (r) => got.push(r));
    await tick();
    made[0]!.quick();
    made[0]!.finish();
    await tick();
    const ids = (r: ValidationReport) => r.findings.map((f) => f.ruleId);
    expect(got).toHaveLength(2);
    expect([got[0]!.partial, ids(got[0]!).includes('track-too-narrow'), ids(got[0]!).includes('copper-near-edge')]).toEqual([true, true, false]);
    expect(got[1]).toEqual(validateProject(wide(mm(0.1))));
    expect(got[1]!.partial).toBeUndefined();
    // Between the two, the last known board findings stay beside the new quick ones.
    expect(ids(carryOver(got[0]!, got[1]!)).sort()).toEqual(ids(got[1]!).sort());
  });
  it('stops a run that a newer edit made pointless, and joins a burst into one', async () => {
    const { made, create } = slowWorkers();
    const manager = createResourceManager({ read: () => ({ cores: 4, memoryGb: 4, pageHidden: false, battery: null, thermal: 'unknown' }), subscribe: () => () => {} });
    const service = createValidationService(create, manager);
    const got: string[] = [];
    const docs = [1, 2, 3, 4].map((n) => wide(mm(n / 10)));
    let stop = service.watch(docs[0]!, () => got.push('first'));
    await wait(0);
    expect(made[0]!.asked).toHaveLength(1);
    for (const doc of docs.slice(1)) {
      stop();
      stop = service.watch(doc, () => got.push(`last ${doc === docs[3]}`));
      await wait(10);
    }
    expect(made[0]!.ended).toBe(true);
    await wait(200);
    // The three edits after the first came close together, so only the last was checked.
    expect(made.flatMap((w) => w.asked)).toEqual([docs[0], docs[3]]);
    made.at(-1)!.finish();
    await wait(0);
    expect(got).toEqual(['last true']);
    expect(manager.activity()).toEqual({ running: 0, queued: 0, simulations: { running: 0, queued: 0 } });
  });
  it('sees a run through when a command waits for its answer', async () => {
    const { made, create } = slowWorkers();
    const service = createValidationService(create);
    const [one, two] = [wide(mm(0.1)), wide(mm(0.3))];
    const answer = service.run(one);
    service.watch(two, () => {});
    await tick();
    made[0]!.finish();
    expect(await answer).toEqual(validateProject(one));
    expect(made[0]!.ended).toBe(false);
  });
  it('gives the same answer in two halves as in one', () => {
    for (const { bad } of PAIRS) {
      let quick: ValidationReport | null = null;
      expect(validateProject(bad, undefined, (r) => (quick = r))).toEqual(validateProject(bad));
      expect(quick!.partial).toBe(true);
    }
  });
  it('passes the quick half through the real message protocol', async () => {
    const ends = [new EventTarget(), new EventTarget()] as unknown as [Worker, Worker];
    ends.forEach((end, i) => (end.postMessage = (data: unknown) => void queueMicrotask(() => ends[1 - i]!.dispatchEvent(new MessageEvent('message', { data: structuredClone(data) })))));
    serveRpc(ends[0], { validate: (doc: ProjectDocument, progress) => validateProject(Object.freeze(doc), undefined, progress) });
    const quick: unknown[] = [];
    const doc = PAIRS[0]!.bad;
    expect(await connectRpc(ends[1]).call('validate', doc, (r) => quick.push(r))).toEqual(validateProject(doc));
    expect(quick).toHaveLength(1);
  });
});

describe('a project saved by 0.7.0', () => {
  const text = readFileSync('tests/fixtures/format6-project.cforge.json', 'utf8');
  it('opens with nothing changed but the format number and an empty section', () => {
    const raw = JSON.parse(text).project;
    expect(raw.formatVersion).toBe(6);
    expect(raw.schematic.sheets.flatMap((s: { wires: unknown[] }) => s.wires).length).toBeGreaterThan(0);
    expect(importProject(text)).toEqual({ ok: true, value: { ...raw, formatVersion: 7, guardrails: { severities: [] } } });
  });
});

it('no rule needs a resistor value it cannot read', () => {
  const doc = circuit({ R1: resistor('see note') }, { V: { pins: 'R1.1', kind: 'power', nominalVoltage: 5 }, G: { pins: 'R1.2', kind: 'ground' } });
  expect(validateProject(doc).failedRules).toEqual([]);
  expect(found(doc, 'rating-not-available')).toEqual([]);
});
