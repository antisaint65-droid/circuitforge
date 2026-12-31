import { describe, expect, it } from 'vitest';
import { PAIRS } from '../../../tests/fixtures/circuits';
import { findLesson, lessonIdForRule } from '../education/engine';
import type { ProjectDocument } from '../project/model';
import { createFromTemplate } from '../project/templates';
import { connectRpc, serveRpc } from '../workers/rpc';
import { COVERAGE_NOTE, validateProject } from './engine';
import { CORE_RULES } from './rules';
import { createValidationService } from './service';

const base = () => createFromTemplate('led-indicator', { name: 'LED' });
const rulesHit = (doc: ProjectDocument) => validateProject(doc).findings.map((f) => f.ruleId);
const change = (edit: (doc: ProjectDocument) => void) => {
  const doc = base();
  edit(doc);
  return doc;
};
const track = (id: string, netId: string, y: number) => ({ id, netId, layerId: 'f-cu', width: 250_000, start: { x: 0, y }, end: { x: 5_000_000, y } });
const net = (doc: ProjectDocument, id: string) => doc.connectivity.nets.find((n) => n.id === id)!;

describe('rules', () => {
  it('finds only the missing outline in the example', () => {
    expect(rulesHit(base())).toEqual(['no-board-outline']);
    expect(rulesHit(createFromTemplate('blank', { name: 'x' }))).toEqual([]);
  });

  const cases: [string, ProjectDocument][] = [
    ['missing-definition', change((d) => d.definitions.splice(1, 1))],
    ['duplicate-reference', change((d) => void (d.components[1]!.reference = 'J1'))],
    ['dangling-pin', change((d) => d.components.pop())],
    ['pin-on-two-nets', change((d) => net(d, 'n-gnd').pins.push({ componentId: 'r1', pinId: 'p1' }))],
    ['output-conflict', change((d) => net(d, 'n-5v').pins.push(net(d, 'n-gnd').pins.pop()!))],
    [
      'unpowered-input',
      change((d) => void (d.definitions.find((x) => x.id === 'cf-led')!.pins[1]!.type = 'power_in')),
    ],
    ['unconnected-pin', change((d) => net(d, 'n-led').pins.pop())],
    [
      'track-too-narrow',
      change((d) =>
        d.pcb.tracks.push({ id: 't', netId: 'n-5v', layerId: 'f-cu', width: 100_000, start: { x: 0, y: 0 }, end: { x: 1, y: 0 } }),
      ),
    ],
    ['no-board-outline', base()],
    ['duplicate-id', change((d) => d.pcb.vias.push(...[1, 2].map(() => ({ id: 'v', netId: 'n-5v', position: { x: 0, y: 0 }, diameter: 6, drill: 3 }))))],
    ['broken-link', change((d) => void (net(d, 'n-5v').netClassId = 'gone'))],
    ['voltage-outside-limits', change((d) => void (net(d, 'n-5v').voltageRange = { min: 0, max: 3.6 }))],
    [
      'unsourced-specification',
      change((d) => d.definitions[1]!.specifications.push({ name: 'Forward voltage', value: 2, unit: 'V', basis: 'manufacturer', source: ' ' })),
    ],
    ['voltage-not-stated', change((d) => void delete net(d, 'n-5v').nominalVoltage)],
    ['power-ground-short', change((d) => void (net(d, 'n-gnd').kind = 'power'))],
    ['shorted-part', change((d) => net(d, 'n-5v').pins.push(net(d, 'n-led').pins.shift()!))],
    ['pin-voltage-exceeded', change((d) => void (d.definitions[0]!.pins[0]!.voltageRange = { min: 0, max: 3.6 }))],
    ['via-drill-too-small', change((d) => d.pcb.vias.push({ id: 'v', netId: 'n-5v', position: { x: 0, y: 0 }, diameter: 400_000, drill: 100_000 }))],
    ['copper-short', change((d) => d.pcb.tracks.push(track('a', 'n-5v', 0), track('b', 'n-gnd', 100_000)))],
    ['copper-clearance', change((d) => d.pcb.tracks.push(track('a', 'n-5v', 0), track('b', 'n-gnd', 400_000)))],
    [
      'copper-not-checked',
      change((d) => d.pcb.footprints.push({ id: 'f', componentId: 'r1', position: { x: 0, y: 0 }, rotation: 0, side: 'front', locked: false })),
    ],
    [
      'pin-without-pad',
      change((d) => d.shapes.footprints.push({ id: d.definitions[1]!.footprintRef!, version: 1, name: 'No pads', source: 'user', pads: [] })),
    ],
    ['hazardous-voltage', change((d) => void (net(d, 'n-5v').nominalVoltage = -170))],
    ...PAIRS.map((p): [string, ProjectDocument] => [p.rule, p.bad]),
  ];
  for (const [ruleId, doc] of cases) {
    it(`detects ${ruleId}`, () => expect(rulesHit(doc)).toContain(ruleId));
  }
  it('has a failing case and a lesson for every rule', () => {
    expect([...new Set(cases.map(([id]) => id))].sort()).toEqual(CORE_RULES.map((r) => r.id).sort());
    for (const rule of CORE_RULES) expect(findLesson(lessonIdForRule(rule.id))).toBeDefined();
  });
  it('treats exactly 60 V as within the limit', () => {
    expect(rulesHit(change((d) => void (net(d, 'n-5v').nominalVoltage = 60)))).not.toContain('hazardous-voltage');
  });
  it('screens a net by its limits when no voltage is stated', () => {
    const limited = (max: number) =>
      change((d) => {
        delete net(d, 'n-led').nominalVoltage;
        net(d, 'n-led').voltageRange = { min: -max, max: 5 };
      });
    expect(rulesHit(limited(170))).toContain('hazardous-voltage');
    expect(rulesHit(limited(60))).not.toContain('hazardous-voltage');
  });
  it('gives every finding a rule, severity, trust level, subject and explanation', () => {
    for (const [ruleId, doc] of cases) {
      const finding = validateProject(doc).findings.find((f) => f.ruleId === ruleId)!;
      expect(['error', 'warning', 'info']).toContain(finding.severity);
      expect(['definite', 'heuristic', 'unverified']).toContain(finding.assessment);
      expect(finding.explanation.length).toBeGreaterThan(20);
      if (ruleId !== 'no-board-outline') expect(finding.subjects.length).toBeGreaterThan(0);
      for (const subject of finding.subjects) expect(subject.id && subject.kind && subject.label).toBeTruthy();
    }
  });
  it('labels voltage screening as an estimate, and does not call silence safe', () => {
    const [finding] = validateProject(change((d) => void (net(d, 'n-5v').nominalVoltage = 325))).findings.filter((f) => f.domain === 'safety');
    expect([finding!.severity, finding!.assessment]).toEqual(['warning', 'heuristic']);
    expect(finding!.explanation).toContain('not shown to be safe');
    expect(COVERAGE_NOTE).toContain('does not show that a design is safe');
    expect(Object.keys(validateProject(base())).sort()).toEqual(['counts', 'failedRules', 'findings']);
  });
  it('puts errors first', () => {
    const { findings } = validateProject(change((d) => d.components.pop()));
    expect(findings[0]!.severity).toBe('error');
    expect(findings.at(-1)!.severity).toBe('info');
  });
  it('reports a crashed rule instead of passing silently', () => {
    const crash = { ...CORE_RULES[0]!, id: 'crash', check: () => { throw new Error('bug'); } };
    expect(validateProject(base(), [crash]).failedRules).toEqual(['crash']);
  });
});

/** Two ends of a worker connection, copying messages the way postMessage does. */
function linkedPorts(): [Worker, Worker] {
  const ends = [new EventTarget(), new EventTarget()] as unknown as [Worker, Worker];
  ends.forEach((end, i) => {
    end.postMessage = (data: unknown) => {
      const copy = structuredClone(data);
      queueMicrotask(() => ends[1 - i]!.dispatchEvent(new MessageEvent('message', { data: copy })));
    };
  });
  return ends;
}

describe('worker service', () => {
  it('answers over the message protocol, errors included', async () => {
    const [server, page] = linkedPorts();
    serveRpc(server, { double: (n: number) => n * 2 });
    const client = connectRpc(page);
    expect(await Promise.all([client.call('double', 2), client.call('double', 5)])).toEqual([4, 10]);
    await expect(client.call('missing', 0)).rejects.toThrow('Unknown worker method');
  });
  it('still checks the project when no worker can start', async () => {
    const service = createValidationService(() => {
      throw new Error('blocked');
    });
    expect(await service.run(base())).toEqual(validateProject(base()));
  });
  it('still checks the project when the worker dies mid-request', async () => {
    const target = new EventTarget() as unknown as Worker;
    target.postMessage = () => void queueMicrotask(() => target.dispatchEvent(new Event('error')));
    const service = createValidationService(() => target);
    expect(await service.run(base())).toEqual(validateProject(base()));
  });
});
