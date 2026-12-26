import { test, expect } from '@playwright/test';
import { storageFor, markFirstRunSeen } from './fixtures.js';

/**
 * The Nutrition page end to end: what is put on the plate is what is logged,
 * what is logged is what the page counts, and every day can be corrected.
 */
test.use({ storageState: storageFor('client') });
test.beforeEach(async ({ page }) => { await page.addInitScript(markFirstRunSeen); });

const day = async (page, key) => {
  const { days, today, target } = await (await page.request.get(`/api/me/nutrition/days${key ? `?from=${key}&to=${key}` : ''}`)).json();
  return { ...(days[key || today] || { meals: [], eaten: { calories: 0 } }), today, target };
};
const eaten = async (page, key) => (await day(page, key)).eaten.calories;
const shift = (key, n) => new Date(Date.parse(`${key}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const n0 = (v) => Math.round(v).toLocaleString('en-IN');

test('typed food is weighed up, logged, corrected and taken back', async ({ page }) => {
  const before = await day(page);
  await page.goto('/app/client/nutrition');
  const hero = page.locator('.nt-hero');
  await expect(hero).toContainText(`${n0(before.eaten.calories)} of ${n0(before.target.calories)} eaten`);

  const box = page.getByLabel('What did you eat?');
  await box.fill('2 roti');
  await box.press('Enter');
  // The page already says what it would leave; nothing is logged yet.
  await expect(hero).toContainText('after this');
  expect(await eaten(page)).toBe(before.eaten.calories);

  await page.getByRole('button', { name: /^Log \d/ }).click();
  const row = page.locator('[data-tour="nutrition-meals"]').getByRole('listitem').filter({ hasText: '2 roti' });
  await expect(row).toBeVisible();
  const two = (await eaten(page)) - before.eaten.calories;
  expect(two).toBeGreaterThan(100);
  await expect(hero).toContainText(`${n0(before.eaten.calories + two)} of`);

  // Three, not two: half as much again, here and on the server.
  await row.getByRole('button', { name: /kcal$/ }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('button', { name: 'More', exact: true }).click();
  await sheet.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sheet).toBeHidden();
  const three = page.locator('[data-tour="nutrition-meals"]').getByRole('listitem').filter({ hasText: '3 roti' });
  await expect(three).toBeVisible();
  await expect.poll(async () => Math.abs((await eaten(page)) - before.eaten.calories - two * 1.5)).toBeLessThanOrEqual(1);

  await three.getByRole('button', { name: /^Remove/ }).click();
  await expect(three).toHaveCount(0);
  await expect.poll(() => eaten(page)).toBe(before.eaten.calories);
});

test('logging does not wait for the server, and a failed save puts the food back', async ({ page }) => {
  const before = await day(page);
  await page.goto('/app/client/nutrition');
  const hero = page.locator('.nt-hero');
  const meals = page.locator('[data-tour="nutrition-meals"]');
  const box = page.getByLabel('What did you eat?');
  const put = async () => { await box.fill('1 banana'); await box.press('Enter'); await page.getByRole('button', { name: /^Log \d/ }).waitFor(); };

  // The save is held back: the page has counted the food all the same.
  let letGo; const held = new Promise((r) => { letGo = r; });
  await page.route('**/api/me/nutrition/log-batch', async (route) => { await held; await route.continue(); });
  await put();
  await page.getByRole('button', { name: /^Log \d/ }).click();
  const row = meals.getByRole('button', { name: /^Remove banana/i }).last();
  await expect(row).toBeVisible();
  await expect(hero).not.toContainText(`${n0(before.eaten.calories)} of`);
  await expect(hero).not.toContainText('after this');
  expect(await eaten(page)).toBe(before.eaten.calories);
  // Taken off again before it was even saved: it does not come back.
  await row.click();
  await expect(hero).toContainText(`${n0(before.eaten.calories)} of`);
  letGo();
  await expect.poll(async () => (await day(page)).meals.filter((m) => /banana/i.test(m.name)).length).toBe(before.meals.filter((m) => /banana/i.test(m.name)).length);
  await expect(hero).toContainText(`${n0(before.eaten.calories)} of`);

  // It could not be saved: off the day, back on the plate, and said so.
  await page.unroute('**/api/me/nutrition/log-batch');
  await page.route('**/api/me/nutrition/log-batch', (route) => route.fulfill({ status: 422, contentType: 'application/json', body: '{"error":"That did not save."}' }));
  await put();
  await page.getByRole('button', { name: /^Log \d/ }).click();
  await expect(page.getByRole('alert')).toHaveText('That did not save.');
  await expect(page.getByRole('list', { name: 'Ready to log' })).toContainText(/banana/i);
  await expect(hero).toContainText(`${n0(before.eaten.calories)} of`);
});

test('a food by its own numbers is kept, goes into a meal, and comes back', async ({ page }) => {
  const tag = Date.now();
  const before = await eaten(page);
  await page.goto('/app/client/nutrition');
  await page.getByRole('button', { name: /^Log food/ }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('button', { name: 'Your own numbers' }).click();
  await sheet.getByRole('button', { name: 'Add to plate' }).click();
  await expect(sheet.getByRole('alert')).toHaveText('Give it a name.');
  await sheet.getByLabel('Name').fill(`Shake ${tag}`);
  await sheet.getByLabel('Protein').fill('30');
  await sheet.getByLabel('Carbs').fill('10');
  await sheet.getByLabel('Fat').fill('5');
  await expect(sheet).toContainText('The macros come to 205 kcal');
  await sheet.getByLabel('Save it for next time').check();
  await sheet.getByRole('button', { name: 'Add to plate' }).click();

  // Two of them, and a roti, saved as a meal.
  await sheet.getByRole('button', { name: `More Shake ${tag}` }).click();
  const box = sheet.getByLabel(/^Search for a food/);
  await box.fill('1 roti');
  await box.press('Enter');
  await expect(sheet.getByRole('button', { name: /^More Roti/ })).toBeVisible();
  await sheet.getByRole('button', { name: 'Save as a meal' }).click();
  await sheet.getByLabel('Name').fill(`Lunch ${tag}`);
  await sheet.getByRole('button', { name: 'Save', exact: true }).click();
  await sheet.getByRole('button', { name: 'Log', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect.poll(async () => (await eaten(page)) - before).toBeGreaterThan(450);
  const { meals: all } = await day(page);
  const logged = all.filter((m) => m.name === `Shake ${tag}`);
  expect(logged.map((m) => [m.quantity, m.calories, m.protein])).toEqual([[2, 410, 60]]);

  // From "Saved", the meal puts both foods on the plate as they were.
  await page.getByRole('button', { name: 'Saved foods and meals' }).click();
  await expect(sheet).toContainText(`Shake ${tag}`);
  await sheet.getByRole('button', { name: new RegExp(`^Lunch ${tag}`) }).click();
  await expect(sheet.getByRole('button', { name: new RegExp(`^Shake ${tag}, 2 `) })).toBeVisible();
  await page.keyboard.press('Escape');

  // Left as it was found.
  for (const m of (await day(page)).meals.filter((x) => x.name.includes(tag) || /roti/i.test(x.name))) await page.request.delete(`/api/me/meal-logs/${m.id}`);
  const { meals } = await (await page.request.get('/api/me/meals')).json();
  for (const m of meals.filter((x) => x.name.includes(tag))) await page.request.delete(`/api/me/meals/${m.id}`);
  const { mine } = await (await page.request.get('/api/me/foods')).json();
  for (const f of mine.filter((x) => x.name.includes(tag))) await page.request.delete(`/api/me/foods/${f.id}`);
  expect(await eaten(page)).toBe(before);
});

test('an earlier day opens from its ring and from Food history, and food goes on that day', async ({ page }) => {
  const { today } = await day(page);
  const key = shift(today, -2);
  const was = { then: await eaten(page, key), now: await eaten(page) };
  await page.goto('/app/client/nutrition');
  await page.locator(`.nt-strip [data-day="${key}"]`).click();
  await expect(page).toHaveURL(new RegExp(`day=${key}$`));
  await expect(page.getByRole('button', { name: 'Back to today' })).toBeVisible();
  await expect(page.locator('.nt-big')).toHaveText(n0(was.then));

  const box = page.getByLabel('What did you eat?');
  await box.fill('1 banana');
  await box.press('Enter');
  await page.getByRole('button', { name: /^Log \d/ }).click();
  await expect.poll(() => eaten(page, key)).toBeGreaterThan(was.then);
  expect(await eaten(page)).toBe(was.now);
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => eaten(page, key)).toBe(was.then);

  await page.getByRole('link', { name: 'Food history' }).first().click();
  await expect(page.getByRole('heading', { name: 'Food history' })).toBeVisible();
  if (key.slice(0, 7) !== today.slice(0, 7)) await page.getByRole('button', { name: 'Month before' }).click();
  await page.locator(`a[href$="day=${key}"]`).click();
  await expect(page.locator('.nt-big')).toHaveText(n0(was.then));
});

test('water adds up, however fast it is tapped', async ({ page }) => {
  const { water } = await day(page);
  await page.goto('/app/client/nutrition');
  const card = page.locator('[data-tour="nutrition-water"]');
  const add = card.getByRole('button', { name: 'Add 250 ml of water' });
  await add.click(); await add.click(); await add.click();
  await expect.poll(async () => (await day(page)).water).toBeCloseTo(water + 0.75, 2);
  const less = card.getByRole('button', { name: 'Remove 250 ml of water' });
  await less.click(); await less.click(); await less.click();
  await expect.poll(async () => (await day(page)).water).toBeCloseTo(water, 2);
});
