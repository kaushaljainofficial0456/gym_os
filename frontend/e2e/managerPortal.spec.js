import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { test, expect } from '@playwright/test';
import { markFirstRunSeen, storageFor } from './fixtures.js';

/**
 * MANAGER PORTAL, end to end, through the real screens and the real API
 * (production build + backend on the throwaway e2e SQLite database, see
 * playwright.config.js). One story, in order:
 *
 *   owner adds a manager -> sees the invite was not delivered (no email
 *   provider here) -> the setup link works once, an expired one does not
 *   -> the manager signs in, sees the dashboard, checks a member in once
 *   -> medical answers are refused until the owner grants health.view,
 *   and refused again the moment it is revoked -> other gyms' members are
 *   not found -> the owner deactivates the manager and their session ends.
 *
 * The invite email goes to the backend's in-process mock outbox, which a
 * browser cannot read, so the test writes a setup link of its own into the
 * e2e database exactly as issueInvite does (only the SHA-256 of the secret
 * is stored). Nothing here touches any database but backend/data/e2e.db.
 */
test.describe.configure({ mode: 'serial' });

const DB_PATH = fileURLToPath(new URL('../../backend/data/e2e.db', import.meta.url));
const run = `${Date.now().toString(36)}`;
const MANAGER = { name: `E2E Manager ${run}`, email: `e2e.manager.${run}@ironforge.in`, password: 'desk shift 2026!' };
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

/** A setup link for this manager, written the way issueInvite writes one. */
function issueSetupLink({ expired = false } = {}) {
  const db = new DatabaseSync(DB_PATH);
  try {
    const user = db.prepare('SELECT id, org_id FROM users WHERE email = ?').get(MANAGER.email);
    if (!user) throw new Error('manager account not found in the e2e database');
    db.prepare(`UPDATE account_invites SET status = 'REVOKED' WHERE user_id = ? AND status = 'AVAILABLE'`).run(user.id);
    const rowId = `inv_e2e_${crypto.randomBytes(6).toString('hex')}`;
    const secret = crypto.randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + (expired ? -60_000 : 3_600_000)).toISOString();
    db.prepare(`INSERT INTO account_invites (id, user_id, org_id, kind, token_hash, status, expires_at, created_by, created_at)
                VALUES (?, ?, ?, 'MANAGER', ?, 'AVAILABLE', ?, NULL, ?)`)
      .run(rowId, user.id, user.org_id, sha256(secret), expiresAt, new Date().toISOString());
    return `/account/setup?token=${encodeURIComponent(`${rowId}.${secret}`)}`;
  } finally { db.close(); }
}

/** A member of ANOTHER gym, created directly in the e2e database. */
function otherGymMember() {
  const db = new DatabaseSync(DB_PATH);
  try {
    const orgId = `org_e2e_other_${run}`;
    const clientId = `cli_e2e_other_${run}`;
    const ts = new Date().toISOString();
    db.prepare('INSERT INTO organizations (id, name, slug, type, created_at) VALUES (?, ?, ?, ?, ?)').run(orgId, 'Other Gym', `other-${run}`, 'gym', ts);
    const userId = `usr_e2e_other_${run}`;
    db.prepare(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, email_verified, created_at)
                VALUES (?, ?, ?, 'x', 'CLIENT', 'Other Gym Member', 1, 0, ?)`).run(userId, orgId, `other.${run}@other.example`, ts);
    db.prepare('INSERT INTO clients (id, user_id, org_id, created_at) VALUES (?, ?, ?, ?)').run(clientId, userId, orgId, ts);
    return clientId;
  } finally { db.close(); }
}

const ownerContext = (browser) => browser.newContext({ storageState: storageFor('owner') });
let managerState = null; // the manager's signed-in session, saved after first sign-in

async function managerPage(browser) {
  const ctx = await browser.newContext(managerState ? { storageState: managerState } : {});
  const page = await ctx.newPage();
  await page.addInitScript(markFirstRunSeen);
  return { ctx, page };
}

test('owner adds a manager and sees that the invite was not delivered', async ({ browser }) => {
  const ctx = await ownerContext(browser);
  const page = await ctx.newPage();
  await page.goto('/manager/staff');
  await page.getByRole('button', { name: 'Add manager' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add a manager' });
  await dialog.getByLabel('Name').fill(MANAGER.name);
  await dialog.getByLabel('Email').fill(MANAGER.email);
  // The medical-answer permissions are not defaults.
  await expect(dialog.getByLabel("Read members' health declarations (medical answers)")).not.toBeChecked();
  await expect(dialog.getByLabel('Invite and manage managers')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Add and send invite' }).click();
  await expect(dialog).toBeHidden();
  const row = page.locator('.card, [class*="card"]').filter({ hasText: MANAGER.email }).first();
  await expect(row.getByText('Invite not delivered')).toBeVisible();
  await ctx.close();
});

test('an expired setup link is refused; a fresh one works exactly once', async ({ browser }) => {
  const { ctx, page } = await managerPage(browser);
  await page.goto(issueSetupLink({ expired: true }));
  await expect(page.getByRole('heading', { name: 'Link not usable' })).toBeVisible();

  const link = issueSetupLink();
  await page.goto(link);
  await page.getByLabel('New password').fill(MANAGER.password);
  await page.getByLabel('Confirm password').fill(MANAGER.password);
  await page.getByRole('button', { name: 'Save password' }).click();
  await expect(page.getByRole('heading', { name: "You're all set" })).toBeVisible();

  await page.goto(link);
  await expect(page.getByRole('heading', { name: 'Link not usable' })).toBeVisible();
  await ctx.close();
});

test('the manager signs in and lands on the portal dashboard', async ({ browser }) => {
  const { ctx, page } = await managerPage(browser);
  await page.goto('/manager/login');
  await page.getByLabel('Email').fill(MANAGER.email);
  await page.locator('input[autocomplete="current-password"]').fill(MANAGER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/(legal|manager)$/);
  if (page.url().endsWith('/legal')) {
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'I Agree & Continue' }).click();
    await page.goto('/manager');
  }
  await expect(page).toHaveURL(/\/manager$/);
  const session = await page.request.get('/api/manager/session');
  expect(session.status()).toBe(200);
  const s = await session.json();
  expect(s.role).toBe('MANAGER');
  expect(s.permissions).not.toContain('health.view');
  expect(s.permissions).not.toContain('staff.manage');
  // The owner-only screen is refused, in the UI and at the API.
  expect((await page.request.get('/api/manager/staff')).status()).toBe(403);
  managerState = await ctx.storageState();
  await ctx.close();
});

test('the manager checks a member in once; a second check-in adds nothing', async ({ browser }) => {
  const { ctx, page } = await managerPage(browser);
  const members = await (await page.request.get('/api/manager/members?status=ACTIVE')).json();
  // The seed marks a random half of the gym in today; this needs somebody who is not.
  const today = await (await page.request.get('/api/manager/checkins')).json();
  const inToday = new Set(today.checkins.map((c) => c.memberId));
  const member = members.members.find((m) => m.active !== false && !inToday.has(m.id));
  expect(member, 'somebody is still to come in').toBeTruthy();
  const before = today.count;

  await page.goto('/manager/checkin');
  const search = page.getByLabel('Find a member to check in');
  await search.fill(member.name);
  const row = page.getByRole('option').filter({ hasText: member.name }).first();
  const already = page.getByLabel(`${member.name} is already checked in today`);
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Check in' }).click();
  // The desk sees the outcome, and searching again shows them as in today.
  await expect(page.getByRole('status').filter({ hasText: member.name })).toContainText(/Checked in|Already checked in today/);
  await search.fill(member.name);
  await expect(already).toBeVisible();
  const after = (await (await page.request.get('/api/manager/checkins')).json()).count;
  expect(after - before).toBe(1);

  const again = await page.request.post(`/api/manager/members/${member.id}/checkin`, { data: {} });
  expect(again.status()).toBeLessThan(500);
  expect((await (await page.request.get('/api/manager/checkins')).json()).count, 'no duplicate attendance').toBe(after);
  await ctx.close();
});

test('medical answers need health.view: refused, granted by the owner, refused again when revoked', async ({ browser }) => {
  const { ctx, page } = await managerPage(browser);
  const member = (await (await page.request.get('/api/manager/members')).json()).members[0];
  expect((await page.request.get(`/api/manager/members/${member.id}/health`)).status()).toBe(403);
  await page.goto(`/manager/members/${member.id}`);
  await expect(page.getByRole('button', { name: 'View answers' })).toHaveCount(0);

  const owner = await ownerContext(browser);
  const op = await owner.newPage();
  const setHealthView = async (on) => {
    await op.goto('/manager/staff');
    await op.locator('.card, [class*="card"]').filter({ hasText: MANAGER.email }).first().getByRole('button', { name: 'Permissions' }).click();
    const dialog = op.getByRole('dialog', { name: 'Permissions' });
    const box = dialog.getByLabel("Read members' health declarations (medical answers)");
    if (on) await box.check(); else await box.uncheck();
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
  };
  await setHealthView(true);
  expect((await page.request.get(`/api/manager/members/${member.id}/health`)).status()).toBe(200);
  await setHealthView(false);
  expect((await page.request.get(`/api/manager/members/${member.id}/health`)).status(), 'revocation is immediate').toBe(403);
  await owner.close();
  await ctx.close();
});

test('biometric access: a manager sees and maps, but connects only once the owner allows it', async ({ browser }) => {
  const { ctx, page } = await managerPage(browser);
  const refused = [];
  page.on('response', (r) => { if (r.url().includes('/api/admin/access') && r.status() >= 400) refused.push(`${r.status()} ${r.url()}`); });
  const connect = () => page.request.post('/api/admin/access/providers', { data: { providerKey: 'essl', displayName: 'Side door', config: {}, secrets: {} } });

  await page.goto('/manager/biometric');
  await expect(page.getByRole('heading', { name: 'Biometric access' })).toBeVisible();
  // Every screen works for them: nothing they are shown is refused by the server.
  for (const name of ['Devices', 'Member mapping', 'Attendance', 'Settings']) {
    await page.getByRole('tab', { name, exact: true }).click();
    await page.waitForLoadState('networkidle');
  }
  await page.getByRole('radio', { name: 'Advanced' }).or(page.getByRole('button', { name: 'Advanced' })).first().click();
  for (const name of ['All connections', 'Updates', 'Change history']) {
    await page.getByRole('radio', { name }).or(page.getByRole('button', { name })).first().click();
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('button', { name: 'Connect a door' })).toHaveCount(0);
  }
  expect(refused).toEqual([]);
  await page.getByRole('tab', { name: 'Devices', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Add a device' })).toHaveCount(0);
  // The missing button is not the protection: the server says no as well.
  expect((await connect()).status()).toBe(403);

  const owner = await ownerContext(browser);
  const op = await owner.newPage();
  const allowConnect = async (on) => {
    await op.goto('/manager/staff');
    await op.locator('.card, [class*="card"]').filter({ hasText: MANAGER.email }).first().getByRole('button', { name: 'Permissions' }).click();
    const dialog = op.getByRole('dialog', { name: 'Permissions' });
    await dialog.getByLabel(/^Connect and disconnect biometric devices/).setChecked(on);
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
  };
  await allowConnect(true);
  const made = await connect();
  expect(made.status()).toBe(201);
  await page.goto('/manager/biometric?tab=devices');
  await expect(page.getByRole('button', { name: 'Add a device' }).first()).toBeVisible();
  await expect(page.getByText('Setup not finished')).toBeVisible();
  await allowConnect(false);
  const { provider } = await made.json();
  expect((await page.request.delete(`/api/admin/access/providers/${provider.id}`)).status(), 'revocation is immediate').toBe(403);
  expect((await owner.request.delete(`/api/admin/access/providers/${provider.id}`)).status()).toBe(200);
  await owner.close();
  await ctx.close();
});

test('another gym\'s member is not found, and requests without a session are refused', async ({ browser, playwright }) => {
  const { ctx, page } = await managerPage(browser);
  const foreign = otherGymMember();
  expect((await page.request.get(`/api/manager/members/${foreign}`)).status()).toBe(404);
  expect((await page.request.post(`/api/manager/members/${foreign}/checkin`, { data: {} })).status()).toBe(404);
  await ctx.close();

  const anon = await playwright.request.newContext({ baseURL: test.info().project.use.baseURL });
  expect((await anon.get('/api/manager/members')).status()).toBe(401);
  expect((await anon.get('/api/manager/session')).status()).toBe(401);
  await anon.dispose();

  const client = await browser.newContext({ storageState: storageFor('client') });
  expect((await client.request.get('/api/manager/session')).status(), 'a member is not staff').toBe(403);
  await client.close();
});

test('a session that is gone sends the manager back to sign in', async ({ browser }) => {
  const { ctx, page } = await managerPage(browser);
  await ctx.clearCookies();
  await page.evaluate(() => localStorage.clear()).catch(() => {});
  await page.goto('/manager');
  await expect(page).toHaveURL(/\/manager\/login$/);
  await ctx.close();
});

test('the owner deactivates the manager and their open session stops working', async ({ browser }) => {
  const { ctx, page } = await managerPage(browser);
  expect((await page.request.get('/api/manager/members')).status()).toBe(200);

  const owner = await ownerContext(browser);
  const op = await owner.newPage();
  await op.goto('/manager/staff');
  await op.locator('.card, [class*="card"]').filter({ hasText: MANAGER.email }).first().getByRole('button', { name: 'Deactivate' }).click();
  await op.getByRole('dialog').getByRole('button', { name: 'Deactivate' }).click();
  await expect(op.locator('.card, [class*="card"]').filter({ hasText: MANAGER.email }).first().getByText('Deactivated')).toBeVisible();
  await owner.close();

  const status = (await page.request.get('/api/manager/members')).status();
  expect([401, 403]).toContain(status);
  await ctx.close();
});
