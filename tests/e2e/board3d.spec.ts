import { readFileSync, writeFileSync } from 'node:fs';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { makeGlb } from '../fixtures/library';

/**
 * The 3D Studio in a real browser with real WebGL. The test machine draws in
 * software, so this proves what is drawn and what an edit does, not how fast
 * or how warm a phone gets.
 */
const FORMAT_4 = readFileSync('tests/fixtures/format4-project.cforge.json', 'utf8');

let refused = false;
test.beforeEach(({ page }) => {
  refused = false;
  test.setTimeout(120_000);
  page.on('pageerror', (error) => {
    throw error;
  });
  page.on('console', (message) => {
    // Three.js reports misuse, removed features and shader faults on the console and carries on.
    // The one it may say: a context that is already lost cannot be handed back a second time.
    if (/WEBGL_lose_context extension not supported/.test(message.text())) return;
    // Expected only in the test that takes WebGL away, which then checks what the person is told.
    if (refused && /Error creating WebGL context/.test(message.text())) return;
    // React Three Fiber 9.8.2 still makes a THREE.Clock for itself. This app does not use one.
    if (message.text().includes('THREE.Clock: This module has been deprecated. Please use THREE.Timer instead.')) return;
    if (/THREE\.|R3F|shader/i.test(message.text()) && ['error', 'warning'].includes(message.type())) throw new Error(message.text());
  });
});

const go = (page: Page, hash: string) => page.evaluate((h) => void (location.hash = h), hash);
const saved = (page: Page) => expect(page.getByRole('banner').getByRole('status')).toHaveText('Saved');
const board = (page: Page) => page.getByTestId('board-view');
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true }).click();
const fill = async (field: Locator, value: string) => {
  await field.fill(value);
  await field.press('Enter');
};
/** The first picture. Drawing in software, the test machine can need many seconds for what a phone's graphics chip does at once. */
const drawn = (page: Page) => expect(board(page)).toHaveAttribute('data-camera', /\d/, { timeout: 25_000 });
const camera = async (page: Page) => (await board(page).getAttribute('data-camera'))!.split(' ').map(Number) as [number, number, number];
/** The camera glides between views, so wait until it has arrived. */
const settled = async (page: Page) => {
  let last = '';
  await expect
    .poll(async () => {
      const now = (await board(page).getAttribute('data-camera')) ?? '';
      const same = now !== '' && now === last;
      last = now;
      return same;
    }, { intervals: [150] })
    .toBe(true);
};
const look = async (page: Page, view: string) => {
  await button(page, view).click();
  await settled(page);
};

async function newProject(page: Page, name: string, template = 'Routed 4-layer example') {
  await page.goto('./');
  await page.getByRole('button', { name: 'New project' }).first().click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Name').fill(name);
  await form.getByText(template, { exact: true }).click();
  await form.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  return new URL(page.url()).hash.slice(3);
}
async function openBoard(page: Page, id: string) {
  await go(page, `#p-${id}-board3d`);
  await drawn(page);
  await settled(page);
}
const stored = (page: Page, id: string) =>
  page.evaluate(
    (key) =>
      new Promise<{ pcb: { footprints: { componentId: string; position: { x: number; y: number }; rotation: number; side: string }[]; outline: { x: number; y: number }[]; [key: string]: unknown }; [key: string]: unknown }>((resolve, reject) => {
        const open = indexedDB.open('circuitforge');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const get = open.result.transaction('projects').objectStore('projects').get(key);
          get.onsuccess = () => {
            open.result.close();
            resolve(get.result);
          };
        };
      }),
    id,
  );
const placed = async (page: Page, id: string, part: string) => {
  await saved(page);
  return (await stored(page, id)).pcb.footprints.find((f) => f.componentId === part)!;
};

/** Where a point on the 40 by 30 mm example board is on screen, looking straight down. Worked out from the camera, not from the app. */
async function spot(page: Page, x: number, y: number) {
  const box = (await board(page).locator('canvas').boundingBox())!;
  const [, , height] = await camera(page);
  const perMm = box.height / 2 / Math.tan((16 * Math.PI) / 180) / (height - 0.8);
  return { x: box.x + box.width / 2 + (x - 20) * perMm, y: box.y + box.height / 2 + (y - 15) * perMm };
}
/** Real touches, so the browser decides for itself what scrolls. */
async function touch(page: Page, ...fingers: { x: number; y: number }[][]) {
  const client = await page.context().newCDPSession(page);
  const at = (step: number) => fingers.map((path, id) => ({ ...path[step]!, id }));
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
  for (let i = 1; i < fingers[0]!.length; i++) {
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(i) });
    await page.waitForTimeout(16);
  }
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await client.detach();
}
const path = (from: { x: number; y: number }, to: { x: number; y: number }, steps = 12) => Array.from({ length: steps + 1 }, (_, i) => ({ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }));

/** Colours in a small square of the picture, averaged. */
async function colorAt(page: Page, at: { x: number; y: number }) {
  const shot = await page.screenshot({ clip: { x: Math.round(at.x) - 2, y: Math.round(at.y) - 2, width: 4, height: 4 } });
  return page.evaluate(async (data) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const canvas = new OffscreenCanvas(1, 1);
    const pen = canvas.getContext('2d')!;
    pen.drawImage(image, 0, 0, 1, 1);
    const [r, g, b] = pen.getImageData(0, 0, 1, 1).data;
    return { r: r!, g: g!, b: b! };
  }, shot.toString('base64'));
}

test('the example board is drawn, and each camera view looks from its own side', async ({ page }) => {
  const id = await newProject(page, 'Blinker');
  await openBoard(page, id);
  await look(page, 'Top');
  let [x, y, z] = await camera(page);
  expect([Math.abs(x) < 1, Math.abs(y) < 1, z > 50]).toEqual([true, true, true]);
  // Green mask, a black chip, and dark air beyond the edge.
  const mask = await colorAt(page, await spot(page, 34, 15));
  expect(mask.g).toBeGreaterThan(mask.r + 20);
  const chip = await colorAt(page, await spot(page, 20, 15));
  expect(Math.max(chip.r, chip.g, chip.b)).toBeLessThan(110);
  await look(page, 'Bottom');
  [x, y, z] = await camera(page);
  expect([Math.abs(x) < 1, Math.abs(y) < 1, z < -50]).toEqual([true, true, true]);
  await look(page, 'Front');
  [x, y, z] = await camera(page);
  expect([Math.abs(x) < 1, y < -50, z > 0 && z < -y / 3]).toEqual([true, true, true]);
  await look(page, 'Isometric');
  [x, y, z] = await camera(page);
  expect([x > 20, y < -20, z > 20]).toEqual([true, true, true]);
  // Fit keeps the direction and only sets the distance.
  const canvas = (await board(page).boundingBox())!;
  await page.mouse.move(canvas.x + 100, canvas.y + 100);
  await page.mouse.wheel(0, -1200);
  await settled(page);
  const near = await camera(page);
  expect(Math.hypot(...near)).toBeLessThan(Math.hypot(x, y, z) * 0.8);
  await look(page, 'Fit board');
  const fitted = await camera(page);
  for (const [i, v] of [x, y, z].entries()) expect(fitted[i]!).toBeCloseTo(v, 0);
});

test('a finger selects, drags with snapping, and saves one undo step', async ({ page }) => {
  const id = await newProject(page, 'Moves');
  await openBoard(page, id);
  await look(page, 'Top');
  const from = await spot(page, 20, 15);
  await page.touchscreen.tap(from.x, from.y);
  await expect(page.getByRole('heading', { name: /^U1/ })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Inspect' })).toHaveAttribute('aria-selected', 'true');
  const view = await camera(page);
  await touch(page, path(await spot(page, 20, 15), await spot(page, 12.1, 20.2)));
  const moved = await placed(page, id, 'u1');
  // Half-millimetre grid, and the camera did not move with it.
  expect([moved.position.x % 500_000, moved.position.y % 500_000]).toEqual([0, 0]);
  expect(Math.hypot(moved.position.x / 1e6 - 12.1, moved.position.y / 1e6 - 20.2)).toBeLessThan(0.75);
  expect(await camera(page)).toEqual(view);
  await expect(page.getByLabel('X', { exact: true })).toHaveValue(String(moved.position.x / 1e6));
  // Connections it left behind show up as still to route, and the checks see the new place.
  await button(page, 'Undo Move part on board').click();
  expect((await placed(page, id, 'u1')).position).toEqual({ x: 20_000_000, y: 15_000_000 });
  await expect(button(page, 'Nothing to undo')).toBeDisabled();
  await button(page, 'Redo Move part on board').click();
  expect((await placed(page, id, 'u1')).position).toEqual(moved.position);
  await go(page, `#p-${id}-revisions`);
  await expect(page.locator('main')).toContainText(`U1, to ${moved.position.x / 1e6}, ${moved.position.y / 1e6} mm`);
  await page.reload();
  expect((await placed(page, id, 'u1')).position).toEqual(moved.position);
});

test('turning the view never scrolls the page or moves a part, and scrolling never turns the view', async ({ page }) => {
  const id = await newProject(page, 'Gestures');
  await openBoard(page, id);
  const before = (await stored(page, id)).pcb;
  const scrolled = () => page.locator('main').evaluate((m) => m.scrollTop);
  const box = (await board(page).boundingBox())!;
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const start = await camera(page);
  // One finger straight down would pull the page or refresh it, were it not for the canvas.
  await touch(page, path({ x: middle.x, y: box.y + 60 }, { x: middle.x + 30, y: box.y + box.height - 20 }));
  await settled(page);
  const turned = await camera(page);
  expect(turned).not.toEqual(start);
  expect(Math.hypot(...turned)).toBeCloseTo(Math.hypot(...start), 0);
  expect(await scrolled()).toBe(0);
  // Pinch.
  await touch(page, path({ x: middle.x - 20, y: middle.y }, { x: middle.x - 120, y: middle.y }), path({ x: middle.x + 20, y: middle.y }, { x: middle.x + 120, y: middle.y }));
  await settled(page);
  expect(Math.hypot(...(await camera(page)))).toBeLessThan(Math.hypot(...turned) * 0.7);
  expect(await scrolled()).toBe(0);
  // Below the picture, the same swipe scrolls as anywhere else.
  const still = await camera(page);
  const low = { x: 190, y: 740 };
  await touch(page, path(low, { x: 190, y: 560 }));
  await expect.poll(scrolled).toBeGreaterThan(50);
  expect(await camera(page)).toEqual(still);
  await saved(page);
  expect((await stored(page, id)).pcb).toEqual(before);
});

test('typed positions, turning, flipping and locking all change the project', async ({ page }) => {
  const id = await newProject(page, 'Exact');
  await openBoard(page, id);
  await tab(page, 'Parts');
  await button(page, /^R3/).click();
  await tab(page, 'Inspect');
  await fill(page.getByLabel('X', { exact: true }), '12.34');
  await fill(page.getByLabel('Rotation'), '45');
  await button(page, 'Turn 90 degrees left').click();
  await button(page, 'Flip side').click();
  await expect(page.getByText('Back copper')).toBeVisible();
  expect(await placed(page, id, 'r3')).toMatchObject({ position: { x: 12_340_000, y: 15_635_000 }, rotation: 135, side: 'back' });
  await page.getByLabel('Rotation').fill('sideways');
  await page.getByLabel('Rotation').press('Enter');
  await expect(page.getByText('Enter a number of degrees.')).toBeVisible();
  await fill(page.getByLabel('Rotation'), '135');
  await button(page, 'Lock in place').click();
  await expect(button(page, 'Flip side')).toBeDisabled();
  await fill(page.getByLabel('X', { exact: true }), '1');
  await expect(page.getByRole('alert')).toHaveText('R3 is locked. Unlock it first.');
  expect((await placed(page, id, 'r3')).position.x).toBe(12_340_000);
  await button(page, 'Unlock').click();
  // The keyboard reaches the board too.
  await board(page).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('r');
  expect(await placed(page, id, 'r3')).toMatchObject({ position: { x: 12_840_000 }, rotation: 225 });
  await button(page, 'Take off board').click();
  await expect(page.getByText('This part is not on the board yet.')).toBeVisible();
});

test('X-ray, exploded layers, single layers, slicing and nets change only the view', async ({ page }) => {
  const id = await newProject(page, 'Inside');
  await openBoard(page, id);
  await saved(page);
  const before = await stored(page, id);
  await look(page, 'Top');
  // The picture moves as the page scrolls, so the place is worked out afresh each time.
  const at = async () => colorAt(page, await spot(page, 34, 20));
  const solid = await at();
  await button(page, 'X-ray').click();
  await expect(button(page, 'X-ray')).toHaveAttribute('aria-pressed', 'true');
  // The mask thins and the copper planes below it show.
  await expect.poll(async () => (await at()).r).toBeGreaterThan(solid.r + 40);
  await button(page, 'X-ray').click();
  await expect.poll(async () => Math.abs((await at()).r - solid.r)).toBeLessThan(6);

  await tab(page, 'Layers');
  const calls = async () => Number(await board(page).getAttribute('data-calls'));
  await page.getByLabel('Pull layers apart').fill('1');
  await look(page, 'Fit board');
  const apart = Math.hypot(...(await camera(page)));
  await page.getByLabel('Pull layers apart').fill('0');
  await look(page, 'Fit board');
  expect(Math.hypot(...(await camera(page)))).toBeLessThan(apart);

  await button(page, 'Show only Inner copper 1').click();
  await expect.poll(async () => (await at()).r).toBeGreaterThan(solid.r + 40);
  await look(page, 'Fit board');
  expect(await calls()).toBeLessThan(20);
  await button(page, 'Show all').click();
  await page.getByLabel('Front solder mask', { exact: true }).uncheck();
  await expect.poll(async () => (await at()).g - (await at()).r).toBeLessThan(5);
  await page.getByLabel('Front solder mask', { exact: true }).check();

  // Slicing away the right half leaves nothing there.
  await page.getByLabel('Slice through the board').check();
  await expect.poll(async () => (await at()).g).toBeLessThan(45);
  await page.getByLabel('Slice through the board').uncheck();

  await page.getByLabel('Net', { exact: true }).selectOption({ label: 'OUT' });
  await expect.poll(async () => (await colorAt(page, await spot(page, 14, 15.635))).b).toBeGreaterThan(150);
  await expect(page.getByRole('img', { name: '4 copper layers, 1.6 mm thick. 10 vias go through every layer.' })).toBeVisible();
  await expect(page.getByText('The layer thicknesses are assumed for drawing')).toBeVisible();
  await saved(page);
  expect(await stored(page, id)).toEqual(before);
});

test('the inspector keeps limits apart and never invents a figure or a model', async ({ page }) => {
  const id = await newProject(page, 'Facts');
  await openBoard(page, id);
  await tab(page, 'Parts');
  await button(page, /^U1/).click();
  await tab(page, 'Inspect');
  const section = (name: string) => page.locator('section').filter({ has: page.getByRole('heading', { name, exact: true }) }).last();
  await expect(section('Recommended')).toContainText('4.5 V to 16 V');
  await expect(section('Recommended')).not.toContainText('18 V');
  await expect(section('Absolute maximum')).toContainText('up to 18 V');
  await expect(section('Characteristic')).toContainText('Not available');
  await expect(page.getByTestId('model-source')).toContainText('Generated from package dimensions');
  await expect(page.getByTestId('model-source')).toContainText("not the maker's 3D model");
  await expect(page.locator('main')).toContainText('Texas Instruments NE555');
  await button(page, 'TIMING').first().click();
  await expect(page.getByText('U1 · Net TIMING')).toBeAttached();
  await tab(page, 'Parts');
  await button(page, /^C1/).click();
  await tab(page, 'Inspect');
  await expect(page.getByTestId('model-source')).toContainText('its height is estimated');
  await expect(section('Recommended')).toContainText('Not available');
  await expect(section('Absolute maximum')).toContainText('Not available');
  await tab(page, 'Checks');
  await expect(page.getByTestId('layout-limits')).toContainText('Not checked yet: the gaps inside copper areas');
  await expect(page.getByTestId('checks')).toContainText('copper areas is not worked out yet, so the gaps inside them were not checked');
});

test('an older project gets footprints, a board and its parts placed, step by step', async ({ page }) => {
  const id = await newProject(page, 'Old lamp', 'LED indicator example');
  await openBoard(page, id);
  await expect(page.getByText('Nothing is placed yet.')).toBeVisible();
  for (const name of ['Power input, 2-pin', 'Resistor', 'LED']) await button(page, new RegExp(`^Use ${name} version \\d, which has a footprint`)).click();
  await button(page, 'Place all 3').click();
  await saved(page);
  expect((await stored(page, id)).pcb.footprints).toHaveLength(3);
  await tab(page, 'Board');
  await button(page, 'Draw a board').click();
  await fill(page.getByLabel('Board width'), '42');
  await page.getByText('Rounded').click();
  await page.getByLabel('Solder mask').selectOption('black');
  await page.getByLabel('Copper layers').selectOption('8');
  await button(page, 'Add hole').click();
  await saved(page);
  const { pcb, mechanical } = (await stored(page, id)) as never as { pcb: { outline: { x: number }[]; corners: object; appearance: object; layers: { kind: string }[] }; mechanical: { mountingHoles: object[] } };
  expect(Math.max(...pcb.outline.map((p) => p.x)) - Math.min(...pcb.outline.map((p) => p.x))).toBe(42_000_000);
  expect([pcb.corners, pcb.appearance, pcb.layers.filter((l) => l.kind === 'copper').length, mechanical.mountingHoles.length]).toEqual([{ style: 'rounded', size: 2_000_000 }, { mask: 'black', gloss: 'glossy', finish: 'enig' }, 8, 1]);
  await tab(page, 'Parts');
  await page.getByLabel('Find a part').fill('NE555');
  await button(page, 'Add NE555 to the board').click();
  await expect(page.getByText('U1', { exact: true }).first()).toBeAttached();
  await button(page, 'Undo Add part').click();
  await expect(button(page, /^U1/)).toHaveCount(0);
});

test('a project from 0.5.0 opens unchanged, keeps a copy from before, and can be edited', async ({ page }) => {
  const old = JSON.parse(FORMAT_4).project;
  await page.goto('./#projects');
  await page.getByLabel('Project backup file').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from(FORMAT_4) });
  await expect(page.getByRole('heading', { level: 1, name: 'Phase 4 timer' })).toBeVisible();
  const id = new URL(page.url()).hash.slice(3);
  const opened = await stored(page, id);
  for (const key of ['definitions', 'components', 'connectivity', 'pcb', 'mechanical', 'shapes']) expect(opened[key], key).toEqual(old[key]);
  await openBoard(page, id);
  await tab(page, 'Parts');
  await expect(button(page, 'Use LED version 3, which has a footprint')).toBeVisible();
  await button(page, /^R1/).click();
  await button(page, 'Turn 90 degrees left').click();
  expect(await placed(page, id, 'r1')).toMatchObject({ rotation: 180, side: 'back' });
});

test('a model whose file is missing is said to be missing, and the generated shape stands in', async ({ page }) => {
  const file = JSON.parse(FORMAT_4);
  const glb = Buffer.from(makeGlb());
  const sha256 = await (async () => (await import('node:crypto')).createHash('sha256').update(glb).digest('hex'))();
  const chip = file.project.definitions.find((d: { id: string }) => d.id === 'cf-ti-ne555');
  Object.assign(chip, { id: 'my-timer' });
  file.project.components.find((c: { id: string }) => c.id === 'u1').definitionId = 'my-timer';
  const model = { id: 'm1', name: 'Bench scan', format: 'glb', sha256, offset: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 }, accuracy: 'approximate', provenance: { basis: 'user', enteredBy: 'Shaun' } };
  chip.packages[0].models = [model, { ...model, id: 'm2', name: 'Exact', format: 'step' }];
  await page.goto('./#projects');
  await page.getByLabel('Project backup file').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) });
  await expect(page.getByRole('heading', { level: 1, name: 'Phase 4 timer' })).toBeVisible();
  const id = new URL(page.url()).hash.slice(3);
  // The file travels with the library, not with a project, so another device does not have it.
  await openBoard(page, id);
  await tab(page, 'Parts');
  await button(page, /^U1/).click();
  await tab(page, 'Inspect');
  const source = page.getByTestId('model-source');
  await expect(source).toContainText('Generated from package dimensions');
  await expect(source).toContainText('Its file is not on this device.');
});

test('a library model attached to a part is what the board shows', async ({ page }) => {
  const id = await newProject(page, 'Modelled');
  // Made the way a person would make it, so the file passes the library's own checks and storage.
  await go(page, '#studio-library');
  const commit = async (label: string, value: string) => fill(page.getByLabel(label, { exact: true }).last(), value);
  const step = (name: string) => page.getByRole('group', { name: 'Parts of the entry' }).getByRole('button', { name }).click();
  await button(page, 'New part').click();
  await commit('Name', 'Bench fuse');
  await page.getByLabel('Category', { exact: true }).selectOption({ label: 'Protection devices' });
  await step('Pins');
  await button(page, 'Type a list').click();
  await page.getByRole('textbox', { name: 'Pins' }).fill('1, A, passive\n2, B, passive');
  await button(page, 'Add 2 pins').click();
  await page.getByLabel('Source', { exact: true }).selectOption('user');
  await step('Packages');
  await button(page, 'Add a package').click();
  await commit('Package name', '1206');
  await button(page, 'Make a footprint').click();
  await commit('Pad centre to centre', '3');
  await commit('Pad length, along the lead', '1.2');
  await commit('Pad width', '1.8');
  await button(page, 'Use this footprint').click();
  // Real exporters state each list's limits, and Three.js warns when they are missing.
  const glb = makeGlb((json) => Object.assign((json.accessors as object[])[0]!, { min: [0, 0, 0], max: [0.004, 0.001, 0.002] }));
  await page.getByLabel('3D model file').setInputFiles({ name: 'body.glb', mimeType: 'application/octet-stream', buffer: Buffer.from(glb) });
  await expect(page.getByText('The model is 4 × 2 × 1 mm.')).toBeVisible();
  await step('Publish');
  await button(page, 'Add to library').click();
  await expect(page).toHaveURL(/library-part-/);

  await openBoard(page, id);
  await tab(page, 'Parts');
  await page.getByLabel('Find a part').fill('Bench fuse');
  await button(page, 'Add Bench fuse to the board').click();
  await tab(page, 'Inspect');
  const source = page.getByTestId('model-source');
  await expect(source).toContainText('Library 3D model: body');
  await expect(source).toContainText('Nobody has said how accurate it is.');
  await expect(source).not.toContainText('Generated');
});

test('losing the graphics context is explained and can be recovered', async ({ page }) => {
  const id = await newProject(page, 'Lost');
  await openBoard(page, id);
  await board(page)
    .locator('canvas')
    .evaluate((c) => (c as HTMLCanvasElement).getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext());
  await expect(page.getByRole('alert')).toContainText('Nothing in your project was lost.');
  // Everything around the picture still works.
  await tab(page, 'Board');
  await fill(page.getByLabel('Board width'), '44');
  await button(page, 'Start the 3D view again').click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await drawn(page);
  await settled(page);
  await look(page, 'Top');
  const mask = await colorAt(page, await spot(page, 34, 15));
  expect(mask.g).toBeGreaterThan(mask.r + 20);
});

test('without WebGL the board can still be read and edited', async ({ page }) => {
  refused = true;
  await page.addInitScript(() => {
    const real = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) {
      return kind.startsWith('webgl') ? null : (real as (...args: unknown[]) => unknown).call(this, kind, ...rest);
    } as typeof real;
  });
  const id = await newProject(page, 'Flat');
  await go(page, `#p-${id}-board3d`);
  await expect(page.getByTestId('no-3d')).toContainText('3D is not available in this browser');
  await expect(page.getByRole('img', { name: 'Flat view of the board with 9 parts' })).toBeVisible();
  await button(page, /^R1/).click();
  await tab(page, 'Inspect');
  await fill(page.getByLabel('Y (down)'), '9');
  expect((await placed(page, id, 'r1')).position.y).toBe(9_000_000);
});

test('Hub settings steer the renderer', async ({ page }) => {
  await page.goto('./#preferences');
  const quality = (name: string) => page.getByRole('group', { name: 'Rendering quality' }).getByText(name, { exact: true }).click();
  await quality('Reduced');
  const id = await newProject(page, 'Gentle');
  await openBoard(page, id);
  const view = board(page);
  await expect(view).toHaveAttribute('data-quality', 'reduced');
  const smoothing = () => view.locator('canvas').evaluate((c) => (c as HTMLCanvasElement).getContext('webgl2')!.getContextAttributes()!.antialias);
  expect(await smoothing()).toBe(false);
  await look(page, 'Fit board');
  const light = Number(await view.getAttribute('data-triangles'));
  await go(page, '#preferences');
  await quality('Full');
  await openBoard(page, id);
  await expect(view).toHaveAttribute('data-quality', 'full');
  expect(await smoothing()).toBe(true);
  await look(page, 'Fit board');
  // Shadows draw everything twice, and curves get more sides.
  expect(Number(await view.getAttribute('data-triangles'))).toBeGreaterThan(light * 1.5);
  // Nothing moves, so nothing is drawn.
  const frames = await view.locator('canvas').evaluate(
    (c) =>
      new Promise<number>((resolve) => {
        const gl = (c as HTMLCanvasElement).getContext('webgl2')!;
        const real = gl.drawElements.bind(gl);
        let count = 0;
        gl.drawElements = (...args) => {
          count++;
          real(...args);
        };
        setTimeout(() => resolve(count), 600);
      }),
  );
  expect(frames).toBe(0);
});

test('graphics memory is returned after edits', async ({ page }) => {
  const id = await newProject(page, 'Memory');
  await openBoard(page, id);
  await tab(page, 'Parts');
  await button(page, /^R3/).click();
  const counts = async () => {
    await look(page, 'Fit board');
    return ['data-geometries', 'data-textures', 'data-held'].map((name) => board(page).getAttribute(name));
  };
  const turn = async (times: number) => {
    for (let i = 0; i < times; i++) await button(page, 'Turn 90 degrees left').click();
  };
  await turn(4);
  const start = await Promise.all(await counts());
  await turn(12);
  expect(await Promise.all(await counts())).toEqual(start);
});

test('graphics memory is returned after leaving', async ({ page }) => {
  // Eighteen boards drawn from nothing, in software. Each still has only the time any first picture has.
  test.setTimeout(240_000);
  const id = await newProject(page, 'Memory');
  const took: number[] = [];
  // Browsers allow about 16 live contexts and then drop the oldest, so leaks would show here.
  const seen: string[] = [];
  page.on('console', (m) => seen.push(m.text()));
  for (let i = 0; i < 18; i++) {
    const start = Date.now();
    await go(page, `#p-${id}`);
    await expect(board(page)).toHaveCount(0);
    await go(page, `#p-${id}-board3d`);
    await drawn(page);
    took.push(Date.now() - start);
  }
  // In the log, so that a slow machine can be told from something that hangs.
  console.log(`Opened the board ${took.length} times, in ms: ${took.join(' ')}`);
  expect(seen.filter((text) => /too many active webgl/i.test(text))).toEqual([]);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('3D stays out of the first download, then works offline', async ({ page, context }) => {
  const asked: string[] = [];
  page.on('request', (r) => /View3D/.test(r.url()) && asked.push(r.url()));
  const id = await newProject(page, 'Offline');
  await page.evaluate(() => navigator.serviceWorker.ready);
  const kept = () => page.evaluate(async () => (await Promise.all((await caches.keys()).map(async (n) => (await (await caches.open(n)).keys()).map((r) => r.url)))).flat().filter((u) => /View3D/.test(u)).length);
  await go(page, '#hub');
  await go(page, '#studio-library');
  await expect(page.getByRole('heading', { level: 1, name: 'CircuitForge Component Library' })).toBeVisible();
  expect([asked.length, await kept()]).toEqual([0, 0]);
  await page.reload();
  // Offline before it was ever opened: said plainly, and the rest works.
  await context.setOffline(true);
  await go(page, `#p-${id}-board3d`);
  await expect(page.getByTestId('no-3d')).toContainText('The 3D view is not downloaded yet');
  await expect(button(page, /^R1/)).toBeVisible();
  await context.setOffline(false);
  await page.reload();
  await drawn(page);
  await expect.poll(kept).toBe(1);
  await context.setOffline(true);
  await page.reload();
  await drawn(page);
  await context.setOffline(false);
});

test('an update brings the 3D view along for someone who uses it', async ({ page, context }) => {
  const worker = `${process.env.E2E_DIST ?? 'dist'}/sw.js`;
  const original = readFileSync(worker, 'utf8');
  const id = await newProject(page, 'Updated');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await openBoard(page, id);
  const kept = () => page.evaluate(async () => (await Promise.all((await caches.keys()).map(async (n) => ((await (await caches.open(n)).keys()).some((r) => /View3D/.test(r.url)) ? n : null)))).filter(Boolean));
  await expect.poll(async () => (await kept()).length).toBe(1);
  const [before] = await kept();
  await go(page, '#preferences');
  try {
    // A real update has a store of its own. The old one goes once the new one is in charge.
    writeFileSync(worker, original.replace(/circuitforge-[0-9a-f]{16}/, 'circuitforge-0000000000000000'));
    await button(page, 'Check for a new version').click();
    const restart = button(page, 'Restart into the new version');
    await expect(restart).toBeVisible();
    await Promise.all([page.waitForEvent('load'), restart.click()]);
    await expect.poll(kept).toEqual(['circuitforge-0000000000000000']);
    expect(before).not.toBe('circuitforge-0000000000000000');
    await context.setOffline(true);
    await page.reload();
    await openBoard(page, id);
  } finally {
    await context.setOffline(false);
    writeFileSync(worker, original);
  }
});

test('every tab fits, upright and sideways, and full view covers the app @layout', async ({ page }) => {
  const id = await newProject(page, 'Fits');
  for (const [width, height] of [[320, 568], [384, 824], [568, 320], [824, 384], [1280, 800]] as const) {
    await page.setViewportSize({ width, height });
    await openBoard(page, id);
    await tab(page, 'Parts');
    await button(page, /^U1/).click();
    for (const name of ['Inspect', 'Parts', 'Layers', 'Board', 'Checks']) {
      await tab(page, name);
      const found = await page.evaluate(() => {
        const main = document.querySelector('main')!;
        const small = [...main.querySelectorAll<HTMLElement>('button, select, input:not([type=radio]):not([type=checkbox])')].filter((e) => e.offsetParent !== null && e.getBoundingClientRect().height < 43.5).map((e) => e.outerHTML.slice(0, 80));
        return { overflow: Math.max(0, document.documentElement.scrollWidth - innerWidth, main.scrollWidth - main.clientWidth), behind: Math.max(0, document.documentElement.scrollHeight - innerHeight), small };
      });
      expect(found, `${name} at ${width} by ${height}`).toEqual({ overflow: 0, behind: 0, small: [] });
    }
    const canvas = (await board(page).boundingBox())!;
    expect(Math.min(canvas.width, canvas.height), `picture at ${width} by ${height}`).toBeGreaterThan(130);
    await button(page, 'Full view').click();
    await expect.poll(async () => (await board(page).boundingBox())!.width).toBe(width);
    expect((await board(page).boundingBox())!.height).toBeGreaterThan(height * 0.8);
    await button(page, 'Leave full view').click();
  }
});
