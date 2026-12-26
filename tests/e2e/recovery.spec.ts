import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';

/** Closing at the worst moment, and moving between versions of the database. Only a real browser shows these. */

async function createProject(page: Page, name: string) {
  await page.goto('./');
  await page.getByRole('button', { name: 'New project' }).first().click();
  await page.getByLabel('Name').fill(name);
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
}
const rename = async (page: Page, name: string) => {
  await page.getByRole('textbox', { name: 'Name' }).fill(name);
  await page.getByRole('textbox', { name: 'Name' }).press('Enter');
};
/** Makes every database write hang, as if the page closed before it could finish. */
const stallWrites = (page: Page) =>
  page.evaluate(() => {
    IDBObjectStore.prototype.put = function () {
      return {} as IDBRequest<IDBValidKey>;
    };
  });

test('an edit survives closing before the database has it', async ({ page }) => {
  await createProject(page, 'Before');
  await expect(page.getByRole('banner').getByRole('status')).toHaveText('Saved');
  await stallWrites(page);
  await rename(page, 'Typed just before closing');
  await expect(page.getByRole('heading', { level: 1, name: 'Typed just before closing' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Typed just before closing' })).toBeVisible();
  await expect(page.getByRole('banner').getByRole('status')).toHaveText('Saved');
  await expect(page.getByText('Unsaved work on')).toBeHidden();
});

test('a settings change survives closing before the database has it', async ({ page }) => {
  await page.goto('./#preferences');
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  await stallWrites(page);
  await page.getByLabel('Firmware').selectOption('off');
  await page.reload();
  await expect(page.getByLabel('Firmware')).toHaveValue('off');
});

test('unsaved work from a closed tab is offered, not forced over newer work', async ({ page, context }) => {
  await createProject(page, 'Shared');
  const other = await context.newPage();
  await other.goto(page.url());
  await rename(page, 'First tab');
  await expect(page.getByRole('banner').getByRole('status')).toHaveText('Saved');
  await rename(other, 'Second tab');
  await expect(other.getByText('changed in another tab')).toBeVisible();

  // While that tab is open, its work is its own business.
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'First tab' })).toBeVisible();
  await expect(page.getByText('Unsaved work on')).toBeHidden();

  await other.close();
  await page.reload();
  await expect(page.getByText('Unsaved work on Second tab was found')).toBeVisible();
  await page.getByRole('button', { name: 'Open it as a copy' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Second tab (recovered)' })).toBeVisible();
  await expect(page.getByText('Unsaved work on')).toBeHidden();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Projects' }).click();
  await expect(page.getByRole('link', { name: /First tab/ })).toBeVisible();
});

test('a database made by version 0.2.0 is upgraded with its projects', async ({ page }) => {
  const project = JSON.parse(readFileSync('tests/fixtures/format2-project.cforge.json', 'utf8')).project;
  // Built on a page of the same origin that does not run the app.
  await page.goto('./icon.svg');
  await page.evaluate(
    (doc) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('circuitforge', 1);
        open.onerror = () => reject(open.error);
        open.onupgradeneeded = () => {
          for (const store of ['projects', 'summaries', 'checkpoints', 'settings']) open.result.createObjectStore(store);
        };
        open.onsuccess = () => {
          const tx = open.result.transaction(['projects', 'summaries', 'settings'], 'readwrite');
          tx.objectStore('projects').put(doc, doc.id);
          tx.objectStore('summaries').put(
            { id: doc.id, name: doc.name, description: '', createdAt: 1, updatedAt: 1, lastOpenedAt: 1, componentCount: 3, netCount: 3 },
            doc.id,
          );
          tx.objectStore('settings').put({ units: 'mil', education: { mode: 'off', overrides: {}, dismissed: [] } }, 'app');
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
        };
      }),
    project,
  );
  await page.goto(`./#p-${project.id}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Version 0.2 lamp' })).toBeVisible();
  await expect(page.getByLabel('Units')).toContainText('Same as app (mil)');
  await rename(page, 'Upgraded');
  await expect(page.getByRole('banner').getByRole('status')).toHaveText('Saved');
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Upgraded' })).toBeVisible();
  await expect(page.getByText('Before upgrade to a newer format')).toBeVisible();
});

test('a database from a newer version is left alone, with an explanation', async ({ page }) => {
  await page.goto('./icon.svg');
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const open = indexedDB.open('circuitforge', 99);
        open.onsuccess = () => {
          open.result.close();
          resolve();
        };
      }),
  );
  await page.goto('./');
  await expect(page.getByRole('alert')).toHaveText('CircuitForge was updated in another tab. Reload this page.');
});
