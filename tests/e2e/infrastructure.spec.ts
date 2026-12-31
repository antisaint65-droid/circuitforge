import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';

const create = async (page: Page, name: string, template: string) => {
  await page.goto('./#projects');
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByText(template).click();
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  return /#p-(\w+)/.exec(page.url())![1]!;
};
/** Everything that is kept for the person, byte for byte. */
const everything = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string>((resolve, reject) => {
        const open = indexedDB.open('circuitforge');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const names = [...db.objectStoreNames];
          const tx = db.transaction(names);
          const found: Record<string, unknown> = {};
          for (const n of names) tx.objectStore(n).getAll().onsuccess = (e) => (found[n] = (e.target as IDBRequest).result);
          tx.oncomplete = () => (db.close(), resolve(JSON.stringify(found)));
        };
      }),
  );
const databases = (page: Page) => page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name).sort());
const start = (page: Page, level: string) => page.getByRole('button', { name: `Start the ${level} test` });
const ending = (page: Page) => page.getByTestId('benchmark-ending');
const result = (page: Page) => page.getByLabel('The result, as it is copied');

test('the performance test starts only when asked, leaves projects alone, sends nothing and clears up', async ({ page, context }) => {
  test.setTimeout(150_000);
  await create(page, 'Mine', 'LED indicator example');
  await page.goto('./#preferences');
  const before = await everything(page);
  await page.getByRole('link', { name: 'Performance test' }).click();
  await page.waitForTimeout(700);
  await expect(ending(page)).toHaveCount(0);
  await expect(page.getByTestId('benchmark-doing')).toHaveCount(0);
  expect(await databases(page)).toEqual(['circuitforge']);
  const asked: string[] = [];
  page.on('request', (r) => asked.push(`${r.method()} ${r.url()}`));
  await start(page, 'light').click();
  await expect(page.getByTestId('benchmark-doing')).toBeVisible();
  await expect.poll(() => databases(page)).toEqual(['circuitforge', 'circuitforge-benchmark']);
  await expect(ending(page)).toHaveText('Complete.', { timeout: 90_000 });
  const text = await result(page).inputValue();
  console.log(`BENCHMARK\n${text}`);
  expect(text).toContain('25 components');
  expect(text).toContain('100 components');
  expect(text).toContain('Run by an automated browser');
  expect(text).toContain('Temporary data removed: yes');
  expect(text).toMatch(/3D: one picture: [\d.]+ m?s/);
  expect(await databases(page)).toEqual(['circuitforge']);
  expect(await everything(page)).toBe(before);
  // Only the app's own files, and nothing in an address.
  const home = new URL(page.url()).origin;
  expect(asked.filter((r) => !r.startsWith(`GET ${home}/`) && !/^GET (blob|data):/.test(r))).toEqual([]);
  expect(asked.filter((r) => r.includes('?'))).toEqual([]);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByRole('button', { name: 'Copy the result' }).click();
  await expect(page.getByText('Copied.')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text);
});

test('a performance test can be cancelled, and one that was cut off is not called complete', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('./#benchmark');
  await page.getByText('Stress', { exact: true }).click();
  await start(page, 'stress').click();
  await expect(page.getByTestId('benchmark-doing')).toContainText('100 components', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Cancel the test' }).click();
  await expect(ending(page)).toHaveText('NOT COMPLETE: cancelled.', { timeout: 15_000 });
  await expect(result(page)).toHaveValue(/Not measured: 100 components; 400 components; 400 components, dense, 8 layers; 1,000 components; 1,600 components/);
  await expect(result(page)).toHaveValue(/Temporary data removed: yes/);
  expect(await databases(page)).not.toContain('circuitforge-benchmark');
  // The app is closed in the middle of one.
  await start(page, 'stress').click();
  await expect(page.getByTestId('benchmark-doing')).toContainText('100 components', { timeout: 60_000 });
  await page.reload();
  await expect(ending(page)).toContainText('NOT COMPLETE: the app closed or was stopped during the test.');
  await expect(result(page)).toHaveValue(/25 components \(/);
  await expect(page.getByTestId('benchmark-doing')).toHaveCount(0);
  await expect.poll(() => databases(page)).not.toContain('circuitforge-benchmark');
  await page.reload();
  await expect(start(page, 'light')).toBeVisible();
  await expect(ending(page)).toHaveCount(0);
  // Leaving the page stops it as well.
  await start(page, 'light').click();
  await expect(page.getByTestId('benchmark-doing')).toBeVisible();
  await page.goto('./#hub');
  await expect.poll(() => databases(page), { timeout: 15_000 }).not.toContain('circuitforge-benchmark');
});

test('a worker for calculations cannot reach the network or stored projects', async ({ page }) => {
  await page.addInitScript(() => {
    const Real = window.Worker;
    const urls: string[] = ((window as unknown as { made: string[] }).made = []);
    window.Worker = class extends Real {
      constructor(url: string | URL, options?: WorkerOptions) {
        urls.push(String(url));
        super(url, options);
      }
    };
  });
  await page.goto('./#benchmark');
  const seen = page.waitForEvent('worker', { predicate: (w) => w.url().includes('synthetic'), timeout: 60_000 });
  await start(page, 'light').click();
  const worker = await seen;
  // Asked between two loads: a busy worker answers nobody, so a new one is started for the question.
  await page.getByRole('button', { name: 'Cancel the test' }).click();
  await expect(ending(page)).toBeVisible({ timeout: 15_000 });
  const url = worker.url();
  const fresh = page.waitForEvent('worker', (w) => w.url() === url);
  await page.evaluate((u) => {
    const w = new Worker(u, { type: 'module' });
    w.postMessage({ id: 0, method: 'ready', payload: null });
    return new Promise((resolve) => (w.onmessage = (e) => resolve(e.data)));
  }, url);
  const left = await (await fresh).evaluate(() => {
    const scope = globalThis as unknown as Record<string, unknown>;
    return ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'WebTransport', 'importScripts', 'indexedDB', 'caches', 'BroadcastChannel', 'Worker'].filter((name) => scope[name] !== undefined);
  });
  expect(left).toEqual([]);
});

test('the 3D picture is eased while heavy work runs and comes back by itself', async ({ browser }) => {
  test.setTimeout(120_000);
  const context = await browser.newContext({ viewport: { width: 420, height: 800 }, deviceScaleFactor: 2, serviceWorkers: 'block' });
  const page = await context.newPage();
  const id = await create(page, 'Eased', 'Routed 4-layer example');
  // The export's worker is held back, so the job lasts as long as this test wants.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/project\.worker/, async (route) => {
    await held;
    await route.continue();
  });
  const go = (hash: string) => page.evaluate((h) => void (location.hash = h), hash);
  await go(`#p-${id}-board3d`);
  const board = page.getByTestId('board-view');
  await expect(board).toHaveAttribute('data-camera', /./, { timeout: 60_000 });
  const wide = () => board.locator('canvas').evaluate((c: HTMLCanvasElement) => c.width / c.clientWidth);
  await expect.poll(wide).toBeCloseTo(2, 1);
  const settings = () => page.evaluate(() => localStorage.getItem('circuitforge:settings'));
  await go(`#p-${id}`);
  await page.getByRole('button', { name: 'Export for KiCad' }).click();
  await go(`#p-${id}-board3d`);
  await expect(board).toHaveAttribute('data-eased', 'true', { timeout: 60_000 });
  await expect(board).toHaveAttribute('data-quality', 'full');
  await expect.poll(wide).toBeCloseTo(1, 1);
  await expect(page.locator('html')).toHaveAttribute('data-quality', 'reduced');
  await page.getByRole('button', { name: 'Top', exact: true }).click();
  await page.waitForTimeout(800);
  const camera = await board.getAttribute('data-camera');
  await board.locator('canvas').evaluate((c) => (c.dataset.same = 'yes'));
  const chosen = await settings();
  release();
  await expect(board).not.toHaveAttribute('data-eased', /./, { timeout: 60_000 });
  await expect.poll(wide).toBeCloseTo(2, 1);
  // The same picture went on: it was not started again, and the view did not move.
  await expect(board.locator('canvas')).toHaveAttribute('data-same', 'yes');
  expect(await board.getAttribute('data-camera')).toBe(camera);
  await expect(page.locator('html')).toHaveAttribute('data-quality', 'full');
  expect(await settings()).toBe(chosen);
  await context.close();
});

test('settings from 0.8.0 keep their meaning under the new profiles', async ({ page }) => {
  await page.goto('./icon.svg');
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('circuitforge', 3);
        open.onupgradeneeded = () => ['projects', 'summaries', 'checkpoints', 'settings', 'revisions', 'records', 'library', 'library_index', 'models'].forEach((s) => open.result.createObjectStore(s));
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction('settings', 'readwrite');
          tx.objectStore('settings').put({ units: 'mil', theme: 'light', performance: 'saver', education: { mode: 'off', overrides: {}, dismissed: [] } }, 'app');
          tx.oncomplete = () => (open.result.close(), resolve());
        };
      }),
  );
  await page.goto('./#preferences');
  await expect(page.getByRole('radio', { name: 'Performance' })).toBeChecked();
  await expect(page.getByTestId('budget')).toContainText('reduced rendering, up to 1 heavy job at once, background work paused');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.getByText('High Fidelity', { exact: true }).click();
  await expect(page.getByTestId('budget')).toContainText('full rendering');
  await page.reload();
  await expect(page.getByRole('radio', { name: 'High Fidelity' })).toBeChecked();
  await expect(page.getByRole('radio', { name: 'Mils' })).toBeChecked();
});

test('the checkpoint from before an upgrade is listed without opening the app again', async ({ page }) => {
  const file = JSON.parse(readFileSync('tests/fixtures/format6-project.cforge.json', 'utf8')) as { project: { id: string; name: string } };
  await page.goto('./icon.svg');
  await page.evaluate(
    (project) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('circuitforge', 3);
        open.onupgradeneeded = () => ['projects', 'summaries', 'checkpoints', 'settings', 'revisions', 'records', 'library', 'library_index', 'models'].forEach((s) => open.result.createObjectStore(s));
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction(['projects', 'summaries'], 'readwrite');
          tx.objectStore('projects').put(project, project.id);
          tx.objectStore('summaries').put({ id: project.id, name: project.name, description: '', createdAt: 1, updatedAt: 1, lastOpenedAt: 1, componentCount: 0, netCount: 0 }, project.id);
          tx.oncomplete = () => (open.result.close(), resolve());
        };
      }),
    file.project,
  );
  await page.goto(`./#p-${file.project.id}`);
  await expect(page.getByText('No checkpoints yet.')).toBeVisible();
  const name = page.getByLabel('Name', { exact: true });
  await name.fill('Changed in 0.8.1');
  await name.blur();
  await expect(page.getByText('Before upgrade to a newer format')).toBeVisible();
  await expect(page.getByText('No checkpoints yet.')).toHaveCount(0);
});

test('the performance test also works without internet', async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.goto('./#preferences');
  await expect(page.getByTestId('offline-status')).toContainText('opens without internet', { timeout: 60_000 });
  await page.reload();
  await context.setOffline(true);
  await page.goto('./#benchmark');
  await page.reload();
  await start(page, 'light').click();
  await expect(ending(page)).toHaveText('Complete.', { timeout: 90_000 });
  // The 3D files are only kept once a board was opened, so this part may be missing, and then it says so.
  await expect(result(page)).toHaveValue(/3D: one picture: (not measured|[\d.]+ m?s)/);
});
