import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';

/** The checks as a person meets them: found, explained, reached with one tap, and never switched off by learning settings. */
test.beforeEach(({ page }) => {
  test.setTimeout(90_000);
  page.on('pageerror', (error) => {
    throw error;
  });
});

const FROM_070 = JSON.parse(readFileSync('tests/fixtures/format6-project.cforge.json', 'utf8'));
const go = (page: Page, hash: string) => page.evaluate((h) => void (location.hash = h), hash);
const saved = (page: Page) => expect(page.getByRole('banner').getByRole('status')).toHaveText('Saved');
const checks = (page: Page) => page.getByTestId('checks');
const rule = (page: Page, id: string) => checks(page).locator(`[data-rule="${id}"]`);
const board = (page: Page) => page.getByTestId('board-view');

async function open(page: Page, change: (project: typeof FROM_070.project) => void = () => {}) {
  const file = structuredClone(FROM_070);
  change(file.project);
  await page.goto('./#projects');
  await page.getByLabel('Project backup file').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) });
  await expect(page.getByRole('heading', { level: 1, name: file.project.name })).toBeVisible();
  return file.project.id as string;
}
const track = (project: typeof FROM_070.project, over: object) => project.pcb.tracks.push({ id: 'stray', netId: 'n-out', layerId: 'f-cu', width: 250_000, start: { x: 10e6, y: 3e6 }, end: { x: 14e6, y: 3e6 }, ...over });

test('a project from 0.7.0 has no new errors or warnings, and says what was not checked', async ({ page }) => {
  await open(page);
  await expect(checks(page).getByRole('status')).toHaveText(/^0 errors, 0 warnings, \d notes?$/);
  await expect(rule(page, 'copper-not-checked')).toContainText('Note · Board (DRC) · Can’t verify');
  await expect(rule(page, 'copper-not-checked')).toContainText('the gaps inside them were not checked');
  await expect(rule(page, 'copper-not-checked')).toContainText('Nobody has set a limit for copper ring');
  await expect(checks(page).getByTestId('muted')).toHaveCount(0);
});

test('a connection that only a copper area makes is never shown as joined', async ({ page }) => {
  const id = await open(page);
  await expect(rule(page, 'not-routed')).toHaveCount(0);
  await expect(rule(page, 'joined-by-area')).toContainText('Note · Board (DRC) · Can’t verify');
  await expect(rule(page, 'joined-by-area')).toContainText(/\d+ connections depend on a copper area whose fill is not worked out, so they are not confirmed/);
  await go(page, `#p-${id}-board3d`);
  await expect(board(page)).toBeVisible({ timeout: 30_000 });
  await page.getByRole('tab', { name: 'Layers' }).click();
  await expect(page.getByLabel('Show connections not confirmed')).not.toBeChecked();
  await page.getByLabel('Show connections not confirmed').check();
  await expect(page.locator('main')).toContainText('Dashed blue lines depend on a copper area whose fill is not worked out');
});

test('a factory profile is only applied when chosen, names its source, and can be undone', async ({ page }) => {
  const id = await open(page, (p) => track(p, { start: { x: 10e6, y: 0.47e6 }, end: { x: 14e6, y: 0.47e6 } }));
  await expect(rule(page, 'copper-near-edge')).toHaveCount(0);
  await checks(page).getByRole('link', { name: 'Rules and limits' }).click();
  await expect(page.getByLabel('Profile', { exact: true })).toHaveValue('none');
  const row = page.getByRole('row', { name: /^Gap to board edge/ });
  await expect(row).toContainText('0.3 mm');
  await page.getByLabel('Profile', { exact: true }).selectOption('oshpark-4');
  await expect(row).toContainText('0.381 mm');
  await expect(row).toContainText('OSH Park, 4 layers');
  await expect(page.getByTestId('profile-source')).toContainText(/Read from OSH Park’s own pages on .*2026/);
  await expect(page.getByTestId('profile-source').getByRole('link').first()).toHaveAttribute('href', 'https://docs.oshpark.com/services/four-layer');
  await go(page, `#p-${id}`);
  await expect(rule(page, 'copper-near-edge')).toContainText('is 0.345 mm from the board edge; the minimum is 0.381 mm, set by OSH Park, 4 layers.');
  await expect(rule(page, 'copper-near-edge')).toContainText('Error · Board (DRC) · Verified');
  await expect(rule(page, 'copper-near-edge')).toContainText('Why it matters: Cutting the board can tear or expose copper');
  await expect(rule(page, 'copper-near-edge')).toContainText('What to do: Move the copper inward');

  // The person's own figures, which start empty.
  await go(page, `#p-${id}-rules`);
  await page.getByLabel('Profile', { exact: true }).selectOption('custom');
  await page.getByLabel('Copper ring', { exact: true }).fill('0.5');
  await page.getByLabel('Copper ring', { exact: true }).press('Enter');
  await expect(page.getByRole('row', { name: /^Copper ring/ })).toContainText('0.5 mmMy factory');
  await expect(row).toContainText('0.3 mm');
  await go(page, `#p-${id}`);
  await expect(rule(page, 'annular-ring')).toContainText('set by My factory');
  await saved(page);
  await page.reload();
  await expect(rule(page, 'annular-ring')).toContainText('set by My factory');
});

test('a tap goes to the spot on the board and on the sheet', async ({ page }) => {
  const id = await open(page, (p) => {
    track(p, { layerId: 'b-cu', start: { x: 10e6, y: 0.2e6 }, end: { x: 14e6, y: 0.2e6 } });
    p.components.find((c: { reference: string }) => c.reference === 'D1').reference = 'R3';
  });
  await rule(page, 'copper-near-edge').getByRole('button', { name: /^Show on board, back copper/ }).click();
  await expect(page).toHaveURL(new RegExp(`#p-${id}-board3d$`));
  await expect(board(page)).toHaveAttribute('data-camera', /\d/, { timeout: 25_000 });
  // From below, because that is where the copper is.
  await expect.poll(async () => Number((await board(page).getAttribute('data-camera'))!.split(' ')[2])).toBeLessThan(0);
  await expect(page.getByRole('tab', { name: 'Checks' })).toHaveAttribute('aria-selected', 'true');

  // From there straight to the sheet, and the finding is still at hand.
  await rule(page, 'duplicate-reference').getByRole('button', { name: /^Show on sheet Main/ }).click();
  await expect(page).toHaveURL(new RegExp(`#p-${id}-schematic$`));
  const mark = page.getByTestId('sheet-mark');
  await expect(mark).toBeVisible();
  const [sheet, ring] = [(await page.getByTestId('sheet').boundingBox())!, (await mark.boundingBox())!];
  expect(ring.x).toBeGreaterThan(sheet.x);
  expect(ring.x + ring.width).toBeLessThan(sheet.x + sheet.width);
  expect(ring.y + ring.height).toBeLessThan(sheet.y + sheet.height);
  await expect(rule(page, 'duplicate-reference')).toContainText('2 parts are all named R3');
  // Within the studio it is already in.
  await rule(page, 'duplicate-reference').getByRole('button', { name: /^Show on sheet Main/ }).click();
  await expect(mark).toBeVisible();
});

test('findings follow each edit', async ({ page }) => {
  const id = await open(page);
  await go(page, `#p-${id}-schematic`);
  await page.getByRole('tab', { name: 'Nets' }).click();
  await page.getByRole('button', { name: /^\+5V/ }).click();
  const volts = page.getByLabel('Voltage', { exact: true });
  await volts.fill('24');
  await volts.press('Enter');
  await page.getByLabel('Expected current').fill('5');
  await page.getByLabel('Expected current').press('Enter');
  await page.getByRole('tab', { name: 'Checks' }).click();
  const over = rule(page, 'over-absolute-maximum');
  await expect(over).toContainText('U1 has a supply of 24 V. That is above its absolute maximum, 18 V');
  await expect(over).toContainText('NE555 datasheet, SLFS022K');
  await expect(rule(page, 'track-current')).toContainText('Warning · Board (DRC) · Recommendation');
  await page.getByRole('button', { name: /^Undo/ }).click();
  await expect(rule(page, 'track-current')).toHaveCount(0);
  await page.getByRole('button', { name: /^Undo/ }).click();
  await expect(over).toHaveCount(0);
});

test('checks can be muted with a count left behind, except the ones that guard against harm', async ({ page }) => {
  const id = await open(page, (p) => {
    p.connectivity.nets.find((n: { name: string }) => n.name === '+5V').nominalVoltage = 170;
  });
  const before = await checks(page).getByRole('status').textContent();
  await go(page, `#p-${id}-rules`);
  await page.getByText('Electrical (ERC)').click();
  await page.getByText('Safety', { exact: false }).last().click();
  await expect(page.getByRole('listitem').filter({ hasText: 'Hazardous voltage' })).toContainText('Warning, always on');
  await expect(page.getByLabel('Hazardous voltage')).toHaveCount(0);
  await expect(page.getByLabel('Beyond a part’s absolute maximum')).toHaveCount(0);
  await page.getByLabel('Rating not on record').selectOption('muted');
  await go(page, `#p-${id}`);
  await expect(checks(page).getByTestId('muted')).toContainText(/1 check muted in this project, hiding \d findings?: Rating not on record/);
  await expect(rule(page, 'rating-not-available')).toHaveCount(0);
  await expect(checks(page)).toContainText('+5V is 170 V, high enough to injure');
  expect(await checks(page).getByRole('status').textContent()).not.toBe(before);
});

test('learning settings change no finding, for the whole app or for one studio', async ({ page }) => {
  const id = await open(page, (p) => {
    p.connectivity.nets.find((n: { name: string }) => n.name === '+5V').nominalVoltage = 170;
    track(p, { start: { x: 10e6, y: 0.2e6 }, end: { x: 14e6, y: 0.2e6 } });
  });
  const findings = async () => {
    await expect(checks(page)).toContainText('board edge');
    return checks(page).locator('[data-rule] h3:not(aside *), [data-finding], [data-rule] dl, [role=status]').allTextContents();
  };
  await go(page, `#p-${id}-schematic`);
  await page.getByRole('tab', { name: 'Checks' }).click();
  const guided = await findings();
  expect(guided.length).toBeGreaterThan(8);
  await go(page, '#preferences');
  await page.locator('label', { hasText: /^Off$/ }).first().click();
  await go(page, `#p-${id}-schematic`);
  await expect(checks(page).getByRole('button', { name: /^Close/ })).toHaveCount(0);
  expect(await findings()).toEqual(guided);
});

test('voltage domains and rules of one’s own are entered on the phone', async ({ page }) => {
  const id = await open(page);
  await go(page, `#p-${id}-rules`);
  await expect(page.getByText('Wide supply', { exact: true })).toBeVisible();
  await page.getByLabel('Rule name').fill('Ring');
  await page.getByLabel('Limit', { exact: true }).selectOption('annular_ring');
  await page.getByLabel('At least').fill('0.4');
  await page.getByLabel('At least').press('Enter');
  await page.getByRole('button', { name: 'Add rule' }).click();
  await expect(page.getByRole('row', { name: /^Copper ring/ })).toContainText('your rule “Ring”');
  // The project came with a domain called Logic.
  await page.getByLabel('Lowest allowed').fill('0');
  await page.getByLabel('Lowest allowed').press('Enter');
  await page.getByLabel('Highest allowed').fill('3.6');
  await page.getByLabel('Highest allowed').press('Enter');
  await go(page, `#p-${id}-schematic`);
  await page.getByRole('tab', { name: 'Nets' }).click();
  await page.getByRole('button', { name: /^\+5V/ }).click();
  await page.getByLabel('Voltage domain').selectOption({ label: 'Logic' });
  await page.getByRole('tab', { name: 'Checks' }).click();
  await expect(rule(page, 'voltage-outside-domain')).toContainText('+5V is 5 V, and Logic allows 0 V to 3.6 V');
  await expect(rule(page, 'annular-ring')).toContainText('set by your rule “Ring”');
});

test('the rules and a long list of findings fit a phone @layout', async ({ page }) => {
  const id = await open(page, (p) => {
    for (let i = 0; i < 30; i++) track(p, { id: `s${i}`, start: { x: 10e6 + i * 1e5, y: 0.1e6 }, end: { x: 10.05e6 + i * 1e5, y: 0.1e6 } });
  });
  const edge = rule(page, 'copper-near-edge');
  await expect(edge.locator('li')).toHaveCount(3);
  await edge.getByRole('button', { name: 'Show 27 more' }).click();
  await expect(edge.locator('li')).toHaveCount(30);
  for (const width of [320, 360, 412]) {
    await page.setViewportSize({ width, height: 780 });
    for (const hash of [`#p-${id}`, `#p-${id}-rules`]) {
      await go(page, hash);
      if (hash.endsWith('rules')) await page.locator('details').evaluateAll((all) => all.forEach((d) => d.setAttribute('open', '')));
      const found = await page.evaluate(() => {
        const main = document.querySelector('main')!;
        const small = [...main.querySelectorAll<HTMLElement>('button, select, input:not([type=checkbox]):not(.sr-only), summary')].filter((e) => e.offsetParent && e.getBoundingClientRect().height < 43.5).map((e) => e.textContent);
        return { sideways: Math.max(0, document.documentElement.scrollWidth - innerWidth, main.scrollWidth - main.clientWidth), small };
      });
      expect(found, `${hash} at ${width}`).toEqual({ sideways: 0, small: [] });
    }
  }
});
