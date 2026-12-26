/**
 * The Community tab, used for real: one person in the browser (Kavya) and
 * the others over the API, both sides checked. Every step is what somebody
 * would do, and what they do has to reach the other person.
 */
import { test, expect } from '@playwright/test';
import { trackPageErrors } from './fixtures.js';
import { browseAs, dayAt, fillGym, finishTodaysWorkout, idIn, member } from './communityWorld.js';

const GYM = '/app/client/community/gym';
const dialog = (page) => page.getByRole('dialog').last();
const region = (page, name) => page.getByRole('region', { name, exact: true });
const tab = (page, name) => page.getByRole('tablist', { name: 'Community', exact: true }).getByRole('tab', { name, exact: true });

let gym; let neha; let me; let errors;
test.describe.configure({ mode: 'serial' });
test.use({ viewport: { width: 390, height: 844 } });
test.beforeAll(async ({}, info) => { // eslint-disable-line no-empty-pattern
  gym = await fillGym(info.project.use.baseURL);
  neha = gym.neha;
  me = await member(info.project.use.baseURL, 'kavya');
});
test.afterAll(async () => { await me?.close(); await gym?.close(); });
test.beforeEach(async ({ page }) => { await browseAs(page, 'kavya'); errors = trackPageErrors(page); });
test.afterEach(() => { expect(errors).toEqual([]); });

test('joining the gym’s community says what is shared, then opens on who has trained', async ({ page }) => {
  await page.goto('/app/client/community');
  await expect(page.getByText(/health data never is/)).toBeVisible();
  await page.getByRole('button', { name: 'Join the community' }).click();
  await expect(region(page, 'Trained today').getByRole('button', { name: 'Cheer Neha Gupta' })).toBeVisible();
  // Kavya has not trained, and only Kavya is told so.
  await expect(page.getByRole('link', { name: /You have not trained today/ })).toBeVisible();
});

test('a cheer reaches the other person, once, and can be taken back', async ({ page }) => {
  await page.goto(GYM);
  const cheer = page.getByRole('button', { name: 'Cheer Neha Gupta' });
  await cheer.click();
  await expect(cheer).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await neha('GET', '/community/together')).trained.yourCheers).toEqual(['Kavya Menon']);
  await page.reload();
  await expect(cheer).toHaveAttribute('aria-pressed', 'true');
  await cheer.click();
  await expect.poll(async () => (await neha('GET', '/community/together')).trained.yourCheers).toEqual([]);
  // Then everyone at once.
  await region(page, 'Trained today').getByRole('button', { name: 'Cheer everyone' }).click();
  await expect(region(page, 'Trained today').getByText('All cheered')).toBeVisible();
  await expect.poll(async () => (await neha('GET', '/community/together')).trained.yourCheers).toEqual(['Kavya Menon']);
});

test('planning a session puts it on everyone’s page, and people can say they are in', async ({ page }) => {
  await page.goto(GYM);
  await page.getByRole('button', { name: 'Plan a session' }).first().click();
  const save = dialog(page).getByRole('button', { name: 'Plan session' });
  await expect(save).toBeDisabled();
  await dialog(page).getByLabel('What are you training?').fill('Leg day');
  await dialog(page).getByLabel('Day').click();
  await page.getByRole('dialog', { name: 'Which day?' }).locator(`[data-day="${dayAt(2)}"]`).click();
  await dialog(page).getByLabel('Time').click();
  const clock = page.getByRole('dialog', { name: 'What time?' });
  for (const [drum, keys] of [['Hour', '6'], ['Minute', '30'], ['AM or PM', 'a']]) await clock.getByRole('listbox', { name: drum }).pressSequentially(keys);
  await clock.getByRole('button', { name: 'Done' }).click();
  await expect(dialog(page).getByLabel('Time')).toContainText('6:30 AM');
  await save.click();
  await expect(dialog(page)).toBeHidden();
  const plans = region(page, 'Train together');
  const legs = plans.getByRole('listitem').filter({ hasText: 'Leg day' });
  await expect(legs.getByText('1 going')).toBeVisible();

  const theirs = (await neha('GET', '/community/together')).plans.find((p) => p.title === 'Leg day');
  expect(theirs).toMatchObject({ time: '06:30', by: { name: 'Kavya Menon' }, youGoing: false });
  await neha('POST', `/community/plans/${theirs.id}/going`, { on: true });
  const { id } = await neha('POST', '/community/plans', { title: 'Easy run', day: dayAt(1), time: '07:00' });

  await page.reload();
  await expect(legs.getByText('2 going')).toBeVisible();
  const run = plans.getByRole('listitem').filter({ hasText: 'Easy run' });
  await run.getByRole('button', { name: 'I’m in' }).click();
  await expect(run.getByRole('button', { name: 'Going' })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await neha('GET', '/community/together')).plans.find((p) => p.id === id).goingCount).toBe(2);

  // The person who planned it can call it off.
  await plans.getByRole('button', { name: /^Leg day/ }).click();
  await dialog(page).getByRole('button', { name: 'Cancel session' }).click();
  await dialog(page).getByRole('button', { name: /^Cancel (the )?session$/ }).last().click();
  await expect(legs).toHaveCount(0);
});

test('a duel starts only when the other person accepts, and then keeps score', async ({ page }) => {
  await page.goto(GYM);
  const duels = region(page, 'Duels');
  const mine = duels.getByRole('listitem').filter({ has: page.getByText('You', { exact: true }) });
  await duels.getByRole('button', { name: /^(Start a duel|New duel)$/ }).click();
  await dialog(page).getByRole('button', { name: /Neha Gupta/ }).click();
  await dialog(page).getByRole('radio', { name: '3 days' }).click();
  await dialog(page).getByRole('button', { name: 'Ask for a duel' }).click();
  await expect(duels.getByText('Waiting for Neha Gupta')).toBeVisible();

  const asked = (await neha('GET', '/community/together')).duels.find((d) => d.right.name === 'Kavya Menon');
  expect(asked).toMatchObject({ state: 'asked', incoming: true, days: 3 });
  await neha('POST', `/community/duels/${asked.id}/answer`, { accept: true });
  await page.reload();
  // Neha finished a workout today, which counts from the day it starts.
  await expect(mine.getByText('1 workout behind')).toBeVisible();

  await finishTodaysWorkout(me);
  await page.reload();
  await expect(mine.getByText('Level')).toBeVisible();
  await expect(region(page, 'Trained today').getByRole('button', { name: /^You trained today/ })).toBeVisible();

  await mine.getByRole('button', { name: 'End', exact: true }).click();
  await dialog(page).getByRole('button', { name: 'End duel' }).click();
  await expect(mine).toHaveCount(0);
});

test('the feed: share a workout, react, and answer each other', async ({ page }) => {
  const [done] = (await neha('GET', '/community/shareable-workouts')).workouts;
  if (!done.sharedHere) await neha('POST', '/community/shares', { workout_id: done.id, visibility: 'everyone' });
  await page.goto(`${GYM}?tab=feed`);
  const hers = page.locator('article').filter({ hasText: 'Neha Gupta' }).filter({ hasText: 'Shared a workout' }).first();
  await hers.getByRole('button', { name: 'Add a reaction' }).click();
  await hers.locator('.cm-react').first().click();
  await expect(hers.locator('.cm-react[aria-pressed="true"]')).toHaveCount(1);

  await hers.getByRole('button', { name: 'Add a comment' }).click();
  await dialog(page).getByLabel('Write a comment').fill('Strong finish.');
  await dialog(page).getByRole('button', { name: 'Post' }).click();
  await expect(dialog(page).getByText('Strong finish.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(hers.getByRole('button', { name: 'Comments, 1' })).toBeVisible();

  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await dialog(page).getByRole('button', { name: /^Share / }).first().click();
  await expect(page.locator('article').filter({ hasText: /^.*You/ }).first()).toBeVisible();
  const { shares } = await neha('GET', '/community/feed?limit=15&offset=0&scope=all');
  expect(shares.map((s) => s.authorName)).toContain('Kavya Menon');
});

test('ranks and people: your place, what passes the next person, and following', async ({ page }) => {
  await page.goto(GYM);
  await tab(page, 'Ranks').click();
  await expect(page).toHaveURL(/tab=ranks/);
  await expect(page.getByRole('tabpanel', { name: 'Ranks' }).getByText('You', { exact: true }).first()).toBeVisible();
  await tab(page, 'People').click();
  await page.locator('.cm-members button', { hasText: 'Neha Gupta' }).click();
  await dialog(page).getByRole('button', { name: 'Follow', exact: true }).click();
  await expect(dialog(page).getByRole('button', { name: /^(Following|Unfollow)$/ })).toBeVisible();
  expect((await me('GET', '/community/members?limit=200')).following).toEqual([await idIn(neha)]);
});

test('a group: make one, invite with a code, and leave it', async ({ page }) => {
  await page.goto(GYM);
  await page.getByRole('button', { name: 'Create or join a community' }).click();
  await dialog(page).getByLabel('Name').fill('Saturday lifters');
  await dialog(page).getByRole('button', { name: 'Create group' }).click();
  // A new group opens on inviting people, because it is empty without them.
  await expect(page).toHaveURL(/\/community\/c\//);
  const group = page.url().split('/').pop();
  await dialog(page).getByRole('button', { name: 'Make an invitation' }).click();
  const code = (await dialog(page).locator('.cm-code b').innerText()).trim();
  expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Only you so far' })).toBeVisible();

  await neha('POST', '/communities/join', { code });
  await page.reload();
  await expect(region(page, 'Trained today').getByRole('button', { name: 'Cheer Neha Gupta' })).toBeVisible();

  // Neha owns nothing here, so leaving is enough; the group goes with its owner.
  await neha('POST', `/communities/${group}/leave`);
  await page.getByRole('button', { name: 'Community settings' }).click();
  await dialog(page).getByRole('button', { name: 'Delete group' }).click();
  const wipe = dialog(page).getByRole('button', { name: /^Delete/ }).last();
  await expect(wipe).toBeDisabled();
  await dialog(page).getByRole('textbox').fill('Saturday lifters');
  await wipe.click();
  await expect(page).toHaveURL(/\/community(\/gym)?$/);
  await expect(page.getByText('Saturday lifters')).toHaveCount(0);
});

test('joining with a code: a wrong one is explained, a right one shows the group first', async ({ page }) => {
  const { id } = await neha('POST', '/communities', { name: 'Neha’s runners' });
  const { code } = await neha('POST', `/communities/${id}/codes`, { max_uses: 1 });
  await page.goto(GYM);
  await page.getByRole('button', { name: 'Create or join a community' }).click();
  await dialog(page).getByRole('tab', { name: 'Join with a code' }).click();
  await dialog(page).getByLabel('Code').fill('AAAA-AAAA');
  await dialog(page).getByRole('button', { name: 'Check code' }).click();
  await expect(dialog(page).getByRole('alert')).toContainText('could not find that code');
  // Typed in small letters without the dash, the way people do.
  await dialog(page).getByLabel('Code').fill(code.replace('-', '').toLowerCase());
  await dialog(page).getByRole('button', { name: 'Check code' }).click();
  await expect(dialog(page).getByText('Neha’s runners')).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Join group' }).click();
  await expect(page).toHaveURL(new RegExp(`/community/c/${id}`));

  await page.getByRole('button', { name: 'Community settings' }).click();
  await dialog(page).getByRole('button', { name: 'Leave group' }).click();
  await dialog(page).getByRole('button', { name: /^Leave/ }).last().click();
  await expect(page).toHaveURL(/\/community(\/gym)?$/);
  expect((await neha('GET', `/communities/${id}/overview?period=week`)).community.memberCount).toBe(1);
});
