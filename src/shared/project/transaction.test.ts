import { beforeEach, describe, expect, it } from 'vitest';
import type { ComponentInstance } from '../components/model';
import { connectPin } from '../connectivity/operations';
import { mm } from '../core/units';
import { createMemoryDriver } from '../persistence/memoryDriver';
import { createStudioGateway } from '../studio/contract';
import { HISTORY_LIMIT } from './history';
import type { ProjectDocument } from './model';
import { createProjectRepository, type ProjectRepository } from './repository';
import { createProjectStore, type ProjectStore } from './store';
import { createFromTemplate } from './templates';
import { runTransaction, type Transaction, type TransactionRequest } from './transaction';

const must = <T>(result: { ok: true; value: T } | { ok: false; error: unknown }): T => {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
};

const R2: ComponentInstance = { id: 'r2', definitionId: 'cf-resistor', reference: 'R2', value: '1k', parameters: {}, doNotPopulate: false };

/** The shape of a real future edit: one part, touching five slices. */
function addPart(tx: Transaction, part = R2) {
  tx.update('components', (list) => [...list, part]);
  tx.update('schematic', (s) => ({
    sheets: s.sheets.map((sheet) => ({
      ...sheet,
      symbols: [...sheet.symbols, { id: 'sym-r2', componentId: part.id, unit: 1, position: { x: 0, y: 0 }, rotation: 0, mirrored: false }],
    })),
  }));
  tx.update('connectivity', (c) => {
    const next = connectPin(c, 'n-led', { componentId: part.id, pinId: 'p1' });
    return next.ok ? next.value : tx.abort(next.error);
  });
  tx.update('pcb', (pcb) => ({
    ...pcb,
    footprints: [...pcb.footprints, { id: 'fp-r2', componentId: part.id, position: { x: mm(5), y: mm(5) }, rotation: 0, side: 'front', locked: false }],
  }));
}

let repository: ProjectRepository;
let store: ProjectStore;
let start: ProjectDocument;
beforeEach(async () => {
  repository = createProjectRepository(createMemoryDriver());
  store = createProjectStore(repository);
  const doc = await store.getState().add(createFromTemplate('led-indicator', { name: 'LED' }));
  must(await store.getState().open(doc.id));
  start = store.getState().current!;
});
const current = () => store.getState().current!;
const transact = (run: TransactionRequest['run'], extra: Partial<TransactionRequest> = {}) =>
  store.getState().transact({ label: 'Test', run, ...extra });
const stored = async () => must(await repository.load(start.id));

describe('commit', () => {
  it('applies every slice together and saves them as one revision', async () => {
    const outcome = must(transact(addPart));
    expect(outcome.changed.sort()).toEqual(['components', 'connectivity', 'pcb', 'schematic']);
    await store.getState().retrySave();
    const saved = await stored();
    expect(saved.revision).toBe(start.revision + 1);
    expect(saved.components.at(-1)?.id).toBe('r2');
    expect(saved.pcb.footprints[0]?.componentId).toBe('r2');
    expect(saved.schematic.sheets[0]?.symbols[0]?.componentId).toBe('r2');
  });
  it('lets later steps see earlier ones', () => {
    transact((tx) => {
      addPart(tx);
      expect(tx.project.components).toHaveLength(4);
      expect(current().components).toHaveLength(3);
    });
    expect(current().components).toHaveLength(4);
  });
  it('does nothing, and saves nothing, when nothing changed', async () => {
    expect(must(transact(() => {})).changed).toEqual([]);
    expect(store.getState().undoLabel).toBeNull();
    expect((await stored()).revision).toBe(start.revision);
  });
});

describe('rollback', () => {
  const cases: [string, string, TransactionRequest['run'], Partial<TransactionRequest>?][] = [
    ['a step throws', 'crashed', (tx) => { addPart(tx); throw new Error('bug'); }],
    ['the change stops itself', 'aborted', (tx) => { addPart(tx); tx.abort('No room'); }],
    ['a value has the wrong type', 'invalid', (tx) => { addPart(tx); tx.update('pcb', (p) => ({ ...p, thickness: 1.5 })); }],
    ['a reference is left dangling', 'invalid', (tx) => { tx.update('components', (list) => list.slice(1)); }],
    ['a pin lands on two nets', 'invalid', (tx) => {
      tx.update('connectivity', (c) => ({ ...c, nets: c.nets.map((n) => ({ ...n, pins: [...n.pins, { componentId: 'r1', pinId: 'p1' }] })) }));
    }],
    ['an id is reused', 'invalid', (tx) => tx.update('components', (list) => [...list, { ...list[0]!, reference: 'X' }])],
    ['a slice is not permitted', 'not_permitted', addPart, { writes: ['components', 'schematic'] }],
    ['it tries to be asynchronous', 'crashed', (async (tx: Transaction) => addPart(tx)) as TransactionRequest['run']],
    ['it changes data in place', 'crashed', (tx) => {
      addPart(tx);
      tx.update('components', (list) => { list[0]!.value = 'tampered'; return list; });
    }],
    ['it changes the project behind the scenes', 'crashed', (tx) => void (tx.project as { name: string }).name.concat((tx.project.components[0]!.value = 'x'))],
  ];
  for (const [when, code, run, extra] of cases) {
    it(`leaves the project untouched when ${when}`, async () => {
      const result = transact(run, extra);
      expect(result.ok === false && result.error.code).toBe(code);
      expect(result.ok === false && result.error.message.length).toBeGreaterThan(0);
      expect(current()).toBe(start);
      expect(store.getState().undoLabel).toBeNull();
      await store.getState().retrySave();
      expect(await stored()).toEqual(start);
    });
  }
  it('protects a project that did not come from the store', () => {
    const loose = structuredClone(start);
    const result = runTransaction(loose, {
      run: (tx) => tx.update('components', (list) => { list[0]!.value = 'tampered'; return list; }),
    });
    expect(result.ok === false && result.error.code).toBe('crashed');
    expect(loose).toEqual(start);
  });
  it('names the problem', () => {
    const result = transact((tx) => tx.update('components', (list) => list.slice(1)));
    expect(result.ok === false && result.error.details.join()).toContain('+5V points at a pin that no longer exists');
  });
  it('refuses a transaction used after it finished', () => {
    let leaked: Transaction | undefined;
    transact((tx) => { leaked = tx; });
    expect(() => leaked!.update('components', () => [])).toThrow('already finished');
    expect(current()).toBe(start);
  });
  it('cannot alter identity or revision', () => {
    must(store.getState().edit((d) => ({ ...d, id: 'stolen', revision: 99, createdAt: 0, name: 'Renamed' })));
    expect([current().id, current().createdAt, current().name]).toEqual([start.id, start.createdAt, 'Renamed']);
    expect(current().revision).toBeLessThan(99);
  });
  it('reports a refused simple edit to the person', () => {
    store.getState().edit((d) => ({ ...d, components: d.components.slice(1) }));
    expect(store.getState().editProblem).toContain('was not made');
    store.getState().edit((d) => ({ ...d, name: 'Fine' }));
    expect(store.getState().editProblem).toBeNull();
  });
});

describe('repairing a damaged project', () => {
  it('may fix one fault while others remain, but may not add one', () => {
    const doc = structuredClone(createFromTemplate('led-indicator', { name: 'x' }));
    doc.components = doc.components.slice(2);
    const removePart = (id: string) => (tx: Transaction) =>
      tx.update('connectivity', (c) => ({ ...c, nets: c.nets.map((n) => ({ ...n, pins: n.pins.filter((p) => p.componentId !== id) })) }));
    expect(runTransaction(doc, { run: removePart('j1') }).ok).toBe(true);
    expect(runTransaction(doc, { run: (tx) => tx.update('connectivity', (c) => ({ ...c, netClasses: [] })) }).ok).toBe(false);
  });
});

describe('conflicts', () => {
  it('refuses work based on a state that has moved on', () => {
    const basedOn = store.getState().stamp()!;
    must(store.getState().edit((d) => ({ ...d, name: 'Changed meanwhile' })));
    const late = transact(addPart, { basedOn });
    expect(late.ok === false && late.error.code).toBe('conflict');
    expect(current().components).toHaveLength(3);
    must(transact(addPart, { basedOn: store.getState().stamp()! }));
  });
  it('is not confused by a background save finishing', async () => {
    must(store.getState().edit((d) => ({ ...d, name: 'Saved' })));
    const basedOn = store.getState().stamp()!;
    await store.getState().retrySave();
    must(transact(addPart, { basedOn }));
  });
  it('keeps the whole transaction when another tab saved first', async () => {
    must(await repository.save({ ...(await stored()), name: 'Other tab' }));
    must(transact(addPart));
    await store.getState().retrySave();
    expect(store.getState().saveState).toBe('conflict');
    expect((await stored()).components).toHaveLength(3);
    const copy = (await store.getState().keepAsCopy())!;
    expect(must(await repository.load(copy.id)).pcb.footprints).toHaveLength(1);
  });
});

describe('undo and redo', () => {
  const design = ({ components, schematic, connectivity, pcb, name }: ProjectDocument) => ({ components, schematic, connectivity, pcb, name });

  it('move every slice together, and save', async () => {
    must(transact(addPart, { label: 'Add R2' }));
    const after = design(current());
    expect(store.getState().undoLabel).toBe('Add R2');
    expect(store.getState().undo()).toBe(true);
    expect(design(current())).toEqual(design(start));
    expect([store.getState().undoLabel, store.getState().redoLabel]).toEqual([null, 'Add R2']);
    await store.getState().retrySave();
    expect(design(await stored())).toEqual(design(start));
    expect(store.getState().redo()).toBe(true);
    expect(design(current())).toEqual(after);
    await store.getState().retrySave();
    expect(design(await stored())).toEqual(after);
  });
  it('drop the redo path after a new change', () => {
    must(transact(addPart));
    store.getState().undo();
    must(store.getState().edit((d) => ({ ...d, name: 'New path' })));
    expect(store.getState().redo()).toBe(false);
  });
  it('do nothing at either end', () => {
    expect(store.getState().undo()).toBe(false);
    expect(store.getState().redo()).toBe(false);
    expect(current()).toBe(start);
  });
  it('count as a change for work in progress', () => {
    must(transact(addPart));
    const basedOn = store.getState().stamp()!;
    store.getState().undo();
    expect(transact(addPart, { basedOn }).ok).toBe(false);
  });
  it('keep a limited number of steps', () => {
    for (let i = 0; i < HISTORY_LIMIT + 5; i++) must(store.getState().edit((d) => ({ ...d, name: `N${i}` })));
    let steps = 0;
    while (store.getState().undo()) steps++;
    expect(steps).toBe(HISTORY_LIMIT);
    expect(current().name).toBe('N4');
  });
  it('do not reach into another project', async () => {
    must(transact(addPart));
    const other = await store.getState().add(createFromTemplate('blank', { name: 'Other' }));
    must(await store.getState().open(other.id));
    expect(store.getState().undo()).toBe(false);
    expect(current().name).toBe('Other');
  });
});

describe('studio gateway', () => {
  it('holds a studio to its declared slices, across a whole transaction', () => {
    const { edit, transact: run } = store.getState();
    const bench = createStudioGateway({ id: 'testbench', writes: ['simulation'] }, edit, run);
    const result = bench.transact({
      label: 'Sneaky',
      run: (tx) => {
        tx.update('simulation', () => ({ setups: [] }));
        tx.update('pcb', (p) => ({ ...p, thickness: mm(1) }));
      },
    });
    expect(result.ok === false && result.error.code).toBe('not_permitted');
    expect(current()).toBe(start);
  });
});
