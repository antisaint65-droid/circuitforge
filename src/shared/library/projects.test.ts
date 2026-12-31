import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { makeGlb } from '../../../tests/fixtures/library';
import type { ComponentDefinition } from '../components/model';
import { pinsByPad } from '../components/packages';
import { mm } from '../core/units';
import { createEngineeringCore, type EngineeringApi, type EngineeringCore } from '../engineering/api';
import { createMemoryDriver } from '../persistence/memoryDriver';
import { findCopperConflicts } from '../pcb/copper';
import { exportProject, importProject } from '../project/exchange';
import { createProjectDocument, DESIGN_SLICES } from '../project/model';
import { createProjectRepository } from '../project/repository';
import { createProjectStore, type ProjectStore } from '../project/store';
import { createRecordRepository } from '../records/repository';
import { validateProject } from '../validation/engine';
import { createValidationService } from '../validation/service';
import { readLibraryFiles } from './exchange';
import { type ComponentLibrary, createComponentLibrary } from './library';
import type { LibraryBundle, PartDraft } from './model';
import { createLibraryRepository } from './repository';

const must = <T>(r: { ok: true; value: T } | { ok: false; error: unknown }): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.value;
};
let store: ProjectStore;
let core: EngineeringCore;
let api: EngineeringApi;
let library: ComponentLibrary;
beforeEach(async () => {
  const driver = createMemoryDriver();
  const repository = createProjectRepository(driver);
  store = createProjectStore(repository);
  library = createComponentLibrary(createLibraryRepository(driver), async (files) => readLibraryFiles(files, 1));
  core = createEngineeringCore({ projects: store, repository, records: createRecordRepository(driver), validation: createValidationService(() => { throw new Error('none'); }), library });
  api = core.api;
  await store.getState().open((await store.getState().add(createProjectDocument({ name: 'Bench' }))).id);
});
const project = () => api.query.project()!;
const parts = (id: string, version?: number) => library.bundle(id, version).then((b) => b!);
const copyOf = async (id: string) => {
  const draft = (await library.draft(must(await library.startDraft({ id, as: 'copy' }))))!;
  return must(await library.publish(draft, '')).id;
};
const revise = async (id: string, change: (d: PartDraft) => void) => {
  const draft = (await library.draft(must(await library.startDraft({ id, as: 'edit' }))))!;
  change(draft);
  return must(await library.publish(draft, 'Changed'));
};

describe('a library part in a project', () => {
  it('arrives with its symbol and footprint, in one step that can be undone', async () => {
    const receipt = must(api.execute({ type: 'component.add', ...(await parts('cf-ti-sn74hc00')) }));
    expect(receipt.changed.sort()).toEqual(['components', 'definitions', 'shapes']);
    expect([project().shapes.symbols.length, project().shapes.footprints.length]).toEqual([1, 1]);
    api.undo();
    expect([project().definitions.length, project().shapes.footprints.length]).toEqual([0, 0]);
  });
  it('shows every studio the same part from its own side', async () => {
    const id = must(api.execute({ type: 'component.add', ...(await parts('cf-ti-sn74hc00')) })).createdId!;
    const view = api.query.partView(id)!;
    expect(view).toMatchObject({ component: { reference: 'U1' }, definition: { id: 'cf-ti-sn74hc00' }, package: { name: 'SOIC-14' }, footprint: { id: 'cf-fp-ti-d0014a@1' }, models: [] });
    expect(view.symbols.map((s) => s.id)).toEqual(['cf-sym-quad-nand@1']);
    expect(view.padsOfPin.p14).toEqual(['14']);
    expect(view.firmwarePins.map((p) => [p.name, p.direction]).slice(0, 3)).toEqual([['1A', 'in'], ['1B', 'in'], ['1Y', 'out']]);
    expect(view.firmwarePins.some((p) => p.name === 'VCC')).toBe(false);
  });
  it('refuses to come without shapes it names, and leaves nothing behind', async () => {
    const before = project();
    const { definition } = await parts('cf-ti-ne555');
    const result = api.execute({ type: 'component.add', definition });
    expect(result.ok === false && result.error.message).toContain('came without its symbol');
    expect(project()).toBe(before);
  });
  it('can be put on the project list first, and taken off until it is placed', async () => {
    const studio = core.forStudio({ id: 'library', writes: ['definitions', 'shapes'] });
    must(studio.execute({ type: 'definition.add', ...(await parts('cf-ti-ne555')) }));
    expect([project().definitions.length, project().components.length]).toEqual([1, 0]);
    must(studio.execute({ type: 'definition.remove', definitionId: 'cf-ti-ne555' }));
    must(api.execute({ type: 'component.add', ...(await parts('cf-ti-ne555')) }));
    const refused = studio.execute({ type: 'definition.remove', definitionId: 'cf-ti-ne555' });
    expect(refused.ok === false && refused.error.message).toContain('placed as U1');
  });
  it('leaves its mark in the revision log', async () => {
    must(core.forStudio({ id: 'library', writes: ['definitions', 'shapes'] }).execute({ type: 'definition.add', ...(await parts('cf-ti-ne555')) }));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await api.query.revisions())[0]!.changes[0]).toMatchObject({ label: 'Add part to project', source: 'library', detail: 'NE555, version 1' });
  });
});

describe('a library change', () => {
  it('never reaches a project by itself, and never breaks a connection', async () => {
    const id = await copyOf('cf-ti-ne555');
    const placed = must(api.execute({ type: 'component.add', ...(await parts(id)) })).createdId!;
    const net = must(api.execute({ type: 'net.create', name: 'VCC' })).createdId!;
    must(api.execute({ type: 'pin.connect', netId: net, pin: { componentId: placed, pinId: 'p8' } }));
    const before = project();
    await revise(id, (d) => { d.definition.pins[7]!.name = 'VDD'; d.footprints[0]!.pads[0]!.width = mm(2); });
    // A save may raise the revision meanwhile; the design itself must be the very same data.
    for (const slice of DESIGN_SLICES) expect(project()[slice]).toBe(before[slice]);
    expect(project().shapes.footprints[0]!.pads[0]!.width).toBe(mm(1.55));
    // Placing it again keeps the project's own version, and says so.
    const again = must(api.execute({ type: 'component.add', ...(await parts(id)) }));
    expect(again.notices[0]).toContain('keeps version 1');
    expect([project().definitions.length, project().shapes.footprints.length]).toEqual([1, 1]);
  });
  it('comes in when asked, with its shapes, and keeps every connection', async () => {
    const id = await copyOf('cf-ti-ne555');
    const placed = must(api.execute({ type: 'component.add', ...(await parts(id)) })).createdId!;
    const net = must(api.execute({ type: 'net.create', name: 'VCC' })).createdId!;
    must(api.execute({ type: 'pin.connect', netId: net, pin: { componentId: placed, pinId: 'p8' } }));
    await revise(id, (d) => { d.footprints[0]!.pads[0]!.width = mm(2); });
    must(api.execute({ type: 'definition.update', ...(await parts(id)) }));
    expect(api.query.partView(placed)!.footprint!.pads[0]!.width).toBe(mm(2));
    expect(api.query.netOfPin({ componentId: placed, pinId: 'p8' })!.name).toBe('VCC');
    // The timer was never given power here, before or after.
    expect(validateProject(project()).findings.filter((f) => f.severity === 'error').map((f) => f.message)).toEqual(['U1 pin 1 (GND) is a ground pin and is not connected.', 'U1 pin 8 (VCC) is a power pin and is not connected.']);
  });
  it('is refused when it would drop the package a placed part uses', async () => {
    const id = await copyOf('cf-ti-ne555');
    must(api.execute({ type: 'component.add', ...(await parts(id)), packageId: 'd' }));
    await revise(id, (d) => { d.definition.packages![0]!.id = 'other'; d.definition.characteristics = []; });
    const result = api.execute({ type: 'definition.update', ...(await parts(id)) });
    expect(result.ok === false && result.error.message).toContain('no longer has the package used by U1');
  });
  it('that deletes the part leaves projects whole', async () => {
    const id = await copyOf('cf-ti-ne555');
    must(api.execute({ type: 'component.add', ...(await parts(id)) }));
    must(await library.remove(id));
    const file = importProject(exportProject(project()));
    expect(must(file).definitions[0]!.name).toBe('NE555 (copy)');
    expect(must(file).shapes).toEqual(project().shapes);
  });
});

describe('packages', () => {
  /** The same two-pin part in two packages, one of which numbers its pads the other way round. */
  const twoWay = async (): Promise<LibraryBundle> => {
    const { definition, symbols, footprints } = structuredClone(await parts('cf-vishay-crcw0805')) as LibraryBundle;
    const first = definition.packages![0]!;
    const d: ComponentDefinition = { ...definition, id: 'two-way', packages: [first, { ...first, id: 'rev', name: 'Reversed', pads: { p1: ['2'], p2: ['1'] } }] };
    return { definition: d, symbols, footprints };
  };
  it('decide which net reaches which pad', async () => {
    const bundle = await twoWay();
    for (const [packageId, shorts] of [[undefined, 0], ['rev', 1]] as const) {
      const id = must(api.execute({ type: 'component.add', ...bundle, ...(packageId && { packageId }) })).createdId!;
      const net = must(api.execute({ type: 'net.create', name: `A${packageId ?? ''}` })).createdId!;
      const other = must(api.execute({ type: 'net.create', name: `B${packageId ?? ''}` })).createdId!;
      must(api.execute({ type: 'pin.connect', netId: net, pin: { componentId: id, pinId: 'p1' } }));
      must(api.execute({ type: 'pin.connect', netId: other, pin: { componentId: id, pinId: 'p2' } }));
      const doc = structuredClone(project());
      doc.pcb.footprints = [{ id: 'pl', componentId: id, position: { x: 0, y: 0 }, rotation: 0, side: 'front', locked: false }];
      // A track of the first net, ending on the left pad.
      doc.pcb.tracks = [{ id: 't', netId: net, layerId: 'f-cu', width: mm(0.25), start: { x: mm(-0.975), y: 0 }, end: { x: mm(-5), y: 0 } }];
      expect([packageId, findCopperConflicts(doc).length]).toEqual([packageId, shorts]);
    }
  });
  it('let a stated mapping win over a number that happens to match', async () => {
    const { definition } = await twoWay();
    // Pin 2 is said to reach pad 1, and pin 1 says nothing, so its own number would claim the same pad.
    const chosen = { ...definition.packages![0]!, pads: { p2: ['1'] } };
    expect(pinsByPad(definition, chosen).get('1')!.id).toBe('p2');
  });
  it('that do not exist are refused', async () => {
    const bundle = await twoWay();
    expect(api.execute({ type: 'component.add', ...bundle, packageId: 'nope' }).ok).toBe(false);
    const id = must(api.execute({ type: 'component.add', ...bundle })).createdId!;
    expect(api.execute({ type: 'component.update', componentId: id, packageId: 'nope' }).ok).toBe(false);
    must(api.execute({ type: 'component.update', componentId: id, packageId: 'rev' }));
    expect(api.query.partView(id)!.padsOfPin.p1).toEqual(['2']);
  });
  it('ignore bare holes and paste openings when looking for shorts', async () => {
    const bundle = await twoWay();
    const pad = { shape: 'rect' as const, mount: 'smd' as const, position: { x: 0, y: 0 }, width: mm(3), height: mm(1), rotation: 0 };
    bundle.footprints[0]!.pads.push({ ...pad, id: 'x', number: '', copper: false }, { ...pad, id: 'y', number: '', mount: 'through_hole', drill: mm(1), plated: false });
    const id = must(api.execute({ type: 'component.add', ...bundle })).createdId!;
    const doc = structuredClone(project());
    doc.pcb.footprints = [{ id: 'pl', componentId: id, position: { x: 0, y: 0 }, rotation: 0, side: 'front', locked: false }];
    expect(findCopperConflicts(doc)).toEqual([]);
  });
});

describe('older projects', () => {
  const FILE = readFileSync('tests/fixtures/format3-project.cforge.json', 'utf8');
  it('from 0.4.0 open with nothing changed but the format number', () => {
    const raw = JSON.parse(FILE).project;
    expect(raw.formatVersion).toBe(3);
    const doc = must(importProject(FILE));
    expect(doc).toEqual({ ...raw, formatVersion: 7, guardrails: { severities: [] } });
    const report = validateProject(doc);
    expect([report.counts.error, report.failedRules]).toEqual([0, []]);
  });
  it('still find the footprint their parts name directly', () => {
    const doc = must(importProject(FILE));
    const missing = validateProject(doc).findings.filter((f) => f.ruleId === 'copper-not-checked');
    expect(missing).toEqual([]);
  });
  it('can take the library version of a part they already use', async () => {
    const doc = must(importProject(FILE));
    await store.getState().open((await store.getState().add(doc)).id);
    must(api.execute({ type: 'definition.update', ...(await parts('cf-resistor')) }));
    expect(project().definitions.find((d) => d.id === 'cf-resistor')).toMatchObject({ version: 3, categoryId: 'resistors' });
    expect(project().connectivity.nets).toEqual(doc.connectivity.nets);
  });
});

describe('who may do what', () => {
  it('only the Component Library can edit the library; every studio can read it', async () => {
    const bench = core.forStudio({ id: 'testbench', writes: ['simulation'] });
    expect(bench.libraryEditor).toBeNull();
    expect(Object.keys(bench.library).sort()).toEqual(['bundle', 'model', 'search', 'start', 'versions']);
    expect(bench.library.search('ne555').matches).toHaveLength(1);
    expect(core.forStudio({ id: 'library', writes: [], editsLibrary: true }).libraryEditor).toBe(library);
  });
  it('a 3D file is fetched only when asked for', async () => {
    const { sha256 } = must(await library.addModel('a.glb', makeGlb()));
    expect((await api.library.model(sha256))!.size).toBe(makeGlb().byteLength);
    expect(await api.library.model('0'.repeat(64))).toBeNull();
  });
});
