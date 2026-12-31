import { describe, expect, it } from 'vitest';
import { budgetFor, createResourceManager, type DeviceConditions } from './manager';

const PHONE: DeviceConditions = { cores: 3, memoryGb: 8, pageHidden: false, battery: null, thermal: 'unknown' };

function setup(initial: Partial<DeviceConditions> = {}) {
  let conditions = { ...PHONE, ...initial };
  let changed = () => {};
  const manager = createResourceManager({
    read: () => conditions,
    subscribe: (listener) => {
      changed = listener;
      return () => {};
    },
  });
  const started: string[] = [];
  const finish: Record<string, () => void> = {};
  const start = (name: string, priority: 'interactive' | 'normal' | 'background', signal?: AbortSignal) =>
    manager.run({ kind: 'other', priority, signal }, () => {
      started.push(name);
      return new Promise<string>((resolve) => {
        finish[name] = () => resolve(name);
      });
    });
  const change = (next: Partial<DeviceConditions>) => {
    conditions = { ...conditions, ...next };
    changed();
  };
  return { manager, started, finish, start, change };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('resource budget', () => {
  it('stops drawing and background work while the page is hidden', () => {
    expect(budgetFor({ ...PHONE, pageHidden: true })).toMatchObject({ maxJobs: 2, backgroundPaused: true, renderQuality: 'paused', pageHidden: true });
  });
  it('eases off on a low battery or a hot device', () => {
    const eased = { maxJobs: 1, backgroundPaused: true, renderQuality: 'reduced' };
    expect(budgetFor({ ...PHONE, battery: { level: 0.1, charging: false } })).toMatchObject(eased);
    expect(budgetFor({ ...PHONE, thermal: 'hot' })).toMatchObject(eased);
    expect(budgetFor({ ...PHONE, battery: { level: 0.1, charging: true } }).renderQuality).toBe('full');
  });
  it('always allows one job', () => {
    expect(budgetFor({ ...PHONE, cores: 1 }).maxJobs).toBe(1);
  });
});

describe('job queue', () => {
  it('limits jobs, prefers normal over background, and never queues interactive work', async () => {
    const { manager, started, finish, start } = setup();
    void start('a', 'normal');
    void start('b', 'normal');
    void start('later', 'background');
    void start('next', 'normal');
    void start('check', 'interactive');
    await tick();
    expect(started).toEqual(['a', 'b', 'check']);
    expect(manager.activity()).toEqual({ running: 2, queued: 2, simulations: { running: 0, queued: 0 } });
    finish.a!();
    await tick();
    expect(started.at(-1)).toBe('next');
    finish.b!();
    await tick();
    expect(started.at(-1)).toBe('later');
  });
  it('holds background jobs until conditions improve', async () => {
    const { started, start, change } = setup({ pageHidden: true });
    void start('sync', 'background');
    await tick();
    expect(started).toEqual([]);
    change({ pageHidden: false });
    await tick();
    expect(started).toEqual(['sync']);
  });
  it('drops a cancelled job from the queue', async () => {
    const { manager, started, start } = setup({ cores: 2 });
    void start('a', 'normal');
    const cancel = new AbortController();
    const waiting = start('b', 'normal', cancel.signal);
    cancel.abort(new Error('not needed'));
    await expect(waiting).rejects.toThrow('not needed');
    await tick();
    expect(started).toEqual(['a']);
    expect(manager.activity().queued).toBe(0);
  });
  it('tells a running job to stop, and frees the slot when work fails', async () => {
    const { manager } = setup({ cores: 2 });
    const cancel = new AbortController();
    const running = manager.run({ kind: 'simulation', priority: 'normal', signal: cancel.signal }, (signal) =>
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
    );
    await tick();
    cancel.abort(new Error('stopped'));
    await expect(running).rejects.toThrow('stopped');
    const broken = manager.run({ kind: 'other', priority: 'normal' }, () => {
      throw new Error('bug');
    });
    await expect(broken).rejects.toThrow('bug');
    expect(manager.activity()).toEqual({ running: 0, queued: 0, simulations: { running: 0, queued: 0 } });
  });
});
