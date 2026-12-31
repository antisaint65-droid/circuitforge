import { describe, expect, it } from 'vitest';
import { runFor } from './clock';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('time at work', () => {
  it('ends when it is used up, once', async () => {
    let ended = 0;
    runFor(40, () => ended++);
    await wait(120);
    expect(ended).toBe(1);
  });
  it('counts the pauses of a busy page, up to a few seconds each', async () => {
    let at = 0;
    const clock = runFor(60_000, () => {}, () => at);
    at = 4000;
    await wait(1050);
    expect(clock.spent()).toBe(4000);
    at += 600_000;
    await wait(1000);
    expect(clock.spent()).toBe(9000);
    clock.stop();
  });
  it('does not count hours of sleep, or a clock that was set back', async () => {
    let [at, ended] = [0, 0];
    const clock = runFor(4000, () => ended++, () => at);
    // The timer runs every second. It wakes once after a night, and once after the clock was changed.
    at = 8 * 3_600_000;
    await wait(1050);
    expect([ended, clock.spent()]).toEqual([0, 1000]);
    at = 1000;
    await wait(1000);
    expect([ended, clock.spent()]).toEqual([0, 2000]);
    clock.stop();
    at += 1e9;
    await wait(1050);
    expect(ended).toBe(0);
  });
});
