import { beforeEach, describe, expect, it } from 'vitest';
import { createMemoryDriver } from '../persistence/memoryDriver';
import { mergeProjectNets } from '../project/commands';
import { importProject } from '../project/exchange';
import { readFileSync } from 'node:fs';
import { createProjectRepository } from '../project/repository';
import { createProjectStore, type ProjectStore } from '../project/store';
import { createStudioGateway } from '../studio/contract';
import type { Connectivity, Net } from './model';
import type { MergeDiagnostic, MergeResolution } from './netMerge';
import { mergeNets } from './operations';

const CLASS = { trackWidth: 250_000, clearance: 200_000, viaDiameter: 600_000, viaDrill: 300_000 };
const net = (id: string, extra: Partial<Net> = {}): Net => ({ id, name: id.toUpperCase(), netClassId: 'default', kind: 'unspecified', pins: [{ componentId: id, pinId: '1' }], ...extra });
const circuit = (a: Partial<Net>, b: Partial<Net>, extra: Partial<Connectivity> = {}): Connectivity => ({
  nets: [net('a', a), net('b', b), net('c')],
  netClasses: [
    { id: 'default', name: 'Default', ...CLASS },
    { id: 'power', name: 'Power', ...CLASS, trackWidth: 1_000_000, clearance: 500_000 },
  ],
  domains: [
    { id: 'mains', name: 'Mains', isolated: true },
    { id: 'logic', name: 'Logic', isolated: false },
  ],
  differentialPairs: [],
  ...extra,
});
const codes = (diagnostics: MergeDiagnostic[], level: MergeDiagnostic['level']) =>
  diagnostics.filter((d) => d.level === level).map((d) => d.code);

function accepted(c: Connectivity, resolution?: MergeResolution) {
  const result = mergeNets(c, 'a', 'b', resolution);
  if (!result.ok) throw new Error(result.error);
  return { net: result.value.nets.find((n) => n.id === 'a')!, value: result.value, notices: codes(result.diagnostics, 'notice') };
}
/** Asserts a refusal, and that the input was not touched. */
function refused(c: Connectivity, resolution?: MergeResolution) {
  const before = structuredClone(c);
  const result = mergeNets(c, 'a', 'b', resolution);
  if (result.ok) throw new Error('Expected a refusal');
  expect(c).toEqual(before);
  expect(result.error.length).toBeGreaterThan(0);
  for (const d of result.diagnostics) expect([d.message.length > 0, d.netIds]).toEqual([true, ['a', 'b']]);
  return { blocking: codes(result.diagnostics, 'blocking'), decisions: codes(result.diagnostics, 'needs_decision'), diagnostics: result.diagnostics };
}

describe('compatible merges', () => {
  it('keep the surviving id and name, take every pin, and leave other nets alone', () => {
    const c = circuit({}, {});
    const { net: merged, value, notices } = accepted(c);
    expect([merged.id, merged.name, merged.pins.length]).toEqual(['a', 'A', 2]);
    expect(value.nets.map((n) => n.id)).toEqual(['a', 'c']);
    expect(value.nets[1]).toBe(c.nets[2]);
    expect(notices).toEqual(['name-retired']);
  });
  it('carry over every limit the surviving net lacked, and say so', () => {
    const limits = { kind: 'power', nominalVoltage: 5, voltageRange: { min: 4.5, max: 5.5 }, domainId: 'logic' } as const;
    const { net: merged, notices } = accepted(circuit({}, limits));
    expect(merged).toMatchObject(limits);
    expect(notices.filter((n) => n === 'constraint-inherited')).toHaveLength(4);
  });
  it('keep limits only the surviving net had', () => {
    const limits = { kind: 'ground', nominalVoltage: 0, voltageRange: { min: -0.1, max: 0.1 }, domainId: 'logic' } as const;
    expect(accepted(circuit(limits, {})).net).toMatchObject(limits);
  });
  it('accept equal voltages', () => {
    expect(accepted(circuit({ nominalVoltage: 0.1 + 0.2 }, { nominalVoltage: 0.3 })).net.nominalVoltage).toBeCloseTo(0.3);
  });
  it('narrow to the voltage range both sides allow', () => {
    const { net: merged, notices } = accepted(circuit({ voltageRange: { min: 0, max: 5.5 } }, { voltageRange: { min: 1.8, max: 3.6 } }));
    expect(merged.voltageRange).toEqual({ min: 1.8, max: 3.6 });
    expect(notices).toContain('voltage-range-narrowed');
  });
  it('move differential-pair membership to the surviving net', () => {
    const pair = { id: 'p', name: 'USB', positiveNetId: 'b', negativeNetId: 'c' };
    const { value, notices } = accepted(circuit({}, {}, { differentialPairs: [pair] }));
    expect(value.differentialPairs).toEqual([{ ...pair, positiveNetId: 'a' }]);
    expect(notices).toContain('constraint-inherited');
  });
  it('make no change when a net is merged with itself', () => {
    const c = circuit({}, {});
    const result = mergeNets(c, 'a', 'a');
    expect(result.ok && result.value).toBe(c);
  });
});

describe('merges that cannot be approved', () => {
  const everyApproval: MergeResolution = { netClass: 'into', domain: 'into' };
  const cases: [string, string, Connectivity][] = [
    ['power to ground', 'power-ground-short', circuit({ kind: 'power' }, { kind: 'ground' })],
    ['ground to power', 'power-ground-short', circuit({ kind: 'ground' }, { kind: 'power' })],
    ['two voltages', 'voltage-mismatch', circuit({ nominalVoltage: 5 }, { nominalVoltage: 3.3 })],
    ['a supply to 0 V, even with no kind stated', 'voltage-mismatch', circuit({ nominalVoltage: 5 }, { nominalVoltage: 0 })],
    ['ranges with nothing in common', 'voltage-range-disjoint', circuit({ voltageRange: { min: 4.5, max: 5.5 } }, { voltageRange: { min: 1.7, max: 3.6 } })],
    ['a voltage the other side cannot take', 'voltage-outside-range', circuit({ nominalVoltage: 5 }, { voltageRange: { min: 0, max: 3.6 } })],
    ['the two halves of a pair', 'differential-pair-short', circuit({}, {}, { differentialPairs: [{ id: 'p', name: 'USB', positiveNetId: 'a', negativeNetId: 'b' }] })],
    [
      'members of two pairs',
      'differential-pair-conflict',
      circuit({}, {}, {
        nets: [net('a'), net('b'), net('c'), net('d')],
        differentialPairs: [
          { id: 'p', name: 'USB', positiveNetId: 'a', negativeNetId: 'c' },
          { id: 'q', name: 'CAN', positiveNetId: 'b', negativeNetId: 'd' },
        ],
      }),
    ],
  ];
  for (const [what, code, c] of cases) {
    it(`refuse ${what}`, () => expect(refused(c, everyApproval).blocking).toEqual([code]));
  }
  it('refuse a net that does not exist', () => {
    const result = mergeNets(circuit({}, {}), 'a', 'nope');
    expect(!result.ok && result.diagnostics[0]?.code).toBe('net-missing');
  });
});

describe('merges that need a decision', () => {
  it('ask which net class to keep, then keep it', () => {
    const c = circuit({}, { netClassId: 'power' });
    const { decisions, diagnostics } = refused(c);
    expect(decisions).toEqual(['net-class-conflict']);
    expect(diagnostics.find((d) => d.level === 'needs_decision')?.decision).toBe('netClass');
    expect(accepted(c, { netClass: 'from' }).net.netClassId).toBe('power');
    expect(accepted(c, { netClass: 'into' }).net.netClassId).toBe('default');
  });
  it('state which limits an approved choice loosens', () => {
    const result = mergeNets(circuit({}, { netClassId: 'power' }), 'a', 'b', { netClass: 'into' });
    expect(result.diagnostics.map((d) => d.message).join()).toContain('Smaller minimum than before: track width, clearance');
  });
  it('ask before joining electrical domains, and warn about isolation', () => {
    const c = circuit({ domainId: 'logic' }, { domainId: 'mains' });
    const { decisions, diagnostics } = refused(c, { netClass: 'into' });
    expect(decisions).toEqual(['domain-conflict']);
    expect(diagnostics.map((d) => d.message).join()).toContain('bridges an isolation barrier');
    expect(accepted(c, { domain: 'into' }).net.domainId).toBe('logic');
  });
  it('report every problem at once', () => {
    const { blocking, decisions } = refused(
      circuit({ nominalVoltage: 5, domainId: 'logic' }, { nominalVoltage: 12, domainId: 'mains', netClassId: 'power' }),
    );
    expect(blocking).toEqual(['voltage-mismatch']);
    expect(decisions.sort()).toEqual(['domain-conflict', 'net-class-conflict']);
  });
});

describe('merging nets in a project', () => {
  let store: ProjectStore;
  beforeEach(async () => {
    store = createProjectStore(createProjectRepository(createMemoryDriver()));
    const file = importProject(readFileSync('tests/fixtures/phase1-project.cforge.json', 'utf8'));
    if (!file.ok) throw new Error(file.error);
    const doc = await store.getState().add(file.value);
    await store.getState().open(doc.id);
  });
  const schematic = () => {
    const { edit, transact } = store.getState();
    return createStudioGateway({ id: 'schematic', writes: ['connectivity', 'schematic'] }, edit, transact);
  };

  it('moves wires, tracks and probes to the surviving net', () => {
    let seen: MergeDiagnostic[] = [];
    const result = schematic().execute(mergeProjectNets('n-5v', 'n-led', {}, (d) => (seen = d)));
    expect(result.ok).toBe(true);
    const { connectivity, schematic: s, pcb, simulation } = store.getState().current!;
    expect(connectivity.nets.map((n) => n.id)).toEqual(['n-5v', 'n-gnd']);
    expect([s.sheets[0]!.wires[0]!.netId, pcb.tracks[0]!.netId, simulation.setups[0]!.probes[0]!.netId]).toEqual(['n-5v', 'n-5v', 'n-5v']);
    expect(codes(seen, 'notice')).toContain('name-retired');
    store.getState().undo();
    expect(store.getState().current!.pcb.tracks[0]!.netId).toBe('n-led');
  });
  it('rolls back whole when refused, and says why', () => {
    const before = store.getState().current;
    const result = schematic().execute(mergeProjectNets('n-5v', 'n-gnd'));
    expect(result.ok === false && [result.error.code, result.error.message]).toEqual(['aborted', '+5V is 5 V and GND is 0 V.']);
    expect(store.getState().current).toBe(before);
  });
  it('is refused outright if tracks would be left behind', () => {
    const before = store.getState().current;
    const result = store.getState().transact({
      label: 'Naive merge',
      run: (tx) =>
        tx.update('connectivity', (c) => {
          const merged = mergeNets(c, 'n-5v', 'n-led');
          return merged.ok ? merged.value : tx.abort(merged.error);
        }),
    });
    expect(result.ok === false && result.error.details.join()).toContain('track refers to a net that does not exist');
    expect(store.getState().current).toBe(before);
  });
  it('is not available to a studio that does not own connections', () => {
    const { edit, transact } = store.getState();
    const bench = createStudioGateway({ id: 'testbench', writes: ['simulation'] }, edit, transact);
    const result = bench.execute(mergeProjectNets('n-5v', 'n-led'));
    expect(result.ok === false && result.error.code).toBe('not_permitted');
  });
});
