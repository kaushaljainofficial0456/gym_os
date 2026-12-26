/**
 * The member's Progress page: one period for every figure, charts that can
 * be read without a mouse, and the things you can record there. Anything it
 * would save is caught before it reaches the server, so the seeded member
 * stays the same for the other specs.
 */
import { test, expect } from '@playwright/test';
import { storageFor, markFirstRunSeen } from './fixtures.js';

test.use({ storageState: storageFor('client'), viewport: { width: 390, height: 844 } });

const section = (page, name) => page.getByRole('region', { name, exact: true });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(markFirstRunSeen);
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

const open = async (page, path = '/app/client/progress') => {
  await page.goto(path);
  await expect(section(page, 'Weight')).toBeVisible();
};

test('one period changes every figure, and agrees with the figures at the top', async ({ page }) => {
  await open(page);
  const period = (name) => page.getByRole('tablist', { name: 'Period' }).getByRole('tab', { name, exact: true });
  await expect(period('1M')).toHaveAttribute('aria-selected', 'true');
  const top = page.locator('.pg-glance button');
  await expect(top).toHaveCount(4);

  for (const [name, words] of [['1W', 'week'], ['3M', '3 months'], ['1M', 'month']]) {
    await period(name).click();
    const days = section(page, 'Training').locator('.pg-fig-num').first();
    await expect(section(page, 'Training').locator('.pg-fig-note').first()).toContainText(words);
    // The tile and its section are the same number.
    const tile = (await top.filter({ hasText: 'Training' }).locator('.pg-glance-v').innerText()).match(/\d+/)[0];
    await expect(days).toContainText(tile);
  }
});

test('a chart reads out one day at a time from the keyboard', async ({ page }) => {
  await open(page);
  const food = section(page, 'Food');
  await food.getByRole('tab', { name: /^Balance/ }).click();
  const chart = food.getByRole('img', { name: /columns/ });
  await chart.focus();
  await page.keyboard.press('ArrowLeft');
  const today = await food.locator('.ta-tip').innerText();
  expect(today).toContain('Today');
  await page.keyboard.press('ArrowLeft');
  await expect(food.locator('.ta-tip')).not.toContainText('Today');
  // The same reading is in the chart's own name, for a screen reader.
  const [value] = (await food.locator('.ta-tip').innerText()).split('\n');
  await expect(chart).toHaveAttribute('aria-label', new RegExp(value.replace(/[+.*?^${}()|[\]\\]/g, '\\$&')));
});

test('a figure at the top takes you to its section', async ({ page }) => {
  await open(page);
  await page.locator('.pg-glance button').filter({ hasText: 'New bests' }).click();
  await expect(section(page, 'Strength').getByRole('heading', { name: 'Strength' })).toBeInViewport();
});

for (const [param, name] of [['prs', 'Strength'], ['measurements', 'Body']]) {
  test(`?section=${param} opens on ${name}`, async ({ page }) => {
    await open(page, `/app/client/progress?section=${param}`);
    await expect(section(page, name).getByRole('heading', { name, exact: true })).toBeInViewport();
  });
}

test('a lift opens its sessions, and its best set matches the list', async ({ page }) => {
  await open(page);
  const row = section(page, 'Strength').locator('.pg-lifts button').first();
  const name = await row.locator('b').first().innerText();
  const best = await row.locator('strong').innerText();
  await row.click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('heading', { name })).toBeVisible();
  await expect(sheet.getByText('Best set', { exact: true })).toBeVisible();
  await expect(sheet.locator('.pg-sessions')).toContainText(best);
  await expect(sheet.locator('.pg-sessions li').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
});

test('logging a weight: silly values are refused, a big jump is asked about, the rest is saved in kilograms', async ({ page }) => {
  const sent = [];
  await page.route(/\/api\/clients\/[^/]+\/weights$/, (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 201, json: { ok: true } });
  });
  await open(page);
  const weight = section(page, 'Weight');
  const input = weight.getByLabel('Weight in kilograms');
  const log = weight.getByRole('button', { name: 'Log', exact: true });
  await log.click();
  await expect(weight.getByRole('status')).toHaveText('Enter your weight first');
  await input.fill('900');
  await log.click();
  await expect(weight.getByRole('status')).toContainText('too high');
  await input.fill('60');
  await log.click();
  await page.getByRole('button', { name: 'Fix it' }).click();
  expect(sent).toEqual([]);
  const now = (await weight.locator('.pg-fig-num').innerText()).match(/[\d.]+/)[0];
  await input.fill(now);
  await log.click();
  await expect(weight.getByRole('status')).toContainText('Logged');
  expect(sent).toEqual([{ weight: Number(now), source: 'manual' }]);
});

test('a wrong weigh-in can be corrected or deleted', async ({ page }) => {
  const sent = [];
  await page.route(/\/api\/clients\/[^/]+\/weights\/[^/]+$/, (route) => {
    sent.push([route.request().method(), route.request().postDataJSON()]);
    return route.fulfill({ json: { ok: true } });
  });
  await open(page);
  await section(page, 'Weight').getByRole('button', { name: 'History' }).click();
  const sheet = page.getByRole('dialog', { name: 'Weight history' });
  const rows = sheet.locator('.pg-history li');
  await expect(rows.first()).toContainText(/\d+(\.\d)? kg/);
  const before = await rows.count();

  await rows.first().getByRole('button', { name: /^Edit/ }).click();
  const box = page.getByLabel('Weight in kilograms').last();
  await box.fill('5');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('alert')).toHaveText('Enter a weight that looks right');
  await box.fill('86.9');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(rows.first()).toContainText('86.9 kg');

  await rows.nth(1).getByRole('button', { name: /^Delete/ }).click();
  await page.getByRole('dialog', { name: 'Delete this weigh-in?' }).getByRole('button', { name: 'Delete' }).click();
  await expect(rows).toHaveCount(before - 1);
  expect(sent).toEqual([['PATCH', { weight: 86.9 }], ['DELETE', null]]);
});

test('measurements: only what was filled in is saved, on the day it was measured', async ({ page }) => {
  const sent = [];
  await page.route(/\/api\/clients\/[^/]+\/measurements$/, (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 201, json: { ok: true } });
  });
  await open(page);
  await section(page, 'Body').getByRole('button', { name: 'Add measurements' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet.getByRole('alert')).toHaveText('Enter at least one measurement');
  await sheet.getByLabel('Waist in centimetres').fill('79');
  // The day is said in words and saved as a date.
  await sheet.getByLabel('Measured on').click();
  await page.getByRole('dialog', { name: 'Measured on' }).getByRole('button', { name: 'Yesterday' }).click();
  await expect(sheet.getByLabel('Measured on')).toContainText('Yesterday');
  const day = await page.evaluate(() => { const d = new Date(); d.setDate(d.getDate() - 1); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-'); });
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet).toHaveCount(0);
  expect(sent).toHaveLength(1);
  expect(sent[0].waist).toBe(79);
  expect(sent[0].taken_at.slice(0, 10)).toBe(day);
  expect(sent[0]).not.toHaveProperty('chest');
});

test('milestones open in full, with what is reached marked', async ({ page }) => {
  await open(page);
  await section(page, 'Consistency').getByRole('button', { name: 'See all milestones' }).click();
  const sheet = page.getByRole('dialog', { name: /Milestones/ });
  await expect(sheet.getByText(/\d+ of \d+ reached/)).toBeVisible();
  await sheet.getByRole('tab', { name: 'Strength' }).click();
  await expect(sheet.locator('.pg-steps').first()).toBeVisible();
});

test('a member with nothing logged is told how to start, not shown zeros', async ({ page }) => {
  await page.route(/\/progress\/intel/, async (route) => {
    const res = await route.fetch();
    const d = await res.json();
    const none = { available: false };
    Object.assign(d, {
      capabilities: Object.fromEntries(Object.keys(d.capabilities).map((k) => [k, { ...d.capabilities[k], ...none }])),
      weight: { ...d.weight, series: [], current: null, currentDate: null, from: null, change: null, trend: null },
    });
    await route.fulfill({ response: res, json: d });
  });
  await open(page);
  await expect(page.getByText('Nothing to show yet')).toBeVisible();
  await expect(page.locator('.pg-glance')).toHaveCount(0);
});

test('nothing passes the edge of the screen, from the smallest phone to a wide window', async ({ page }) => {
  for (const width of [320, 360, 430, 768, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await open(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), `${width}px`).toBeLessThanOrEqual(width);
    const cut = await page.evaluate(() => [...document.querySelectorAll('.pg-glance button, .pg-switch button, .pg-fig-num')].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.innerText));
    expect(cut, `${width}px`).toEqual([]);
  }
});

test('with timed workouts and a watch connected, every figure still fits', async ({ page }) => {
  await page.route(/\/progress\/intel/, async (route) => {
    const res = await route.fetch();
    const d = await res.json();
    d.training.days.forEach((x, i) => { x.minutes = x.trained ? 42 + ((i * 7) % 31) : 0; });
    d.training.now.minutes = 312;
    if (d.training.before) d.training.before.minutes = 275;
    d.capabilities.sleep = { available: true, source: 'Google Health Connect' };
    d.health = { days: d.training.days.map((x, i) => ({ date: x.date, sleep_duration_seconds: 25000 + (i % 5) * 900, recovery_score: 70, steps: 8839 })) };
    await route.fulfill({ response: res, json: d });
  });
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await open(page);
    const training = section(page, 'Training');
    await expect(training.getByRole('tab', { name: /^Time/ })).toContainText('5:12');
    await training.getByRole('tab', { name: /^Time/ }).click();
    // Gridlines fall on the clock: quarter, half and whole hours.
    for (const label of await training.locator('.pgc .ta-y > span:not(.ta-size)').allInnerTexts()) expect(label).toMatch(/^(0|\d+ m|\d+(\.5)? h)$/);
    await expect(section(page, 'Recovery')).toContainText('8,839');
    const cut = await page.evaluate(() => [...document.querySelectorAll('.pg-switch span, .pg-glance span, .pg-tiles dd')].filter((el) => el.innerText && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== 'inline').map((el) => el.innerText));
    expect(cut, `${width}px`).toEqual([]);
  }
});
