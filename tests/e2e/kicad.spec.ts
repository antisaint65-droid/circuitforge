import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { readZip, writeZip } from '../../src/shared/kicad/zip';

/** Real KiCad projects through the real page: worker, database and downloads included. */
test.beforeEach(({ page }) => {
  page.on('pageerror', (error) => {
    throw error;
  });
});

const FOLDER = 'tests/fixtures/kicad';
const ECC = ['ecc83-pp.kicad_pro', 'ecc83-pp.kicad_sch', 'ecc83-pp.kicad_pcb'];
const file = (path: string) => new Uint8Array(readFileSync(`${FOLDER}/${path}`));
const go = (page: Page, hash: string) => page.evaluate((h) => void (location.hash = h), hash);
const dialog = (page: Page) => page.getByRole('dialog');
async function openImport(page: Page) {
  await page.goto('./#projects');
  await page.getByRole('button', { name: 'Import from KiCad' }).click();
}
const choose = (page: Page, files: string[] | { name: string; mimeType: string; buffer: Buffer }) => page.getByLabel('KiCad project files').setInputFiles(files);
const zipped = (files: Record<string, Uint8Array>) => ({ name: 'project.zip', mimeType: 'application/zip', buffer: Buffer.from(writeZip(Object.entries(files).map(([path, data]) => ({ path, data })), 0)) });
const download = async (page: Page, press: () => Promise<void>): Promise<Uint8Array> => {
  const [saved] = await Promise.all([page.waitForEvent('download'), press()]);
  return new Uint8Array(readFileSync(await saved.path()));
};

for (const folder of ['kicad6-ecc83', 'kicad10-ecc83']) {
  test(`${folder} is looked over, made into a project, and its originals are kept as they were`, async ({ page }) => {
    await openImport(page);
    await choose(page, ECC.map((f) => `${FOLDER}/${folder}/${f}`));
    await expect(dialog(page).getByRole('status')).toContainText('ecc83-pp: 1 sheet, 15 parts, 9 nets, 59 track pieces');
    await expect(page.getByTestId('kicad-notes')).toContainText('Left out');
    // Nothing exists until it is asked for.
    await expect(page.getByText('No projects on this device yet.')).toBeAttached();
    await dialog(page).getByRole('button', { name: 'Make the project' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'ecc83-pp' })).toBeVisible();
    const id = new URL(page.url()).hash.slice(3);
    await expect(page.getByText('This project came from 3 KiCad files')).toBeVisible();
    const originals = await readZip(await download(page, () => page.getByRole('button', { name: 'Save the originals' }).click()), () => true);
    if (!originals.ok) throw new Error(originals.error);
    expect(originals.value.map((f) => f.path).sort()).toEqual([...ECC].sort());
    for (const { path, data } of originals.value) expect(Buffer.from(data).equals(Buffer.from(file(`${folder}/${path}`)))).toBe(true);

    await go(page, `#p-${id}-schematic`);
    await expect(page.getByTestId('sheet').locator('[data-part]')).toHaveCount(17); // Three sections of the valve, and one of everything else.
    await expect(page.getByText('Not drawn yet')).toHaveCount(0);
    await go(page, `#p-${id}-board3d`);
    await expect(page.getByTestId('board-view')).toHaveAttribute('data-camera', /\d/, { timeout: 25_000 });
    await page.reload();
    await go(page, `#p-${id}`);
    await expect(page.getByText('This project came from 3 KiCad files')).toBeVisible();
  });
}

test('a zip with a sheet used twice opens, is edited, and goes out to KiCad again', async ({ page }) => {
  const folder = 'kicad7-complex_hierarchy';
  await openImport(page);
  await choose(page, zipped(Object.fromEntries(['complex_hierarchy.kicad_pro', 'complex_hierarchy.kicad_sch', 'ampli_ht.kicad_sch'].map((f) => [`amp/${f}`, file(`${folder}/${f}`)]))));
  await expect(dialog(page).getByRole('status')).toContainText('complex hierarchy: 3 sheets, 68 parts, 50 nets');
  await dialog(page).getByRole('button', { name: 'Make the project' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'complex hierarchy' })).toBeVisible();
  const id = new URL(page.url()).hash.slice(3);
  await go(page, `#p-${id}-schematic`);
  await page.getByRole('tab', { name: 'Sheets' }).click();
  await page.getByRole('button', { name: /^ampli_ht_horizontal/ }).click();
  await expect(page.getByTestId('sheet')).toHaveAttribute('aria-label', /^Sheet ampli_ht_horizontal/);
  await page.getByRole('tab', { name: 'Parts' }).click();
  await page.getByRole('button', { name: /^C12\b/ }).first().click();
  await page.getByRole('tab', { name: 'Inspect' }).click();
  await page.getByLabel('Value').fill('4k7');
  await page.getByLabel('Value').press('Enter');
  await expect(page.getByRole('banner').getByRole('status')).toHaveText('Saved');
  await go(page, `#p-${id}`);
  await page.getByRole('button', { name: 'Export for KiCad' }).click();
  await expect(dialog(page)).toContainText('found the same connections, pin by pin');
  const written = await readZip(await download(page, () => dialog(page).getByRole('button', { name: 'Save the .zip' }).click()), () => true);
  if (!written.ok) throw new Error(written.error);
  const text = (path: string) => new TextDecoder().decode(written.value.find((f) => f.path === path)!.data);
  expect(written.value.map((f) => f.path)).toEqual(expect.arrayContaining(['complex-hierarchy.kicad_pro', 'complex-hierarchy.kicad_sch', 'complex-hierarchy.kicad_sym', 'sym-lib-table']));
  expect(written.value.filter((f) => f.path.endsWith('.kicad_sch')).map((f) => text(f.path)).join()).toContain('"4k7"');
});

test('broken and hostile files change nothing', async ({ page }) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'New project' }).first().click();
  await dialog(page).getByLabel('Name').fill('Mine');
  await dialog(page).getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Mine' })).toBeVisible();
  await openImport(page);
  const cases: [{ name: string; mimeType: string; buffer: Buffer }, RegExp][] = [
    [{ name: 'x.zip', mimeType: 'application/zip', buffer: Buffer.from('not a zip at all, whatever its name says') }, /not a zip file/],
    [zipped({ '../../evil.kicad_sch': file('kicad10-ecc83/ecc83-pp.kicad_sch') }), /points outside the zip/],
    [zipped({ 'a.kicad_pro': new TextEncoder().encode('{}'), 'a.kicad_sch': file('kicad10-ecc83/ecc83-pp.kicad_sch').slice(0, 20_000) }), /a\.kicad_sch: /],
    [zipped({ 'a.kicad_sch': file('kicad7-complex_hierarchy/complex_hierarchy.kicad_sch') }), /ampli_ht\.kicad_sch, which was not chosen/],
    [{ name: 'old.sch', mimeType: 'text/plain', buffer: Buffer.from('EESchema Schematic File Version 4') }, /KiCad 5 project/],
    [{ name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from('x') }, /not a KiCad project file/],
  ];
  for (const [bad, message] of cases) {
    await choose(page, bad);
    await expect(dialog(page).getByRole('alert')).toContainText(message);
  }
  await dialog(page).getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('listitem').getByRole('link')).toHaveCount(1);
  await expect(page.getByRole('link', { name: /Mine/ })).toBeVisible();
});

test('a zip of several designs asks which one, and a netlist comes in undrawn', async ({ page }) => {
  await openImport(page);
  const one = (name: string) => ({ [`${name}/${name}.kicad_pro`]: new TextEncoder().encode('{}'), [`${name}/${name}.kicad_sch`]: file('kicad10-ecc83/ecc83-pp.kicad_sch') });
  await choose(page, zipped({ ...one('left'), ...one('right') }));
  await dialog(page).getByRole('button', { name: 'right/right' }).click();
  await expect(dialog(page).getByRole('status')).toContainText('right: 1 sheet, 15 parts');
  await dialog(page).getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Import from KiCad' }).click();
  const comp = (ref: string) => `(comp (ref "${ref}") (value "1k") (libsource (lib "Device") (part "R")))`;
  const node = (ref: string) => `(node (ref "${ref}") (pin "1") (pintype "passive"))`;
  await choose(page, { name: 'small.net', mimeType: 'text/plain', buffer: Buffer.from(`(export (version "E") (components ${comp('R1')} ${comp('R2')}) (nets (net (code "1") (name "/OUT") ${node('R1')} ${node('R2')})))`) });
  await dialog(page).getByRole('button', { name: 'Make the project' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'small' })).toBeVisible();
  const id = new URL(page.url()).hash.slice(3);
  await go(page, `#p-${id}-schematic`);
  await page.getByRole('button', { name: 'Draw all 2' }).click();
  await expect(page.locator('[data-pin="R1.1"]')).toHaveAttribute('data-net', 'OUT');
});

test('the KiCad screens fit a narrow phone @layout', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await openImport(page);
  await choose(page, ECC.map((f) => `${FOLDER}/kicad10-ecc83/${f}`));
  await expect(page.getByTestId('kicad-notes')).toBeVisible();
  expect(await dialog(page).evaluate((d) => d.scrollWidth - d.clientWidth)).toBe(0);
  await dialog(page).getByRole('button', { name: 'Make the project' }).click();
  await page.getByRole('button', { name: 'Export for KiCad' }).click();
  await expect(page.getByTestId('kicad-notes')).toBeVisible();
  expect(await dialog(page).evaluate((d) => d.scrollWidth - d.clientWidth)).toBe(0);
});
