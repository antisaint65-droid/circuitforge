import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';

/** What only a real browser can show: IndexedDB rollback, upgrades of stored data, damaged records. */

const PHASE_1 = JSON.parse(readFileSync('tests/fixtures/phase1-project.cforge.json', 'utf8')).project;

async function readStore(page: Page, store: string): Promise<Record<string, unknown>[]> {
  return page.evaluate(
    (name) =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open('circuitforge');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const all = open.result.transaction(name).objectStore(name).getAll();
          all.onsuccess = () => {
            open.result.close();
            resolve(all.result);
          };
        };
      }),
    store,
  );
}
/** Plants a record the way an older or broken version could have left it. */
async function plant(page: Page, project: Record<string, unknown>) {
  await page.goto('./');
  await expect(page.locator('main')).not.toBeEmpty();
  await page.evaluate(
    (doc) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('circuitforge');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction(['projects', 'summaries'], 'readwrite');
          tx.objectStore('projects').put(doc, String(doc.id));
          tx.objectStore('summaries').put(
            { id: doc.id, name: doc.name, description: '', createdAt: 1, updatedAt: 1, lastOpenedAt: 1, componentCount: 3, netCount: 3 },
            String(doc.id),
          );
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
        };
      }),
    project,
  );
  await page.reload();
}
const nameField = (page: Page) => page.getByRole('textbox', { name: 'Name' });
const rename = async (page: Page, name: string) => {
  await nameField(page).fill(name);
  await nameField(page).press('Enter');
};

test('a project stored by Phase 1 opens, saves, and keeps its original', async ({ page }) => {
  await plant(page, PHASE_1);
  await page.getByRole('link', { name: /Current project Phase 1 lamp/ }).click();
  // Its one track lies on the board's edge. Nothing looked there before 0.8.0.
  await expect(page.getByTestId('checks').getByRole('status')).toHaveText('1 error, 0 warnings, 1 note');
  await expect(page.getByTestId('checks')).toContainText('A LED_A track crosses the board edge.');
  expect((await readStore(page, 'projects'))[0]).toEqual(PHASE_1);

  await rename(page, 'Upgraded lamp');
  await expect(page.getByRole('banner').getByRole('status')).toHaveText('Saved');
  const [stored] = await readStore(page, 'projects');
  expect([stored!.formatVersion, stored!.name, stored!.pcb]).toEqual([7, 'Upgraded lamp', PHASE_1.pcb]);
  await page.reload();
  await page.getByRole('button', { name: 'Restore Before upgrade to a newer format' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Phase 1 lamp' })).toBeVisible();
});

test('a failed write leaves the stored project whole, and the edit is not lost', async ({ page }) => {
  await plant(page, PHASE_1);
  await page.goto(`./#p-${PHASE_1.id}`);
  await rename(page, 'Before failure');
  await expect(page.getByRole('banner').getByRole('status')).toHaveText('Saved');
  const before = [await readStore(page, 'projects'), await readStore(page, 'summaries')];

  // The project record is written first, then its summary fails.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    Object.assign(window, { restorePut: () => (IDBObjectStore.prototype.put = put) });
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'summaries') throw new DOMException('full', 'QuotaExceededError');
      return put.apply(this, args);
    };
  });
  await rename(page, 'After failure');
  await expect(page.getByRole('alert')).toContainText('out of storage space');
  expect([await readStore(page, 'projects'), await readStore(page, 'summaries')]).toEqual(before);
  await expect(page.getByRole('heading', { level: 1, name: 'After failure' })).toBeVisible();

  await page.evaluate(() => (window as unknown as { restorePut(): void }).restorePut());
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('banner').getByRole('status')).toHaveText('Saved');
  expect((await readStore(page, 'projects'))[0]!.name).toBe('After failure');
});

test('a damaged project explains itself and its data can be rescued', async ({ page }) => {
  await plant(page, { ...PHASE_1, components: 'lost' });
  await expect(page.getByRole('alert')).toContainText('could not be opened. The project data is damaged: components');
  await page.getByRole('link', { name: 'See what you can do' }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save its raw data' }).click();
  expect(JSON.parse(readFileSync(await (await download).path(), 'utf8')).components).toBe('lost');
  expect((await readStore(page, 'projects'))[0]!.components).toBe('lost');
});

test('a backup from a newer app, or with unknown parts, is refused without changes', async ({ page }) => {
  await page.goto('./#projects');
  const offer = (project: object) =>
    page.getByLabel('Project backup file').setInputFiles({
      name: 'x.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ kind: 'circuitforge-project', project })),
    });
  await offer({ ...PHASE_1, formatVersion: 99 });
  await expect(page.getByRole('alert')).toContainText('newer version of CircuitForge');
  await offer({ ...PHASE_1, surprise: true });
  await expect(page.getByRole('alert')).toContainText('surprise');
  expect(await readStore(page, 'projects')).toEqual([]);
});

test('voltage screening stays visible, explained and honest with learning off', async ({ page }) => {
  const project = structuredClone(PHASE_1);
  project.connectivity.nets[0].nominalVoltage = 170;
  await plant(page, project);
  await page.goto('./#preferences');
  await page.locator('label', { hasText: /^Off$/ }).first().click();
  await page.goto(`./#p-${PHASE_1.id}`);
  const checks = page.getByTestId('checks');
  await expect(checks).toContainText('+5V is 170 V, high enough to injure');
  await expect(checks).toContainText('Warning · Safety · Recommendation');
  await expect(checks).toContainText('not shown to be safe');
  await expect(checks).toContainText('Passing them does not show that a design is safe');
  // Ways to the spot stay. Lessons do not.
  await expect(checks.getByRole('button', { name: /^Show on/ }).first()).toBeVisible();
  await expect(checks.getByRole('button').and(page.locator(':not([aria-label^="Show on"])'))).toHaveCount(0);
});
