// ============================================================
// Shared harness for the access-integration suites (esslIntegration,
// esslAudit, deviceConnector):
// two gyms, the real access + ADMS routes, an in-memory database built
// from schema.sql, and a SIMULATED eBioServerNew behind the SOAP
// transport. Results from suites using it are simulated, never hardware.
// ============================================================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'database', 'schema.sql'), 'utf8');
export const ts = '2026-01-01T00:00:00Z';
export const EBIO_URL = 'https://ebio.gym-one.example/webservice.asmx';

/** Wall time in IST `minutesAgo` before now, as a terminal prints it. */
export const istWall = (minutesAgo = 0) => new Date(Date.now() - minutesAgo * 60_000 + 330 * 60_000).toISOString().slice(0, 19).replace('T', ' ');
export const istDay = (offsetDays = 0) => new Date(Date.now() + 330 * 60_000 + offsetDays * 86400000).toISOString().slice(0, 10);

export async function memDb() {
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  raw.exec(schema);
  // A guarded migration column in init-db.js, not in schema.sql.
  raw.exec('ALTER TABLE subscriptions ADD COLUMN lifecycle_status TEXT');
  const mk = () => ({
    driver: 'sqlite',
    async q(sql, p = []) { const st = raw.prepare(sql); return p.length ? st.all(...p) : st.all(); },
    async q1(sql, p = []) { const rows = await mk().q(sql, p); return rows[0] || null; },
    async run(sql, p = []) { const st = raw.prepare(sql); const r = p.length ? st.run(...p) : st.run(); return { changes: Number(r.changes) }; },
    async tx(fn) { return fn(mk()); },
    raw,
  });
  return mk();
}

/**
 * A simulated eBioServerNew: answers the documented SOAP methods from
 * `state`, records every call, and can be told to fail.
 */
export function fakeEbioServer(state) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return async (url, { headers, body }) => {
    const method = /tempuri\.org\/([A-Za-z_]+)/.exec(headers.SOAPAction)[1];
    const params = {};
    for (const m of String(body).matchAll(/<([A-Za-z]\w*)>([^<]*)<\/\1>/g)) params[m[1]] = m[2];
    state.calls.push({ url, method, params });
    const failure = state.fail?.(method, params);
    if (failure) return failure;
    if (params.UserName !== state.user || params.Password !== state.password) {
      return reply(method, 'Invalid User Name or Password');
    }
    let result = 'Success';
    if (method === 'GetDeviceList') result = 'SN1,Front Desk,Main,IN;SN3,Back Door,Main,OUT;';
    if (method === 'GetEmployeeCodes') result = Object.keys(state.employees).join(',');
    if (method === 'GetEmployeeDetails') {
      const e = state.employees[params.EmployeeCode];
      result = !e ? 'Employee not found' : e.raw ?? `${params.EmployeeCode},${e.name},CARD-${params.EmployeeCode},${e.loc || 'L1'},0,1`;
    }
    if (method === 'GetDeviceLogsByLogId') {
      const after = Number(params.LogId);
      result = state.logs.filter((l) => Number(l[0]) > after).slice(0, Number(params.LogCount)).map((l) => l.join(',')).join(';');
    }
    if (method === 'DeviceCommand_BlockUnBlockUser' && state.blockAnswer) result = state.blockAnswer;
    return reply(method, result);
  };
  function reply(method, result) {
    return {
      ok: true, status: 200,
      text: `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>`
        + `<${method}Response xmlns="http://tempuri.org/"><${method}Result>${esc(result)}</${method}Result></${method}Response></soap:Body></soap:Envelope>`,
    };
  }
}

export async function startApi() {
  const express = (await import('express')).default;
  const jwt = (await import('jsonwebtoken')).default;
  const { config } = await import('../../src/config.js');
  const accessRoutes = await import('../../src/routes/access.js');
  const { resetRateLimits } = await import('../../src/rateLimit.js');
  const admsRoutes = (await import('../../src/routes/adms.js')).default;
  resetRateLimits();

  const db = await memDb();
  for (const [org, slug] of [['o1', 'gym-one'], ['o2', 'gym-two']]) {
    await db.run('INSERT INTO organizations (id, name, slug, timezone, created_at) VALUES (?,?,?,?,?)', [org, org, slug, 'Asia/Kolkata', ts]);
    await db.run('INSERT INTO gym_settings (org_id, crowd_capacity) VALUES (?,?)', [org, 100]);
  }
  const people = [
    // id, org, role, gymRole, name, phone, clientId
    ['own1', 'o1', 'GYM_OWNER', null, 'Owner One', null, null],
    ['mgr1', 'o1', 'TRAINER', 'MANAGER', 'Manager One', null, null],
    ['stf1', 'o1', 'TRAINER', 'STAFF', 'Desk Staff', null, null],
    ['trn1', 'o1', 'TRAINER', null, 'Plain Trainer', null, null],
    ['cli1', 'o1', 'CLIENT', null, 'Rahul Sharma', '+91 98765 43210', 'c1'],
    ['cli2', 'o1', 'CLIENT', null, 'Asha Rao', '9000000002', 'c2'],
    ['cli3', 'o1', 'CLIENT', null, 'Asha Rao', '9000000003', 'c3'],
    ['cli4', 'o1', 'CLIENT', null, 'Priya Nair', '9111111111', 'c4'],
    ['cli5', 'o1', 'CLIENT', null, 'Shared Phone A', '9222222222', 'c5'],
    ['cli6', 'o1', 'CLIENT', null, 'Shared Phone B', '+919222222222', 'c6'],
    ['own2', 'o2', 'GYM_OWNER', null, 'Owner Two', null, null],
    // Same phone as gym one's Rahul: matching must never cross gyms.
    ['cli21', 'o2', 'CLIENT', null, 'Rahul Sharma', '9876543210', 'c21'],
  ];
  for (const [id, org, role, gymRole, name, phone, clientId] of people) {
    await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, phone, active, created_at)
                  VALUES (?,?,?,'x',?,?,?,1,?)`, [id, org, `${id}@x.in`, role, name, phone, ts]);
    if (gymRole) {
      await db.run(`INSERT INTO gym_memberships (id, user_id, org_id, role, status, joined_at, created_at, updated_at)
                    VALUES (?,?,?,?,'ACTIVE',?,?,?)`, [`gm-${id}`, id, org, gymRole, ts, ts, ts]);
    }
    if (clientId) await db.run('INSERT INTO clients (id, user_id, org_id, created_at) VALUES (?,?,?,?)', [clientId, id, org, ts]);
  }

  const app = express();
  app.use('/api/access/hook', express.raw({ type: 'application/json', limit: '512kb' }));
  app.use('/api/access/essl/hook', express.text({ type: () => true, limit: '1mb' }));
  app.use('/api/access/connector', express.raw({ type: 'application/json', limit: '1mb' }));
  app.use('/iclock', express.text({ type: () => true, limit: '1mb' }));
  app.use(express.json());
  app.use('/api/access', accessRoutes.accessWebhookRoutes(db));
  app.use('/api/admin/access', accessRoutes.default(db));
  app.use('/iclock', admsRoutes(db));
  app.use((err, _req, res, _next) => { res.status(err.status || 400).json({ error: err.message, code: err.code }); });
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  const port = server.address().port;
  const tokenFor = (id) => {
    const p = people.find((x) => x[0] === id);
    return jwt.sign({ sub: id, role: p[2], org: p[1], name: id, email: `${id}@x.in` }, config.jwtSecret);
  };
  const call = async (who, method, url, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(who ? { Authorization: `Bearer ${tokenFor(who)}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* text */ }
    return { status: r.status, json, text };
  };
  const hook = async (pathname, body, headers = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}${pathname}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body });
    return { status: r.status, text: await r.text() };
  };
  const close = () => new Promise((r) => { server.closeAllConnections(); server.close(r); });
  return { db, call, hook, port, close };
}

/** Connect an eBioServerNew connection for gym one as its owner. */
export async function connectEbio(call, { api = false, config = {}, who = 'own1' } = {}) {
  const body = {
    providerKey: 'essl_ebioserver', displayName: `eBio ${Math.random().toString(36).slice(2, 7)}`,
    config: { ...(api ? { baseUrl: EBIO_URL, username: 'admin' } : {}), ...config },
    secrets: api ? { password: 'ebio-pass-123' } : {},
  };
  return call(who, 'POST', '/api/admin/access/providers', body);
}

export async function addDevice(call, providerId, serial, who = 'own1') {
  return call(who, 'POST', '/api/admin/access/devices', { name: `T ${serial}`, deviceIdentifier: serial, deviceType: 'fingerprint', providerId });
}

export async function subscription(db, { id, client, org = 'o1', start = '2026-01-01', end, status = 'active', lifecycle = 'ACTIVE' }) {
  await db.run(`INSERT INTO subscriptions (id, org_id, client_id, plan_name, amount, currency, start_date, end_date, status, payment_status, lifecycle_status)
                VALUES (?,?,?,?,?,?,?,?,?,'paid',?)`, [id, org, client, 'Quarterly', 4500, 'INR', start, end, status, lifecycle]);
}

export const fakeState = () => ({
  user: 'admin', password: 'ebio-pass-123', calls: [], employees: {}, logs: [], fail: null, blockAnswer: null,
});

