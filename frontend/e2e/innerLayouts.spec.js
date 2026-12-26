/**
 * EVERY INNER SCREEN FITS. Opens the sheets, tabs, lists and dialogs inside
 * Nutrition, Progress and Community the way a person does, and measures each
 * one at a small phone, a phone and a laptop. A failure reads as a sentence:
 * what spills, what covers what, which control cannot be reached.
 * (layoutAudit.js does the measuring and explains what counts.)
 *
 * The page's own top level is covered too, but the inner states are the
 * point: they are where layouts broke while every page looked fine.
 */
import { test, expect } from '@playwright/test';
import { storageFor, markFirstRunSeen } from './fixtures.js';
import { browseAs, dayAt, fillEverything } from './communityWorld.js';
import { auditLayout } from './layoutAudit.js';

const SIZES = [[360, 640], [390, 844], [1440, 900]];

const button = (page, name, exact = false) => page.getByRole('button', { name, exact }).first();
const dialog = (page) => page.getByRole('dialog').last();
const inside = (page, name) => dialog(page).getByRole('button', { name }).first();
/** Presses something and waits for the sheet it opens. */
const press = (name) => async (page) => { await button(page, name).click(); await dialog(page).waitFor(); };
const section = (page, name) => page.getByRole('region', { name, exact: true });

/** Nothing moves and nothing is still arriving. */
async function settled(page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.skeleton:visible')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(350);
}

async function fits(page, url, open) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url);
  await settled(page);
  if (open) { await open(page); await settled(page); }
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(260);
    expect(await page.evaluate(auditLayout), `${url} at ${width}px`).toEqual([]);
  }
}

test.beforeEach(async ({ page }) => { await page.emulateMedia({ reducedMotion: 'reduce' }); });

/* ── Nutrition and Progress: the seeded member, nothing saved ── */
const NUTRITION = '/app/client/nutrition';
const PROGRESS = '/app/client/progress';
const plate = async (page, box, text) => { await box.fill(text); await box.press('Enter'); await expect(page.locator('.nl-item-main').first()).toBeVisible(); };
const logFood = press(/^Log food/);
const history = (name) => async (page) => { await section(page, name).getByRole('button', { name: 'History' }).click(); await dialog(page).waitFor(); };

const FOOD = [
  ['the page', NUTRITION],
  ['suggestions while typing', NUTRITION, async (page) => { await page.getByLabel('What did you eat?').fill('chicken'); await page.waitForTimeout(700); }],
  ['a plate with every item open', NUTRITION, async (page) => { await plate(page, page.getByLabel('What did you eat?'), '2 roti, 1 katori dal and 200 g paneer butter masala'); for (const item of await page.locator('.nl-item-main').all()) await item.click(); }],
  ['the Log food sheet', NUTRITION, logFood],
  ['a plate in the Log food sheet', NUTRITION, async (page) => { await logFood(page); await plate(page, dialog(page).getByLabel(/^Search for a food/), '2 roti, 1 katori dal and 200 g paneer butter masala'); await dialog(page).locator('.nl-item-main').first().click(); }],
  ['your own numbers', NUTRITION, async (page) => { await logFood(page); await inside(page, 'Your own numbers').click(); await dialog(page).getByLabel('Name').fill('Homemade almond, date and peanut butter bars'); }],
  ['saved foods and meals', NUTRITION, press('Saved foods and meals')],
  ['the calorie breakdown', NUTRITION, async (page) => { await page.locator('.nt-hero-open').click({ position: { x: 20, y: 20 } }); await dialog(page).waitFor(); }],
  ['the daily target', NUTRITION, press('Edit daily target')],
  ['supplements', NUTRITION, press(/^Supplements/)],
  ['sharing a meal', NUTRITION, press('Share a meal')],
  ['the history page', '/app/client/nutrition-tracker'],
  ['one past day', `/app/client/day/${dayAt(-1)}`],
  ['calories burned', '/app/client/burn'],
];
const BODY = [
  ['the page', PROGRESS],
  ['a whole year', PROGRESS, async (page) => { await page.locator('.pg-periods .segmented-item').last().click(); }],
  ['past weigh-ins', PROGRESS, history('Weight')],
  ['editing a weigh-in', PROGRESS, async (page) => { await history('Weight')(page); await inside(page, /^Edit/).click(); }],
  ['a weight that looks wrong', PROGRESS, async (page) => { await page.locator('#pg-log-weight').fill('140'); await page.locator('.pg-log button').click(); await dialog(page).waitFor(); }],
  ['every lift', PROGRESS, async (page) => { const all = section(page, 'Strength').getByRole('button', { name: /Show all/ }); if (await all.count()) await all.click(); }],
  ['one lift', PROGRESS, async (page) => { await page.locator('.pg-lifts button').first().click(); await dialog(page).waitFor(); }],
  ['the food balance', PROGRESS, async (page) => { await section(page, 'Food').getByRole('tab', { name: /^Balance/ }).click(); }],
  ['milestones', PROGRESS, press('See all milestones')],
  ['adding measurements', PROGRESS, press('Add measurements')],
];

test.describe('the seeded member', () => {
  test.use({ storageState: storageFor('client') });
  test.beforeEach(async ({ page }) => { await page.addInitScript(markFirstRunSeen); });
  for (const [what, url, open] of FOOD) test(`Nutrition: ${what}`, ({ page }) => fits(page, url, open));
  for (const [what, url, open] of BODY) test(`Progress: ${what}`, ({ page }) => fits(page, url, open));
});

/* ── Community: a gym and a group with something in every part ── */
test.describe('a community in full use', () => {
  let group;
  test.beforeAll(async ({}, info) => { group = await fillEverything(info.project.use.baseURL); }); // eslint-disable-line no-empty-pattern
  test.beforeEach(async ({ page }) => { await browseAs(page, 'arjun'); });

  const BOTH = [
    ['Today', ''], ['the feed', '?tab=feed'], ['ranks', '?tab=ranks'], ['people', '?tab=people'],
    ['planning a session', '', press('Plan a session')],
    ['picking its day', '', async (page) => { await press('Plan a session')(page); await dialog(page).getByLabel('Day').click(); await page.getByRole('dialog', { name: 'Which day?' }).waitFor(); }],
    ['picking its time', '', async (page) => { await press('Plan a session')(page); await dialog(page).getByLabel('Time').click(); await page.getByRole('dialog', { name: 'What time?' }).waitFor(); }],
    ['one planned session', '', press(/^Heavy squats/)],
    ['choosing who to duel', '', press('New duel')],
    ['asking for a duel', '', async (page) => { await press('New duel')(page); await inside(page, /Sneha/).click(); }],
    ['ending a duel', '', press('End')],
    ['reactions', '?tab=feed', async (page) => { await button(page, 'Add a reaction').click(); }],
    ['comments', '?tab=feed', press(/^(Comments, |Add a comment)/)],
    ['sharing a workout', '?tab=feed', press(/^Share$/)],
    ['one member', '?tab=people', async (page) => { await page.locator('.cm-members button', { hasText: 'Neha Gupta' }).click(); await dialog(page).waitFor(); }],
    ['settings', '', press('Community settings')],
  ];
  const GROUP_ONLY = [
    ['inviting people', '', press('Invite people')],
    ['an invitation code', '', async (page) => { await press('Invite people')(page); await inside(page, 'Make an invitation').click(); await expect(dialog(page).getByRole('img', { name: /QR code/ })).toBeVisible(); }],
    ['a new challenge', '', press('New challenge')],
    ['one challenge', '', press(/^Twelve sessions/)],
    ['choosing a new owner', '', async (page) => { await press('Community settings')(page); await inside(page, 'Make someone else the owner').click(); }],
    ['deleting the group', '', async (page) => { await press('Community settings')(page); await inside(page, 'Delete group').click(); }],
  ];
  for (const [what, query, open] of BOTH) test(`Gym community: ${what}`, ({ page }) => fits(page, `/app/client/community/gym${query}`, open));
  for (const [what, query, open] of [...BOTH, ...GROUP_ONLY]) test(`Group: ${what}`, ({ page }) => fits(page, `/app/client/community/c/${group}${query}`, open));
  test('New group and joining with a code', async ({ page }) => {
    await fits(page, '/app/client/community/gym', press('Create or join a community'));
    await dialog(page).getByRole('tab', { name: 'Join with a code' }).click();
    await dialog(page).getByLabel('Code').fill('AAAA-AAAA');
    await inside(page, 'Check code').click();
    await expect(dialog(page).getByRole('alert')).toBeVisible();
    expect(await page.evaluate(auditLayout)).toEqual([]);
  });
});
