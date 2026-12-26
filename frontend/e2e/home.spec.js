import { expect, test } from '@playwright/test';
import { markFirstRunSeen, storageFor, trackPageErrors } from './fixtures.js';
import { auditLayout } from './layoutAudit.js';

/**
 * The top of the member Home on a day without training. It says what comes
 * next -- which session, which day, which muscles, how long -- and nothing is
 * drawn over its picture.
 *
 * The seed gives this member a session every day, so the rest day is made
 * from the real response. Which session comes next is decided on the server
 * and tested there (backend/test/workoutPlanning.test.js).
 */
const NEXT = {
  name: 'Push Day', date: '2026-12-26', inDays: 1,
  focus: [{ muscle: 'CHEST', count: 2 }, { muscle: 'UPPER CHEST', count: 1 }],
  meta: { exerciseCount: 5, estMinutes: 61 },
};
const LIVE = { live: 1, upcoming: 0, invites: 0, next: { id: 't1', name: 'Winter Strength Cup', theme: 'royal', status: 'live' } };

test.use({ storageState: storageFor('client'), viewport: { width: 390, height: 844 }, contextOptions: { reducedMotion: 'reduce' } });

async function openHome(page, { next, pulse = { live: 0, upcoming: 0, invites: 0, next: null } }) {
  await page.addInitScript(markFirstRunSeen);
  await page.route('**/api/tracking/me/home', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), todayWorkout: null, nextWorkout: next } });
  });
  await page.route('**/api/tournaments/pulse', (route) => route.fulfill({ json: pulse }));
  await page.goto('/app/client');
}

test('a rest day shows the next session', async ({ page }) => {
  const errors = trackPageErrors(page);
  await openHome(page, { next: NEXT });
  const hero = page.locator('[data-tour="home-hero"]');
  await expect(hero.getByRole('heading', { name: 'Rest day' })).toBeVisible();
  await expect(hero).toContainText('Tomorrow: Push Day');
  await expect(hero).toContainText('Upper chest');
  await expect(hero).toContainText('5 exercises');
  await expect(hero).toContainText('about 61 min');
  await expect(hero.getByRole('link', { name: 'View training week' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('with nothing planned it does not claim a rest day', async ({ page }) => {
  await openHome(page, { next: null });
  const hero = page.locator('[data-tour="home-hero"]');
  await expect(hero.getByRole('heading', { name: 'No workout today' })).toBeVisible();
  await expect(hero.getByRole('link', { name: 'Open workouts' })).toBeVisible();
});

test('a live tournament is its own row below the hero, by name', async ({ page }) => {
  await openHome(page, { next: NEXT, pulse: LIVE });
  const row = page.getByRole('link', { name: /Winter Strength Cup/ });
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute('href', '/app/client/tournaments/t1');
  const hero = await page.locator('[data-tour="home-hero"]').boundingBox();
  expect((await row.boundingBox()).y).toBeGreaterThanOrEqual(hero.y + hero.height);
});

test('the week opens any of its days on the spot', async ({ page }) => {
  await openHome(page, { next: NEXT });
  const week = page.getByRole('group', { name: 'This week' });
  await expect(week.getByRole('button')).toHaveCount(7);
  const today = week.getByRole('button', { name: /, today/ });
  await expect(today).toHaveAttribute('aria-pressed', 'true');
  const at = await week.getByRole('button').evaluateAll((all) => all.findIndex((b) => b.getAttribute('aria-pressed') === 'true'));
  const other = week.getByRole('button').nth(at === 0 ? 1 : at - 1);
  const said = (await other.getAttribute('aria-label')).split(':')[0];
  await other.click();
  await expect(other).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-tour="home-hero"]')).toContainText(at === 0 ? 'Tomorrow' : 'Yesterday');
  expect(said).toBeTruthy();
});

test('water is counted the moment it is tapped, and taken back if it was not saved', async ({ page }) => {
  await openHome(page, { next: NEXT });
  const water = page.getByRole('region', { name: 'Water' });
  const now = async () => Number((await water.locator('.hm-num').innerText()).replace(/[^\d.]/g, ''));
  const before = await now();
  let fail = false;
  await page.route(/\/api\/.*water/, (r) => (r.request().method() === 'GET' ? r.continue() : fail ? r.fulfill({ status: 503, json: { error: 'busy' } }) : new Promise((go) => { setTimeout(() => go(r.fulfill({ json: { ok: true } })), 1500); })));
  await water.getByRole('button', { name: 'Add 250 ml of water' }).click();
  await expect.poll(now, { timeout: 700 }).toBe(before + 0.25);
  // The server's own count is what stays (this one was only pretending).
  await expect.poll(now).toBe(before);
  fail = true;
  await water.getByRole('button', { name: 'Add 250 ml of water' }).click();
  await expect(water.getByRole('alert')).toHaveText('Not saved. Try again.');
  await expect.poll(now).toBe(before);
});

test('Home fits a small phone, a phone and a laptop, with the exercises open', async ({ page }) => {
  await page.addInitScript(markFirstRunSeen);
  await page.goto('/app/client');
  const facts = page.locator('button.hm-facts');
  if (await facts.count()) await facts.click();
  await page.waitForLoadState('networkidle');
  for (const [width, height] of [[320, 640], [390, 844], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(260);
    expect(await page.evaluate(auditLayout), `at ${width}px`).toEqual([]);
  }
});
