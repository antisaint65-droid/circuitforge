import { beforeEach, describe, expect, it } from 'vitest';
import { STUDIOS } from '@/app/studios';
import { BUILTIN_PARTS } from '../library/builtin';
import { mm } from '../core/units';
import { readLibraryFiles } from '../library/exchange';
import { createComponentLibrary } from '../library/library';
import { createLibraryRepository } from '../library/repository';
import { rectangleOutline, stackupOf } from '../pcb/board';
import { createMemoryDriver } from '../persistence/memoryDriver';
import { createProjectRepository, type ProjectRepository } from '../project/repository';
import { createProjectStore, type ProjectStore } from '../project/store';
import { createFromTemplate } from '../project/templates';
import { createRecordRepository } from '../records/repository';
import { createValidationService } from '../validation/service';
import { createEngineeringCore, type EngineeringApi } from './api';
import type { EngineeringCommand } from './commands';

/** Every board edit the 3D Studio makes, run with that studio's own permissions. */
let store: ProjectStore;
let repository: ProjectRepository;
let studio: EngineeringApi;
beforeEach(async () => {
  const driver = createMemoryDriver();
  repository = createProjectRepository(driver);
  store = createProjectStore(repository);
  const core = createEngineeringCore({
    projects: store,
    repository,
    records: createRecordRepository(driver),
    library: createComponentLibrary(createLibraryRepository(driver), async (files) => readLibraryFiles(files, 1)),
    validation: createValidationService(() => {
      throw new Error('no worker here');
    }),
  });
  studio = core.forStudio(STUDIOS.find((s) => s.id === 'board3d')!);
  await store.getState().open((await store.getState().add(createFromTemplate('routed-board', { name: 'Blinker' }))).id);
});
const run = (command: EngineeringCommand) => {
  const result = studio.execute(command);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};
const refusal = (command: EngineeringCommand): string => {
  const before = studio.query.project();
  const result = studio.execute(command);
  expect(studio.query.project()).toBe(before);
  return result.ok ? 'accepted' : result.error.message;
};
const project = () => studio.query.project()!;
const placed = (componentId: string) => project().pcb.footprints.find((f) => f.componentId === componentId)!;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
const latest = (id: string) => {
  const { definition, symbols, footprints } = BUILTIN_PARTS.findLast((p) => p.definition.id === id)!;
  return { definition, symbols, footprints };
};

describe('placing parts', () => {
  it('adds a library part and its place on the board as one step', () => {
    const before = project();
    const { createdId, detail } = run({ type: 'component.add', ...latest('cf-resistor'), value: '1 kΩ', place: { position: at(35, 20), rotation: -90 } });
    expect(placed(createdId!)).toMatchObject({ position: at(35, 20), rotation: 270, side: 'front', locked: false });
    expect(detail).toBe('R4, 1 kΩ, Resistor, at 35, 20 mm');
    studio.undo();
    expect([project().components, project().pcb]).toEqual([before.components, before.pcb]);
    studio.redo();
    expect(placed(createdId!)).toBeDefined();
  });
  it('refuses a part with no footprint, a second place, and an unknown part', () => {
    const seed = BUILTIN_PARTS.find((p) => p.definition.id === 'cf-resistor')!;
    const other = { ...structuredClone(seed.definition), id: 'plain' };
    expect(refusal({ type: 'component.add', definition: other, place: { position: at(1, 1) } })).toMatch('has no footprint');
    expect(refusal({ type: 'placement.add', componentId: 'r1', position: at(1, 1) })).toBe('R1 is already on the board.');
    expect(refusal({ type: 'placement.add', componentId: 'ghost', position: at(1, 1) })).toMatch('does not exist');
  });
  it('moves, turns and flips in one step, and says so in the revision log', async () => {
    run({ type: 'placement.update', placementId: 'place-r3', position: at(12, 6.5), rotation: 450, side: 'back' });
    expect(placed('r3')).toMatchObject({ position: at(12, 6.5), rotation: 90, side: 'back' });
    await store.getState().retrySave();
    expect((await repository.listRevisions(project().id))[0]!.changes?.[0] ?? (await repository.listRevisions(project().id))[0]).toMatchObject({ label: 'Move part on board', source: 'board3d', detail: 'R3, to 12, 6.5 mm, turned to 90°, moved to the back' });
    studio.undo();
    expect(placed('r3')).toMatchObject({ position: at(11, 15.635), rotation: 180, side: 'front' });
  });
  it('makes no undo step when nothing moved', () => {
    const before = project();
    expect(run({ type: 'placement.update', placementId: 'place-r3', position: at(11, 15.635), rotation: 540 }).changed).toEqual([]);
    expect(project()).toBe(before);
  });
  it('keeps a locked part where it is', () => {
    run({ type: 'placement.update', placementId: 'place-u1', locked: true });
    expect(refusal({ type: 'placement.update', placementId: 'place-u1', position: at(1, 1) })).toBe('U1 is locked. Unlock it first.');
    expect(refusal({ type: 'placement.remove', placementId: 'place-u1' })).toBe('U1 is locked. Unlock it first.');
    run({ type: 'placement.update', placementId: 'place-u1', locked: false, position: at(19, 15) });
    expect(placed('u1').position).toEqual(at(19, 15));
  });
  it('takes a part off the board but keeps the part and its connections', () => {
    const { components, connectivity } = project();
    run({ type: 'placement.remove', placementId: 'place-r1' });
    expect(placed('r1')).toBeUndefined();
    expect([project().components, project().connectivity]).toEqual([components, connectivity]);
    run({ type: 'placement.add', componentId: 'r1', position: at(28, 12) });
    expect(placed('r1').position).toEqual(at(28, 12));
  });
  it('refuses positions that are not whole nanometres or not numbers', () => {
    for (const position of [{ x: 0.5, y: 0 }, { x: Number.NaN, y: 0 }]) expect(refusal({ type: 'placement.update', placementId: 'place-r1', position })).not.toBe('accepted');
    expect(refusal({ type: 'placement.update', placementId: 'place-r1', rotation: Number.NaN })).not.toBe('accepted');
  });
});

describe('the board', () => {
  it('changes outline, corners and colour, each with its own undo step', () => {
    run({ type: 'board.update', outline: rectangleOutline(mm(50), mm(35)) });
    run({ type: 'board.update', corners: { style: 'chamfered', size: mm(2) } });
    run({ type: 'board.update', appearance: { mask: 'black', gloss: 'matte' } });
    expect(project().pcb).toMatchObject({ corners: { style: 'chamfered', size: mm(2) }, appearance: { mask: 'black', gloss: 'matte', finish: 'enig' } });
    studio.undo();
    expect(project().pcb.appearance).toBeUndefined();
    run({ type: 'board.update', corners: null });
    expect('corners' in project().pcb).toBe(false);
  });
  it('refuses a board that cannot exist', () => {
    expect(refusal({ type: 'board.update', outline: [at(0, 0), at(5, 5), at(5, 0), at(0, 5)] })).toMatch('crosses itself');
    expect(refusal({ type: 'board.update', thickness: mm(0.1) })).toMatch('0.2 to 10 mm');
    expect(refusal({ type: 'board.update', copperLayers: 3 as never })).toMatch('2, 4, 6');
    expect(refusal({ type: 'board.update', copperLayers: 2 })).toMatch('inner layers first');
  });
  it('takes stated layer thicknesses, sets the total, and drops them when they stop fitting', () => {
    const stackup = { copper: [35000, 17500, 17500, 35000], dielectrics: [{ kind: 'prepreg' as const, thickness: 200000 }, { kind: 'core' as const, thickness: 1000000 }, { kind: 'prepreg' as const, thickness: 200000 }] };
    run({ type: 'board.update', stackup });
    expect([project().pcb.thickness, stackupOf(project().pcb).stated]).toEqual([1505000, true]);
    expect(refusal({ type: 'board.update', stackup: { ...stackup, copper: [35000] } })).toMatch('needs 4 copper thicknesses');
    expect(run({ type: 'board.update', copperLayers: 8 }).notices[0]).toMatch('were cleared');
    expect([project().pcb.layers.filter((l) => l.kind === 'copper').length, stackupOf(project().pcb).stated]).toEqual([8, false]);
  });
  it('adds, moves and deletes mounting holes', () => {
    const { createdId } = run({ type: 'mounting_hole.add', position: at(20, 27), diameter: mm(2.7) });
    run({ type: 'mounting_hole.update', holeId: createdId!, diameter: mm(3.2) });
    expect(project().mechanical.mountingHoles.at(-1)).toEqual({ id: createdId, position: at(20, 27), diameter: mm(3.2) });
    run({ type: 'mounting_hole.remove', holeId: createdId! });
    expect(project().mechanical.mountingHoles).toHaveLength(4);
    expect(refusal({ type: 'mounting_hole.add', position: at(1, 1), diameter: mm(40) })).toMatch('0.5 to 20 mm');
  });
});

describe('the limits on this studio', () => {
  it('may add a part but not rename, delete or rewire one', () => {
    for (const command of [
      { type: 'component.remove', componentId: 'r1' },
      { type: 'component.update', componentId: 'r1', value: 'x' },
      { type: 'net.remove', netId: 'n-out' },
      { type: 'definition.remove', definitionId: 'cf-led' },
    ] as const) {
      expect(refusal(command)).toMatch('may not run');
    }
    expect(studio.libraryEditor).toBeNull();
  });
});
