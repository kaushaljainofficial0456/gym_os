import { test, expect } from '@playwright/test';
import { storageFor, markFirstRunSeen, trackPageErrors } from './fixtures.js';
import { auditLayout } from './layoutAudit.js';

/**
 * The Workout page end to end: a session that survives a reload and a lost
 * connection, cardio that is saved as it was done, and every inner view
 * inside its own box on a small phone, a phone and a laptop.
 *
 * The calls that would change the seeded member's workout are answered here,
 * so this file leaves the day as it found it for the ones after it. (What
 * the server does with them is backend/test/workouts*.test.js.)
 */
test.use({ storageState: storageFor('client'), viewport: { width: 390, height: 844 } });

const KCAL = { estimated_active_kcal: 312, lower_kcal: 270, upper_kcal: 354, note: 'Estimated from your sets, time and body weight.', model_version: 'test' };
/** Answers the session's calls. `finish` can be changed by the test. */
async function answers(page) {
  const seen = { start: 0, finish: [], progress: [], cardio: [], fail: false, lost: 0, at: null };
  await page.route('**/api/workouts/*/start', (r) => { seen.start += 1; if (seen.start <= seen.lost) return r.abort(); seen.at = new Date().toISOString(); return r.fulfill({ json: { ok: true, started_at: seen.at } }); });
  // Like the real server, it remembers that the session has begun.
  await page.route('**/api/tracking/me/today', async (r) => {
    const res = await r.fetch(); const json = await res.json();
    if (seen.at && json.workout) json.workout.started_at = seen.at;
    return r.fulfill({ response: res, json });
  });
  await page.route('**/api/workouts/*/progress', (r) => { seen.progress.push(r.request().postDataJSON()); return r.fulfill({ json: { ok: true } }); });
  await page.route('**/api/workouts/*/complete', (r) => {
    seen.finish.push(r.request().postDataJSON());
    if (seen.fail) return r.fulfill({ status: 503, json: { error: 'The server is busy. Try again.' } });
    return r.fulfill({ json: { ok: true, duration_min: 47, prs: [{ name: 'Bench Press', records: [{ type: 'heaviest_weight', label: 'Heaviest weight', value: 62.5, previous: 60 }] }], calorie: KCAL } });
  });
  await page.route('**/api/workouts/*/effort', (r) => r.fulfill({ json: { calorie: KCAL } }));
  await page.route('**/api/me/cardio', (r) => { if (r.request().method() !== 'POST') return r.continue(); seen.cardio.push(r.request().postDataJSON()); return r.fulfill({ json: { ok: true } }); });
  return seen;
}
const tool = (page, name) => page.locator('.wk-tool').filter({ hasText: name });
const open = async (page) => { await page.goto('/app/client/workout'); await expect(page.locator('.wk-tool').first()).toBeVisible(); };
const begin = async (page) => { await open(page); await page.locator('[data-start-workout]').click(); await expect(page.locator('.wk-player')).toBeVisible(); };
const marks = (page, on = 'false') => page.locator(`button[aria-label^="Mark"][aria-pressed="${on}"]`);
const sheet = (page) => page.getByRole('dialog').last();

test.beforeEach(async ({ page }) => { await page.addInitScript(markFirstRunSeen); });

test('what was ticked is still there after a reload, and finishing early asks first', async ({ page }) => {
  const errors = trackPageErrors(page);
  const seen = await answers(page);
  await begin(page);
  const way = page.locator('.wk-player__way');
  await expect(way).toHaveAttribute('aria-label', /^0 of \d+ sets done$/);
  const total = Number((await way.getAttribute('aria-label')).match(/of (\d+)/)[1]);

  await marks(page).first().click();
  await expect(way).toHaveAttribute('aria-label', `1 of ${total} sets done`);
  await page.getByRole('button', { name: 'Add set' }).first().click();
  await expect(way).toHaveAttribute('aria-label', `1 of ${total + 1} sets done`);
  // The next set's own number, typed.
  const reps = page.getByRole('spinbutton', { name: /reps$/ }).first();
  await reps.fill('11');
  await expect.poll(() => seen.progress.length).toBeGreaterThan(0);

  await page.reload();
  await expect(way).toHaveAttribute('aria-label', `1 of ${total + 1} sets done`);
  await expect(page.getByRole('spinbutton', { name: /reps$/ }).first()).toHaveValue('11');
  expect(seen.start).toBe(1);

  await page.getByRole('button', { name: /^Finish/ }).click();
  await expect(sheet(page).or(page.getByRole('alertdialog'))).toBeVisible();
  expect(seen.finish).toHaveLength(0);
  await page.getByRole('alertdialog').or(sheet(page)).getByRole('button', { name: 'Finish workout' }).click();
  await expect(page.getByRole('heading', { name: 'Workout complete' })).toBeVisible();
  expect(seen.finish).toHaveLength(1);
  await page.getByRole('button', { name: /^Hard/ }).click();
  await expect(page.getByText('Likely between 270 and 354')).toBeVisible();
  await expect(page.getByText('Heaviest weight, was 60 kg')).toBeVisible();
  expect(errors).toEqual([]);
});

test('a finish that does not get through loses nothing', async ({ page }) => {
  const seen = await answers(page);
  seen.fail = true;
  await begin(page);
  await marks(page).first().click();
  const finish = async () => {
    await page.getByRole('button', { name: /^Finish/ }).click();
    await page.getByRole('alertdialog').or(sheet(page)).getByRole('button', { name: 'Finish workout' }).click();
  };
  await finish();
  await expect(page.getByRole('status').filter({ hasText: /busy/ })).toBeVisible();
  await expect(marks(page, 'true')).toHaveCount(1);
  await page.reload();
  await expect(marks(page, 'true')).toHaveCount(1);
  seen.fail = false;
  await finish();
  await expect(page.getByRole('heading', { name: 'Workout complete' })).toBeVisible();
});

test('with no signal the session opens all the same, and the server hears of it later', async ({ page }) => {
  const seen = await answers(page);
  seen.lost = 1;
  await begin(page);
  await marks(page).first().click();
  await expect(marks(page, 'true')).toHaveCount(1);
  await expect.poll(() => seen.start, { timeout: 8000 }).toBe(2);
  await expect(page.locator('.wk-player')).toBeVisible();
});

test('cardio runs on through a reload and is saved the way it was done', async ({ page }) => {
  const seen = await answers(page);
  await page.clock.install();
  await open(page);
  await tool(page, /^Cardio$/).click();
  await sheet(page).getByLabel('Search activities').fill('tread');
  await sheet(page).getByRole('button', { name: /^Treadmill run/ }).click();
  await sheet(page).getByRole('button', { name: 'Start now' }).click();
  const live = page.getByRole('region', { name: /Treadmill/ }).or(page.locator('.wk-cardio')).first();
  await expect(live.getByRole('button', { name: 'Finish cardio' })).toBeVisible();
  await page.clock.fastForward('10:00');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Finish cardio' })).toBeVisible();
  await page.clock.fastForward('10:00');
  await page.getByRole('button', { name: 'Finish cardio' }).click();
  await expect(page.locator('.wk-didcardio')).toContainText('Treadmill run');
  await expect.poll(() => seen.cardio.length).toBe(1);
  expect(seen.cardio[0]).toMatchObject({ activity_id: 'treadmill_run', source: 'live', params: { speed: '10' } });
  expect(seen.cardio[0].duration_sec).toBeGreaterThanOrEqual(1200);
  expect(seen.cardio[0].kcal).toBeGreaterThan(100);
});

test('a day already trained opens its session', async ({ page }) => {
  await open(page);
  const done = page.locator('.wk-day[data-kind="done"]');
  test.skip(!(await done.count()), 'nothing trained yet this week (the seed begins on Monday)');
  await done.first().click();
  await expect(page).toHaveURL(/\/app\/client\/day\/\d{4}-\d\d-\d\d$/);
});

/* ── every inner view, inside its own box ── */
const SIZES = [[320, 640], [390, 844], [1440, 900]];
const settled = async (page) => { await page.waitForLoadState('networkidle'); await expect(page.locator('.skeleton:visible')).toHaveCount(0); await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(350); };
const press = (name) => async (page) => { await tool(page, name).click(); await sheet(page).waitFor(); };
const build = async (page) => { await press('Build workout')(page); const add = sheet(page).locator('button[aria-label^="Add "]:not([disabled])'); await expect(add.first()).toBeVisible(); for (let i = 0; i < 4; i += 1) await add.first().click(); };
const chosen = async (page) => { await build(page); await sheet(page).locator('.wk-added').click(); await sheet(page).getByRole('button', { name: /^Make .* a superset$/ }).first().click(); };
const session = async (page) => { await page.locator('[data-start-workout]').click(); await expect(page.locator('.wk-player')).toBeVisible(); await marks(page).first().click(); };
const cardio = async (page) => { await press(/^Cardio$/)(page); await sheet(page).getByRole('button', { name: /^Treadmill run/ }).click(); };

const VIEWS = [
  ['the page', async () => {}],
  ['an exercise opened', async (page) => { await page.locator('button.wk-ex__row').first().click(); }],
  ['a day still to come or missed', async (page) => { await page.locator('.wk-day:not([data-kind="done"])').first().click(); await sheet(page).waitFor(); }],
  ['adding exercises', build],
  ['picking by muscle', async (page) => { await build(page); await sheet(page).getByRole('tab', { name: 'By muscle' }).click(); await sheet(page).getByRole('button', { name: /^Chest$/ }).first().click(); }],
  ['the chosen exercises, with a superset', chosen],
  ['naming it and picking days', async (page) => { await chosen(page); await sheet(page).getByRole('button', { name: /^Next/ }).click(); await sheet(page).getByRole('radio', { name: /Every week/ }).click(); }],
  ['saved workouts, one opened', async (page) => { await press(/^Saved$/)(page); const one = sheet(page).locator('.wk-saved__main'); await expect(sheet(page).getByRole('button', { name: /Build a workout/ })).toBeVisible(); if (await one.count()) await one.first().click(); }],
  ['the cardio list', press(/^Cardio$/)],
  ['a machine’s settings', cardio],
  ['cardio running', async (page) => { await cardio(page); await sheet(page).getByRole('button', { name: 'Start now' }).click(); await expect(page.getByRole('button', { name: 'Finish cardio' })).toBeVisible(); }],
  ['logging a past workout', press('Log past')],
  ['logging past cardio', press('Log cardio')],
  ['sharing', async (page) => { await page.getByRole('button', { name: /^Share this workout/ }).click(); await sheet(page).waitFor(); }],
  ['a session', session],
  ['a session paused', async (page) => { await session(page); await page.getByRole('button', { name: 'Pause session' }).click(); }],
  ['a drop set and its notice', async (page) => { await session(page); await page.getByRole('button', { name: /Drop set/ }).first().click(); }],
  ['the volume so far', async (page) => { await session(page); await page.getByRole('button', { name: /so far/ }).click(); await sheet(page).waitFor(); }],
  ['adding to a session', async (page) => { await session(page); await page.getByRole('button', { name: 'Add exercise' }).click(); await sheet(page).waitFor(); const pick = sheet(page).locator('button[aria-label^="Select "]'); await pick.nth(0).click(); await pick.nth(1).click(); }],
  ['the finished session', async (page) => { await session(page); await page.getByRole('button', { name: /^Finish/ }).click(); await page.getByRole('alertdialog').or(sheet(page)).getByRole('button', { name: 'Finish workout' }).click(); await page.getByRole('button', { name: /^Hard/ }).click(); await expect(page.getByText('Likely between 270 and 354')).toBeVisible(); }],
];

test.describe('fits, at 320, 390 and 1440 wide:', () => {
  test.beforeEach(async ({ page }) => { await page.emulateMedia({ reducedMotion: 'reduce' }); await answers(page); });
  for (const [what, view] of VIEWS) {
    test(what, async ({ page }) => {
      await open(page);
      await settled(page);
      await view(page);
      await settled(page);
      for (const [width, height] of SIZES) {
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(260);
        expect(await page.evaluate(auditLayout), `at ${width}px`).toEqual([]);
      }
    });
  }
  test('the training history', async ({ page }) => {
    await page.goto('/app/client/history');
    await settled(page);
    for (const [width, height] of SIZES) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(260);
      expect(await page.evaluate(auditLayout), `at ${width}px`).toEqual([]);
    }
  });
});
