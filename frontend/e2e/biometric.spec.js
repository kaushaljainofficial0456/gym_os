import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { markFirstRunSeen, storageFor } from './fixtures.js';

/**
 * BIOMETRIC ACCESS, end to end, through the real screens and the real API.
 *
 *   the owner adds an eSSL machine with the wizard -> the machine (played
 *   here by the same HTTP calls its firmware makes) comes online -> a member
 *   scans, is mapped from that scan, scans again and is counted -> the scan
 *   is under Attendance -> a phone-sized screen fits every section -> the
 *   machine is removed.
 *
 * No real machine takes part: this proves Barbell's side of the protocol.
 */
test.describe.configure({ mode: 'serial' });

const API = `http://127.0.0.1:${process.env.E2E_API_PORT || 4310}`;
const DB_PATH = fileURLToPath(new URL('../../backend/data/e2e.db', import.meta.url));
const run = Date.now().toString(36);
const SN = `E2E${run}`.toUpperCase();
const NAME = `Front desk ${run}`;
const MEMBER = `Nisha Imported ${run}`;
const SHOTS = process.env.E2E_SHOTS;

const wall = (ms) => new Date(ms + 330 * 60_000).toISOString().slice(0, 19).replace('T', ' ');
const hello = () => fetch(`${API}/iclock/cdata?SN=${SN}&options=all`);
const punch = async (pin, at = Date.now()) => {
  const r = await fetch(`${API}/iclock/cdata?SN=${SN}&table=ATTLOG&Stamp=1`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: `${pin}\t${wall(at)}\t0\t1\t0\n` });
  return r.status;
};
const section = (page, name) => page.getByRole('tab', { name, exact: true }).click();
const shot = (page, name) => (SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }) : null);

async function ownerPage(browser, options = {}) {
  const ctx = await browser.newContext({ storageState: storageFor('owner'), ...options });
  const page = await ctx.newPage();
  await page.addInitScript(markFirstRunSeen);
  return { ctx, page };
}

test.beforeAll(() => {
  const db = new DatabaseSync(DB_PATH);
  try {
    const org = db.prepare("SELECT org_id FROM users WHERE email = 'owner@ironforge.in'").get().org_id;
    // A member the gym imported: no login, so only their Employee No. can say who they are.
    db.prepare('INSERT INTO clients (id, user_id, org_id, display_name, phone, created_at) VALUES (?, NULL, ?, ?, ?, ?)')
      .run(`cli_e2e_${crypto.randomBytes(5).toString('hex')}`, org, MEMBER, '9876512345', new Date().toISOString());
  } finally { db.close(); }
});

test('the owner sets up an eSSL machine and a real scan finishes it', async ({ browser }) => {
  const { ctx, page } = await ownerPage(browser);
  await page.goto('/app/trainer/access');
  await expect(page.getByRole('heading', { name: 'Biometric access' })).toBeVisible();
  expect(await punch('2001')).toBe(404);          // unknown machine: refused

  await section(page, 'Devices');
  await page.getByRole('button', { name: 'Add a device' }).first().click();
  const wizard = page.getByRole('dialog', { name: 'Add a device' });
  await shot(page, 'wizard-1');
  await wizard.getByRole('button', { name: /^eSSL/ }).click();
  await wizard.getByRole('combobox').selectOption('X990');
  await wizard.getByRole('button', { name: 'Next', exact: true }).click();
  await wizard.getByLabel('Name for this machine').fill(NAME);
  await wizard.getByLabel('Serial number').fill(SN);
  await shot(page, 'wizard-3');
  await wizard.getByRole('button', { name: 'Create the connection' }).click();
  await expect(wizard.getByText(/Cloud Server Setting/)).toBeVisible();
  await shot(page, 'wizard-3b');
  await wizard.getByRole('button', { name: 'Done, test it' }).click();
  await expect(wizard.getByText('Waiting for first contact')).toBeVisible();
  await expect(wizard.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();

  await hello();
  await expect(wizard.getByText('Barbell can hear the machine.')).toBeVisible({ timeout: 15_000 });
  await shot(page, 'wizard-4');
  await wizard.getByRole('button', { name: 'Next', exact: true }).click();
  await shot(page, 'wizard-5');
  await wizard.getByRole('button', { name: 'Next', exact: true }).click();
  await shot(page, 'wizard-6');
  await wizard.getByRole('button', { name: 'Next: try a scan' }).click();
  await expect(wizard.getByText('Waiting for a scan…')).toBeVisible();

  expect(await punch('2001')).toBe(200);
  await expect(wizard.getByText('Employee No. 2001')).toBeVisible({ timeout: 15_000 });
  await wizard.getByRole('button', { name: 'Map this number' }).click();
  const map = page.getByRole('dialog', { name: 'Map a member' });
  await map.getByLabel('Find a member').fill(MEMBER);
  await map.getByRole('button', { name: new RegExp(MEMBER) }).click();
  await map.getByRole('button', { name: 'Save' }).click();
  await expect(wizard.getByText(MEMBER)).toBeVisible({ timeout: 15_000 });
  await expect(wizard.getByText('Counted')).toBeVisible();
  await shot(page, 'wizard-7');
  await wizard.getByRole('button', { name: 'Next', exact: true }).click();
  await wizard.getByRole('button', { name: 'Finish' }).click();
  await expect(page.getByText('Online').first()).toBeVisible();
  await shot(page, 'devices');
  await ctx.close();
});

test('the scan is attendance everywhere, and can be found', async ({ browser }) => {
  const { ctx, page } = await ownerPage(browser);
  await page.goto('/app/trainer/access');
  await expect(page.getByText('Recent scans')).toBeVisible();
  await shot(page, 'overview');
  await section(page, 'Attendance');
  await page.getByLabel('Search scans').fill('nisha');
  await expect(page.getByText(MEMBER)).toBeVisible();
  await expect(page.getByText('· Came in')).toBeVisible();
  await shot(page, 'attendance');
  await section(page, 'Member mapping');
  await page.getByLabel('Search members').fill('98765 12345');
  await expect(page.getByText(MEMBER)).toBeVisible();
  await page.getByLabel('Search members').fill('');
  await shot(page, 'members');
  await section(page, 'Settings');
  await shot(page, 'settings');
  await ctx.close();
});

test('every section fits a phone', async ({ browser }) => {
  const { ctx, page } = await ownerPage(browser, { viewport: { width: 375, height: 780 } });
  await page.goto('/app/trainer/access');
  await expect(page.getByText('Recent scans')).toBeVisible();
  for (const name of ['Overview', 'Devices', 'Member mapping', 'Attendance', 'Settings']) {
    await section(page, name);
    await page.waitForTimeout(500);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(over, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
    await shot(page, `phone-${name.toLowerCase().replace(' ', '-')}`);
  }
  await section(page, 'Devices');
  await page.getByRole('button', { name: 'Add a device' }).first().click();
  await expect(page.getByText('Which brand is your machine?', { exact: false })).toBeVisible();
  await shot(page, 'phone-wizard');
  await ctx.close();
});

for (const theme of ['dark', 'light']) {
  test(`every section passes the accessibility scan (${theme})`, async ({ browser }) => {
    const { ctx, page } = await ownerPage(browser, { reducedMotion: 'reduce', colorScheme: theme });
    await page.addInitScript((t) => localStorage.setItem('sk-os-theme', t), theme);
    const scan = async (what) => {
      await page.waitForTimeout(500);
      const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes[0].target} ${v.nodes[0].failureSummary}`), what).toEqual([]);
    };
    for (const tab of ['overview', 'devices', 'members', 'attendance', 'settings', 'permissions', 'security']) {
      await page.goto(`/app/trainer/access?tab=${tab}`);
      await expect(page.getByRole('tabpanel')).toBeVisible();
      await scan(tab);
    }
    await page.goto('/app/trainer/access?tab=devices');
    await page.getByRole('button', { name: 'Add a device' }).first().click();
    await expect(page.getByText('Which brand is your machine?', { exact: false })).toBeVisible();
    await scan('wizard');
    await shot(page, `wizard-${theme}`);
    await ctx.close();
  });
}

test('removing the machine stops its scans and keeps the history', async ({ browser }) => {
  const { ctx, page } = await ownerPage(browser);
  await page.goto('/app/trainer/access?tab=devices');
  await page.getByRole('button', { name: 'Advanced' }).first().click();
  await shot(page, 'devices-advanced');
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await page.getByRole('button', { name: 'Remove device' }).click();
  await expect(page.getByText('No devices yet')).toBeVisible();
  expect(await punch('2001')).toBe(404);
  await page.goto('/app/trainer/access?tab=events');
  await expect(page.getByText(MEMBER)).toBeVisible();
  await ctx.close();
});
