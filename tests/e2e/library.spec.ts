import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { KICAD_FOOTPRINT, KICAD_SYMBOLS, makeGlb } from '../fixtures/library';

test.beforeEach(({ page }) => {
  page.on('pageerror', (error) => {
    throw error;
  });
});

const go = (page: Page, hash: string) => page.evaluate((h) => void (location.hash = h), hash);
const main = (page: Page) => page.locator('main');
const row = (page: Page, name: RegExp) => main(page).getByRole('link', { name });
const commit = async (page: Page, label: string | RegExp, value: string) => {
  const field = page.getByLabel(label, { exact: true }).last();
  await field.fill(value);
  await field.press('Enter');
};
const tab = (page: Page, name: string) => page.getByRole('group', { name: 'Parts of the entry' }).getByRole('button', { name }).click();
const file = (name: string, content: string | Uint8Array) => ({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(content) });

async function newProject(page: Page, name: string) {
  await page.goto('./');
  await page.getByRole('button', { name: 'New project' }).first().click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Name').fill(name);
  await form.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  return new URL(page.url()).hash.slice(3);
}

/** A two-pin fuse, made the way a person would. */
async function makePart(page: Page, name = 'Bench fuse') {
  await page.goto('./#studio-library');
  await page.getByRole('button', { name: 'New part' }).click();
  await commit(page, 'Name', name);
  await page.getByLabel('Category', { exact: true }).selectOption({ label: 'Protection devices' });
  await tab(page, 'Pins');
  await page.getByRole('button', { name: 'Type a list' }).click();
  await page.getByRole('textbox', { name: 'Pins' }).fill('1, A, passive\n2, B, passive');
  await page.getByRole('button', { name: 'Add 2 pins' }).click();
  await page.getByLabel('Source', { exact: true }).selectOption('user');
  await tab(page, 'Packages');
  await page.getByRole('button', { name: 'Add a package' }).click();
  await commit(page, 'Package name', '1206');
  await page.getByRole('button', { name: 'Make a footprint' }).click();
  await commit(page, 'Pad centre to centre', '3');
  await commit(page, 'Pad length, along the lead', '1.2');
  await commit(page, 'Pad width', '1.8');
  await page.getByRole('button', { name: 'Use this footprint' }).click();
  await expect(page.getByRole('img', { name: /Footprint 1206, 2 pads/ })).toBeVisible();
}

test('parts are found by name, value, category, filter and shelf', async ({ page }) => {
  await page.goto('./#studio-library');
  await expect(page.getByText('7 parts')).toBeVisible();
  const search = page.getByRole('searchbox');
  await search.fill('nand');
  await expect(row(page, /^SN74HC00/)).toBeVisible();
  await expect(page.getByText('1 part', { exact: true })).toBeVisible();
  await search.fill('225mA');
  await expect(row(page, /^NE555/)).toBeVisible();
  await search.fill('');
  await page.getByLabel('Category', { exact: true }).selectOption('resistors');
  await expect(page.getByText('2 parts')).toBeVisible();
  await page.getByLabel('Category', { exact: true }).selectOption('');

  await page.getByRole('button', { name: 'Filters' }).click();
  await page.getByLabel('Property', { exact: true }).selectOption('supply_voltage');
  await page.getByLabel(/Reaches at least/).fill('7');
  await page.getByRole('button', { name: 'Show parts' }).click();
  // 7 V is within the gate's absolute maximum, but not what its maker recommends.
  await expect(row(page, /^NE555/)).toBeVisible();
  await expect(row(page, /^SN74HC00/)).toBeHidden();
  await expect(page.getByText('do not state this property')).toBeVisible();
  await page.getByRole('button', { name: 'Filters, 1 in use' }).click();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await page.keyboard.press('Escape');

  await row(page, /^NE555/).click();
  await page.getByRole('button', { name: 'Star' }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Star' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('link', { name: 'All parts' }).click();
  await page.getByText('Starred', { exact: true }).click();
  await expect(page.getByText('1 part', { exact: true })).toBeVisible();
  await page.getByText('Recent', { exact: true }).click();
  await expect(row(page, /^NE555/)).toBeVisible();
});

test('a part page is honest about what it knows', async ({ page }) => {
  await page.goto('./#studio-library-part-cf-ti-ne555');
  await expect(page.getByTestId('trust')).toContainText('0 of 9 facts are manufacturer-verified');
  await expect(main(page)).toContainText('Supply voltageup to 18 V');
  await expect(main(page)).toContainText('4.5 V to 16 V');
  await expect(main(page)).toContainText('Not available');
  await expect(main(page)).toContainText('They cannot tell whether the pinout, footprint or ratings match the real part');
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeHidden();
  const link = page.getByRole('link', { name: 'NE555, SLFS022K' });
  await expect(link).toHaveAttribute('href', 'https://www.ti.com/lit/ds/symlink/ne555.pdf');
  await expect(link).toHaveAttribute('rel', /noopener noreferrer/);
  // Learning off removes the lessons and none of the warnings.
  await go(page, '#preferences');
  await page.locator('label', { hasText: /^Off$/ }).first().click();
  await go(page, '#studio-library-part-cf-ti-ne555');
  await expect(page.getByText('Maximum is not a target')).toBeHidden();
  await expect(page.getByText('Beyond this the part may be damaged')).toBeVisible();
  await expect(page.getByTestId('part-checks')).toBeVisible();
});

test('two parts are compared side by side', async ({ page }) => {
  await page.goto('./#studio-library');
  await page.getByLabel('Compare NE555').check();
  await expect(page.getByRole('button', { name: 'Compare', exact: true })).toBeDisabled();
  await page.getByLabel('Compare SN74HC00').check();
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  const table = page.getByRole('table');
  await expect(table.getByRole('row', { name: /^Supply voltage 4.5 V to 16 V 2 V to 6 V/ })).toBeVisible();
  await expect(table.getByRole('row', { name: /^Supply voltage up to 18 V -0.5 V to 7 V/ })).toBeVisible();
});

test('a part is made on a phone, published, edited into version 2, and deleted', async ({ page }) => {
  await makePart(page);
  await tab(page, 'Symbol');
  await expect(page.getByRole('img', { name: /Symbol .*, 2 pins/ })).toBeVisible();
  await tab(page, 'Ratings');
  await page.getByRole('button', { name: 'Add a rating' }).click();
  await page.getByLabel('Property', { exact: true }).selectOption('rated_current');
  await commit(page, 'Maximum', '500m');
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(main(page)).toContainText('Rated currentup to 500 mA');
  await tab(page, 'Publish');
  await page.getByRole('button', { name: 'Add to library' }).click();
  await expect(page).toHaveURL(/library-part-/);
  await expect(page.getByTestId('part-checks').getByRole('status')).toContainText('0 errors');
  const address = new URL(page.url()).hash;

  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await commit(page, 'Description', 'Slow blow');
  await tab(page, 'Publish');
  await commit(page, 'What changed', 'Added a description');
  await page.getByRole('button', { name: 'Publish version 2' }).click();
  await expect(main(page)).toContainText('Slow blow');
  await expect(main(page)).toContainText('Added a description');
  await page.getByRole('button', { name: 'Show version 1' }).click();
  await expect(page.getByText('You are looking at an older version')).toBeVisible();

  await page.reload();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('7 parts')).toBeVisible();
  await go(page, address);
  await expect(page.getByText('This part is not in your library')).toBeVisible();
});

test('an unfinished part survives closing the page at once', async ({ page, context }) => {
  await makePart(page, 'Half fuse');
  await page.close();
  const again = await context.newPage();
  await again.goto('./#hub');
  await again.getByRole('link', { name: 'Continue Half fuse' }).click();
  await tab(again, 'Packages');
  await expect(again.getByRole('img', { name: /Footprint 1206, 2 pads/ })).toBeVisible();
});

test('mistakes are explained and block publishing', async ({ page }) => {
  await makePart(page);
  await tab(page, 'Pins');
  await page.getByRole('button', { name: 'Add a pin' }).click();
  await commit(page, 'Name', 'C');
  await page.getByRole('button', { name: 'Done' }).click();
  await tab(page, 'Publish');
  await expect(page.getByText('1206: no pad for pin 3.')).toBeVisible();
  await expect(page.getByText('Correct the pin or pad number, or state which pad the pin uses in this package.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Fix the errors to publish' })).toBeDisabled();
});

test('only a named person with a named page makes a figure verified, and editing it takes that away', async ({ page }) => {
  await makePart(page);
  await tab(page, 'Ratings');
  await page.getByRole('button', { name: 'Add a rating' }).click();
  await commit(page, 'Maximum', '63');
  await page.getByLabel('Source', { exact: true }).selectOption('manufacturer');
  await expect(page.getByRole('button', { name: 'Mark as verified' })).toBeHidden();
  await commit(page, 'Document, with its number', 'Fuse sheet 12');
  await commit(page, 'Page, section or table', 'Page 2');
  await expect(page.getByRole('button', { name: 'Mark as verified' })).toBeDisabled();
  await page.getByLabel('I compared this with that page').check();
  await page.getByLabel('Your name').fill('Shaun');
  await page.getByRole('button', { name: 'Mark as verified' }).click();
  await expect(page.getByRole('dialog').getByText('Manufacturer-verified')).toBeVisible();
  await commit(page, 'Maximum', '32');
  await expect(page.getByRole('dialog').getByText('Manufacturer data, not checked')).toBeVisible();
});

test('KiCad files are reviewed, added together, and found again after a restart', async ({ page }) => {
  await page.goto('./#studio-library-import');
  await page.getByLabel('Library files').setInputFiles([file('gates.kicad_sym', KICAD_SYMBOLS), file('SOIC-14.kicad_mod', KICAD_FOOTPRINT)]);
  await expect(page.getByRole('heading', { name: 'Review the import' })).toBeVisible();
  await expect(main(page)).toContainText('4 items can be added');
  await page.getByText(/notes about what was changed or left out/).click();
  await expect(main(page)).toContainText('it is a power label, not a part');
  await expect(main(page)).toContainText('SOIC-14.step');
  await page.getByLabel('Category for 3 parts without one').selectOption('logic-timing');
  await page.getByRole('button', { name: 'Add 4 items' }).click();
  await expect(page).toHaveURL(/#studio-library$/);
  await expect(page.getByText('3 parts', { exact: true })).toBeVisible();
  await page.reload();
  await page.getByText('Mine', { exact: true }).click();
  await row(page, /^HC00/).click();
  await expect(main(page)).toContainText('Imported from KiCad');
  await expect(main(page)).toContainText('Logic and timing ICs');
  await expect(page.getByRole('img', { name: 'Footprint SOIC-14, 14 pads' })).toBeVisible();
  await expect(page.getByTestId('trust')).toContainText('third-party data');
});

test('a damaged file changes nothing and says why', async ({ page }) => {
  await page.goto('./#studio-library-import');
  await page.getByLabel('Library files').setInputFiles([file('broken.kicad_sym', '(kicad_symbol_lib (symbol "A"'), file('evil.json', '{"kind":"circuitforge-library","formatVersion":1,"parts":[{"definition":{"name":"<img src=x onerror=alert(1)>"}}]}')]);
  await expect(main(page)).toContainText('The file ends before its last bracket is closed');
  await expect(main(page)).toContainText('<img src=x onerror=alert(1)>');
  await expect(main(page).locator('img')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Add/ })).toBeDisabled();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('link', { name: 'All parts' }).click();
  await expect(page.getByText('7 parts')).toBeVisible();
});

test('imports are read in a worker that stops afterwards', async ({ page }) => {
  await page.goto('./#studio-library-import');
  await page.waitForTimeout(100);
  const before = page.workers().length;
  const started = page.waitForEvent('worker', (w) => w.url().includes('import'));
  await page.getByLabel('Library files').setInputFiles(file('gates.kicad_sym', KICAD_SYMBOLS));
  await started;
  await expect(page.getByRole('heading', { name: 'Review the import' })).toBeVisible();
  await expect.poll(() => page.workers().length).toBe(before);
});

test('an exported library comes back whole on another device', async ({ page, browser }) => {
  await makePart(page);
  await tab(page, 'Publish');
  await page.getByRole('button', { name: 'Add to library' }).click();
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByRole('button', { name: 'CircuitForge library' }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save Bench-fuse.cflib.json' }).click();
  const text = readFileSync(await (await download).path(), 'utf8');

  const other = await (await browser.newContext()).newPage();
  await other.goto(`${new URL('./', page.url()).href}#studio-library-import`);
  await other.getByLabel('Library files').setInputFiles(file('Bench-fuse.cflib.json', text));
  await other.getByRole('button', { name: 'Add 1 item' }).click();
  await row(other, /^Bench fuse/).click();
  await expect(other.getByRole('img', { name: /Footprint 1206, 2 pads/ })).toBeVisible();
  await other.context().close();
});

test('a 3D model is checked, shown only on request, and STEP is never pretended', async ({ page }) => {
  await makePart(page);
  const attach = page.getByLabel('3D model file');
  await attach.setInputFiles(file('fake.glb', '<script>alert(1)</script>'));
  await expect(page.getByRole('alert')).toContainText('not a GLB, GLTF or STEP file');
  await attach.setInputFiles(file('body.glb', makeGlb()));
  await expect(page.getByText('The model is 4 × 2 × 1 mm.')).toBeVisible();
  await expect(page.locator('canvas')).toHaveCount(0);
  await page.getByRole('button', { name: 'Show in 3D' }).click();
  await expect(page.locator('canvas')).toBeVisible();
  // Something was really drawn: more than the background and the pads.
  const colours = () => page.locator('canvas').evaluate((c: HTMLCanvasElement) => {
    const { data } = c.getContext('2d')!.getImageData(0, 0, c.width, c.height);
    const seen = new Set<string>();
    for (let i = 0; i < data.length; i += 4) seen.add(`${data[i]},${data[i + 1]},${data[i + 2]}`);
    return seen.size;
  });
  await expect.poll(colours).toBeGreaterThan(3);
  await attach.setInputFiles(file('body.step', "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;"));
  await expect(page.getByText('This is a STEP file. It is stored, but showing it needs a converter')).toBeVisible();
  await expect(page.locator('canvas')).toHaveCount(1);
});

test('a project gets its own copy, and a newer version comes in only when asked', async ({ page }) => {
  await makePart(page);
  await tab(page, 'Publish');
  await page.getByRole('button', { name: 'Add to library' }).click();
  await expect(page).toHaveURL(/library-part-/);
  const part = new URL(page.url()).hash.replace('#studio-library-', '');
  const project = await newProject(page, 'Supply');
  await go(page, `#p-${project}-library-${part}`);
  const panel = page.getByTestId('in-project');
  await expect(panel).toContainText('Not used in Supply');
  await panel.getByRole('button', { name: 'Add to project' }).click();
  await expect(panel).toContainText('Supply has version 1, not placed yet');
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await commit(page, 'Description', 'Newer');
  await tab(page, 'Publish');
  await page.getByRole('button', { name: 'Publish version 2' }).click();
  await expect(panel).toContainText('Supply has version 1');
  await panel.getByRole('button', { name: 'Review the change to version 2' }).click();
  await expect(page.getByRole('dialog')).toContainText('No placed part is affected');
  await page.getByRole('button', { name: 'Use version 2' }).click();
  await expect(panel).toContainText('Supply has version 2');
  await expect(page.getByRole('banner').getByRole('status')).toHaveText('Saved');
  await go(page, `#p-${project}-revisions`);
  await expect(main(page)).toContainText('Bench fuse, version 1 to 2');
});

test('the library works without internet', async ({ page, context }) => {
  await page.goto('./#studio-library');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await context.setOffline(true);
  await page.reload();
  await expect(row(page, /^NE555/)).toBeVisible();
  await go(page, '#studio-library-import');
  await page.getByLabel('Library files').setInputFiles(file('gates.kicad_sym', KICAD_SYMBOLS));
  await expect(page.getByRole('heading', { name: 'Review the import' })).toBeVisible();
  await context.setOffline(false);
});

test('every form fits the narrowest phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const dialog = page.getByRole('dialog');
  const fits = async (what: string) => {
    await expect(dialog).toBeVisible();
    const over = await dialog.evaluate((d) => {
      const right = d.getBoundingClientRect().right;
      return { sideways: d.scrollWidth - d.clientWidth, outside: [...d.querySelectorAll<HTMLElement>('input:not(.sr-only), select, button, textarea')].filter((e) => e.offsetParent !== null && e.getBoundingClientRect().right > right + 0.5).length };
    });
    expect([what, over]).toEqual([what, { sideways: 0, outside: 0 }]);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  };
  await makePart(page);
  await page.getByRole('button', { name: 'Make a footprint' }).click();
  await fits('footprint maker');
  await page.getByRole('button', { name: 'Use one from the library' }).click();
  await fits('shape list');
  await page.getByRole('button', { name: 'Match pins to pads' }).click();
  await fits('pin to pad');
  await main(page).getByRole('button', { name: /^1.*mm/ }).click();
  await dialog.getByLabel('Kind', { exact: true }).selectOption('through_hole');
  await fits('pad');
  await page.getByRole('button', { name: 'Add shape' }).click();
  await fits('shape');
  await tab(page, 'Pins');
  await main(page).getByRole('button', { name: /^1/ }).click();
  await fits('pin');
  await tab(page, 'Ratings');
  await page.getByRole('button', { name: 'Add a rating' }).click();
  await dialog.getByLabel('Source', { exact: true }).selectOption('manufacturer');
  await fits('rating');
  await go(page, '#studio-library');
  await page.getByRole('button', { name: 'Filters' }).click();
  await dialog.getByLabel('Property', { exact: true }).selectOption('thermal_resistance_ja');
  await fits('filters');
  await page.getByRole('button', { name: /^Filters/ }).click();
  await dialog.getByRole('button', { name: 'Clear filters' }).click();
  await page.keyboard.press('Escape');
  await page.getByLabel('Compare NE555').check();
  await page.getByLabel('Compare SN74HC00').check();
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  expect((await page.getByRole('rowheader', { name: 'Maker' }).boundingBox())!.width).toBeGreaterThan(100);
});

test('every library page fits every screen, and every control can be tapped @layout', async ({ page }) => {
  await makePart(page, 'A part with a name long enough to cause trouble on a phone');
  const draft = new URL(page.url()).hash;
  const pages = ['#studio-library', '#studio-library-part-cf-ti-sn74hc00', '#studio-library-import', '#studio-library-shapes', '#studio-library-categories', draft];
  for (const [width, height] of [[320, 568], [384, 824], [824, 384], [768, 1024], [1280, 800]] as const) {
    await page.setViewportSize({ width, height });
    for (const hash of pages) {
      await go(page, hash);
      await expect(main(page).getByRole('heading', { level: 1 })).toBeVisible();
      await page.waitForTimeout(60);
      const tabs = hash === draft ? ['Basics', 'Pins', 'Symbol', 'Packages', 'Ratings', 'Publish'] : [''];
      for (const name of tabs) {
        if (name) await tab(page, name);
        const found = await page.evaluate(() => {
          const scroller = document.querySelector('main')!;
          const shown = (e: HTMLElement) => e.offsetParent !== null && !e.closest('.sr-only') && !e.classList.contains('sr-only');
          const small = [...scroller.querySelectorAll<HTMLElement>('button, select, summary, input:not([type=radio]):not([type=checkbox])')].filter((e) => shown(e) && e.getBoundingClientRect().height < 43.5).map((e) => e.textContent || e.tagName);
          return { sideways: scroller.scrollWidth - scroller.clientWidth, behind: document.documentElement.scrollHeight - innerHeight, small };
        });
        expect([width, hash, name, found]).toEqual([width, hash, name, { sideways: 0, behind: 0, small: [] }]);
      }
    }
  }
});
