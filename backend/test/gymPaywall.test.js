// ============================================================
// THE GYM PAYWALL: Barbell is sold to gyms. A new gym gets 7 days free;
// after that, and for any gym that never paid or whose package ran out,
// everything is locked except buying a package (owner), signing in and
// out, and the user's own data rights. Paying, or the founder's manual
// unlock in the admin console, opens it again. Independent clients have
// their own plan and are not touched; neither is a live demo or the
// platform admin.
//
// On the production route table (buildApp) with an in-memory database and
// the mock payment provider: nothing leaves the machine.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

delete process.env.MFA_REQUIRED_ROLES;
delete process.env.GYM_PAYWALL;
const { buildApp } = await import('../src/index.js');
const { config } = await import('../src/config.js');
const { resetRateLimits } = await import('../src/rateLimit.js');
const { hashPassword, signToken, signDemoToken, invalidateUserActive } = await import('../src/auth.js');
const { _resetMockProviderStateForTests, mockSimulateCheckout } = await import('../src/services/payments/paymentProvider.js');
const {
  GYM_TRIAL_DAYS, resolveGymAccess, decideGymAccess, invalidateGymAccessCache, isGymAccessOpenPath, daysLeft,
} = await import('../src/services/enterprise/gymAccess.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.resolve(__dirname, '..', '..', 'database', 'schema.sql'), 'utf8');
const T0 = '2026-01-01T00:00:00Z';
const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();
const FEATURE = '/messages/unread'; // any ordinary feature route; every role can call it

async function memDb() {
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  raw.exec(schema);
  const initDb = fs.readFileSync(path.resolve(__dirname, '..', 'scripts', 'init-db.js'), 'utf8');
  for (const m of initDb.matchAll(/\['([a-z_]+)',\s*'([a-z_]+)',\s*`([^`]+)`\]/g)) {
    try { raw.exec(`ALTER TABLE ${m[1]} ADD COLUMN ${m[3]}`); } catch { /* already in schema.sql */ }
  }
  const mk = () => ({
    driver: 'sqlite',
    async q(sql, p = []) { const st = raw.prepare(sql); return p.length ? st.all(...p) : st.all(); },
    async q1(sql, p = []) { const rows = await mk().q(sql, p); return rows[0] || null; },
    async run(sql, p = []) { const st = raw.prepare(sql); const r = p.length ? st.run(...p) : st.run(); return { changes: Number(r.changes) }; },
    exec(sql) { raw.exec(sql); },
    async tx(fn) {
      raw.exec('BEGIN');
      try { const out = await fn(mk()); raw.exec('COMMIT'); return out; }
      catch (e) { try { raw.exec('ROLLBACK'); } catch {} throw e; }
    },
    poolStats() { return { total: 1, idle: 1, waiting: 0 }; },
    raw,
  });
  return mk();
}

const users = [];
async function addUser(db, uid, role, org) {
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
    [uid, org, `${uid}@example.test`, await hashPassword(`${uid}-Password-1`), role, uid, T0]);
  users.push(uid);
  return signToken({ id: uid, org_id: org, role, name: uid, email: `${uid}@example.test` });
}

async function addGym(db, orgId, { billing, trialEndsAt = null, sub } = {}) {
  await db.run(`INSERT INTO organizations (id, name, slug, type, created_at) VALUES (?, ?, ?, 'gym', ?)`, [orgId, orgId, orgId, T0]);
  if (billing) {
    await db.run(`INSERT INTO org_billing_state (org_id, status, trial_ends_at, updated_at) VALUES (?, ?, ?, ?)`, [orgId, billing, trialEndsAtOrNull(trialEndsAt), T0]);
  }
  if (sub) {
    await db.run(`INSERT INTO sk_packages (id, name, client_capacity, price, currency, duration_days, version, status, effective_from, created_at)
                  VALUES (?, '75 Clients', 75, 12000, 'INR', 365, 1, 'active', ?, ?)`, [`pkg_${orgId}`, T0, T0]);
    await db.run(`INSERT INTO org_subscriptions (id, org_id, package_id, client_capacity, price, currency, status, start_date, end_date, created_at, updated_at)
                  VALUES (?, ?, ?, 75, 12000, 'INR', 'ACTIVE', ?, ?, ?, ?)`, [`sub_${orgId}`, orgId, `pkg_${orgId}`, T0, sub.endDate, T0, T0]);
  }
}
const trialEndsAtOrNull = (v) => (v == null ? null : v);

async function boot(t) {
  resetRateLimits();
  _resetMockProviderStateForTests();
  invalidateGymAccessCache();
  for (const u of users.splice(0)) invalidateUserActive(u);
  const db = await memDb();
  const app = await buildApp({ db });
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  t.after(() => new Promise((r) => { invalidateGymAccessCache(); server.closeAllConnections(); server.close(r); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body, token) => {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const r = await fetch(`${base}/api${p}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  return { db, call };
}

const locked = (r) => r.status === 402 && r.json?.error === 'gym_plan_required';

// ======================================================================
// The rule
// ======================================================================

test('the rule: paid, unlocked by hand, in trial, trial over, expired, never paid, not billed, not a gym', () => {
  const now = Date.parse('2026-12-06T12:00:00Z');
  const gym = { type: 'gym', billing_org: 'g' };
  const d = (row) => decideGymAccess({ ...gym, ...row }, now);
  assert.equal(d({ status: 'SETUP', sub: { end_date: iso(now + DAY) } }).state, 'active', 'a live package wins over a stale SETUP row');
  assert.equal(d({ status: 'ACTIVE', sub: null }).state, 'active', 'the console\'s manual unlock');
  assert.equal(d({ status: 'ACTIVE', sub: null }).reason, 'manual');
  assert.equal(d({ status: 'SETUP', trial_ends_at: iso(now + DAY) }).state, 'trial');
  assert.equal(d({ status: 'PAYMENT_PENDING', trial_ends_at: iso(now + DAY) }).state, 'trial', 'an abandoned checkout keeps the trial');
  assert.deepEqual([d({ status: 'SETUP', trial_ends_at: iso(now - 1) }).state, d({ status: 'SETUP', trial_ends_at: iso(now - 1) }).reason], ['locked', 'trial_ended']);
  assert.deepEqual([d({ status: 'ACTIVE', sub: { end_date: iso(now - 1) } }).state, d({ status: 'ACTIVE', sub: { end_date: iso(now - 1) } }).reason], ['locked', 'expired'],
    'a package past its end date locks even while the row still says ACTIVE');
  assert.equal(d({ status: 'EXPIRED', trial_ends_at: iso(now + DAY) }).state, 'locked', 'a trial never reopens an expired gym');
  assert.deepEqual([d({ status: 'SETUP' }).state, d({ status: 'SETUP' }).reason], ['locked', 'unpaid'], 'a gym from before the paywall: no trial');
  assert.equal(d({ status: 'CANCELLED' }).reason, 'cancelled');
  assert.equal(decideGymAccess({ type: 'gym', billing_org: null }, now).state, 'open', 'no billing row: outside the billing system');
  assert.equal(decideGymAccess({ type: 'independent', billing_org: null }, now).state, 'open');
  assert.equal(GYM_TRIAL_DAYS, 7);
  assert.equal(daysLeft(iso(now + 6.2 * DAY), now), 7);
  assert.equal(daysLeft(iso(now + 1000), now), 1);
  assert.equal(daysLeft(iso(now - 1000), now), 0);
});

test('what a locked gym can still reach: sign-in, buying a package, data rights, notifications; nothing else', () => {
  for (const p of ['/api/auth/me', '/api/auth/gym-access', '/api/auth/logout', '/api/auth/switch-gym', '/api/auth/mfa/status',
    '/api/enterprise/status', '/api/enterprise/onboarding', '/api/enterprise/packages', '/api/enterprise/packages/calculate',
    '/api/enterprise/billing/quote', '/api/enterprise/payment/order', '/api/enterprise/payment/verify',
    '/api/enterprise/invoices', '/api/enterprise/invoices/inv_1/pdf?x=1',
    '/api/me/export', '/api/me/delete-account', '/api/me/profile', '/api/me/announcements', '/api/notifications', '/api/notifications/read-all']) {
    assert.equal(isGymAccessOpenPath(p), true, p);
  }
  for (const p of ['/api/messages/unread', '/api/admin/overview', '/api/enterprise/payment-account', '/api/enterprise/qr',
    '/api/me/workouts', '/api/me/exports-everything', '/api/enrollment/qr', '/api/tracking/me/home', '/api/authx/anything',
    '/api/payments/orders', '/api/enterprise/statusx']) {
    assert.equal(isGymAccessOpenPath(p), false, p);
  }
});

// ======================================================================
// Locked gyms: everyone in them, every feature
// ======================================================================

test('a gym whose trial is over: owner, trainer and member are all locked out of features; the owner is told to subscribe', async (t) => {
  const api = await boot(t);
  await addGym(api.db, 'g_over', { billing: 'SETUP', trialEndsAt: iso(Date.now() - 1000) });
  const owner = await addUser(api.db, 'u_over_own', 'GYM_OWNER', 'g_over');
  const trainer = await addUser(api.db, 'u_over_trn', 'TRAINER', 'g_over');
  const member = await addUser(api.db, 'u_over_mem', 'CLIENT', 'g_over');

  const o = await api.call('GET', FEATURE, null, owner);
  assert.ok(locked(o), JSON.stringify(o));
  assert.equal(o.json.gymAccess.canSubscribe, true);
  assert.equal(o.json.gymAccess.reason, 'trial_ended');
  assert.match(o.json.message, /free trial has ended/i);
  for (const tok of [trainer, member]) {
    const r = await api.call('GET', FEATURE, null, tok);
    assert.ok(locked(r), JSON.stringify(r));
    assert.equal(r.json.gymAccess.canSubscribe, false);
    assert.match(r.json.message, /ask your gym owner/i);
  }
  // A feature that lives under /api/enterprise is locked too.
  assert.ok(locked(await api.call('GET', '/enterprise/payment-account', null, owner)));
});

test('a locked owner can still sign in, see why, look at packages and invoices, export their data', async (t) => {
  const api = await boot(t);
  await addGym(api.db, 'g_lk', { billing: 'SETUP' });
  const owner = await addUser(api.db, 'u_lk_own', 'GYM_OWNER', 'g_lk');
  const member = await addUser(api.db, 'u_lk_mem', 'CLIENT', 'g_lk');

  assert.equal((await api.call('GET', '/auth/me', null, owner)).status, 200);
  const ga = await api.call('GET', '/auth/gym-access', null, owner);
  assert.equal(ga.status, 200);
  assert.deepEqual([ga.json.applies, ga.json.state, ga.json.reason, ga.json.canSubscribe], [true, 'locked', 'unpaid', true]);
  const gm = await api.call('GET', '/auth/gym-access', null, member);
  assert.deepEqual([gm.json.state, gm.json.canSubscribe], ['locked', false]);
  for (const p of ['/enterprise/status', '/enterprise/packages', '/enterprise/invoices']) {
    const r = await api.call('GET', p, null, owner);
    assert.equal(r.status, 200, `${p}: ${JSON.stringify(r.json)}`);
  }
  assert.equal((await api.call('GET', '/me/export', null, member)).status, 200, 'a member keeps the right to their own data');
  assert.equal((await api.call('GET', '/notifications', null, member)).status, 200);
});

test('a package that ran out locks the gym even though its billing row still says ACTIVE', async (t) => {
  const api = await boot(t);
  await addGym(api.db, 'g_exp', { billing: 'ACTIVE', sub: { endDate: iso(Date.now() - DAY) } });
  const owner = await addUser(api.db, 'u_exp_own', 'GYM_OWNER', 'g_exp');
  const r = await api.call('GET', FEATURE, null, owner);
  assert.ok(locked(r), JSON.stringify(r));
  assert.equal(r.json.gymAccess.reason, 'expired');
  assert.match(r.json.message, /subscription has ended/i);
});

// ======================================================================
// Open gyms
// ======================================================================

test('a paid gym, a gym in its trial, a gym unlocked by hand: every role gets in', async (t) => {
  const api = await boot(t);
  await addGym(api.db, 'g_paid', { billing: 'ACTIVE', sub: { endDate: iso(Date.now() + 300 * DAY) } });
  await addGym(api.db, 'g_drift', { billing: 'SETUP', sub: { endDate: iso(Date.now() + 300 * DAY) } });
  await addGym(api.db, 'g_trial', { billing: 'SETUP', trialEndsAt: iso(Date.now() + 3 * DAY) });
  await addGym(api.db, 'g_manual', { billing: 'ACTIVE' });
  for (const g of ['g_paid', 'g_drift', 'g_trial', 'g_manual']) {
    for (const role of ['GYM_OWNER', 'TRAINER', 'CLIENT']) {
      const tok = await addUser(api.db, `u_${g}_${role}`, role, g);
      const r = await api.call('GET', FEATURE, null, tok);
      assert.equal(r.status, 200, `${g} ${role}: ${JSON.stringify(r.json)}`);
    }
  }
  const trialOwner = signToken({ id: 'u_g_trial_GYM_OWNER', org_id: 'g_trial', role: 'GYM_OWNER', name: 'x', email: 'x@example.test' });
  const ga = await api.call('GET', '/auth/gym-access', null, trialOwner);
  assert.deepEqual([ga.json.applies, ga.json.state, ga.json.trialDaysLeft, ga.json.canSubscribe], [true, 'trial', 3, true]);
});

test('a gym with no billing row (made before Enterprise, or by the tests) is outside the paywall', async (t) => {
  const api = await boot(t);
  await addGym(api.db, 'g_legacy');
  const owner = await addUser(api.db, 'u_legacy_own', 'GYM_OWNER', 'g_legacy');
  assert.equal((await api.call('GET', FEATURE, null, owner)).status, 200);
  assert.deepEqual((await api.call('GET', '/auth/gym-access', null, owner)).json, { applies: false, state: 'open' });
});

test('the deploy-day migration locks a gym that had no billing row, and leaves paid and unlocked gyms alone', async (t) => {
  const api = await boot(t);
  await addGym(api.db, 'g_old');                                   // no row: gets one, locked
  await addGym(api.db, 'g_pilot', { billing: 'ACTIVE' });          // unlocked by hand: untouched
  await addGym(api.db, 'g_payer', { billing: 'ACTIVE', sub: { endDate: iso(Date.now() + 100 * DAY) } });
  await api.db.run(`INSERT INTO organizations (id, name, slug, type, created_at) VALUES ('o_ind', 'Independent', 'independent', 'independent', ?)`, [T0]);
  // The migration's own INSERT, with SQLite's clock in place of Postgres's to_char(now()).
  const sql = fs.readFileSync(path.resolve(__dirname, '..', '..', 'database', 'migrations', '2026-12-06_gym_paywall.sql'), 'utf8');
  const insert = sql.slice(sql.indexOf('INSERT INTO org_billing_state'), sql.indexOf('ON CONFLICT (org_id) DO NOTHING;') + 'ON CONFLICT (org_id) DO NOTHING'.length)
    .replace(`to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`, `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`);
  assert.match(insert, /WHERE o\.type = 'gym'/);
  await api.db.run(insert);
  await api.db.run(insert); // twice: changes nothing the second time

  const rows = await api.db.q('SELECT org_id, status, trial_ends_at FROM org_billing_state ORDER BY org_id');
  assert.deepEqual(rows.map((r) => [r.org_id, r.status, r.trial_ends_at]), [
    ['g_old', 'SETUP', null], ['g_payer', 'ACTIVE', null], ['g_pilot', 'ACTIVE', null],
  ], 'one new row, for the old gym only; not for the independent-client org');
  assert.equal((await resolveGymAccess(api.db, 'g_old')).state, 'locked');
  assert.equal((await resolveGymAccess(api.db, 'g_pilot')).state, 'active');
  assert.equal((await resolveGymAccess(api.db, 'g_payer')).state, 'active');
});

test('not for: independent clients (their own plan), a live demo, the platform admin', async (t) => {
  const api = await boot(t);
  // Independent clients live in the 'independent' org. Whatever their own
  // plan says, the GYM paywall never answers for them.
  await api.db.run(`INSERT INTO organizations (id, name, slug, type, created_at) VALUES ('o_ind', 'Independent Clients', 'independent', 'independent', ?)`, [T0]);
  const ind = await addUser(api.db, 'u_ind', 'CLIENT', 'o_ind');
  const r1 = await api.call('GET', FEATURE, null, ind);
  assert.notEqual(r1.json?.error, 'gym_plan_required', JSON.stringify(r1.json));
  assert.deepEqual((await api.call('GET', '/auth/gym-access', null, ind)).json, { applies: false, state: 'open' });

  // A live demo in a demo gym whose billing would lock it.
  await addGym(api.db, 'g_demo', { billing: 'SETUP' });
  await api.db.run('UPDATE organizations SET is_demo = 1 WHERE id = ?', ['g_demo']);
  await api.db.run(`INSERT INTO demo_requests (id, owner_name, gym_name, email, phone, status, requested_at, created_at, updated_at)
                    VALUES ('dr1', 'P', 'G', 'p@example.test', '9999999999', 'approved', ?, ?, ?)`, [T0, T0, T0]);
  const startedAt = new Date().toISOString();
  await api.db.run(`INSERT INTO demo_sessions (id, demo_request_id, demo_org_id, access_token_hash, status, approved_at, started_at, expires_at, duration_minutes, created_at, updated_at)
                    VALUES ('ds1', 'dr1', 'g_demo', 'h1', 'active', ?, ?, ?, 30, ?, ?)`, [T0, startedAt, iso(Date.now() + 20 * 60_000), T0, T0]);
  await addUser(api.db, 'u_demo_own', 'GYM_OWNER', 'g_demo');
  const demoTok = signDemoToken({ id: 'u_demo_own', org_id: 'g_demo', role: 'GYM_OWNER', name: 'd', email: 'u_demo_own@example.test' }, { sessionId: 'ds1', persona: 'OWNER' });
  const r2 = await api.call('GET', FEATURE, null, demoTok);
  assert.equal(r2.status, 200, JSON.stringify(r2.json));

  // The platform admin has no gym.
  const admin = await addUser(api.db, 'u_admin', 'SUPER_ADMIN', null);
  assert.equal((await api.call('GET', '/console/gyms', null, admin)).status, 200);
});

test('GYM_PAYWALL=off opens every gym without touching the database', async (t) => {
  const api = await boot(t);
  await addGym(api.db, 'g_off', { billing: 'SETUP' });
  const owner = await addUser(api.db, 'u_off_own', 'GYM_OWNER', 'g_off');
  assert.ok(locked(await api.call('GET', FEATURE, null, owner)));
  config.gymPaywall = false;
  t.after(() => { config.gymPaywall = true; });
  assert.equal((await api.call('GET', FEATURE, null, owner)).status, 200);
  assert.deepEqual((await api.call('GET', '/auth/gym-access', null, owner)).json, { applies: false, state: 'open' });
});

// ======================================================================
// Unlocking: paying, and the founder's manual unlock
// ======================================================================

test('a new gym: 7 days free from sign-up, locked after, unlocked the moment its package is paid for', async (t) => {
  const api = await boot(t);
  await api.db.run(`INSERT INTO sk_packages (id, name, client_capacity, price, currency, duration_days, version, status, effective_from, created_at)
                    VALUES ('p75', '75 Clients', 75, 12000, 'INR', 365, 1, 'active', ?, ?)`, [T0, T0]);
  await api.db.run(`INSERT INTO sk_pricing_rules (id, base_package_id, additional_client_rate, max_capacity, version, status, effective_from, created_at)
                    VALUES ('r75', 'p75', 155, 100, 1, 'active', ?, ?)`, [T0, T0]);
  const signup = await api.call('POST', '/auth/setup-org', {
    orgName: 'Iron Forge', ownerName: 'Owner', email: 'owner@ironforge.example', password: 'Owner-Pass-2026',
    contactPhone: '9999999999', country: 'India', city: 'Mumbai', address: '1 Test Street',
  });
  assert.equal(signup.status, 201, JSON.stringify(signup.json));
  const token = signup.json.token;
  const orgId = signup.json.user.orgId;
  users.push(signup.json.user.id);

  const row = await api.db.q1('SELECT status, trial_ends_at FROM org_billing_state WHERE org_id = ?', [orgId]);
  assert.equal(row.status, 'SETUP');
  const trialMs = Date.parse(row.trial_ends_at) - Date.now();
  assert.ok(trialMs > 7 * DAY - 60_000 && trialMs <= 7 * DAY, `trial ends 7 days from sign-up (${trialMs} ms)`);
  assert.equal((await api.call('GET', FEATURE, null, token)).status, 200, 'day 1: the whole product');
  const ga = await api.call('GET', '/auth/gym-access', null, token);
  assert.deepEqual([ga.json.state, ga.json.trialDaysLeft], ['trial', 7]);

  // Day 8.
  await api.db.run('UPDATE org_billing_state SET trial_ends_at = ? WHERE org_id = ?', [iso(Date.now() - 1000), orgId]);
  invalidateGymAccessCache(orgId);
  assert.ok(locked(await api.call('GET', FEATURE, null, token)), 'day 8: locked');

  // Pays, entirely through routes a locked gym can reach.
  const quote = await api.call('POST', '/enterprise/billing/quote', { kind: 'ORG_PACKAGE', capacity: 75 }, token);
  assert.equal(quote.status, 200, JSON.stringify(quote.json));
  const order = await api.call('POST', '/enterprise/payment/order', { quoteId: quote.json.quote.id }, token);
  assert.equal(order.status, 200, JSON.stringify(order.json));
  assert.ok(locked(await api.call('GET', FEATURE, null, token)), 'an unpaid order unlocks nothing');
  const { paymentId, signature } = mockSimulateCheckout(order.json.order.provider_order_id);
  const verify = await api.call('POST', '/enterprise/payment/verify', { orderId: order.json.order.id, providerPaymentId: paymentId, signature }, token);
  assert.equal(verify.status, 200, JSON.stringify(verify.json));

  // Unlocked on the very next request: no waiting out a cache.
  assert.equal((await api.call('GET', FEATURE, null, token)).status, 200);
  const after = await api.call('GET', '/auth/gym-access', null, token);
  assert.deepEqual([after.json.state, after.json.reason], ['active', 'paid']);
  assert.ok(Date.parse(after.json.paidUntil) > Date.now() + 360 * DAY);
});

test('the founder unlocks a locked gym by hand from the console; it stays unlocked, and is audited', async (t) => {
  const api = await boot(t);
  await addGym(api.db, 'g_pilot', { billing: 'SETUP' });
  await addGym(api.db, 'g_lapsed', { billing: 'ACTIVE', sub: { endDate: iso(Date.now() - DAY) } });
  await addGym(api.db, 'g_norow');
  const owner = await addUser(api.db, 'u_pilot_own', 'GYM_OWNER', 'g_pilot');
  const lapsedOwner = await addUser(api.db, 'u_lapsed_own', 'GYM_OWNER', 'g_lapsed');
  const admin = await addUser(api.db, 'u_admin', 'SUPER_ADMIN', null);
  assert.ok(locked(await api.call('GET', FEATURE, null, owner)));
  assert.ok(locked(await api.call('GET', FEATURE, null, lapsedOwner)));

  // What the founder sees first.
  const list = await api.call('GET', '/console/gyms', null, admin);
  assert.equal(list.status, 200, JSON.stringify(list.json));
  const byId = Object.fromEntries(list.json.gyms.map((g) => [g.id, g.access]));
  assert.deepEqual([byId.g_pilot.state, byId.g_lapsed.state, byId.g_norow.state], ['locked', 'locked', 'open']);
  const detail = await api.call('GET', '/console/gyms/g_pilot', null, admin);
  assert.deepEqual([detail.json.access.state, detail.json.access.reason], ['locked', 'unpaid']);

  assert.equal((await api.call('POST', '/console/gyms/g_pilot/reactivate', {}, admin)).status, 200);
  assert.equal((await api.call('GET', FEATURE, null, owner)).status, 200, 'unlocked on the next request');
  const audit = await api.db.q1(`SELECT action FROM admin_audit_logs WHERE entity_id = 'g_pilot' AND action = 'gym_reactivated'`);
  assert.ok(audit, 'the unlock is in the audit log');

  // A lapsed package is expired first, so reading the gym's billing later
  // cannot turn the manual unlock back into EXPIRED.
  assert.equal((await api.call('POST', '/console/gyms/g_lapsed/reactivate', {}, admin)).status, 200);
  assert.equal((await api.call('GET', FEATURE, null, lapsedOwner)).status, 200);
  const status = await api.call('GET', '/enterprise/status', null, lapsedOwner);
  assert.equal(status.json.billingStatus, 'ACTIVE');
  invalidateGymAccessCache('g_lapsed');
  assert.equal((await api.call('GET', FEATURE, null, lapsedOwner)).status, 200, 'still unlocked after the billing screen was read');

  // A gym with no billing row gets one, ACTIVE.
  assert.equal((await api.call('POST', '/console/gyms/g_norow/reactivate', {}, admin)).status, 200);
  assert.equal((await api.db.q1('SELECT status FROM org_billing_state WHERE org_id = ?', ['g_norow'])).status, 'ACTIVE');
  assert.equal((await api.call('POST', '/console/gyms/nope/reactivate', {}, admin)).status, 404);

  // Suspending still wins over everything: 403, as before.
  assert.equal((await api.call('POST', '/console/gyms/g_pilot/suspend', {}, admin)).status, 200);
  assert.equal((await api.call('GET', FEATURE, null, owner)).status, 403);
});

// ======================================================================
// Trial seats: a gym in its free trial can bring members in
// ======================================================================

test('a gym in its free trial: 10 members can join by QR, the 11th cannot, trainers are unlimited; paying replaces the seats with the package', async (t) => {
  const api = await boot(t);
  await api.db.run(`INSERT INTO sk_packages (id, name, client_capacity, price, currency, duration_days, version, status, effective_from, created_at)
                    VALUES ('p75', '75 Clients', 75, 12000, 'INR', 365, 1, 'active', ?, ?)`, [T0, T0]);
  await api.db.run(`INSERT INTO sk_pricing_rules (id, base_package_id, additional_client_rate, max_capacity, version, status, effective_from, created_at)
                    VALUES ('r75', 'p75', 155, 100, 1, 'active', ?, ?)`, [T0, T0]);
  const signup = await api.call('POST', '/auth/setup-org', {
    orgName: 'Trial Gym', ownerName: 'Owner', email: 'owner@trialgym.example', password: 'Owner-Pass-2026',
  });
  assert.equal(signup.status, 201, JSON.stringify(signup.json));
  const owner = signup.json.token;
  const orgId = signup.json.user.orgId;
  users.push(signup.json.user.id);
  await api.db.run(`INSERT INTO packages (id, org_id, name, amount, currency, period_days) VALUES ('mp_free', ?, 'Trial membership', 0, 'INR', 30)`, [orgId]);

  let status = await api.call('GET', '/enterprise/status', null, owner);
  assert.equal(status.json.billingStatus, 'SETUP');
  assert.equal(status.json.trial.seats, 10);
  assert.deepEqual([status.json.purchasedCapacity, status.json.availableCapacity], [10, 10]);

  // Nine members are already in; the tenth joins by QR.
  for (let i = 0; i < 9; i += 1) {
    await api.db.run('INSERT INTO clients (id, org_id, created_at) VALUES (?, ?, ?)', [`c_seed_${i}`, orgId, T0]);
  }
  const join = async (uid) => {
    const qr = await api.call('POST', '/enrollment/qr/client', { membershipPlanId: 'mp_free' }, owner);
    assert.equal(qr.status, 200, JSON.stringify(qr.json));
    const member = await addUser(api.db, uid, 'CLIENT', null);
    return api.call('POST', '/enrollment/client/join', { payload: qr.json.payload }, member);
  };
  const tenth = await join('u_member_10');
  assert.equal(tenth.status, 200, JSON.stringify(tenth.json));
  assert.equal((await api.db.q1('SELECT org_id FROM clients WHERE user_id = ?', ['u_member_10'])).org_id, orgId);

  // Full: no new code, and an earlier code cannot squeeze an eleventh in.
  status = await api.call('GET', '/enterprise/status', null, owner);
  assert.equal(status.json.availableCapacity, 0);
  assert.equal((await api.call('POST', '/enrollment/qr/client', { membershipPlanId: 'mp_free' }, owner)).status, 409);
  await api.db.run('DELETE FROM clients WHERE id = ?', ['c_seed_0']);
  const spareQr = await api.call('POST', '/enrollment/qr/client', { membershipPlanId: 'mp_free' }, owner);
  assert.equal(spareQr.status, 200);
  await api.db.run('INSERT INTO clients (id, org_id, created_at) VALUES (?, ?, ?)', ['c_seed_0', orgId, T0]);
  const eleventh = await api.call('POST', '/enrollment/client/join', { payload: spareQr.json.payload }, await addUser(api.db, 'u_member_11', 'CLIENT', null));
  assert.equal(eleventh.status, 409);
  assert.equal(eleventh.json.error, 'capacity_exhausted');

  // Trainers: unlimited, as on every plan.
  const tqr = await api.call('POST', '/enrollment/qr/trainer', {}, owner);
  assert.equal(tqr.status, 200);
  const trainerJoin = await api.call('POST', '/enrollment/trainer/join', { payload: tqr.json.payload }, await addUser(api.db, 'u_trainer_1', 'TRAINER', null));
  assert.equal(trainerJoin.status, 200, JSON.stringify(trainerJoin.json));

  // Paying: the package's 75 replaces the 10 trial seats (not 85).
  const quote = await api.call('POST', '/enterprise/billing/quote', { kind: 'ORG_PACKAGE', capacity: 75 }, owner);
  const order = await api.call('POST', '/enterprise/payment/order', { quoteId: quote.json.quote.id }, owner);
  const { paymentId, signature } = mockSimulateCheckout(order.json.order.provider_order_id);
  assert.equal((await api.call('POST', '/enterprise/payment/verify', { orderId: order.json.order.id, providerPaymentId: paymentId, signature }, owner)).status, 200);
  status = await api.call('GET', '/enterprise/status', null, owner);
  assert.deepEqual([status.json.billingStatus, status.json.trial, status.json.purchasedCapacity, status.json.availableCapacity], ['ACTIVE', null, 75, 65]);
});

test('when the trial ends unpaid, a join code made during it no longer works, and the seats are gone', async (t) => {
  const api = await boot(t);
  await addGym(api.db, 'g_tr', { billing: 'SETUP', trialEndsAt: iso(Date.now() + DAY) });
  const owner = await addUser(api.db, 'u_tr_own', 'GYM_OWNER', 'g_tr');
  await api.db.run(`INSERT INTO packages (id, org_id, name, amount, currency, period_days) VALUES ('mp_tr', 'g_tr', 'Membership', 0, 'INR', 30)`);
  const qr = await api.call('POST', '/enrollment/qr/client', { membershipPlanId: 'mp_tr' }, owner);
  assert.equal(qr.status, 200, JSON.stringify(qr.json));
  const tqr = await api.call('POST', '/enrollment/qr/trainer', {}, owner);
  assert.equal(tqr.status, 200);

  await api.db.run('UPDATE org_billing_state SET trial_ends_at = ? WHERE org_id = ?', [iso(Date.now() - 1000), 'g_tr']);
  invalidateGymAccessCache('g_tr');
  const member = await addUser(api.db, 'u_tr_mem', 'CLIENT', null);
  assert.equal((await api.call('POST', '/enrollment/preview', { payload: qr.json.payload }, member)).json.error, 'gym_not_active');
  const j = await api.call('POST', '/enrollment/client/join', { payload: qr.json.payload }, member);
  assert.deepEqual([j.status, j.json.error], [409, 'gym_not_active']);
  const tj = await api.call('POST', '/enrollment/trainer/join', { payload: tqr.json.payload }, await addUser(api.db, 'u_tr_trn', 'TRAINER', null));
  assert.deepEqual([tj.status, tj.json.error], [409, 'gym_not_active']);
  // The owner is locked out of making new codes like everything else.
  assert.ok(locked(await api.call('POST', '/enrollment/qr/client', { membershipPlanId: 'mp_tr' }, owner)));
  // And the seats are gone from the billing picture.
  const status = await api.call('GET', '/enterprise/status', null, owner);
  assert.deepEqual([status.json.trial, status.json.purchasedCapacity], [null, 0]);
});

test('reserveCapacitySlot: trial seats only while the trial runs, never alongside a package, never past 10', async () => {
  const { reserveCapacitySlot } = await import('../src/services/enterprise/subscriptionLifecycle.js');
  const db = await memDb();
  await addGym(db, 'g_a', { billing: 'SETUP', trialEndsAt: iso(Date.now() + DAY) });
  await addGym(db, 'g_b', { billing: 'SETUP', trialEndsAt: iso(Date.now() - 1000) });
  await addGym(db, 'g_c', { billing: 'PAYMENT_PENDING', trialEndsAt: iso(Date.now() + DAY) });
  await addGym(db, 'g_d', { billing: 'EXPIRED', trialEndsAt: iso(Date.now() + DAY) });
  await addGym(db, 'g_e', { billing: 'SETUP' });
  let claimed = 0;
  for (let i = 0; i < 12; i += 1) if (await reserveCapacitySlot(db, 'g_a')) claimed += 1;
  assert.equal(claimed, 10, 'ten seats, then no more (reservations count until released)');
  assert.equal(await reserveCapacitySlot(db, 'g_b'), false, 'trial over');
  assert.equal(await reserveCapacitySlot(db, 'g_c'), true, 'an abandoned checkout keeps its trial seats');
  assert.equal(await reserveCapacitySlot(db, 'g_d'), false, 'an expired gym has no trial');
  assert.equal(await reserveCapacitySlot(db, 'g_e'), false, 'no trial at all (a gym from before the paywall)');
});
