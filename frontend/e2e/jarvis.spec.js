import { test, expect } from '@playwright/test';
import { storageFor } from './fixtures.js';

/**
 * JARVIS, the owner's assistant, through the real UI and the real API on
 * the seeded e2e database. Writes here are net zero (a cancelled renewal,
 * a check-in that is then undone) so specs that run after this one see the
 * seed unchanged. The deeper rules -- permissions, confirmation, isolation,
 * verification -- are covered by backend/test/jarvis.test.js.
 */

/** A seeded active member's name, from the same API the desk uses. */
async function activeMember(page) {
  const res = await page.request.get('/api/manager/members?status=ACTIVE&pageSize=20');
  expect(res.ok()).toBe(true);
  const { members } = await res.json();
  const names = members.map((m) => m.name);
  const unique = members.find((m) => names.filter((n) => n === m.name).length === 1);
  expect(unique, 'a seeded active member with a unique name').toBeTruthy();
  return unique;
}

test.describe('Jarvis (owner)', () => {
  test.use({ storageState: storageFor('owner') });

  test('opens from the sidebar and answers a question with a sourced number', async ({ page }) => {
    await page.goto('/app/trainer');
    await page.getByRole('link', { name: /Ask Jarvis/ }).click();
    await expect(page).toHaveURL(/\/app\/trainer\/jarvis$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Jarvis' })).toBeVisible();
    await expect(page.getByText('Built-in rules')).toBeVisible();

    await page.getByRole('button', { name: 'New conversation' }).click();
    await page.getByRole('listitem').filter({ hasText: 'Show pending payments' }).click();
    const card = page.getByRole('article', { name: 'Pending payments' });
    await expect(card).toContainText(/₹|nobody owes|no one owes/i);
    await expect(card.getByRole('button', { name: 'Actual' })).toBeVisible();
    // The activity panel logs it.
    await expect(page.getByRole('region', { name: 'Jarvis activity' }).getByText('Pending payments').first()).toBeVisible();
  });

  test('a change waits for confirmation, and Cancel changes nothing', async ({ page }) => {
    await page.goto('/app/trainer/jarvis');
    await page.getByRole('button', { name: 'New conversation' }).click();
    const m = await activeMember(page);
    const before = await (await page.request.get(`/api/manager/members/${m.id}`)).json();

    const box = page.getByRole('textbox', { name: 'Message Jarvis' });
    await box.fill(`Renew ${m.name} paid cash`);
    await box.press('Enter');

    const sheet = page.getByRole('dialog', { name: `Renew ${m.name}` });
    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText('Changes a record');
    await expect(sheet.getByRole('button', { name: 'Confirm' })).toBeEnabled();
    await sheet.getByRole('button', { name: 'Cancel' }).click();
    await expect(sheet).toBeHidden();
    await expect(page.getByText(/Nothing was changed/).last()).toBeVisible();

    const after = await (await page.request.get(`/api/manager/members/${m.id}`)).json();
    expect(after.memberships?.length).toBe(before.memberships?.length);
  });

  test('a check-in runs directly, is really recorded, and can be undone', async ({ page }) => {
    await page.goto('/app/trainer/jarvis');
    await page.getByRole('button', { name: 'New conversation' }).click();
    const m = await activeMember(page);
    const present = async () => ((await (await page.request.get('/api/manager/checkins')).json()).checkins || []).some((c) => c.memberId === m.id);
    const wasIn = await present();
    test.skip(wasIn, 'already checked in today in this seed');

    const box = page.getByRole('textbox', { name: 'Message Jarvis' });
    await box.fill(`check in ${m.name}`);
    await box.press('Enter');
    const card = page.getByRole('article', { name: 'Check a member in' }).last();
    await expect(card).toBeVisible();
    await expect.poll(present).toBe(true);

    await card.getByRole('button', { name: /Undo|Remove/ }).click();
    await expect.poll(present).toBe(false);
  });

  test('Ctrl+J opens Jarvis from anywhere and focuses the message box', async ({ page }) => {
    await page.goto('/app/trainer');
    await expect(page.getByRole('link', { name: /Ask Jarvis/ })).toBeVisible();
    await page.keyboard.press('Control+j');
    await expect(page).toHaveURL(/\/app\/trainer\/jarvis$/);
    await expect(page.getByRole('textbox', { name: 'Message Jarvis' })).toBeFocused();
  });

  test('switched off: the page says so and the rest of the app carries on', async ({ page }) => {
    await page.route('**/api/jarvis/status', async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), enabled: false } });
    });
    await page.goto('/app/trainer/jarvis');
    await expect(page.getByText('Jarvis is turned off for now')).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Message Jarvis' })).toBeDisabled();
    await page.getByRole('link', { name: 'Members' }).first().click();
    await expect(page).toHaveURL(/\/app\/trainer\/clients/);
  });

  test('a whole-gym briefing comes back as one report with labelled sections', async ({ page }) => {
    await page.goto('/app/trainer/jarvis');
    await page.getByRole('button', { name: 'New conversation' }).click();
    const box = page.getByRole('textbox', { name: 'Message Jarvis' });
    await box.fill('Give me a complete overview of my gym today');
    await box.press('Enter');
    const card = page.getByRole('article', { name: 'Morning briefing' });
    await expect(card).toBeVisible();
    await expect(card.locator('.jv-report-sec').first()).toBeVisible();
    expect(await card.locator('.jv-report-sec').count()).toBeGreaterThanOrEqual(3);
  });

  test('voice settings: conversation mode is off until chosen, and the choice is kept on this device', async ({ page }) => {
    await page.goto('/app/trainer/jarvis');
    await page.getByRole('button', { name: 'Voice settings' }).click();
    const sheet = page.getByRole('dialog', { name: 'Voice' });
    await expect(sheet.getByText('Where your voice goes.')).toBeVisible();
    const convo = sheet.getByRole('checkbox', { name: /Conversation mode/ });
    await expect(convo).not.toBeChecked();
    await convo.check();
    await sheet.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByText('conversation on')).toBeVisible();
    await page.reload();
    await expect(page.getByText('conversation on')).toBeVisible();
    // Put it back for the specs that follow.
    await page.getByRole('button', { name: 'Voice settings' }).click();
    await page.getByRole('dialog', { name: 'Voice' }).getByRole('checkbox', { name: /Conversation mode/ }).uncheck();
    expect(await page.evaluate(() => localStorage.getItem('jarvis-conversation'))).toBe('0');
  });

  test('no sideways scroll from 320 to 1440 pixels wide', async ({ page }) => {
    for (const width of [320, 375, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/app/trainer/jarvis');
      await expect(page.getByRole('textbox', { name: 'Message Jarvis' })).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${width}px`).toBeLessThanOrEqual(0);
    }
  });
});

test.describe('Jarvis (trainer)', () => {
  test.use({ storageState: storageFor('trainer') });

  test('is the owner\'s: a trainer has no entry and is sent home', async ({ page }) => {
    await page.goto('/app/trainer');
    await expect(page.getByRole('link', { name: /Ask Jarvis/ })).toHaveCount(0);
    await page.goto('/app/trainer/jarvis');
    await expect(page).toHaveURL(/\/app\/trainer$/);
  });
});
