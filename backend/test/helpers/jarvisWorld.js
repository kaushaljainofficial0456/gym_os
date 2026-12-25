// Shared harness for the Jarvis tests: a real database with two gyms (A
// and B) and the same routers the app mounts, so actions run through the
// real routes with the owner's token.
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../../src/config.js';
import { memDb } from './followupsDb.js';
import { applyManagerPortalSqlite, applyManagerPortalPg } from '../../scripts/lib/managerPortalSchema.js';
import { applyMemberOnboardingSqlite, applyMemberOnboardingPg } from '../../scripts/lib/memberOnboardingSchema.js';
import managerRoutes from '../../src/routes/manager.js';
import concernRoutes from '../../src/routes/concerns.js';
import adminRoutes from '../../src/routes/admin.js';
import clientRoutes from '../../src/routes/clients.js';
import messageRoutes from '../../src/routes/messages.js';
import attendanceRoutes from '../../src/routes/attendance.js';
import alertRoutes from '../../src/routes/alerts.js';
import dashboardRoutes from '../../src/routes/dashboard.js';
import jarvisRoutes from '../../src/routes/jarvis.js';
import followupRoutes from '../../src/routes/followups.js';
import brandingRoutes from '../../src/routes/branding.js';
import accessRoutes from '../../src/routes/access.js';
import workoutRoutes from '../../src/routes/workouts.js';
import { JWT_ALGORITHM } from '../../src/auth.js';
import { dayKey, shiftDayKey } from '../../src/utils/time.js';
import { membershipEndDate } from '../../src/services/manager/memberships.js';

export const TZ = 'Asia/Kolkata';
export const today = dayKey(new Date(), TZ);


// The gym profile columns scripts/init-db.js adds to gym_settings, so
// Settings > Gym details (and Jarvis changing it) work here as in production.
const GYM_PROFILE = ['contact_email TEXT', 'contact_phone TEXT', 'address TEXT', 'city TEXT', 'country TEXT', 'logo_url TEXT', 'website TEXT', 'instagram_url TEXT', 'description TEXT'];

export async function prepareDb(db) {
  if (db.driver === 'sqlite') {
    applyManagerPortalSqlite(db.raw);
    applyMemberOnboardingSqlite(db.raw);
    for (const ddl of GYM_PROFILE) { try { db.raw.exec(`ALTER TABLE gym_settings ADD COLUMN ${ddl}`); } catch { /* */ } }
    try { db.raw.exec('ALTER TABLE organizations ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0'); } catch { /* */ }
  } else {
    await applyManagerPortalPg((s) => db.exec(s));
    await applyMemberOnboardingPg((s) => db.exec(s));
    for (const ddl of GYM_PROFILE) await db.exec(`ALTER TABLE gym_settings ADD COLUMN IF NOT EXISTS ${ddl}`);
    await db.exec('ALTER TABLE organizations ADD COLUMN IF NOT EXISTS is_demo INTEGER NOT NULL DEFAULT 0');
  }
}

export async function seedGym(db, org) {
  const ts = '2026-01-01T00:00:00Z';
  await db.run('INSERT INTO organizations (id, name, slug, created_at) VALUES (?, ?, ?, ?)', [org, `Gym ${org}`, org, ts]);
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES (?, ?, ?, 'x', 'GYM_OWNER', ?, 1, ?)`, [`owner_${org}`, org, `owner@${org}.in`, `Owner ${org}`, ts]);
  for (const [uid, name] of [[`trainer_${org}`, `Vikram ${org}`], [`trainer2_${org}`, `Neha ${org}`]]) {
    await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES (?, ?, ?, 'x', 'TRAINER', ?, 1, ?)`, [uid, org, `${uid}@${org}.in`, name, ts]);
    await db.run('INSERT INTO trainers (user_id, org_id, specialization, max_clients) VALUES (?, ?, ?, ?)', [uid, org, 'Strength', 30]);
  }
  for (const [pid, name, amount, count, unit] of [['monthly', 'Monthly', 1200, 1, 'month'], ['quarterly', 'Quarterly', 3000, 3, 'month'], ['annual', 'Annual', 10000, 1, 'year']]) {
    await db.run(`INSERT INTO packages (id, org_id, name, amount, currency, period_days, duration_count, duration_unit, status) VALUES (?, ?, ?, ?, 'INR', 30, ?, ?, 'active')`, [`${pid}_${org}`, org, name, amount, count, unit]);
  }
}

export const tokenFor = (claims) => jwt.sign({ name: 'Tester', ...claims }, config.jwtSecret, { algorithm: JWT_ALGORITHM, expiresIn: '1h' });
export const owner = (org) => tokenFor({ sub: `owner_${org}`, role: 'GYM_OWNER', org });

/** `db`: a database of your own (a pooled one, to test races); otherwise a fresh memDb(). */
export async function world(t, { db = null } = {}) {
  db ??= await memDb();
  await prepareDb(db);
  await seedGym(db, 'A');
  await seedGym(db, 'B');
  const app = express();
  app.set('db', db);
  app.set('trust proxy', false);
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/manager', managerRoutes(db));
  app.use('/api/admin', adminRoutes(db));
  app.use('/api/branding', brandingRoutes(db));
  app.use(['/api/admin/access', '/api/business/access'], accessRoutes(db)); // as index.js mounts it
  app.use('/api/clients', clientRoutes(db));
  app.use('/api/messages', messageRoutes(db));
  app.use('/api/attendance', attendanceRoutes(db));
  app.use('/api/alerts', alertRoutes(db));
  app.use('/api/dashboard', dashboardRoutes(db));
  app.use('/api/followups', followupRoutes(db));
  app.use('/api/concerns', concernRoutes(db)); // private concerns, as index.js mounts it
  app.use('/api/workouts', workoutRoutes(db)); // workout templates by voice
  app.use('/api/jarvis', jarvisRoutes(db));
  app.use((err, _req, res, _next) => { res.status(500).json({ error: String(err?.message || err) }); });
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const call = async (method, p, { token, body, headers } = {}) => {
    const res = await fetch(base + p, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(headers || {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const type = res.headers.get('content-type') || '';
    return { status: res.status, body: type.includes('json') ? await res.json() : await res.text() };
  };
  let conv = { A: null, B: null };
  const say = async (org, text, { fresh = false, source, alts, addressed } = {}) => {
    const res = await call('POST', '/jarvis/chat', { token: owner(org), body: { text, conversationId: fresh ? null : conv[org], ...(source ? { source } : {}), ...(alts ? { alts } : {}), ...(addressed !== undefined ? { addressed } : {}) } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    conv[org] = res.body.conversationId;
    return res.body.reply;
  };
  const confirm = (org, runId, decision = 'confirm') => call('POST', `/jarvis/runs/${runId}/confirm`, { token: owner(org), body: { decision } });
  return { db, app, call, say, confirm, conv: () => conv };
}

export let seq = 0;
export const key = () => `jv-test-${Date.now()}-${++seq}`;
/**
 * Register a member through the real desk route. `endsOn` picks the day a
 * monthly membership ends instead of the day it starts.
 */
export async function member(w, org, { name, endsOn, start = endsOn ? monthlyStartFor(endsOn) : today, plan = 'quarterly', paid = true, email } = {}) {
  seq += 1;
  const amount = { monthly: 1200, quarterly: 3000, annual: 10000 }[plan];
  const res = await w.call('POST', '/manager/members', {
    token: owner(org),
    body: {
      name, email: email || `m${seq}_${org.toLowerCase()}@example.com`, phone: `97${String(10000000 + seq * 7919).slice(-8)}`, gender: 'female',
      planId: `${plan}_${org}`, startDate: start, discount: 0,
      payment: paid ? { status: 'PAID', amount, method: 'cash' } : { status: 'UNPAID', amount: 0 },
      sendInvite: false, idempotencyKey: key(),
    },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  if (endsOn && membershipEndDate(start, 1, 'month') !== endsOn) {
    await w.db.run('UPDATE subscriptions SET end_date = ?, renewal_date = ? WHERE id = ?', [endsOn, endsOn, res.body.membershipId]);
  }
  return res.body;
}
/**
 * The start date whose one-month membership ends on `end`, or the latest that
 * ends just before it. Seven days a year have no exact answer: nothing ends on
 * 30 December, because 30 November runs to the 29th and 1 December to the
 * 31st. Tests that wanted "ends in 5 days" failed on 25 December for that.
 */
export function monthlyStartFor(end) {
  for (let d = -25; d >= -35; d -= 1) if (membershipEndDate(shiftDayKey(end, d), 1, 'month') <= end) return shiftDayKey(end, d);
  throw new Error('no start date found');
}
export const count = async (db, sql, params = []) => Number((await db.q1(sql, params))?.n || 0);
export const statuses = (reply) => reply.items.map((i) => i.status);

