import { describe, expect, it } from 'vitest';
import { connectRpc, runInWorker, serveRpc } from './rpc';

/** A worker that never answers unless told to, and counts who listens to it. */
function silentWorker() {
  const target = new EventTarget();
  const listeners = new Set<string>();
  const state = { asked: 0, ended: 0, listeners };
  const port = {
    postMessage: () => void state.asked++,
    terminate: () => void state.ended++,
    addEventListener: (type: string, f: EventListener) => (listeners.add(type), target.addEventListener(type, f)),
    removeEventListener: (type: string, f: EventListener) => (listeners.delete(type), target.removeEventListener(type, f)),
  } as unknown as Worker;
  return { port, state, say: (data: unknown) => target.dispatchEvent(new MessageEvent('message', { data })), fail: (type: string) => target.dispatchEvent(new Event(type)) };
}
const outcome = (p: Promise<unknown>) => p.then((v) => `ok ${v}`, (e: Error) => e.message);
/** Fails instead of hanging the run when something never settles. */
const soon = <T>(p: Promise<T>) => Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error('It never settled')), 1000))]);

describe('a worker connection', () => {
  it('settles every waiting call when it is closed, and stops listening', async () => {
    const { port, state, say } = silentWorker();
    const remote = connectRpc(port);
    const calls = [1, 2, 3].map((n) => outcome(remote.call('x', n)));
    expect([...state.listeners].sort()).toEqual(['error', 'message', 'messageerror']);
    remote.close(new Error('Terminated'));
    expect(await soon(Promise.all(calls))).toEqual(['Terminated', 'Terminated', 'Terminated']);
    expect(state.listeners.size).toBe(0);
    expect(await soon(outcome(remote.call('x', 4)))).toBe('Terminated');
    expect(state.asked).toBe(3);
    // A late answer to a closed connection reaches nobody.
    say({ id: 0, ok: true, value: 'late' });
  });
  for (const type of ['error', 'messageerror']) {
    it(`settles every waiting call on ${type}`, async () => {
      const { port, fail } = silentWorker();
      const remote = connectRpc(port);
      const calls = [outcome(remote.call('x', 1)), outcome(remote.call('x', 2))];
      fail(type);
      expect(await soon(Promise.all(calls))).toEqual(['The background worker stopped', 'The background worker stopped']);
    });
  }
  it('fails a call that cannot be sent, and keeps working', async () => {
    const { port, say } = silentWorker();
    const remote = connectRpc(port);
    const send = port.postMessage;
    port.postMessage = () => {
      throw new Error('Could not be copied');
    };
    expect(await soon(outcome(remote.call('x', 1)))).toBe('Could not be copied');
    port.postMessage = send;
    const next = outcome(remote.call('x', 2));
    say({ id: 1, ok: true, value: 'two' });
    expect(await soon(next)).toBe('ok two');
  });
  it('answers with an error when its result cannot be sent', async () => {
    const ends = [new EventTarget(), new EventTarget()] as unknown as [Worker, Worker];
    ends.forEach((end, i) => (end.postMessage = (data: unknown) => {
      const copy = structuredClone(data);
      queueMicrotask(() => ends[1 - i]!.dispatchEvent(new MessageEvent('message', { data: copy })));
    }));
    serveRpc(ends[0], { bad: () => () => 'functions cannot be copied', good: () => 1 });
    const remote = connectRpc(ends[1]);
    expect(await soon(outcome(remote.call('bad', 0)))).not.toMatch(/^ok|never/);
    expect(await soon(outcome(remote.call('good', 0)))).toBe('ok 1');
  });
});

describe('a job with a worker of its own', () => {
  it('settles when it is cancelled, ends the worker, and does not start over on the page', async () => {
    const { port, state } = silentWorker();
    const stop = new AbortController();
    let here = 0;
    const job = outcome(runInWorker(() => port, 'x', 0, stop.signal, () => here++));
    stop.abort(new Error('Cancelled'));
    expect(await soon(job)).toBe('Cancelled');
    expect([state.ended > 0, state.listeners.size, here]).toEqual([true, 0, 0]);
    expect(await soon(outcome(runInWorker(() => port, 'x', 0, stop.signal, () => here++)))).toBe('Cancelled');
    expect([state.asked, here]).toEqual([1, 0]);
  });
  it('is done on the page when the worker fails or cannot start', async () => {
    const { port, state, fail } = silentWorker();
    const job = runInWorker(() => port, 'x', 0, new AbortController().signal, () => 'here');
    fail('error');
    expect(await soon(job)).toBe('here');
    expect([state.ended, state.listeners.size]).toEqual([1, 0]);
    const refuse = () => {
      throw new Error('No workers');
    };
    expect(await soon(runInWorker(refuse, 'x', 0, new AbortController().signal, () => 'here'))).toBe('here');
  });
});
