/** Work took longer than it was allowed to. */
export class TimeLimitError extends Error {
  constructor(readonly limitMs: number) {
    super(`This took longer than the ${Math.round(limitMs / 1000)} s it was given, so it was stopped.`);
    this.name = 'TimeLimitError';
  }
}

/**
 * Counts time at work. A phone that sleeps, or a page out of sight, wakes its
 * timers late. So does a page that is very busy, and that is not sleep. A gap
 * therefore counts in full up to a few seconds, and never as the hours it may
 * have been.
 */
export function runFor(limitMs: number, onEnd: () => void, now: () => number = Date.now): { stop(): void; spent(): number } {
  const step = Math.min(1000, Math.max(5, limitMs / 4));
  const most = Math.max(step, Math.min(5000, limitMs / 4));
  let spent = 0;
  let before = now();
  const timer = setInterval(() => {
    const at = now();
    const passed = at - before;
    before = at;
    // Also when the clock of the phone was set back.
    spent += passed < 0 ? step : passed <= step + 1000 ? passed : Math.min(passed, most);
    if (spent < limitMs) return;
    clearInterval(timer);
    onEnd();
  }, step);
  return { stop: () => clearInterval(timer), spent: () => spent };
}
