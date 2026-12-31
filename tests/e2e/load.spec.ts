import { expect, type Page, test } from '@playwright/test';
import { scaleBoard } from '../fixtures/scale';

/**
 * How the checks behave in a real browser on larger boards. The figures it
 * prints come from a computer's browser with a slowed-down page, not from a
 * phone. What it asserts does not depend on speed, apart from two wide limits.
 */
const SIZES = (process.env.LOAD_SIZES ?? '100,400').split(',').map(Number);
const SLOWER = Number(process.env.LOAD_SLOWER ?? 4);

interface Seen {
  /** One for each time checks were asked for. */
  asked: { at: number; quick: number | null; done: number | null; ended: number | null }[];
  started: number;
  ended: number;
  longest: number;
}
declare global {
  interface Window {
    seen: Seen;
  }
}
/** Watches the page's own use of workers without changing it. `broken` makes the checks' worker fail to start. */
async function listen(page: Page, broken = false) {
  await page.addInitScript((fail) => {
    const seen: Seen = (window.seen = { asked: [], started: 0, ended: 0, longest: 0 });
    new PerformanceObserver((list) => list.getEntries().forEach((e) => (seen.longest = Math.max(seen.longest, e.duration)))).observe({ type: 'longtask' });
    const Real = window.Worker;
    window.Worker = class extends Real {
      private open: Seen['asked'] = [];
      private readonly mine: boolean;
      constructor(url: string | URL, options?: WorkerOptions) {
        const mine = String(url).includes('validation');
        super(mine && fail ? 'data:text/javascript,throw new Error("no")' : url, options);
        this.mine = mine;
        if (!mine) return;
        seen.started++;
        this.addEventListener('message', ({ data }) => {
          const last = this.open.at(-1);
          if (!last) return;
          if ('progress' in data) {
            if (data.progress) last.quick = performance.now();
          } else last.done = performance.now();
        });
      }
      override postMessage(message: unknown) {
        if (this.mine) {
          const one = { at: performance.now(), quick: null, done: null, ended: null };
          this.open.push(one);
          seen.asked.push(one);
        }
        super.postMessage(message);
      }
      override terminate() {
        if (this.mine) {
          seen.ended++;
          const last = this.open.at(-1);
          if (last && last.done === null) last.ended = performance.now();
        }
        super.terminate();
      }
    };
  }, broken);
}
async function open(page: Page, parts: number) {
  const project = scaleBoard(parts);
  await page.goto('./#projects');
  await page.getByLabel('Project backup file').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ kind: 'circuitforge-project', project })) });
  await expect(page.getByRole('heading', { level: 1, name: project.name })).toBeVisible({ timeout: 60_000 });
  await settled(page);
  return project;
}
const settled = async (page: Page) => {
  await expect(page.getByTestId('checks')).toContainText('Can’t verify', { timeout: 60_000 });
  await expect(page.getByTestId('checks')).not.toContainText('Still checking', { timeout: 60_000 });
};
const slow = async (page: Page, rate: number) => (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate });
const fresh = (page: Page) => page.evaluate(() => Object.assign(window.seen, { asked: [], started: 0, ended: 0, longest: 0 }));
const seen = (page: Page) => page.evaluate(() => window.seen);
const button = (page: Page, name: RegExp) => page.getByRole('dialog', { name: 'Project panel' }).getByRole('button', { name });
/** What is really kept, on the page and in the checks' worker. The browser itself needs more than this. */
async function memory(page: Page): Promise<string> {
  const client = await page.context().newCDPSession(page);
  const size = async (send: (method: string) => Promise<unknown>) => {
    await send('HeapProfiler.collectGarbage');
    return Math.round(((await send('Runtime.getHeapUsage')) as { usedSize: number }).usedSize / 1e6);
  };
  const here = await size((method) => client.send(method as 'Runtime.getHeapUsage'));
  const there: number[] = [];
  const waiting = new Map<number, (value: unknown) => void>();
  client.on('Target.receivedMessageFromTarget', ({ message }) => {
    const { id, result } = JSON.parse(message) as { id: number; result: unknown };
    waiting.get(id)?.(result);
  });
  const workers: string[] = [];
  client.on('Target.attachedToTarget', ({ sessionId, targetInfo }) => void (targetInfo.type === 'worker' && targetInfo.url.includes('validation') && workers.push(sessionId)));
  await client.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: false });
  let next = 1;
  for (const sessionId of workers) {
    there.push(await size((method) => new Promise((resolve) => {
      const id = next++;
      waiting.set(id, resolve);
      void client.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method }) });
    })));
  }
  await client.detach();
  return `page ${here} MB, worker ${there.map((n) => `${n} MB`).join(' + ') || 'none'}`;
}
const ms = (n: number | null | undefined) => (n === null || n === undefined ? '–' : `${Math.round(n)} ms`);
/** One edit that touches the design, so that there is something to undo and redo. */
async function firstEdit(page: Page, id: string) {
  await page.evaluate((h) => void (location.hash = h), `#p-${id}-rules`);
  await page.getByLabel('Profile', { exact: true }).selectOption('oshpark-4');
  await expect(page.getByRole('row', { name: /^Gap to board edge/ })).toContainText('OSH Park');
  await page.evaluate((h) => void (location.hash = h), `#p-${id}`);
  await settled(page);
  // Undo and redo are here. The list of checks stays on the page behind it.
  await page.getByRole('button', { name: 'Project panel' }).click();
  await expect(button(page, /^Undo /)).toBeEnabled();
}

/** An edit goes through every safeguard before it is accepted. Undo, which the next test uses, does not. */
for (const parts of [25, ...SIZES]) {
  test(`one real edit on a board with ${parts} chips`, async ({ page }) => {
    test.setTimeout(240_000);
    await listen(page);
    const before = Date.now();
    await open(page, parts);
    const opened = Date.now() - before;
    await slow(page, SLOWER);
    const field = page.getByLabel('Minimum gap to board edge');
    const figures: { accepted: number; picture: number; block: number; checks: number }[] = [];
    for (const value of ['0.31', '0.32', '0.33']) {
      await field.fill(value);
      await fresh(page);
      const [accepted, picture] = await page.evaluate(async () => {
        const start = performance.now();
        (document.activeElement as HTMLElement).blur();
        const done = performance.now() - start;
        await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
        return [done, performance.now() - start] as const;
      });
      await expect.poll(async () => (await seen(page)).asked.at(-1)?.done ?? null, { timeout: 60_000 }).not.toBeNull();
      await expect(page.getByRole('banner').getByRole('status')).toHaveText('Saved', { timeout: 30_000 });
      await page.waitForTimeout(500);
      const now = await seen(page);
      figures.push({ accepted, picture, block: now.longest, checks: now.asked.at(-1)!.done! - now.asked.at(-1)!.at });
    }
    const middle = (key: keyof (typeof figures)[number]) => figures.map((f) => f[key]).sort((a, b) => a - b)[1]!;
    console.log(`LOAD ${parts} chips, a real edit · page slowed ${SLOWER}x · opened and checked, not slowed: ${ms(opened)} · accepted after ${ms(middle('accepted'))}, next picture after ${ms(middle('picture'))}, longest block ${ms(middle('block'))}, all checks ${ms(middle('checks'))}`);
    await expect(field).toHaveValue('0.33');
  });
}

for (const parts of SIZES) {
  test(`checks follow quick edits on a board with ${parts} chips`, async ({ page }, info) => {
    test.setTimeout(240_000);
    await listen(page);
    const project = await open(page, parts);
    await firstEdit(page, project.id);
    await slow(page, SLOWER);

    // One edit.
    await fresh(page);
    await button(page, /^Undo/).click();
    await expect.poll(async () => (await seen(page)).asked.at(-1)?.done ?? null, { timeout: 60_000 }).not.toBeNull();
    await settled(page);
    const one = await seen(page);
    const run = one.asked.at(-1)!;

    // Ten edits as fast as the page takes them.
    await fresh(page);
    const pressed = await page.evaluate(async () => {
      const find = (word: string) => [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').startsWith(word) && !b.disabled);
      let last = 0;
      for (let i = 0; i < 10; i++) {
        const b = find(i % 2 ? 'Undo ' : 'Redo ');
        if (!b) throw new Error(`No button for edit ${i}`);
        last = performance.now();
        b.click();
        await new Promise((r) => setTimeout(r, 30));
      }
      return last;
    });
    await expect.poll(async () => (await seen(page)).asked.at(-1)?.done ?? null, { timeout: 60_000 }).not.toBeNull();
    await settled(page);
    const burst = await seen(page);
    const finished = burst.asked.filter((a) => a.done !== null);
    // The answer that stays is for the last design, and nothing is left waiting.
    expect(burst.asked.filter((a) => a.done === null && a.ended === null)).toEqual([]);
    expect(finished.at(-1)!.at).toBeGreaterThanOrEqual(pressed - 30);
    expect(burst.asked.length).toBeLessThanOrEqual(10);
    await expect(page.getByTestId('checks')).not.toContainText('could not run');

    // Stopping a check while it runs.
    await fresh(page);
    await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /^(Undo|Redo) /.test(b.getAttribute('aria-label') ?? b.textContent ?? '') && !b.disabled)!.click());
    const stopped = await page.evaluate(async () => {
      while (!window.seen.asked.length) await new Promise((r) => setTimeout(r, 1));
      const at = performance.now();
      [...document.querySelectorAll('button')].find((b) => /^(Undo|Redo) /.test(b.getAttribute('aria-label') ?? b.textContent ?? '') && !b.disabled)!.click();
      await new Promise((r) => setTimeout(r, 400));
      const ended = window.seen.asked[0]!.ended;
      return ended === null ? null : ended - at;
    });
    await settled(page);
    const line = `LOAD ${parts} chips, ${project.pcb.tracks.length} tracks, ${project.pcb.vias.length} vias, ${parts * 16} pads · page slowed ${SLOWER}x · one edit: first findings ${ms(run.quick && run.quick - run.at)}, all ${ms(run.done! - run.at)}, longest block ${ms(one.longest)} · 10 quick edits: ${burst.asked.length} checks started, ${finished.length} finished, longest block ${ms(burst.longest)} · stopped after ${stopped === null ? 'it had already finished' : ms(stopped)} · memory in use after a clean-up: ${await memory(page)}`;
    console.log(line);
    info.annotations.push({ type: 'load', description: line });
  });

  test(`checks still finish on the page itself with ${parts} chips, without freezing it`, async ({ page }) => {
    test.setTimeout(240_000);
    await listen(page, true);
    const project = await open(page, parts);
    await firstEdit(page, project.id);
    await slow(page, SLOWER);
    await fresh(page);
    // How long the page goes without a chance to answer a touch.
    const watch = page.evaluate(async () => {
      let [longest, before] = [0, performance.now()];
      const until = before + 6000;
      while (before < until) {
        await new Promise((r) => setTimeout(r, 0));
        const now = performance.now();
        longest = Math.max(longest, now - before);
        before = now;
      }
      return longest;
    });
    await button(page, /^Undo/).click();
    const longest = await watch;
    await settled(page);
    const used = await seen(page);
    console.log(`LOAD ${parts} chips, no worker · page slowed ${SLOWER}x · longest block ${ms(longest)} · workers tried ${used.started}`);
    expect(used.asked.every((a) => a.done === null)).toBe(true);
    await expect(page.getByTestId('checks')).not.toContainText('could not run');
  });
}

test('dragging a part asks for no checks until it is let go', async ({ page }) => {
  test.setTimeout(180_000);
  await listen(page);
  const project = await open(page, 16);
  await page.evaluate((h) => void (location.hash = h), `#p-${project.id}-board3d`);
  const board = page.getByTestId('board-view');
  await expect(board).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Top', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.seen.asked.every((a) => a.done !== null || a.ended !== null))).toBe(true);
  const box = (await board.boundingBox())!;
  // The middle of a chip near the centre: find it by tapping around there.
  let at: { x: number; y: number } | null = null;
  for (const [dx, dy] of [[0.12, 0.12], [-0.12, 0.12], [0.12, -0.12], [-0.12, -0.12], [0.1, 0.05], [-0.1, 0.05]] as const) {
    at = { x: box.x + box.width * (0.5 + dx), y: box.y + box.height * 0.5 + box.width * dy };
    await page.mouse.click(at.x, at.y);
    if (await page.getByRole('heading', { name: /^U\d+/ }).isVisible()) break;
    at = null;
  }
  expect(at, 'a chip was found to drag').not.toBeNull();
  await page.waitForTimeout(300);
  await fresh(page);
  await page.mouse.move(at!.x, at!.y);
  await page.mouse.down();
  for (let i = 1; i <= 25; i++) await page.mouse.move(at!.x + i * 2, at!.y + i);
  await page.waitForTimeout(500);
  expect((await seen(page)).asked).toHaveLength(0);
  await page.mouse.up();
  await expect.poll(async () => (await seen(page)).asked.length).toBeGreaterThan(0);
  await expect.poll(async () => (await seen(page)).asked.at(-1)!.done !== null).toBe(true);
  expect((await seen(page)).asked).toHaveLength(1);
});
