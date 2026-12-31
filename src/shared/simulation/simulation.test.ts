import { describe, expect, it } from 'vitest';
import { createSettingsStore } from '../settings/store';
import { preference } from '../settings/model';
import { syntheticEngine } from '../benchmark/synthetic';
import { createMemoryDriver } from '../persistence/memoryDriver';
import { createFromTemplate } from '../project/templates';
import type { ProjectDocument } from '../project/model';
import { createProjectRepository } from '../project/repository';
import { createProjectStore } from '../project/store';
import { budgetFor, createResourceManager, type DeviceConditions, type ResourceProfile, SIMULATION_CEILING } from '../resources/manager';
import { checkStrict } from '../core/schema';
import { simulationResultSchema } from '../records/model';
import { createValidationService } from '../validation/service';
import { validateProject } from '../validation/engine';
import { deepFreeze } from '../core/immutable';
import { confine } from '../workers/confine';
import { WorkerError } from '../workers/rpc';
import { bytesOf, configurationProblem, type EngineCapabilities, leastBytes, outputProblem, pointsIn, type SimulationConfiguration, type SimulationEngine, type SimulationOutput, type SimulationRequest } from './engine';
import { serveEngine } from './host';
import { createSimulationService, type InstalledEngine } from './service';
import { describesCircuit, generationOf, isSameCircuit, takeSnapshot } from './snapshot';
import type { VoltageCondition } from './voltage';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const soon = <T,>(p: Promise<T>, ms = 3000) => Promise.race([p, wait(ms).then(() => Promise.reject(new Error('It never settled')))]);
const CAN: EngineCapabilities = { id: 'test', name: 'Test engine', version: '1', analyses: ['operating_point', 'dc_sweep', 'transient', 'ac_sweep'], digitalLogic: false, behavioralModels: false };

/** Engines behind real message ports that copy and hand over like a browser's. */
function engines(run: SimulationEngine['run'], more: { load?: () => Promise<SimulationEngine>; silent?: boolean } = {}) {
  const made: { ended: boolean; asked: unknown[]; fail(): void }[] = [];
  const installed: InstalledEngine = {
    capabilities: CAN,
    createWorker() {
      const { port1: page, port2: inside } = new MessageChannel();
      const target = new EventTarget();
      const it = { ended: false, asked: [] as unknown[], fail: () => target.dispatchEvent(new Event('error')) };
      made.push(it);
      page.onmessage = ({ data }) => !it.ended && target.dispatchEvent(new MessageEvent('message', { data }));
      inside.start?.();
      if (!more.silent) serveEngine(inside as unknown as Worker, more.load ?? (async () => ({ capabilities: CAN, run })));
      return {
        postMessage: (m: unknown) => (it.asked.push(m), page.postMessage(m)),
        addEventListener: target.addEventListener.bind(target),
        removeEventListener: target.removeEventListener.bind(target),
        terminate: () => {
          it.ended = true;
          page.close();
          inside.close();
        },
      } as unknown as Worker;
    },
  };
  return { made, installed };
}
function phone(first: Partial<DeviceConditions> = {}, profile: ResourceProfile = 'balanced') {
  let conditions: DeviceConditions = { cores: 4, memoryGb: 8, pageHidden: false, battery: null, thermal: 'unknown', ...first };
  let changed = () => {};
  const manager = createResourceManager({ read: () => conditions, subscribe: (f) => ((changed = f), () => {}) }, (c) => budgetFor(c, { rendering: 'auto', profile }), { easeAfter: 20, grace: 50 });
  return { manager, change: (next: Partial<DeviceConditions>) => ((conditions = { ...conditions, ...next }), changed()) };
}
const numbers = (points: number, traces = 1): SimulationOutput => ({
  axis: { quantity: 'time', unit: 's', values: Float64Array.from({ length: points }, (_, i) => i) },
  traces: Array.from({ length: traces }, (_, i) => ({ quantity: 'synthetic', subjectId: `n${i}`, unit: '', meaning: 'synthetic', referenceNetId: null, values: new Float64Array(points).fill(i) })),
  warnings: [],
});
const POINT: SimulationConfiguration = { analysis: 'operating_point' };
async function openProject() {
  const repository = createProjectRepository(createMemoryDriver());
  const doc = await repository.add(createFromTemplate('led-indicator', { name: 'Secret client name', description: 'private notes' }));
  const store = createProjectStore(repository);
  await store.getState().open(doc.id);
  const current = () => store.getState().current!;
  const request = async (configuration = POINT): Promise<SimulationRequest> => ({ snapshot: await takeSnapshot(current(), store.getState().unsavedCount > 0), configuration, outputs: [], faults: [] });
  return { store, current, request };
}
const revalue = (d: ProjectDocument): ProjectDocument => ({ ...d, components: d.components.map((c, i) => (i ? c : { ...c, value: `${c.value}9` })) });
const ran = new Set<string>();

describe('what a result belongs to', () => {
  it('is the exact circuit: an unsaved edit changes it at once, though the saved revision does not', async () => {
    const { store, current } = await openProject();
    const { identity } = await takeSnapshot(current(), false);
    const revision = current().revision;
    store.getState().edit(revalue);
    expect(current().revision).toBe(revision);
    expect(isSameCircuit(identity, current())).toBe(false);
    expect(await describesCircuit(identity, current())).toBe(false);
    // Undo gives the same circuit back, and the result with it.
    store.getState().undo();
    expect(isSameCircuit(identity, current())).toBe(true);
    store.getState().redo();
    expect(isSameCircuit(identity, current())).toBe(false);
  });
  it('is not changed by a save, a new name or moving a part on the board', async () => {
    const { store, current } = await openProject();
    const { identity } = await takeSnapshot(current(), false);
    store.getState().edit((d) => ({ ...d, name: 'New name', pcb: { ...d.pcb, thickness: d.pcb.thickness + 1 } }));
    await store.getState().retrySave();
    expect(current().revision).toBeGreaterThan(identity.revision);
    expect(isSameCircuit(identity, current())).toBe(true);
  });
  it('is recognised after a restart by all of its contents, and never by its revision alone', async () => {
    const { store, current } = await openProject();
    const { identity } = await takeSnapshot(current(), false);
    const again = deepFreeze(structuredClone(current()));
    expect(isSameCircuit(identity, again)).toBe(false);
    expect(await describesCircuit(identity, again)).toBe(true);
    expect(await describesCircuit(identity, revalue(again))).toBe(false);
    expect(await describesCircuit({ ...identity, digest: null }, again)).toBe(false);
    expect(await describesCircuit(identity, { ...again, id: 'another' })).toBe(false);
    expect(isSameCircuit(identity, null)).toBe(false);
    store.getState().undo();
  });
  it('notices a change to any part of the circuit', async () => {
    const { current } = await openProject();
    const { identity } = await takeSnapshot(current(), false);
    const d = current();
    const changes: ProjectDocument[] = [
      revalue(d),
      { ...d, components: d.components.map((c, i) => (i ? c : { ...c, doNotPopulate: !c.doNotPopulate })) },
      { ...d, components: d.components.slice(1) },
      { ...d, connectivity: { ...d.connectivity, nets: d.connectivity.nets.map((n, i) => (i ? n : { ...n, pins: n.pins.slice(1) })) } },
      { ...d, definitions: d.definitions.map((x) => ({ ...x, version: x.version + 1 })) },
    ];
    for (const changed of changes) {
      expect(isSameCircuit(identity, deepFreeze(changed))).toBe(false);
      expect(await describesCircuit(identity, changed)).toBe(false);
    }
    // Something that can still change in place never has a lasting name.
    const loose = structuredClone(d);
    expect(generationOf(loose)).not.toBe(generationOf(loose));
  });
  it('holds only what a calculation needs, and nothing can change it', async () => {
    const { current } = await openProject();
    const snapshot = await takeSnapshot(current(), true);
    const text = JSON.stringify(snapshot);
    for (const secret of ['Secret client name', 'private notes', 'schematic', 'pcb', 'firmware', 'provenance']) expect(text).not.toContain(secret);
    expect(snapshot.identity).toMatchObject({ projectId: current().id, hadUnsavedChanges: true, digest: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(snapshot.components.length).toBe(current().components.length);
    expect(snapshot.components.some((c) => Object.keys(c.pins).length > 0)).toBe(true);
    expect(() => ((snapshot.components[0] as { value: string }).value = 'x')).toThrow();
  });
});

describe('a simulation job', () => {
  it('is refused, with a reason, while there is no engine', async () => {
    const { current, request } = await openProject();
    const service = createSimulationService(null, phone().manager, current);
    expect(service.capabilities()).toMatchObject({ available: false, engine: null });
    expect(await service.start(await request()).outcome).toMatchObject({ status: 'refused', diagnostics: [{ code: 'no-engine' }] });
  });
  it('gives its numbers with the circuit they belong to, and ends its worker', async () => {
    const { made, installed } = engines((_, { progress }) => (progress(0.5, 'Half'), progress(7), numbers(100, 3)));
    const { current, request } = await openProject();
    const { manager } = phone();
    const service = createSimulationService(installed, manager, current);
    const job = service.start(await request());
    const seen: (number | null)[] = [];
    job.subscribe((p) => seen.push(p.fraction));
    expect(job.progress().state).toBe('waiting');
    const outcome = await soon(job.outcome);
    if (outcome.status !== 'done') throw new Error(JSON.stringify(outcome));
    expect(outcome.result).toMatchObject({ jobId: job.id, identity: { projectId: current().id }, engine: { id: 'test' }, bytes: 100 * 8 * 4 });
    expect(outcome.result.traces[2]!.values[99]).toBe(2);
    expect(seen).toContain(0.5);
    expect(seen.every((f) => f === null || (f >= 0 && f <= 1))).toBe(true);
    expect(job.progress().state).toBe('finished');
    expect([made.length, made[0]!.ended]).toEqual([1, true]);
    expect(manager.activity()).toEqual({ running: 0, queued: 0, simulations: { running: 0, queued: 0 } });
    // The project holds none of it.
    expect(JSON.stringify(current())).not.toContain(job.id);
  });
  it('drops its numbers when the circuit changed, even before a save, or when another project is open', async () => {
    let finish = () => {};
    const { installed } = engines(() => new Promise((resolve) => (finish = () => resolve(numbers(5)))));
    const { store, current, request } = await openProject();
    const service = createSimulationService(installed, phone().manager, () => store.getState().current);
    const job = service.start(await request());
    await wait(30);
    store.getState().edit(revalue);
    finish();
    const outcome = await soon(job.outcome);
    expect(outcome).toMatchObject({ status: 'outdated', diagnostics: [{ code: 'circuit-changed' }] });
    expect('result' in outcome).toBe(false);
    const second = service.start(await request());
    await wait(30);
    await store.getState().remove(current().id);
    finish();
    expect((await soon(second.outcome)).status).toBe('outdated');
  });
  it('runs one at a time, and a cancelled one never starts or ends at once', async () => {
    const { made, installed } = engines(() => new Promise(() => {}));
    const { current, request } = await openProject();
    const { manager } = phone();
    const service = createSimulationService(installed, manager, current);
    const [one, two, three] = [service.start(await request()), service.start(await request()), service.start(await request())];
    await wait(20);
    expect(manager.activity().simulations).toEqual({ running: 1, queued: 2 });
    two.cancel();
    expect(await soon(two.outcome)).toMatchObject({ status: 'cancelled', diagnostics: [{ code: 'cancelled' }] });
    expect(made).toHaveLength(1);
    one.cancel();
    expect((await soon(one.outcome)).status).toBe('cancelled');
    await wait(20);
    expect(made.map((w) => w.ended)).toEqual([true, false]);
    three.cancel();
    three.cancel();
    await soon(three.outcome);
    expect(manager.activity().simulations).toEqual({ running: 0, queued: 0 });
    expect(made.every((w) => w.ended)).toBe(true);
  });
  it('is stopped at its time limit, and offers what to do', async () => {
    const { made, installed } = engines(() => new Promise(() => {}));
    const { current, request } = await openProject();
    const outcome = await soon(createSimulationService(installed, phone().manager, current).start(await request(), { budget: { maxRunMs: 60 } }).outcome);
    expect(outcome).toMatchObject({ status: 'stopped', diagnostics: [{ code: 'out-of-time', remedies: ['smaller_scope', 'larger_budget', 'run_later', 'cancel'] }] });
    expect(made[0]!.ended).toBe(true);
  });
  it('is stopped when the app stays out of sight too long, and not when it comes back in time', async () => {
    let finish = () => {};
    const { installed } = engines(() => new Promise((resolve) => (finish = () => resolve(numbers(2)))));
    const { current, request } = await openProject();
    const { manager, change } = phone();
    const service = createSimulationService(installed, manager, current);
    const long = service.start(await request(), { budget: { maxHiddenMs: 60 } });
    await wait(20);
    change({ pageHidden: true });
    expect(await soon(long.outcome)).toMatchObject({ status: 'stopped', diagnostics: [{ code: 'hidden-too-long' }] });
    change({ pageHidden: false });
    const short = service.start(await request(), { budget: { maxHiddenMs: 400 } });
    await wait(20);
    change({ pageHidden: true });
    await wait(60);
    change({ pageHidden: false });
    await wait(500);
    finish();
    expect((await soon(short.outcome)).status).toBe('done');
  });
  it('refuses a result that must be too large, before anything starts', async () => {
    const { made, installed } = engines(() => numbers(1));
    const { current, request } = await openProject();
    const service = createSimulationService(installed, phone().manager, current);
    const big = { ...(await request({ analysis: 'transient', startSeconds: 0, stopSeconds: 1, maxStepSeconds: 1e-7 })) };
    expect(await soon(service.start(big).outcome)).toMatchObject({ status: 'refused', diagnostics: [{ code: 'result-too-large', remedies: ['smaller_scope', 'larger_budget', 'cancel'] }] });
    expect(made).toHaveLength(0);
    expect((await soon(service.start(big, { budget: { maxResultBytes: 200e6 } }).outcome)).status).toBe('done');
  });
  it('checks the size in the worker, so too much is never sent', async () => {
    const sent: unknown[] = [];
    const { port1, port2 } = new MessageChannel();
    const real = port2.postMessage.bind(port2);
    port2.postMessage = ((m: unknown, t: Transferable[]) => (sent.push(m), real(m, t ?? []))) as typeof port2.postMessage;
    serveEngine(port2 as unknown as Worker, async () => ({ capabilities: CAN, run: () => numbers(1000) }));
    port2.start?.();
    const answer = new Promise<{ ok: boolean; error: { code: string } }>((resolve) => (port1.onmessage = (e) => resolve(e.data)));
    port1.postMessage({ id: 0, method: 'run', payload: { request: {}, budget: { ...SIMULATION_CEILING, maxResultBytes: 1000 } } });
    expect(await soon(answer)).toMatchObject({ ok: false, error: { code: 'result-too-large' } });
    expect(JSON.stringify(sent).length).toBeLessThan(400);
    port1.close();
    port2.close();
  });
  it('hands its arrays over, and copies those that share memory', async () => {
    const shared = new ArrayBuffer(1000 * 8);
    const whole = new Float64Array(10);
    const { installed } = engines(() => ({
      ...numbers(10, 0),
      axis: { quantity: 'time', unit: 's', values: whole },
      traces: [0, 1].map((i) => ({ ...numbers(1).traces[0]!, values: new Float64Array(shared, i * 80, 10).fill(i + 1) })),
    }));
    const { current, request } = await openProject();
    const outcome = await soon(createSimulationService(installed, phone().manager, current).start(await request()).outcome);
    if (outcome.status !== 'done') throw new Error(JSON.stringify(outcome));
    expect(outcome.result.traces.map((t) => [t.values[0], t.values.buffer.byteLength])).toEqual([[1, 80], [2, 80]]);
    // Handed over: the engine's own array is gone. The memory it shares, as WebAssembly's would be, is untouched.
    expect(whole.length).toBe(0);
    expect(shared.byteLength).toBe(8000);
  });
  it('tells what failed: the engine, its worker, its answer, or loading it', async () => {
    const { current, request } = await openProject();
    const ending = async (set: ReturnType<typeof engines>, act?: (made: (typeof set)['made']) => void) => {
      const job = createSimulationService(set.installed, phone().manager, current).start(await request());
      await wait(20);
      act?.(set.made);
      const outcome = await soon(job.outcome);
      expect(set.made.every((w) => w.ended)).toBe(true);
      return [outcome.status, outcome.diagnostics.at(-1)?.code];
    };
    expect(await ending(engines(() => { throw new WorkerError('No solution was found', 'no-convergence'); }))).toEqual(['failed', 'engine-failed']);
    expect(await ending(engines(() => new Promise(() => {})), (made) => made[0]!.fail())).toEqual(['failed', 'worker-stopped']);
    expect(await ending(engines(() => ({ axis: {} }) as never))).toEqual(['failed', 'bad-result']);
    expect(await ending(engines(() => ({ ...numbers(2), traces: [{ ...numbers(2).traces[0]!, values: Float64Array.of(1, NaN) }] })))).toEqual(['failed', 'bad-result']);
    expect(await ending(engines(() => numbers(1), { load: async () => { throw new Error('404'); } }))).toEqual(['failed', 'engine-failed']);
    const none = engines(() => numbers(1));
    none.installed.createWorker = () => { throw new Error('No workers here'); };
    expect(await ending(none)).toEqual(['failed', 'engine-failed']);
  });
  it('gets no more than the most that one run may have, whatever is asked', async () => {
    const { installed } = engines(() => numbers(1));
    const { current, request } = await openProject();
    const service = createSimulationService(installed, phone({}, 'high_fidelity').manager, current);
    const job = service.start(await request(), { budget: { maxRunMs: Infinity, maxResultBytes: 1e12, maxMemoryMb: -5 } });
    expect(job.budget.maxResultBytes).toBe(SIMULATION_CEILING.maxResultBytes);
    expect(job.budget.maxMemoryMb).toBe(512);
    expect(Number.isFinite(job.budget.maxRunMs)).toBe(true);
    expect((await soon(job.outcome)).diagnostics).toMatchObject([{ code: 'budget-lowered', severity: 'warning' }]);
  });
  it('asks an engine for exactly the same work under every profile', async () => {
    const { current, request } = await openProject();
    const asked: unknown[] = [];
    const wanted = await request({ analysis: 'transient', startSeconds: 0, stopSeconds: 0.01, maxStepSeconds: 0.001 });
    for (const profile of ['performance', 'balanced', 'high_fidelity'] as const) {
      const { installed } = engines((r) => (asked.push(structuredClone(r)), numbers(11)));
      expect((await soon(createSimulationService(installed, phone({}, profile).manager, current).start(wanted).outcome)).status).toBe('done');
    }
    expect(asked).toEqual([wanted, wanted, wanted]);
  });
});

describe('beside the rest of the app', () => {
  it('checks, saves, imports and exports go on while a simulation runs, also when only one job is allowed', async () => {
    const { made, installed } = engines(() => new Promise(() => {}));
    const { store, current, request } = await openProject();
    const { manager } = phone({ cores: 1 }, 'performance');
    expect(manager.budget().maxJobs).toBe(1);
    const job = createSimulationService(installed, manager, current).start(await request());
    await wait(30);
    expect(manager.activity().simulations.running).toBe(1);
    const done: string[] = [];
    for (const kind of ['import', 'export', 'library', 'render'] as const) await soon(manager.run({ kind, priority: 'normal' }, async () => done.push(kind)));
    expect(done).toHaveLength(4);
    const validation = createValidationService(() => { throw new Error('No workers in this test'); }, manager);
    expect(await soon(validation.run(current()))).toEqual(validateProject(current()));
    store.getState().edit((d) => ({ ...d, name: 'Saved meanwhile' }));
    await soon(store.getState().retrySave());
    expect(store.getState().saveState).toBe('saved');
    // Neither can touch the other.
    expect([made.length, made[0]!.ended]).toEqual([1, false]);
    const stop = validation.watch(revalue(current()), () => {});
    stop();
    await wait(120);
    expect(made[0]!.ended).toBe(false);
    job.cancel();
    await soon(job.outcome);
  });
  it('an import that never ends gives its place away, and one that is stopped too', async () => {
    const { manager } = phone({ cores: 1 });
    const stuck = manager.run({ kind: 'import', priority: 'normal', maxRunMs: 40 }, () => new Promise(() => {}));
    const next = manager.run({ kind: 'export', priority: 'normal' }, async () => 'done');
    await expect(soon(stuck)).rejects.toThrow('longer than');
    expect(await soon(next)).toBe('done');
    const cancel = new AbortController();
    const deaf = manager.run({ kind: 'other', priority: 'normal', signal: cancel.signal }, () => new Promise(() => {}));
    cancel.abort(new Error('stop'));
    await expect(soon(deaf)).rejects.toThrow('stop');
    expect(manager.activity().running).toBe(0);
  });
  it('the 3D picture is eased while heavy work lasts, and comes back however it ends, without touching a setting', async () => {
    const settings = createSettingsStore(createMemoryDriver());
    settings.getState().setPreference('rendering', 'full');
    const before = settings.getState().settings;
    const { manager } = phone();
    const seen: boolean[] = [];
    manager.subscribe((b) => seen.push(b.renderEased));
    const heavy = (work: (s: AbortSignal) => Promise<unknown>, signal?: AbortSignal) => manager.run({ kind: 'simulation', priority: 'normal', signal }, work).catch(() => undefined);
    // Too short to notice.
    await heavy(() => wait(2));
    expect(seen).toEqual([]);
    await heavy(() => wait(60));
    expect(seen).toEqual([true, false]);
    await heavy(() => wait(60).then(() => Promise.reject(new Error('failed'))));
    expect(seen).toEqual([true, false, true, false]);
    const stop = new AbortController();
    const cancelled = heavy(() => new Promise(() => {}), stop.signal);
    await wait(40);
    expect(manager.budget()).toMatchObject({ renderEased: true, renderQuality: 'full', maxPixelRatio: 2 });
    stop.abort(new Error('x'));
    await soon(cancelled);
    await wait(5);
    expect(seen.slice(-2)).toEqual([true, false]);
    expect(manager.budget().renderEased).toBe(false);
    expect(settings.getState().settings).toBe(before);
    expect(preference(before, 'rendering')).toBe('full');
    // Checks are short, and must not make the picture blink.
    seen.length = 0;
    await manager.run({ kind: 'validation', priority: 'interactive' }, () => wait(60));
    expect(seen).toEqual([]);
  });
});

describe('the contract', () => {
  it('knows impossible requests and how much room a result needs', () => {
    const sweep = { analysis: 'dc_sweep', sourceId: 'V1', from: 0, to: 5, step: 0.1 } as const;
    expect([configurationProblem(sweep), pointsIn(sweep)]).toEqual([null, 51]);
    for (const bad of [{ ...sweep, step: 0 }, { ...sweep, to: -1 }, { ...sweep, step: NaN }] as SimulationConfiguration[]) expect(configurationProblem(bad)).not.toBeNull();
    const ac = { analysis: 'ac_sweep', fromHz: 1, toHz: 1e6, pointsPerDecade: 10 } as const;
    expect([configurationProblem(ac), pointsIn(ac)]).toEqual([null, 61]);
    expect(configurationProblem({ ...ac, fromHz: 0 })).not.toBeNull();
    // Complex values take twice the room.
    expect(leastBytes({ configuration: ac, outputs: [{ quantity: 'node_voltage', subjectId: 'a' }] })).toBe(61 * 24);
    const run = { analysis: 'transient', startSeconds: 0, stopSeconds: 1, maxStepSeconds: 0.1 } as const;
    expect(pointsIn(run)).toBe(11);
    expect(configurationProblem({ ...run, stopSeconds: 0 })).not.toBeNull();
  });
  it('carries complex values and refuses lists of different lengths', () => {
    const out = numbers(3);
    const complex = { ...out, traces: [{ ...out.traces[0]!, meaning: 'ac_rms_phasor' as const, imaginary: new Float64Array(3) }] };
    expect([outputProblem(complex), bytesOf(complex)]).toEqual([null, 72]);
    expect(outputProblem({ ...complex, traces: [{ ...complex.traces[0]!, imaginary: new Float64Array(2) }] })).not.toBeNull();
    for (const bad of [null, {}, { ...out, warnings: [1] }, { ...out, traces: [null] }]) expect(outputProblem(bad)).not.toBeNull();
  });
  it('can tell every kind of voltage apart, with what it is measured against, and has a word for not known', () => {
    const net = { kind: 'net', netId: 'gnd' } as const;
    const all: VoltageCondition[] = [
      { kind: 'dc', volts: 48, reference: net, origin: 'stated' },
      { kind: 'ac_rms', volts: 48, frequencyHz: 50, waveform: 'sine', reference: { kind: 'protective_earth' }, origin: 'stated' },
      { kind: 'ac_peak', volts: 48, frequencyHz: null, waveform: 'unknown', dcOffsetVolts: 5, reference: net, origin: 'simulated' },
      { kind: 'transient', peakVolts: 400, durationSeconds: 1e-6, repeatsPerSecond: null, reference: { kind: 'unknown' }, origin: 'simulated' },
      { kind: 'unknown', reason: 'Nobody stated it', reference: { kind: 'unknown' }, origin: 'stated' },
    ];
    expect(new Set(all.map((v) => v.kind)).size).toBe(5);
    expect('volts' in all[4]!).toBe(false);
  });
  it('lets a kept result name its circuit, and reads results from before that', () => {
    const base = { schemaVersion: 1, id: 'r', projectId: 'p', projectRevision: 1, createdAt: 1, updatedAt: 1, kind: 'simulation_result', setupId: 's', engineId: 'e', engineVersion: '1', faultIds: [], axis: { name: 't', unit: 's', values: new Float64Array(1) }, traces: [], warnings: [] };
    expect(checkStrict(simulationResultSchema, base).ok).toBe(true);
    expect(checkStrict(simulationResultSchema, { ...base, circuitDigest: 'ab', traces: [{ probeId: 'a', unit: 'V', values: new Float64Array(1), imaginary: new Float64Array(1), meaning: 'ac_rms_phasor' }] }).ok).toBe(true);
  });
  it('marks the test load as made up in every number it gives', async () => {
    const out = await syntheticEngine.run({ snapshot: null as never, configuration: { analysis: 'transient', startSeconds: 0, stopSeconds: 0.02, maxStepSeconds: 0.001 }, outputs: [{ quantity: 'node_voltage', subjectId: 'x' }], faults: [] }, { budget: SIMULATION_CEILING, progress: () => ran.add('told') });
    expect(outputProblem(out)).toBeNull();
    expect(out.traces.map((t) => [t.quantity, t.unit, t.meaning])).toEqual([['synthetic', '', 'synthetic']]);
    expect(out.warnings[0]).toContain('describe no circuit');
  });
});

describe('what a worker can reach', () => {
  it('no longer includes the network, storage or other workers, and cannot be put back', () => {
    class Scope {
      fetch() {}
      importScripts() {}
    }
    class Nav {
      sendBeacon() {}
      storage = {};
    }
    const scope = Object.assign(new Scope(), { indexedDB: {}, WebSocket: class {}, navigator: new Nav(), Math }) as unknown as Record<string, unknown> & { navigator: Record<string, unknown> };
    // On a class of its own, as in a browser, where these live on the prototype.
    expect(confine(scope)).toEqual([]);
    for (const name of ['fetch', 'importScripts', 'indexedDB', 'WebSocket']) {
      expect(scope[name]).toBeUndefined();
      expect(() => ((scope as Record<string, unknown>)[name] = 1)).toThrow();
    }
    expect([scope.navigator.sendBeacon, scope.navigator.storage, scope.Math]).toEqual([undefined, undefined, Math]);
  });
  it('says so when something could not be taken away', () => {
    expect(confine(Object.defineProperty({}, 'fetch', { value: () => {}, configurable: false, writable: false }))).toEqual(['fetch']);
  });
});
