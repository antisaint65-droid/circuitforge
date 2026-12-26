import { describe, expect, it } from 'vitest';
import { deepFreeze } from '../core/immutable';
import { DESIGN_SLICES, type ProjectDocument } from '../project/model';
import { createFromTemplate } from '../project/templates';
import { runTransaction } from '../project/transaction';
import { validateProject } from './engine';
import { CORE_RULES } from './rules';
import { createValidationService } from './service';

/** A worker that counts the projects it is asked to check. */
function countingService() {
  const asked: ProjectDocument[] = [];
  const port = new EventTarget() as unknown as Worker;
  port.postMessage = ({ id, payload }: { id: number; payload: ProjectDocument }) => {
    asked.push(payload);
    queueMicrotask(() => port.dispatchEvent(new MessageEvent('message', { data: { id, ok: true, value: validateProject(payload) } })));
  };
  return { asked, service: createValidationService(() => port) };
}
const base = () => deepFreeze(createFromTemplate('led-indicator', { name: 'LED' }));
const change = (doc: ProjectDocument, run: Parameters<typeof runTransaction>[1]['run']) => {
  const result = runTransaction(doc, { run });
  if (!result.ok) throw new Error(result.error.message);
  return result.value.project;
};

describe('reusing a report', () => {
  it('happens for a save, a rename, and several askers at once', async () => {
    const { asked, service } = countingService();
    const doc = base();
    const reports = await Promise.all([
      service.run(doc),
      service.run(doc),
      service.run(Object.freeze({ ...doc, revision: 5, updatedAt: 5 })),
      service.run(change(doc, (tx) => tx.update('name', () => 'New name'))),
    ]);
    expect(asked).toHaveLength(1);
    expect(new Set(reports).size).toBe(1);
  });
  it('never happens when any part of the design changed', async () => {
    const { asked, service } = countingService();
    const doc = base();
    await service.run(doc);
    for (const [i, slice] of DESIGN_SLICES.entries()) {
      await service.run(Object.freeze({ ...doc, [slice]: structuredClone(doc[slice]) }));
      await service.run(doc);
      expect(asked, slice).toHaveLength(1 + (i + 1) * 2);
    }
  });
  it('gives the same answer as a fresh check after every step', async () => {
    const { service } = countingService();
    let doc = base();
    const steps: Parameters<typeof change>[1][] = [
      (tx) => tx.update('connectivity', (c) => ({ ...c, nets: c.nets.map((n) => (n.name === '+5V' ? { ...n, nominalVoltage: 170 } : n)) })),
      (tx) => tx.update('name', () => 'Renamed'),
      (tx) => tx.update('components', (list) => list.map((c) => ({ ...c, reference: 'X' }))),
      (tx) => tx.update('connectivity', (c) => ({ ...c, nets: c.nets.map((n) => ({ ...n, nominalVoltage: 0 })) })),
    ];
    for (const step of steps) {
      doc = change(doc, step);
      expect(await service.run(doc)).toEqual(validateProject(doc));
    }
  });
  it('does not cross from one project to another', async () => {
    const { asked, service } = countingService();
    const doc = base();
    await service.run(doc);
    await service.run(Object.freeze({ ...doc, id: 'another' }));
    expect(asked).toHaveLength(2);
  });
  it('is not used for a project that could still be changed in place', async () => {
    const { service } = countingService();
    const doc = createFromTemplate('led-indicator', { name: 'loose' });
    expect((await service.run(doc)).counts.error).toBe(0);
    doc.components[1]!.reference = 'J1';
    expect((await service.run(doc)).counts.error).toBe(1);
  });
  it('is sound because no rule reads anything outside the design', () => {
    const read = new Set<PropertyKey>();
    const watched = new Proxy(createFromTemplate('led-indicator', { name: 'x' }), {
      get(target, key, receiver) {
        read.add(key);
        return Reflect.get(target, key, receiver);
      },
    });
    for (const rule of CORE_RULES) rule.check(watched);
    expect([...read].filter((key) => !(DESIGN_SLICES as readonly PropertyKey[]).includes(key))).toEqual([]);
    expect(read.size).toBeGreaterThan(5);
  });
});
