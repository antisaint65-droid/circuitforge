import { describe, expect, it } from 'vitest';
import { board } from '../../../tests/fixtures/circuits';
import { deepFreeze } from '../core/immutable';
import { mm } from '../core/units';
import type { ProjectDocument } from '../project/model';
import { createResourceManager } from '../resources/manager';
import { toDiagnostics } from './diagnostic';
import { checkInSteps, unfinished, validateProject } from './engine';
import type { ValidationReport } from './model';
import { CORE_RULES } from './rules';
import { createValidationService } from './service';

/** Workers that answer only when told to, and count who still listens to them. */
function workers(onStart?: (index: number) => void) {
  const made: ReturnType<typeof one>[] = [];
  function one() {
    const target = new EventTarget();
    const listeners = new Map<string, number>();
    const waiting: { id: number; doc: ProjectDocument }[] = [];
    const say = (data: unknown) => target.dispatchEvent(new MessageEvent('message', { data }));
    const count = (type: string, by: number) => listeners.set(type, (listeners.get(type) ?? 0) + by);
    return {
      ended: false,
      asked: [] as ProjectDocument[],
      say,
      waiting,
      heard: () => [...listeners.values()].reduce((a, b) => a + b, 0),
      alive: () => waiting.forEach(({ id }) => say({ id, progress: null })),
      quick: () => waiting.forEach(({ id, doc }) => validateProject(doc, undefined, (progress) => say({ id, progress }))),
      finish: () => waiting.splice(0).forEach(({ id, doc }) => say({ id, ok: true, value: validateProject(doc) })),
      fail: () => target.dispatchEvent(new Event('error')),
      addEventListener: (type: string, f: EventListener) => (count(type, 1), target.addEventListener(type, f)),
      removeEventListener: (type: string, f: EventListener) => (count(type, -1), target.removeEventListener(type, f)),
    };
  }
  const create = () => {
    onStart?.(made.length);
    const it = one();
    made.push(it);
    return {
      addEventListener: it.addEventListener,
      removeEventListener: it.removeEventListener,
      terminate: () => void (it.ended = true),
      postMessage({ id, payload }: { id: number; payload: ProjectDocument }) {
        it.asked.push(payload);
        // As in a browser: a terminated worker hears nothing and says nothing.
        if (!it.ended) it.waiting.push({ id, doc: payload });
      },
    } as unknown as Worker;
  };
  return { made, create, now: () => made.at(-1)! };
}
/** A project at different moments: the width of its one track tells them apart. */
const known = new Map<string, ProjectDocument>();
function design(width: number, id = 'prj-one'): ProjectDocument {
  const key = `${id} ${width}`;
  // The same moment is the same object, as it is in the app.
  if (!known.has(key)) known.set(key, make(width, id));
  return known.get(key)!;
}
const make = (width: number, id: string) =>
  deepFreeze(board({}, (d) => ((d.id = id), d.pcb.tracks.push({ id: 't', netId: 'A', layerId: 'f-cu', width: mm(width), start: { x: mm(5), y: mm(5) }, end: { x: mm(9), y: mm(5) } }))));
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const soon = <T>(p: Promise<T>) => Promise.race([p, wait(1500).then(() => Promise.reject(new Error('It never settled')))]);
const FAST = { pause: 5, patience: [40, 60] as const };
/** Lets whatever is ready happen, and answers every request until nothing is left. */
async function answerAll(made: ReturnType<typeof workers>['made'], rounds = 12) {
  for (let i = 0; i < rounds; i++) {
    await wait(2);
    made.filter((w) => !w.ended).forEach((w) => w.finish());
  }
}
const quiet = { pause: 5, patience: [60_000, 60_000] as const };

describe('stopping one check', () => {
  it('never loses another that is still wanted', async () => {
    const { made, create, now } = workers();
    const service = createValidationService(create, undefined, quiet);
    // A command waits for the first; the second is only looked at, and then the design changes.
    const wanted = service.run(design(0.1));
    const stop = service.watch(design(0.2), () => {});
    await wait(2);
    stop();
    const got: ValidationReport[] = [];
    service.watch(design(0.3), (r) => got.push(r));
    await wait(20);
    // Before this was fixed, stopping the second ended the worker they shared, and the first never settled.
    expect(now().ended).toBe(false);
    await answerAll(made);
    expect(await soon(wanted)).toEqual(validateProject(design(0.1)));
    expect(got).toEqual([validateProject(design(0.3))]);
    expect(made.flatMap((w) => w.asked)).toEqual([design(0.1), design(0.3)]);
  });
  it('leaves other projects alone, and the next check gets a new worker', async () => {
    const { made, create } = workers();
    const service = createValidationService(create, undefined, quiet);
    const got: string[] = [];
    const stop = service.watch(design(0.1), () => got.push('gone'));
    service.watch(design(0.1, 'prj-two'), () => got.push('two'));
    const third = service.run(design(0.1, 'prj-three'));
    await wait(2);
    expect(made[0]!.waiting).toHaveLength(1);
    stop();
    await wait(20);
    expect(made[0]!.ended).toBe(true);
    expect(made).toHaveLength(2);
    await answerAll(made);
    expect(await soon(third)).toEqual(validateProject(design(0.1, 'prj-three')));
    expect(got).toEqual(['two']);
  });
  it('cannot let an old answer through, however late it comes', async () => {
    const { made, create } = workers();
    const service = createValidationService(create, undefined, quiet);
    const got: ValidationReport[] = [];
    const show = (r: ValidationReport) => got.push(r);
    const stop = service.watch(design(0.1), show);
    await wait(2);
    const [{ id, doc }] = made[0]!.waiting as [{ id: number; doc: ProjectDocument }];
    stop();
    service.watch(design(0.3), show);
    made[0]!.say({ id, progress: { ...validateProject(doc), partial: true } });
    made[0]!.say({ id, ok: true, value: validateProject(doc) });
    await answerAll(made);
    expect(got).toEqual([validateProject(design(0.3))]);
  });
  it('leaves no listener, no waiting call and no running job behind', async () => {
    const { made, create } = workers();
    const signals: AbortSignal[] = [];
    let held = 0;
    const manager = createResourceManager({ read: () => ({ cores: 4, memoryGb: 4, pageHidden: false, battery: null, thermal: 'unknown' }), subscribe: () => () => {} });
    const service = createValidationService(create, {
      ...manager,
      run(job, work) {
        const signal = job.signal!;
        signals.push(signal);
        const [add, remove] = [signal.addEventListener.bind(signal), signal.removeEventListener.bind(signal)] as [AbortSignal['addEventListener'], AbortSignal['removeEventListener']];
        const known = new Set<unknown>();
        signal.addEventListener = ((type: string, f: EventListener, o: object) => (known.add(f), held++, add(type, f, o))) as typeof signal.addEventListener;
        signal.removeEventListener = ((type: string, f: EventListener) => (known.delete(f) && held--, remove(type, f))) as typeof signal.removeEventListener;
        return manager.run(job, work);
      },
    }, quiet);
    for (let i = 1; i <= 6; i++) {
      const done = service.run(design(i / 10));
      const stop = service.watch(design(i / 10 + 0.05), () => {});
      await wait(1);
      stop();
      await answerAll(made, 5);
      await soon(done);
    }
    await wait(20);
    // Finished jobs took their listeners off. (An aborted signal drops its own, since each is asked for once.)
    expect(signals.filter((s) => !s.aborted).length).toBeGreaterThanOrEqual(6);
    expect(held).toBeLessThanOrEqual(signals.filter((s) => s.aborted).length);
    expect(made.filter((w) => !w.ended).length).toBeLessThanOrEqual(1);
    expect(made.filter((w) => w.ended).map((w) => w.heard())).toEqual(made.filter((w) => w.ended).map(() => 0));
    expect(manager.activity()).toEqual({ running: 0, queued: 0, simulations: { running: 0, queued: 0 } });
  });
  it('waits a moment, so a screen that is redrawn keeps its run', async () => {
    const { made, create } = workers();
    const service = createValidationService(create, undefined, quiet);
    const got: ValidationReport[] = [];
    const stop = service.watch(design(0.1), () => {});
    await wait(1);
    stop();
    stop();
    // A save changes only the revision, so this is the same design.
    service.watch(Object.freeze({ ...design(0.1), revision: 9 }), (r) => got.push(r));
    await answerAll(made);
    expect(made.flatMap((w) => w.asked)).toEqual([design(0.1)]);
    expect(got).toHaveLength(1);
  });
});

describe('many screens at once', () => {
  it('all get the answer for their own design, in any order of starting and stopping', async () => {
    let seed = 11;
    const random = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
    for (let round = 0; round < 25; round++) {
      const { made, create } = workers();
      const service = createValidationService(create, undefined, quiet);
      const runs: { doc: ProjectDocument; report: Promise<ValidationReport> }[] = [];
      const watching: { doc: ProjectDocument; got: ValidationReport[]; stop: () => void; stopped: boolean }[] = [];
      for (let i = 0; i < 14; i++) {
        const doc = design(Math.ceil(random() * 4) / 10, random() < 0.7 ? 'prj-one' : 'prj-two');
        const what = random();
        if (what < 0.3) runs.push({ doc, report: service.run(doc) });
        else if (what < 0.7) {
          const w = { doc, got: [] as ValidationReport[], stop: () => {}, stopped: false };
          w.stop = service.watch(doc, (r) => (w.stopped ? w.got.push({ ...r, failedRules: ['told after it stopped'] }) : w.got.push(r)));
          watching.push(w);
        } else {
          const w = watching[Math.floor(random() * watching.length)];
          if (w) (w.stop(), (w.stopped = true));
        }
        if (random() < 0.3) await wait(random() * 8);
        if (random() < 0.3) made.at(-1)!.quick();
        if (random() < 0.2) made.at(-1)!.finish();
        if (random() < 0.1) made.at(-1)!.fail();
      }
      await answerAll(made, 40);
      for (const { doc, report } of runs) expect(await soon(report)).toEqual(validateProject(doc));
      for (const w of watching) {
        expect(w.got.flatMap((r) => r.failedRules)).toEqual([]);
        if (!w.stopped) expect(w.got.at(-1)).toEqual(validateProject(w.doc));
      }
    }
  });
});

describe('a worker that fails', () => {
  it('is replaced, and everything waiting is still answered', async () => {
    const { made, create } = workers();
    const service = createValidationService(create, undefined, quiet);
    const [one, two] = [service.run(design(0.1)), service.run(design(0.2))];
    await wait(2);
    made[0]!.fail();
    await answerAll(made);
    expect(await soon(one)).toEqual(validateProject(design(0.1)));
    expect(await soon(two)).toEqual(validateProject(design(0.2)));
    expect(made).toHaveLength(2);
    expect([made[0]!.ended, made[0]!.heard()]).toEqual([true, 0]);
  });
  it('twice makes the page do that job, and the next job tries a worker again', async () => {
    const { made, create } = workers();
    const service = createValidationService(create, undefined, quiet);
    const one = service.run(design(0.1));
    for (const n of [0, 1]) {
      await wait(2);
      made[n]!.fail();
    }
    expect(await soon(one)).toEqual(validateProject(design(0.1)));
    const two = service.run(design(0.2));
    await wait(2);
    expect(made).toHaveLength(3);
    made[2]!.finish();
    expect(await soon(two)).toEqual(validateProject(design(0.2)));
  });
  it('gives way to the page between checks when it has to work there, and can be stopped', async () => {
    const service = createValidationService(() => {
      throw new Error('No workers here');
    }, undefined, quiet);
    const got: ValidationReport[] = [];
    service.watch(design(0.1), (r) => got.push(r));
    await wait(200);
    expect(got.map((r) => r.partial ?? false)).toEqual([true, false]);
    expect(got[1]).toEqual(validateProject(design(0.1)));
    // One rule for each step, so the longest wait is one rule and not all of them.
    let steps = 0;
    for (const _ of checkInSteps(design(0.1))) steps++;
    expect(steps).toBe(CORE_RULES.length + 1);
  });
  it('without a word is given up in the end, and never read as a clean result', async () => {
    const { made, create } = workers();
    const service = createValidationService(create, undefined, FAST);
    const got: ValidationReport[] = [];
    service.watch(design(0.1), (r) => got.push(r));
    const report = await soon(service.run(design(0.1)));
    expect(report).toEqual(unfinished(null));
    expect([report.stopped, report.partial, report.failedRules.length]).toEqual([true, true, CORE_RULES.length]);
    expect(got).toEqual([report]);
    expect(made).toHaveLength(2);
    expect(made.map((w) => [w.ended, w.heard()])).toEqual([[true, 0], [true, 0]]);
    expect(toDiagnostics(design(0.1), report, 1)).toMatchObject([{ ruleId: 'checks-incomplete', severity: 'warning', assessment: 'unverified' }]);
    // Not remembered: asking again tries again.
    const again = service.run(design(0.1));
    await wait(2);
    made[2]!.finish();
    expect(await soon(again)).toEqual(validateProject(design(0.1)));
  });
  it('keeps the quick findings when only the slow half was lost', async () => {
    const { made, create } = workers();
    const service = createValidationService(create, undefined, FAST);
    const report = service.run(design(0.1));
    await wait(2);
    made[0]!.quick();
    const lost = await soon(report);
    expect(lost.findings.some((f) => f.ruleId === 'track-too-narrow')).toBe(true);
    expect(lost.failedRules).toEqual(CORE_RULES.filter((r) => r.heavy).map((r) => r.id));
  });
  it('is not mistaken for a slow one that still shows signs of life', async () => {
    const { made, create } = workers();
    const service = createValidationService(create, undefined, { pause: 5, patience: [100, 100] });
    const report = service.run(design(0.1));
    for (let i = 0; i < 12; i++) {
      await wait(20);
      made[0]!.alive();
    }
    expect([made.length, made[0]!.ended]).toEqual([1, false]);
    made[0]!.finish();
    expect(await soon(report)).toEqual(validateProject(design(0.1)));
  });
});
