import { expect, type Page, test } from '@playwright/test';

/** The Schematic Studio on a phone-size screen, worked the way a finger works it. */
test.beforeEach(({ page }) => {
  page.on('pageerror', (error) => {
    throw error;
  });
});

const go = (page: Page, hash: string) => page.evaluate((h) => void (location.hash = h), hash);
const saved = (page: Page) => expect(page.getByRole('banner').getByRole('status')).toHaveText('Saved');
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
const tab = (page: Page, name: string) => page.getByRole('tab', { name: new RegExp(`^${name}`) }).click();
const tool = (page: Page, name: string) => page.getByRole('toolbar', { name: 'Drawing tools' }).getByRole('button', { name, exact: true }).click();
const sheet = (page: Page) => page.getByTestId('sheet');

async function newProject(page: Page, name: string, template: string) {
  await page.goto('./');
  await page.getByRole('button', { name: 'New project' }).first().click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Name').fill(name);
  await form.getByText(template, { exact: true }).click();
  await form.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  const id = new URL(page.url()).hash.slice(3);
  await go(page, `#p-${id}-schematic`);
  await expect(sheet(page)).toBeVisible();
  return id;
}
/** Where a place on the sheet is on the screen now. */
const onScreen = (page: Page, x: number, y: number) =>
  sheet(page).evaluate((el, [px, py]) => {
    const svg = el as unknown as SVGSVGElement;
    svg.scrollIntoView({ block: 'nearest' });
    const p = new DOMPoint(px, py).matrixTransform(svg.getScreenCTM()!);
    return { x: p.x, y: p.y };
  }, [x, y] as [number, number]);
async function pinAt(page: Page, pin: string) {
  const [x, y] = (await page.locator(`[data-pin="${pin}"]`).getAttribute('data-at'))!.split(' ').map(Number) as [number, number];
  return onScreen(page, x, y);
}
const tapPin = async (page: Page, pin: string) => {
  const { x, y } = await pinAt(page, pin);
  await page.mouse.click(x, y);
};
async function wire(page: Page, from: string, to: string) {
  await tapPin(page, from);
  await expect(page.getByTestId('wire-start')).toBeAttached();
  await tapPin(page, to);
  await expect(page.getByTestId('wire-start')).toHaveCount(0);
}
const netOf = (page: Page, pin: string) => page.locator(`[data-pin="${pin}"]`).getAttribute('data-net');
const addPart = async (page: Page, name: string) => {
  await tab(page, 'Parts');
  await page.getByLabel('Find a part').fill(name);
  await button(page, `Add ${name} to the sheet`).click();
};

test('parts are drawn, wired pin to pin, and every step can be undone', async ({ page }) => {
  await newProject(page, 'Wired', 'Blank project');
  await addPart(page, 'Resistor');
  await addPart(page, 'LED');
  await expect(sheet(page).locator('[data-part="R1"]')).toBeAttached();
  await expect(sheet(page).locator('[data-part="D1"]')).toBeAttached();
  await button(page, 'Fit').click();
  await tool(page, 'Wire');
  await wire(page, 'R1.2', 'D1.1');
  expect(await netOf(page, 'R1.2')).toBe('N1');
  expect(await netOf(page, 'D1.1')).toBe('N1');
  expect(await netOf(page, 'R1.1')).toBeNull();
  await expect(sheet(page).locator('[data-wire]')).toHaveCount(1);
  await button(page, 'Undo Draw wire').click();
  await expect(sheet(page).locator('[data-wire]')).toHaveCount(0);
  expect(await netOf(page, 'R1.2')).toBeNull();
  await button(page, 'Redo Draw wire').click();
  await expect(sheet(page).locator('[data-wire]')).toHaveCount(1);
  await saved(page);
  await page.reload();
  await expect(sheet(page).locator('[data-wire]')).toHaveCount(1);
  expect(await netOf(page, 'D1.1')).toBe('N1');
});

test('an older design is listed as not drawn, and drawing it changes no connection', async ({ page }) => {
  await newProject(page, 'Older', 'LED indicator example');
  await button(page, 'Draw all 3').click();
  await expect(sheet(page).locator('[data-part]')).toHaveCount(3);
  // Connected without a wire: the net's name stands at each pin.
  expect(await netOf(page, 'J1.1')).toBe('+5V');
  await tab(page, 'Nets');
  await expect(page.getByText('3 nets have connections the drawing does not show yet.')).toBeVisible();
  await button(page, 'Fit').click();
  await tool(page, 'Wire');
  await wire(page, 'J1.1', 'R1.1');
  expect(await netOf(page, 'R1.1')).toBe('+5V');
  await expect(page.getByText('2 nets have connections the drawing does not show yet.')).toBeVisible();
});

/** Real touches, so the browser decides for itself what scrolls. */
async function touch(page: Page, ...fingers: { x: number; y: number }[][]) {
  const client = await page.context().newCDPSession(page);
  const at = (i: number) => fingers.map((f, id) => ({ x: Math.round(f[i]!.x), y: Math.round(f[i]!.y), id }));
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
  for (let i = 1; i < fingers[0]!.length; i++) await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(i) });
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await client.detach();
}
const path = (a: { x: number; y: number }, b: { x: number; y: number }, steps = 8) => Array.from({ length: steps + 1 }, (_, i) => ({ x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps }));
const frame = async (page: Page) => (await sheet(page).getAttribute('viewBox'))!.split(' ').map(Number) as [number, number, number, number];

test('a finger slides the paper, two zoom it, and neither scrolls the page', async ({ page }) => {
  await newProject(page, 'Fingers', 'LED indicator example');
  await button(page, 'Draw all 3').click();
  await button(page, 'Fit').click();
  const box = (await sheet(page).boundingBox())!;
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const [x, y, w] = await frame(page);
  const scrolled = () => page.evaluate(() => scrollY + document.querySelector('main')!.scrollTop);
  const rest = await scrolled();
  // Empty paper, below the parts.
  await touch(page, path({ x: 40, y: box.y + 90 }, { x: 100, y: box.y + 60 }));
  const slid = await frame(page);
  expect([slid[0] < x, slid[1] > y, slid[2]]).toEqual([true, true, w]);
  await touch(page, path({ x: middle.x - 20, y: middle.y }, { x: middle.x - 110, y: middle.y }), path({ x: middle.x + 20, y: middle.y }, { x: middle.x + 110, y: middle.y }));
  expect((await frame(page))[2]).toBeLessThan(w / 3);
  expect(await scrolled()).toBe(rest);
  // Below the drawing, the same finger scrolls the page as usual.
  await touch(page, path({ x: 190, y: 700 }, { x: 190, y: 540 }));
  await expect.poll(scrolled).toBeGreaterThan(rest + 20);
});

test('a selected part is dragged with its wires, in one undo step', async ({ page }) => {
  await newProject(page, 'Drag', 'Blank project');
  await addPart(page, 'Resistor');
  await addPart(page, 'LED');
  await button(page, 'Fit').click();
  await tool(page, 'Wire');
  await wire(page, 'R1.2', 'D1.1');
  await tool(page, 'Select');
  const wirePath = () => sheet(page).locator('[data-wire]').getAttribute('d');
  const before = await wirePath();
  const [a, b] = [await pinAt(page, 'D1.1'), await pinAt(page, 'D1.2')];
  const body = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  await page.touchscreen.tap(body.x, body.y);
  await expect(page.getByTestId('selected-symbol')).toBeAttached();
  await expect(page.getByRole('heading', { name: 'D1' })).toBeVisible();
  await touch(page, path(body, { x: body.x + 30, y: body.y + 45 }));
  await expect.poll(wirePath).not.toBe(before);
  // The wire still ends on the pin it is joined to.
  expect(await wirePath()).toContain((await page.locator('[data-pin="D1.1"]').getAttribute('data-at'))!);
  expect(await netOf(page, 'D1.1')).toBe('N1');
  await button(page, 'Undo Move on drawing').click();
  await expect.poll(wirePath).toBe(before);
});

test('wires that cross stay apart, and a junction joins them only when asked', async ({ page }) => {
  await newProject(page, 'Crossing', 'Blank project');
  for (let i = 0; i < 4; i++) await addPart(page, 'Resistor');
  await button(page, 'Fit').click();
  const pins = await page.locator('[data-pin]').evaluateAll((all) => all.map((g) => ({ name: (g as HTMLElement).dataset.pin!, at: (g as HTMLElement).dataset.at!.split(' ').map(Number) as [number, number] })));
  // Two pairs whose straight lines cross: the leftmost to the rightmost, and the top to the bottom.
  const across = [...pins].sort((p, q) => p.at[0] - q.at[0]);
  const rest = pins.filter((p) => p !== across[0] && p !== across.at(-1)).sort((p, q) => p.at[1] - q.at[1]);
  await tool(page, 'Wire');
  await wire(page, across[0]!.name, across.at(-1)!.name);
  await wire(page, rest[0]!.name, rest.at(-1)!.name);
  const nets = async () => [await netOf(page, across[0]!.name), await netOf(page, rest[0]!.name)];
  expect(await nets()).toEqual(['N1', 'N2']);
  await expect(sheet(page).locator('[data-junction]')).toHaveCount(0);
  // Now on purpose: from a spare pin onto the first wire.
  const spare = rest.find((p) => p !== rest[0] && p !== rest.at(-1))!;
  await tapPin(page, spare.name);
  const on = await sheet(page).locator('[data-wire]').first().evaluate((el) => {
    const line = el as unknown as SVGPathElement;
    const p = line.getPointAtLength(line.getTotalLength() * 0.5);
    return [p.x, p.y] as [number, number];
  });
  const at = await onScreen(page, on[0], on[1]);
  await page.mouse.click(at.x, at.y);
  const question = page.getByRole('dialog');
  if (await question.isVisible()) await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(sheet(page).locator('[data-junction]')).toHaveCount(1);
  expect(await netOf(page, spare.name)).toBe('N1');
  expect(await nets()).toEqual(['N1', 'N2']);
});

test('names, supplies and open pins are placed on pins, and joining two named nets asks first', async ({ page }) => {
  await newProject(page, 'Names', 'Blank project');
  await addPart(page, 'NE555');
  await addPart(page, 'Resistor');
  await button(page, 'Fit').click();
  const form = page.getByRole('dialog');
  await tool(page, 'Label');
  await tapPin(page, 'U1.3');
  await form.getByLabel('Net name').fill('OUT');
  await form.getByRole('button', { name: 'Place' }).click();
  await expect(sheet(page).locator('[data-label="OUT"]')).toBeAttached();
  expect(await netOf(page, 'U1.3')).toBe('OUT');
  await tool(page, 'Power');
  await tapPin(page, 'U1.8');
  await form.getByRole('button', { name: '+5V' }).click();
  await form.getByRole('button', { name: 'Place' }).click();
  await tool(page, 'Ground');
  await tapPin(page, 'U1.1');
  await form.getByRole('button', { name: 'Place' }).click();
  expect([await netOf(page, 'U1.8'), await netOf(page, 'U1.1')]).toEqual(['+5V', 'GND']);
  await tool(page, 'No connect');
  await tapPin(page, 'U1.5');
  await expect(page.getByTestId('no-connect')).toHaveCount(1);

  await tool(page, 'Label');
  await tapPin(page, 'R1.1');
  await form.getByLabel('Net name').fill('LAMP');
  await form.getByRole('button', { name: 'Place' }).click();
  await tool(page, 'Wire');
  await tapPin(page, 'U1.3');
  await tapPin(page, 'R1.1');
  await expect(form.getByText('OUT and LAMP are two different nets. This joins them into one, everywhere.')).toBeVisible();
  await form.getByRole('button', { name: 'Join as LAMP' }).click();
  expect([await netOf(page, 'U1.3'), await netOf(page, 'R1.1')]).toEqual(['LAMP', 'LAMP']);
  // Power to ground has no "anyway".
  await tapPin(page, 'U1.8');
  await tapPin(page, 'U1.1');
  await expect(page.getByRole('alert')).toContainText('short circuit');
  await expect(form).toBeHidden();
});

test('sheets inside sheets connect through their block', async ({ page }) => {
  await newProject(page, 'Nested', 'Blank project');
  await addPart(page, 'Resistor');
  await tab(page, 'Sheets');
  await page.getByLabel('New sheet name').fill('Amp');
  await button(page, /^Add inside/).click();
  await expect(sheet(page).locator('[data-sheet="Amp"]')).toBeAttached();
  await page.getByRole('listitem').getByRole('button', { name: /^Amp/ }).click();
  await addPart(page, 'LED');
  await button(page, 'Fit').click();
  await tool(page, 'Label');
  await tapPin(page, 'D1.1');
  const form = page.getByRole('dialog');
  await form.getByLabel('Net name').fill('IN');
  await form.getByText('Also show it on this sheet’s block outside').click();
  await form.getByRole('button', { name: 'Place' }).click();
  await tab(page, 'Sheets');
  await page.getByRole('listitem').getByRole('button', { name: /^Sheet 1|^Main/ }).click();
  await button(page, 'Fit').click();
  await tool(page, 'Wire');
  await tapPin(page, 'R1.2');
  const block = (await sheet(page).locator('[data-sheet="Amp"] path').first().boundingBox())!;
  await page.mouse.click(block.x + 1, block.y + block.height / 2);
  expect(await netOf(page, 'R1.2')).toBe('IN');
  await tab(page, 'Sheets');
  await button(page, 'Delete sheet').first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('alert')).toContainText('has sheets inside it');
});

test('a part is edited from the list, and deleting one that is on the board asks first', async ({ page }) => {
  const id = await newProject(page, 'Edit', 'Routed 4-layer example');
  await button(page, /^Draw all/).click();
  await button(page, /^R1/).first().click();
  await tab(page, 'Inspect');
  await page.getByLabel('Value').fill('4.7 kΩ');
  await page.getByLabel('Value').press('Enter');
  await page.getByLabel('Reference').fill('U1');
  await page.getByLabel('Reference').press('Enter');
  await expect(page.getByText('U1 is already in use.')).toBeVisible();
  await page.getByLabel('Reference').fill('R10');
  await page.getByLabel('Reference').press('Enter');
  await expect(page.getByRole('heading', { name: 'R10' })).toBeVisible();
  await expect(page.getByText('Passive').first()).toBeVisible();
  await button(page, 'Delete part').click();
  const ask = page.getByRole('dialog');
  await expect(ask).toContainText('R10 is on the board. Deleting takes it off the board too, and leaves any tracks behind. You can undo this.');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(sheet(page).locator('[data-part="R10"]')).toBeAttached();
  await button(page, 'Delete part').click();
  await ask.getByRole('button', { name: 'Delete' }).click();
  await expect(sheet(page).locator('[data-part="R10"]')).toHaveCount(0);
  await go(page, `#p-${id}-board3d`);
  await expect(page.getByRole('tablist', { name: 'Board tools' })).toBeVisible();
  await expect(button(page, /^R2/).first()).toBeVisible();
  await expect(button(page, /^R10/)).toHaveCount(0);
  await go(page, `#p-${id}-schematic`);
  await button(page, 'Undo Delete part').click();
  await expect(sheet(page).locator('[data-part="R10"]')).toBeAttached();
});

test('the sheet works from a keyboard @layout', async ({ page }) => {
  await newProject(page, 'Keys', 'Blank project');
  await addPart(page, 'Resistor');
  await sheet(page).focus();
  const at = () => page.locator('[data-pin="R1.1"]').getAttribute('data-at');
  const before = await at();
  await page.keyboard.press('ArrowRight');
  expect(await at()).not.toBe(before);
  await page.keyboard.press('r');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('selected-symbol')).toHaveCount(0);
  const [, , wide] = await frame(page);
  await page.keyboard.press('+');
  expect((await frame(page))[2]).toBeLessThan(wide);
});

test('nothing in the studio runs off a narrow or low screen @layout', async ({ page }) => {
  await newProject(page, 'Narrow', 'Routed 4-layer example');
  await button(page, /^Draw all/).click();
  for (const [width, height] of [[320, 568], [384, 824], [568, 320], [824, 384], [1280, 800]] as const) {
    await page.setViewportSize({ width, height });
    for (const name of ['Inspect', 'Parts', 'Sheets', 'Nets', 'Checks']) {
      await tab(page, name);
      expect([width, name, await page.evaluate(() => Math.max(document.documentElement.scrollWidth - innerWidth, document.querySelector('main')!.scrollWidth - document.querySelector('main')!.clientWidth))]).toEqual([width, name, 0]);
      const small = await page.getByRole('tabpanel').getByRole('button').evaluateAll((all) => all.filter((b) => b.getClientRects().length && b.getBoundingClientRect().height < 43.5).map((b) => b.textContent));
      expect(small).toEqual([]);
    }
    expect((await sheet(page).boundingBox())!.height).toBeGreaterThan(150);
  }
});

test('the board is updated after a look at what changed, and shown in 3D', async ({ page }) => {
  test.setTimeout(90_000);
  const id = await newProject(page, 'Update', 'Routed 4-layer example');
  await tab(page, 'Board');
  await expect(page.getByText('The board is up to date with the schematic.')).toBeVisible();
  await addPart(page, 'CRCW0805 series');
  await tab(page, 'Inspect');
  await expect(page.getByLabel('Reference')).toHaveValue('R4');
  // A track of OUT is left touching a pad that has moved to another net.
  await tab(page, 'Parts');
  await button(page, 'Draw R3').click();
  await tab(page, 'Inspect');
  await button(page, 'Disconnect pin 1').click();
  await tab(page, 'Board');
  await expect(page.getByText('Parts to place (1)')).toBeVisible();
  await expect(page.getByTestId('board-review')).toContainText(/Copper of OUT .* touches R3 pad 1/);
  const apply = button(page, 'Update board and place 1');
  await expect(apply).toBeDisabled();
  await page.getByLabel('I have seen this').check();
  await page.getByLabel('Take that copper off the board').check();
  await apply.click();
  await expect(page.getByRole('status').filter({ hasText: 'Board updated: placed R4; took off' })).toBeVisible();
  await expect(page.getByText('The board is up to date with the schematic.')).toBeVisible();
  await go(page, `#p-${id}-board3d`);
  await expect(page.getByTestId('board-view')).toHaveAttribute('data-camera', /\d/, { timeout: 25_000 });
  await tab(page, 'Parts');
  await expect(page.getByRole('listitem').getByRole('button', { name: /^R4/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Not on the board yet' })).toHaveCount(0);
  // The whole update is one step.
  await go(page, `#p-${id}-schematic`);
  await button(page, 'Undo Update board from schematic').click();
  await tab(page, 'Board');
  await expect(page.getByText('Parts to place (1)')).toBeVisible();
});
