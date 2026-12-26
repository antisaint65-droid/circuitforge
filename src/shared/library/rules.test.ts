import { describe, expect, it } from 'vitest';
import type { Characteristic } from '../components/characteristics';
import type { ComponentDefinition } from '../components/model';
import { type Provenance, trustOf } from '../components/provenance';
import { mm } from '../core/units';
import type { Pad } from '../shapes/model';
import { BUILTIN_PARTS } from './builtin';
import { BUILTIN_CATEGORIES } from './categories';
import { makeBoxSymbol, makeFootprint, planProblem } from './makers';
import { trustSummary } from './model';
import { type PartSubject, validateFootprint, validatePart } from './rules';

const gate = BUILTIN_PARTS.findLast((p) => p.definition.id === 'cf-ti-sn74hc00')!;
const part = (change: (s: PartSubject & { definition: ComponentDefinition }) => void = () => {}): PartSubject => {
  const subject = structuredClone({ definition: gate.definition, symbols: gate.symbols, footprints: gate.footprints, categories: BUILTIN_CATEGORIES });
  change(subject);
  return subject;
};
const found = (subject: PartSubject) => {
  const report = validatePart(subject);
  expect(report.failedRules).toEqual([]);
  return report.findings.filter((f) => f.severity !== 'info').map((f) => `${f.severity} ${f.ruleId}`);
};
const has = (change: Parameters<typeof part>[0], wanted: string) => expect(found(part(change))).toContain(wanted);

describe('checks on a part', () => {
  it('find nothing wrong with the built-in products', () => {
    for (const id of ['cf-vishay-crcw0805', 'cf-ti-ne555', 'cf-ti-sn74hc00']) {
      const report = validatePart({ ...BUILTIN_PARTS.findLast((p) => p.definition.id === id)!, categories: BUILTIN_CATEGORIES });
      expect([id, report.findings]).toEqual([id, []]);
    }
  });
  it('tell every finding with a reason and a way to fix it', () => {
    const { findings } = validatePart(part((s) => { s.definition.pins[0]!.number = '2'; s.definition.categoryId = 'x'; s.footprints[0]!.pads = []; }));
    expect(findings.length).toBeGreaterThan(3);
    for (const f of findings) expect([f.ruleId, Boolean(f.explanation && f.remedy)]).toEqual([f.ruleId, true]);
  });
  it('catch identity and pin mistakes', () => {
    has((s) => (s.definition.name = ' '), 'error part-identity');
    has((s) => (s.definition.referencePrefix = 'U1'), 'error part-identity');
    has((s) => (s.definition.pins[0]!.number = ''), 'error part-invalid-pin');
    has((s) => (s.definition.pins[0]!.number = '2'), 'error part-duplicate-pin-number');
    has((s) => (s.definition.pins[0]!.direction = 'out'), 'warning part-pin-direction');
    has((s) => (s.definition.pins[6]!.hidden = true), 'warning part-hidden-power-pin');
    has((s) => delete s.definition.provenance, 'warning part-pinout-unsourced');
  });
  it('catch symbols that do not agree with the pins', () => {
    has((s) => ((s as unknown as { symbols: unknown[] }).symbols = []), 'error part-symbol-missing');
    has((s) => s.symbols[0]!.pins.pop(), 'error part-symbol-pins');
    has((s) => (s.symbols[0]!.pins[0]!.pinId = 'ghost'), 'error part-symbol-pins');
    has((s) => (s.symbols[0]!.pins[0]!.unit = 3), 'error part-symbol-pins');
    has((s) => (s.symbols[0]!.graphics![0]!.points = []), 'error part-symbol-pins');
  });
  it('match pins to pads by number, never by position', () => {
    has((s) => (s.footprints[0]!.pads[13]!.number = '15'), 'error part-pin-without-pad');
    has((s) => (s.footprints[0]!.pads[13]!.number = '15'), 'warning part-pad-without-pin');
    // The same pads in another order are the same footprint.
    expect(found(part((s) => s.footprints[0]!.pads.reverse()))).toEqual([]);
  });
  it('follow a mapping when a package numbers its pads another way', () => {
    const swapped = (s: PartSubject) => {
      s.footprints[0]!.pads.forEach((p) => (p.number = `A${p.number}`));
      s.definition.packages![0]!.pads = Object.fromEntries(s.definition.pins.map((p) => [p.id, [`A${p.number}`]]));
    };
    expect(found(part(swapped))).toEqual([]);
    has((s) => { swapped(s); s.definition.packages![0]!.pads!.p1 = ['A2']; }, 'error part-pad-mapping');
    has((s) => { swapped(s); s.definition.packages![0]!.pads!.ghost = ['A2']; }, 'error part-pad-mapping');
    has((s) => { swapped(s); s.definition.packages![0]!.pads!.p1 = ['Z9']; }, 'error part-pin-without-pad');
  });
  it('catch packages that contradict themselves', () => {
    has((s) => s.definition.packages!.push({ ...s.definition.packages![0]!, id: 'x' }), 'error part-package-inconsistent');
    has((s) => s.definition.packages!.push({ ...s.definition.packages![0]!, name: 'x' }), 'error part-package-inconsistent');
    has((s) => (s.definition.footprintRef = 'other@1'), 'error part-package-inconsistent');
    has((s) => (s.definition.packages![0]!.name = 'SOIC-8'), 'warning part-package-doubtful');
    has((s) => (s.definition.packages![0]!.body!.length = mm(40)), 'warning part-package-doubtful');
    has((s) => (s.definition.packages![0]!.footprintRef = s.definition.footprintRef = 'cf-fp-gone@1'), 'error part-footprint-missing');
  });
  it('catch links and 3D references that are not what they should be', () => {
    for (const url of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', '//evil', 'https://user:pass@x.com', 'nonsense']) {
      has((s) => (s.definition.datasheets = [{ title: 'x', url }]), 'error part-link');
      has((s) => (s.definition.provenance!.pins!.url = url), 'error part-link');
    }
    const model = { id: 'm', name: 'Body', format: 'glb' as const, sha256: 'a'.repeat(64), offset: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 }, accuracy: 'unknown' as const, provenance: { basis: 'user' as const } };
    const put = (m: object) => (s: PartSubject) => void (s.definition.packages![0]!.models = [{ ...model, ...m }]);
    expect(found(part(put({})))).toEqual([]);
    has(put({ sha256: '../../secret' }), 'error part-model-reference');
    has(put({ scale: { x: 0, y: 1, z: 1 } }), 'error part-model-reference');
    has(put({ offset: { x: 0, y: 0, z: mm(900) } }), 'error part-model-reference');
    has(put({ sha256: undefined }), 'warning part-model-file');
    expect(found({ ...part(put({})), modelFiles: new Set() })).toEqual(['warning part-model-file']);
  });
});

describe('checks on ratings', () => {
  const base: Characteristic = { property: 'supply_voltage', limit: 'recommended', unit: 'V', min: 2, max: 6, provenance: { basis: 'user' } };
  const rate = (c: Partial<Characteristic>) => found(part((s) => (s.definition.characteristics = [{ ...base, ...c }])));
  it('accept a sound figure, and an honest gap', () => {
    expect(rate({})).toEqual([]);
    expect(rate({ min: undefined, max: undefined, provenance: { basis: 'unknown' } })).toEqual([]);
  });
  it('refuse figures that cannot be right', () => {
    for (const bad of [
      { min: 7 }, { typ: 9 }, { unit: 'mV' }, { unit: 'A' }, { min: undefined, max: undefined }, { provenance: { basis: 'unknown' as const } }, { property: 'custom' }, { packageId: 'nope' },
      { property: 'resistance', unit: 'Ω', min: -1 }, { property: 'capacitance', unit: 'F', min: 0 }, { property: 'junction_temperature', unit: '°C', min: -300 },
    ]) expect([bad, rate(bad)]).toEqual([bad, ['error part-invalid-rating']]);
  });
  it('compare recommended with absolute maximum, and only for the same property', () => {
    const both = (max: number, property = 'supply_voltage') => found(part((s) => (s.definition.characteristics = [base, { ...base, property, limit: 'absolute_maximum', min: undefined, max }])));
    expect(both(5)).toEqual(['warning part-rating-contradiction']);
    expect(both(7)).toEqual([]);
    expect(both(5, 'input_voltage')).toEqual([]);
  });
});

describe('where data came from', () => {
  const full: Provenance = { basis: 'manufacturer', document: 'DS', location: 'p. 3', check: { by: 'Shaun', at: 1, method: 'person', where: 'here' } };
  it('is verified only when a person checked a named page here', () => {
    expect(trustOf(full)).toBe('verified');
    expect(trustOf({ ...full, document: ' ' })).toBe('manufacturer_unchecked');
    expect(trustOf({ ...full, location: undefined })).toBe('manufacturer_unchecked');
    expect(trustOf({ ...full, check: undefined })).toBe('manufacturer_unchecked');
    expect(trustOf({ ...full, check: { ...full.check!, by: '' } })).toBe('manufacturer_unchecked');
    expect(trustOf({ ...full, check: { ...full.check!, method: 'software' } })).toBe('software_read');
    expect(trustOf({ ...full, check: { ...full.check!, where: 'elsewhere' } })).toBe('claimed_verified');
    for (const basis of ['third_party', 'user', 'estimated', 'unknown'] as const) expect(trustOf({ ...full, basis })).toBe(basis);
    expect(trustOf(undefined)).toBe('unknown');
  });
  it('describes a part by its weakest fact', () => {
    const d = structuredClone(gate.definition);
    expect(trustSummary(d)).toMatchObject({ verified: 0, weakest: 'software_read' });
    d.characteristics!.push({ property: 'frequency', limit: 'characteristic', unit: 'Hz', max: 1, provenance: { basis: 'estimated' } });
    expect(trustSummary(d).weakest).toBe('estimated');
  });
  it('no built-in part claims a person verified it', () => {
    for (const { definition } of BUILTIN_PARTS) expect(trustSummary(definition).verified).toBe(0);
  });
});

describe('checks on a footprint', () => {
  const sound = () => ({ id: 'fp@1', version: 1, name: 'T', source: 'user' as const, ...makeFootprint({ layout: 'dual_row', mount: 'through_hole', count: 8, pitch: mm(2.54), span: mm(7.62), padLength: mm(1.6), padWidth: mm(1.6), drill: mm(0.8) }) });
  const check = (change: (pads: Pad[]) => void) => {
    const f = sound();
    change(f.pads);
    return validateFootprint(f).findings.map((x) => x.ruleId);
  };
  it('pass a sound one', () => expect(check(() => {})).toEqual([]));
  it('catch what cannot be made', () => {
    expect(check((p) => p.splice(0))).toContain('footprint-no-pads');
    expect(check((p) => delete p[1]!.drill)).toContain('footprint-invalid-pad');
    expect(check((p) => (p[1]!.drill = mm(1.6)))).toContain('footprint-invalid-pad');
    expect(check((p) => (p[1]!.drillOffset = { x: mm(0.5), y: 0 }))).toContain('footprint-invalid-pad');
    expect(check((p) => (p[1]!.mount = 'smd'))).toContain('footprint-invalid-pad');
    expect(check((p) => (p[1]!.position.x = mm(900)))).toContain('footprint-invalid-pad');
    expect(check((p) => Object.assign(p[1]!, { shape: 'roundrect', cornerRatio: 0.8 }))).toContain('footprint-invalid-pad');
    expect(check((p) => (p[1]!.id = p[0]!.id))).toContain('footprint-duplicate-pad-id');
    expect(check((p) => (p[1]!.number = '1'))).toContain('footprint-duplicate-pad-number');
    expect(check((p) => (p[1]!.height = mm(4)))).toContain('footprint-pads-touch');
  });
  it('do not mistake fully rounded pads in a row for touching ones', () => {
    expect(check((p) => p.forEach((x) => Object.assign(x, { shape: 'roundrect', cornerRatio: 0.5 })))).toEqual([]);
  });
});

describe('drawing from a few numbers', () => {
  const plan = { layout: 'quad', mount: 'smd', count: 16, pitch: mm(0.65), span: mm(4), padLength: mm(0.8), padWidth: mm(0.3), exposed: { width: mm(2), height: mm(2) } } as const;
  it('numbers pads anticlockwise from the top left', () => {
    const at = (n: string) => makeFootprint(plan).pads.find((p) => p.number === n)!.position;
    expect([at('1').x < 0 && at('1').y < 0, at('5').y > 0 && at('5').x < 0, at('9').x > 0 && at('9').y > 0, at('13').y < 0 && at('13').x > 0, at('17')]).toEqual([true, true, true, true, { x: 0, y: 0 }]);
  });
  it('makes footprints that pass the checks', () => {
    for (const p of [plan, { ...plan, layout: 'single_row' as const, count: 5, exposed: undefined }, { ...plan, layout: 'two_pad' as const, count: 2, exposed: undefined }]) {
      expect(planProblem(p)).toBeNull();
      expect(validateFootprint({ id: 'x@1', version: 1, name: 'x', source: 'user', ...makeFootprint(p) }).findings).toEqual([]);
    }
  });
  it('refuses numbers that make no footprint', () => {
    for (const bad of [{ count: 15 }, { count: 0 }, { padLength: 0 }, { pitch: 0 }, { span: 0 }, { count: Number.NaN }, { mount: 'through_hole' as const, drill: mm(0.3) }]) expect([bad, planProblem({ ...plan, ...bad })]).not.toEqual([bad, null]);
  });
  it('puts every visible pin on the symbol once, on the grid, apart from the others', () => {
    for (const { definition } of BUILTIN_PARTS) {
      const { pins } = makeBoxSymbol(definition.pins);
      expect(pins.map((p) => p.pinId).sort()).toEqual(definition.pins.map((p) => p.id).sort());
      expect(new Set(pins.map((p) => `${p.unit}/${p.position.x}/${p.position.y}`)).size).toBe(pins.length);
      expect(pins.every((p) => p.position.x % mm(2.54) === 0 && p.position.y % mm(2.54) === 0)).toBe(true);
    }
  });
});
