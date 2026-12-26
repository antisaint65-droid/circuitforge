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
