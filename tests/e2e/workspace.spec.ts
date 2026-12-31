import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';

const STUDIO_IDS = ['schematic', 'board3d', 'testbench', 'firmware', 'library', 'mechanical'];
const PHASE_1 = JSON.parse(readFileSync('tests/fixtures/phase1-project.cforge.json', 'utf8'));

async function createProject(page: Page, name: string, template = 'LED indicator example') {
  await page.goto('./');
  await page.getByRole('button', { name: 'New project' }).first().click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Name').fill(name);
  await form.getByText(template, { exact: true }).click();
  await form.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  return new URL(page.url()).hash.slice(3);
}
const go = (page: Page, hash: string) => page.evaluate((h) => void (location.hash = h), hash);
const workspace = (page: Page) => page.getByRole('region', { name: 'Project workspace' });
const openPanel = (page: Page) => workspace(page).getByRole('button', { name: 'Project panel' }).click();
const facts = (page: Page) => page.getByTestId('workspace-facts');
const saved = (page: Page) => expect(page.getByRole('banner').getByRole('status')).toHaveText('Saved');
const rename = async (page: Page, name: string) => {
  await page.getByRole('textbox', { name: 'Name' }).fill(name);
  await page.getByRole('textbox', { name: 'Name' }).press('Enter');
};

test.beforeEach(({ page }) => {
  page.on('pageerror', (error) => {
    throw error;
  });
});

test('every dashboard action does something real', async ({ page }) => {
  await page.goto('./');
  await expect(page.getByText('Open a project first')).toBeVisible();
  await page.getByRole('button', { name: /Power input example/ }).click();
  await expect(page.getByRole('dialog').getByRole('radio', { name: /Power input example/ })).toBeChecked();
  await page.getByRole('dialog').getByLabel('Name').fill('Supply');
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByText('Parts (2)').click();
  await expect(page.getByText('Capacitor, 100 nF')).toBeVisible();

  const main = page.locator('main');
  await go(page, '#hub');
  await main.getByRole('link', { name: 'Open project' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Projects' })).toBeVisible();
  await page.goBack();
  await main.getByRole('link', { name: 'Revisions', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Revisions' })).toBeVisible();
  await page.goBack();
  await main.getByRole('link', { name: 'Search' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Search' })).toBeVisible();
  await page.goBack();
  await main.getByRole('link', { name: 'Open the library' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'CircuitForge Component Library' })).toBeVisible();
});

test('search finds real data and leads to it', async ({ page }) => {
  await createProject(page, 'Desk lamp');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Search' }).click();
  const box = page.getByRole('searchbox');
  await box.fill('330');
  await expect(page.getByRole('link', { name: /R1 Resistor, 330 Ω/ })).toBeVisible();
  await box.fill('zebra');
  await expect(page.getByText('Nothing matches "zebra".')).toBeVisible();
  await box.fill('4-layer');
  await page.getByRole('button', { name: /Blank 4-layer project/ }).click();
  await expect(page.getByRole('dialog').getByRole('radio', { name: /Blank 4-layer/ })).toBeChecked();
  await page.keyboard.press('Escape');
  await box.fill('desk');
  await page.getByRole('link', { name: /Desk lamp/ }).last().click();
  await expect(page.getByRole('heading', { level: 1, name: 'Desk lamp' })).toBeVisible();
  await page.goBack();
  await expect(box).toHaveValue('desk');
});

test('revisions say what changed, who changed it and when', async ({ page }) => {
  const id = await createProject(page, 'History');
  await rename(page, 'History two');
  await page.getByLabel('Minimum clearance').fill('0.2');
  await page.getByLabel('Minimum clearance').press('Enter');
  await page.getByText('4 layers').click();
  await saved(page);
  await go(page, `#p-${id}-revisions`);
  const main = page.locator('main');
  await expect(main.getByText('Rename project: History to History two')).toBeVisible();
  await expect(main.getByText('Change board limit: Minimum clearance: 0.15 mm to 0.2 mm')).toBeVisible();
  await expect(main.getByText('Change copper layers: 2 to 4')).toBeVisible();
  await expect(main.getByText('Hub · just now').first()).toBeVisible();
  await expect(main.getByRole('heading', { name: 'Revision 0' })).toBeVisible();
  await expect(main.getByText(/^Edit$/)).toHaveCount(0);
  await expect(main.getByText('Earlier saves are not listed')).toBeHidden();
});

test('the workspace header tells the truth in every studio', async ({ page }) => {
  const file = structuredClone(PHASE_1);
  file.project.connectivity.nets[0].nominalVoltage = 170;
  await page.goto('./#preferences');
  await page.locator('label', { hasText: /^Off$/ }).first().click();
  await go(page, '#projects');
  await page.getByLabel('Project backup file').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) });
  await expect(page.getByRole('heading', { level: 1, name: 'Phase 1 lamp' })).toBeVisible();
  for (const [studio, name] of [['firmware', 'Firmware'], ['board3d', '3D Studio'], ['library', 'Library']]) {
    await go(page, `#p-${PHASE_1.project.id}-${studio}`);
    // Learning is off, and the voltage warning still counts.
    await expect(workspace(page)).toContainText(`Phase 1 lamp${name} · Revision 7`);
    await expect(page.getByTestId('check-badge')).toHaveText('1error1warning');
  }
  await openPanel(page);
  await expect(facts(page)).toContainText('Open inLibrary');
  await expect(facts(page)).toContainText('All changes saved');
  await expect(facts(page)).toContainText('1 warning');
  await expect(page.getByRole('dialog')).toContainText('Added to this device');
  await page.getByRole('button', { name: 'See the checks' }).click();
  await expect(page.getByText('+5V is 170 V, high enough to injure')).toBeVisible();
  await expect(page.getByRole('dialog')).toBeHidden();
});

test('undo, redo and checkpoints work from the workspace', async ({ page }) => {
  await createProject(page, 'First name');
  await rename(page, 'Second name');
  await openPanel(page);
  await page.getByRole('button', { name: 'Undo Rename project' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'First name' })).toBeAttached();
  await page.getByRole('button', { name: 'Redo Rename project' }).click();
  await expect(page.getByRole('button', { name: 'Nothing to redo' })).toBeDisabled();
  await page.getByRole('button', { name: 'Keep a checkpoint' }).click();
  await expect(page.getByText('Checkpoint saved.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { level: 1, name: 'Second name' })).toBeVisible();
  await expect(page.getByText(/From Overview, revision/)).toBeVisible();
});

test('unsaved changes are counted, survive switching studios and closing, and clear when saved', async ({ page }) => {
  const id = await createProject(page, 'Pending');
  await saved(page);
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = function () {
      return {} as IDBRequest<IDBValidKey>;
    };
  });
  await rename(page, 'Pending 1');
  await rename(page, 'Pending 2');
  await go(page, `#p-${id}-firmware`);
  await go(page, `#p-${id}-schematic`);
  await openPanel(page);
  await expect(facts(page)).toContainText('Saving 2 unsaved changes');
  await page.reload();
  await expect(workspace(page)).toContainText('Pending 2');
  await openPanel(page);
  await expect(facts(page)).toContainText('All changes saved');
  await expect(page.getByRole('dialog')).toContainText('Recovered after closing');
});

test('studios load one at a time, only when opened', async ({ page }) => {
  const scripts: string[] = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'script') scripts.push(request.url());
  });
  const id = await createProject(page, 'Lazy');
  const before = scripts.length;
  await go(page, `#p-${id}-schematic`);
  await expect(page.getByRole('tablist', { name: 'Schematic tools' })).toBeVisible();
  const afterFirst = scripts.length;
  expect(afterFirst).toBeGreaterThan(before);
  await go(page, `#p-${id}-firmware`);
  await expect(page.getByRole('heading', { level: 1, name: 'CircuitForge Firmware Studio' })).toBeVisible();
  await expect.poll(() => scripts.length).toBeGreaterThan(afterFirst);
  const afterSecond = scripts.length;
  await go(page, `#p-${id}-schematic`);
  await expect(page.getByRole('heading', { level: 1, name: 'CircuitForge Schematic Studio' })).toBeVisible();
  expect(scripts.length).toBe(afterSecond);
});

test('a studio that fails to download can be tried again, with the project untouched', async ({ page }) => {
  const id = await createProject(page, 'Bad signal');
  await page.route('**/*.js', (route) => route.abort());
  await go(page, `#p-${id}-testbench`);
  await expect(page.getByRole('alert')).toContainText('could not be downloaded');
  await expect(workspace(page)).toContainText('Bad signal');
  await page.unroute('**/*.js');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Placeholder: this studio is not built yet')).toBeVisible();
  await expect(workspace(page)).toContainText('Bad signal');
});

test('moving around starts one worker and checks an unchanged design once', async ({ page }) => {
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    Object.assign(window, { checksAsked: 0 });
    Worker.prototype.postMessage = function (this: Worker, ...args: Parameters<Worker['postMessage']>) {
      (window as unknown as { checksAsked: number }).checksAsked++;
      return post.apply(this, args);
    } as Worker['postMessage'];
  });
  const asked = () => page.evaluate(() => (window as unknown as { checksAsked: number }).checksAsked);
  const id = await createProject(page, 'Quiet');
  await expect(page.getByTestId('checks').getByRole('status')).toHaveText('0 errors, 0 warnings, 1 note');
  const start = await asked();
  for (const studio of STUDIO_IDS) {
    await go(page, `#p-${id}-${studio}`);
    const sign = studio === 'library' ? page.getByRole('link', { name: /^NE555/ }) : studio === 'board3d' ? page.getByRole('tablist', { name: 'Board tools' }) : studio === 'schematic' ? page.getByRole('tablist', { name: 'Schematic tools' }) : page.getByText('Placeholder: this studio is not built yet');
    await expect(sign).toBeVisible();
  }
  await go(page, `#p-${id}`);
  await rename(page, 'Quiet, renamed');
  await saved(page);
  expect(await asked()).toBe(start);
  expect(page.workers()).toHaveLength(1);
  // A change to the design is checked.
  await page.getByText('4 layers').click();
  await expect.poll(asked).toBe(start + 1);
});

test('appearance and performance settings change the app and are remembered', async ({ page }) => {
  await page.goto('./#preferences');
  const root = page.locator('html');
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const dark = await background();
  await page.getByLabel('Theme').selectOption('light');
  await expect(root).toHaveAttribute('data-theme', 'light');
  expect(await background()).not.toBe(dark);
  await page.getByText('Reduced', { exact: true }).first().click();
  await expect(page.getByTestId('budget')).toContainText('full rendering');
  await page.getByText('Performance', { exact: true }).last().click();
  await expect(page.getByTestId('budget')).toContainText('reduced rendering, up to 1 heavy job at once, background work paused');
  await expect(root).toHaveAttribute('data-quality', 'reduced');
  await page.getByLabel('Studio', { exact: true }).selectOption('mechanical');
  await page.getByText('Project data', { exact: true }).click();
  await page.reload();
  await expect(root).toHaveAttribute('data-theme', 'light');
  await expect(root).toHaveAttribute('data-motion', 'reduced');
  await expect(page.getByTestId('budget')).toContainText('up to 1 heavy job');
  await go(page, '#studio-mechanical');
  await expect(page.getByText('Open a project to see the data')).toBeVisible();
  await go(page, '#studio-firmware');
  await expect(page.getByText('Code editor made for a phone')).toBeVisible();
});

test('the theme can follow the device', async ({ page }) => {
  await page.goto('./#preferences');
  await page.getByLabel('Theme').selectOption('system');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('the offline copy can be removed and brought back, and projects stay', async ({ page }) => {
  await createProject(page, 'Stays');
  await go(page, '#preferences');
  const status = page.getByTestId('offline-status');
  const copies = () => page.evaluate(async () => [(await navigator.serviceWorker.getRegistrations()).length, (await caches.keys()).length]);
  await expect(status).toHaveText('The app is saved on this device and opens without internet.');
  await page.getByText('Internet only').click();
  await expect(status).toContainText('No copy is kept');
  expect(await copies()).toEqual([0, 0]);
  await page.reload();
  await expect(status).toContainText('No copy is kept');
  expect(await copies()).toEqual([0, 0]);
  await page.getByText('Keep a copy').click();
  await expect(status).toHaveText('The app is saved on this device and opens without internet.');
  expect(await copies()).toEqual([1, 1]);
  await go(page, '#hub');
  await expect(page.getByRole('link', { name: /Current project Stays/ })).toBeVisible();
});

test('a new version is offered and loads when asked, keeping the project', async ({ page }) => {
  const worker = `${process.env.E2E_DIST ?? 'dist'}/sw.js`;
  const original = readFileSync(worker, 'utf8');
  await createProject(page, 'Across versions');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await go(page, '#preferences');
  try {
    appendFileSync(worker, '\n// a newer build\n');
    await page.getByRole('button', { name: 'Check for a new version' }).click();
    const restart = page.getByRole('button', { name: 'Restart into the new version' });
    await expect(restart).toBeVisible();
    await Promise.all([page.waitForEvent('load'), restart.click()]);
    await expect(page.getByRole('button', { name: 'Check for a new version' })).toBeVisible();
    await go(page, '#hub');
    await expect(page.getByRole('link', { name: /Current project Across versions/ })).toBeVisible();
  } finally {
    writeFileSync(worker, original);
  }
});

test('a new version also loads when asked during the very first visit', async ({ page }) => {
  const dist = process.env.E2E_DIST ?? 'dist';
  const originals = ['sw.js', 'index.html'].map((name) => [`${dist}/${name}`, readFileSync(`${dist}/${name}`, 'utf8')] as const);
  await page.goto('./#preferences');
  await page.evaluate(() => navigator.serviceWorker.ready);
  expect(await page.evaluate(() => navigator.serviceWorker.controller)).toBeNull();
  try {
    appendFileSync(originals[0]![0], '\n// a newer build\n');
    writeFileSync(originals[1]![0], originals[1]![1].replace('</head>', '<meta name="build" content="newer"></head>'));
    await page.getByRole('button', { name: 'Check for a new version' }).click();
    await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Restart into the new version' }).click()]);
    await expect(page.locator('meta[name=build]')).toHaveAttribute('content', 'newer');
  } finally {
    for (const [file, text] of originals) writeFileSync(file, text);
  }
});

test('navigation moves aside when the phone is held sideways @layout', async ({ page }) => {
  const id = await createProject(page, 'Sideways');
  const layout = () =>
    page.evaluate(() => {
      const nav = document.querySelector('nav[aria-label="Main"]')!.getBoundingClientRect();
      const main = document.querySelector('main')!.getBoundingClientRect();
      return { atSide: nav.left === 0 && nav.height > nav.width, navWidth: nav.width, mainShare: main.height / innerHeight };
    });
  await go(page, `#p-${id}-schematic`);
  await page.setViewportSize({ width: 384, height: 824 });
  expect((await layout()).atSide).toBe(false);
  await page.setViewportSize({ width: 824, height: 384 });
  const sideways = await layout();
  expect(sideways.atSide).toBe(true);
  expect(sideways.navWidth).toBeLessThanOrEqual(88);
  expect(sideways.mainShare).toBeGreaterThan(0.7);
  await openPanel(page);
  // Polled, because it slides into place.
  await expect
    .poll(async () => {
      const drawer = (await page.getByRole('dialog').boundingBox())!;
      return [drawer.x + drawer.width, drawer.height];
    })
    .toEqual([824, 384]);
});

test('every page fits and every control can be tapped, upright and sideways @layout', async ({ page }) => {
  const id = await createProject(page, 'A project with a name long enough to cause trouble');
  const pages = ['#hub', '#projects', '#search', '#preferences', `#p-${id}`, `#p-${id}-revisions`, `#p-${id}-board3d`];
  for (const [width, height] of [[320, 568], [384, 824], [568, 320], [824, 384], [768, 1024], [1280, 800]] as const) {
    await page.setViewportSize({ width, height });
    for (const hash of pages) {
      await go(page, hash);
      await expect(page.locator('main h1')).toBeAttached();
      const found = await page.evaluate(() => {
        const main = document.querySelector('main')!;
        const small = [...document.querySelectorAll<HTMLElement>('button, select, input:not([type=radio]):not([type=file]), nav a, summary')]
          .filter((e) => e.offsetParent !== null && e.getBoundingClientRect().height < 43.5)
          .map((e) => e.outerHTML.slice(0, 80));
        // Only the page area scrolls. If the document can, a swipe slides the whole app out of view.
        const behind = document.documentElement.scrollHeight - innerHeight;
        return { behind: Math.max(0, behind), overflow: Math.max(document.documentElement.scrollWidth - innerWidth, main.scrollWidth - main.clientWidth), small };
      });
      expect(found, `${hash} at ${width} by ${height}`).toEqual({ behind: 0, overflow: expect.any(Number), small: [] });
      expect(found.overflow, `${hash} at ${width} by ${height}`).toBeLessThanOrEqual(0);
    }
  }
});

test('movement stops when the device or the person asks', async ({ page }) => {
  await createProject(page, 'Still');
  const animation = async () => {
    await openPanel(page);
    const name = await page.getByRole('dialog').evaluate((d) => getComputedStyle(d).animationName);
    await page.keyboard.press('Escape');
    return name;
  };
  await page.evaluate(() => (document.documentElement.dataset.quality = 'full'));
  expect(await animation()).toContain('drawer');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await animation()).toBe('none');
});
