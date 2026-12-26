import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';

const STUDIOS = ['Schematic', '3D Studio', 'Test Bench', 'Firmware', 'Library', 'Mechanical'];

async function createProject(page: Page, name: string, example = true) {
  await page.goto('./');
  await page.getByRole('button', { name: 'New project' }).first().click();
  await page.getByLabel('Name').fill(name);
  if (example) await page.getByText('LED indicator example').last().click();
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
}
const tab = (page: Page, name: string) => page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name });
const saved = (page: Page) => expect(page.getByRole('banner').getByRole('status')).toHaveText('Saved');

test.beforeEach(({ page }) => {
  // Any uncaught error fails the test that caused it.
  page.on('pageerror', (error) => {
    throw error;
  });
});

test('a project and its edits survive a reload', async ({ page }) => {
  await createProject(page, 'Desk lamp');
  await page.getByRole('textbox', { name: 'Name' }).fill('Desk lamp v2');
  await page.getByRole('textbox', { name: 'Name' }).press('Enter');
  await page.getByText('4 layers').click();
  await saved(page);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Desk lamp v2' })).toBeVisible();
  await expect(page.getByRole('radio', { name: '4 layers' })).toBeChecked();
  await tab(page, 'Hub').click();
  await expect(page.getByRole('link', { name: /Current project Desk lamp v2/ })).toBeVisible();
});

test('every studio opens with the same project, and those not built yet say so', async ({ page }) => {
  await createProject(page, 'Shared');
  await tab(page, 'Hub').click();
  for (const name of STUDIOS) {
    await page.getByRole('navigation', { name: 'Studios' }).getByText(name, { exact: true }).click();
    if (name === 'Library') {
      await expect(page.getByRole('button', { name: 'New part' })).toBeVisible();
      await expect(page.getByText('In this project').first()).toBeVisible();
      await expect(page.getByText('Placeholder')).toBeHidden();
    } else if (name === '3D Studio') {
      // The example's three parts, waiting to be placed.
      await expect(page.getByRole('heading', { name: 'Not on the board yet' })).toBeVisible();
      await expect(page.getByText('330 Ω')).toBeVisible();
      await expect(page.getByText('Placeholder')).toBeHidden();
    } else if (name === 'Schematic') {
      // The example's three parts, connected but never drawn.
      await expect(page.getByRole('heading', { name: 'Not drawn yet' })).toBeVisible();
      await expect(page.getByText('330 Ω')).toBeVisible();
      await expect(page.getByText('Placeholder')).toBeHidden();
    } else {
      await expect(page.getByText('Placeholder: this studio is not built yet')).toBeVisible();
      await page.getByText('Project data').click();
      await expect(page.getByText('3 components')).toBeVisible();
    }
    await tab(page, 'Hub').click();
  }
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1, name: 'CircuitForge Mechanical Studio' })).toBeVisible();
});

test('the Hub draws a visible trace to each studio', async ({ page }) => {
  await page.goto('./');
  const traces = page.getByRole('navigation', { name: 'Studios' }).locator('svg path[stroke-width="3"]');
  await expect(traces).toHaveCount(6);
  expect(await traces.first().evaluate((path) => getComputedStyle(path).stroke)).toMatch(/^rgb/);
});

test('studios explain themselves when no project is open', async ({ page }) => {
  await page.goto('./#studio-schematic');
  await expect(page.getByText('No project is open.')).toBeVisible();
  await page.goto('./#studio-library');
  await expect(page.getByRole('link', { name: /^NE555/ })).toBeVisible();
  await expect(page.getByText('No project is open.')).toBeHidden();
});

test('learning modes change lessons and never hide engineering findings', async ({ page }) => {
  await createProject(page, 'Modes');
  const finding = page.getByText('The board shape has not been drawn yet.');
  const lesson = page.getByText('The outline tells the factory where to cut.');
  await expect(finding).toBeVisible();
  await expect(lesson).toBeVisible();

  await tab(page, 'Settings').click();
  await page.getByText('On demand', { exact: true }).first().click();
  await page.goBack();
  await expect(finding).toBeVisible();
  await expect(lesson).toBeHidden();
  await page.getByRole('button', { name: 'Board shape' }).click();
  await expect(lesson).toBeVisible();

  await tab(page, 'Settings').click();
  await page.locator('label', { hasText: /^Off$/ }).first().click();
  await page.getByLabel('Firmware').selectOption('guided');
  await page.reload();
  await expect(page.getByRole('radio', { name: 'Off' })).toBeChecked();
  await tab(page, 'Hub').click();
  await page.getByRole('link', { name: /Current project/ }).click();
  await expect(finding).toBeVisible();
  await expect(page.getByRole('button', { name: 'Board shape' })).toBeHidden();
  await page.getByRole('link', { name: /Firmware/ }).click();
  await expect(page.getByText('Firmware meets the schematic')).toBeVisible();
  await page.getByRole('navigation', { name: 'Switch studio' }).getByText('Schematic').click();
  await expect(page.getByRole('tablist', { name: 'Schematic tools' })).toBeVisible();
  await expect(page.getByText('What a schematic is for')).toBeHidden();
});

test('checks run in a web worker', async ({ page }) => {
  const worker = page.waitForEvent('worker');
  await createProject(page, 'Worker');
  expect((await worker).url()).toContain('validation');
  await expect(page.getByTestId('checks').getByRole('status')).toHaveText('0 errors, 0 warnings, 1 note');
});

test('a checkpoint restores earlier work', async ({ page }) => {
  await createProject(page, 'Original');
  await page.getByRole('button', { name: 'Save checkpoint' }).click();
  await expect(page.getByText('Checkpoint 1')).toBeVisible();
  await page.getByRole('textbox', { name: 'Name' }).fill('Broken');
  await page.getByRole('textbox', { name: 'Name' }).press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Broken' })).toBeVisible();
  await page.getByRole('button', { name: 'Restore Checkpoint 1' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Original' })).toBeVisible();
  await expect(page.getByText('Before restoring "Checkpoint 1"')).toBeVisible();
});

test('a backup restores a deleted project, and a bad file is refused', async ({ page }) => {
  await createProject(page, 'Keep me');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save a backup file' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('Keep-me.cforge.json');
  const buffer = readFileSync(await file.path());

  await page.getByRole('button', { name: 'Delete project' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete project' }).click();
  await expect(page.getByText('No projects on this device yet.')).toBeVisible();

  const picker = page.getByLabel('Project backup file');
  await picker.setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('{}') });
  await expect(page.getByRole('alert')).toHaveText('That file is not a CircuitForge project file.');
  await picker.setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer });
  await expect(page.getByRole('heading', { level: 1, name: 'Keep me' })).toBeVisible();
});

test('two tabs cannot overwrite each other', async ({ page, context }) => {
  await createProject(page, 'Tabs');
  const other = await context.newPage();
  await other.goto(page.url());
  const rename = async (p: Page, name: string) => {
    await p.getByRole('textbox', { name: 'Name' }).fill(name);
    await p.getByRole('textbox', { name: 'Name' }).press('Enter');
  };
  await rename(page, 'From first');
  await saved(page);
  await rename(other, 'From second');
  await expect(other.getByText('changed in another tab')).toBeVisible();
  await other.getByRole('button', { name: 'Keep mine as a copy' }).click();
  await expect(other.getByRole('heading', { level: 1, name: 'From second (my version)' })).toBeVisible();
  await tab(other, 'Projects').click();
  await expect(other.getByText('From first')).toBeVisible();
});

test('design rules follow the chosen unit and reject nonsense', async ({ page }) => {
  await createProject(page, 'Units');
  const field = page.getByLabel('Minimum clearance');
  await expect(field).toHaveValue('0.15');
  await page.getByLabel('Units', { exact: true }).selectOption('mil');
  await expect(field).toHaveValue('5.9055');
  await field.fill('8');
  await field.press('Enter');
  await page.getByLabel('Units', { exact: true }).selectOption('mm');
  await expect(field).toHaveValue('0.2032');
  await field.fill('thin');
  await field.press('Enter');
  await expect(page.getByText('Enter a number above zero, in mm.')).toBeVisible();
});

test('the app opens and keeps its data offline', async ({ page, context }) => {
  await createProject(page, 'Offline');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Offline' })).toBeVisible();
  await page.getByRole('link', { name: /Mechanical/ }).click();
  await expect(page.getByText('Placeholder')).toBeVisible();
});

test('nothing overflows sideways @layout', async ({ page }) => {
  await createProject(page, 'A project with quite a long name for a small screen');
  const hashes = [new URL(page.url()).hash, '#hub', '#projects', '#preferences', '#studio-testbench'];
  for (const width of [320, 384, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    for (const hash of hashes) {
      await page.goto(`./${hash}`);
      await expect(page.locator('main')).not.toBeEmpty();
      const overflow = await page.evaluate(() => {
        const main = document.querySelector('main')!;
        return Math.max(document.documentElement.scrollWidth - window.innerWidth, main.scrollWidth - main.clientWidth);
      });
      expect(overflow, `${hash} at ${width}px`).toBeLessThanOrEqual(0);
    }
  }
});
