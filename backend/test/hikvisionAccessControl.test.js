// ============================================================
// HIKVISION CONNECTIONS THROUGH THE REAL APP: who may do what, and what
// happens when the server has no ACCESS_SECRET_KEY.
//
// Uses buildApp() so the real mount order is under test: managers and
// front-desk staff reach /api/admin/access, so its own permission checks
// are all that keeps the connector secret and the connection the owner's.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import { memDb, PG_URL, restrictedPgDb } from './helpers/followupsDb.js';
import { CloudClient } from '../../connector/src/cloud.js';

const ts = '2026-01-01T00:00:00Z';
const beat = { version: '1.0.0', hostname: 'GYM-PC', devices: [], queue: { pending: 0, failed: 0 } };

async function start(t) {
  const jwt = (await import('jsonwebtoken')).default;
  const { config } = await import('../src/config.js');
  const { buildApp } = await import('../src/index.js');
  const db = PG_URL ? (await restrictedPgDb({ t })).db : await memDb();
  await db.run(`INSERT INTO organizations (id, name, slug, timezone, created_at) VALUES ('o1','o1','o1','Asia/Kolkata',?)`, [ts]);
  await db.run(`INSERT INTO gym_settings (org_id, crowd_capacity) VALUES ('o1',100)`);
  // MANAGER and STAFF live in gym_memberships; their account role is TRAINER.
  const people = { owner: 'GYM_OWNER', manager: 'MANAGER', staff: 'STAFF', trainer: 'TRAINER' };
  const accountRole = (who) => (who === 'owner' ? 'GYM_OWNER' : 'TRAINER');
  for (const [id, role] of Object.entries(people)) {
    await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES (?,'o1',?,'x',?,?,1,?)`,
      [id, `${id}@x.in`, accountRole(id), id, ts]);
    await db.run(`INSERT INTO gym_memberships (id, user_id, org_id, role, status, joined_at, created_at, updated_at) VALUES (?,?,'o1',?,'ACTIVE',?,?,?)`,
      [`gm-${id}`, id, role, ts, ts, ts]);
  }
  const built = await buildApp({ db });
  const server = (built.app || built).listen(0);
  await new Promise((r) => server.on('listening', r));
  t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const api = async (who, method, url, body) => {
    const token = jwt.sign({ sub: who, role: accountRole(who), org: 'o1', name: who, email: `${who}@x.in` }, config.jwtSecret);
    const r = await fetch(`${origin}/api/admin/access${url}`, {
      method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const connect = (who, displayName = 'Reception') => api(who, 'POST', '/providers', { providerKey: 'hikvision', displayName });
  const heartbeat = (id, secret) => new CloudClient({ baseUrl: origin, providerId: id, secret, allowInsecureHttp: true }).heartbeat(beat);
  const snapshot = async () => JSON.stringify([
    await db.q('SELECT id, display_name, status FROM access_providers ORDER BY id'),
    await db.q('SELECT * FROM access_provider_secrets ORDER BY id'),
  ]);
  /** A deployed server with no usable key, for the length of fn. */
  const withoutKey = async (nodeEnv, value, fn) => {
    const saved = [config.nodeEnv, process.env.ACCESS_SECRET_KEY];
    config.nodeEnv = nodeEnv;
    if (value === undefined) delete process.env.ACCESS_SECRET_KEY; else process.env.ACCESS_SECRET_KEY = value;
    try { return await fn(); } finally {
      config.nodeEnv = saved[0];
      if (saved[1] === undefined) delete process.env.ACCESS_SECRET_KEY; else process.env.ACCESS_SECRET_KEY = saved[1];
    }
  };
  return { db, api, connect, heartbeat, snapshot, withoutKey };
}

test('only the owner connects, edits, rotates or disconnects; a manager may test; manager and staff see status, never the secret', async (t) => {
  const { api, connect, heartbeat, snapshot } = await start(t);
  const made = await connect('owner');
  assert.equal(made.status, 201, made.json?.error);
  const { providerId: id, secretShownOnce: secret } = made.json.connector;
  const before = await snapshot();
  for (const who of ['manager', 'staff', 'trainer']) {
    assert.equal((await connect(who, `By ${who}`)).status, 403, `${who} connect`);
    if (who !== 'manager') assert.equal((await api(who, 'POST', `/providers/${id}/test`)).status, 403, `${who} test`);
    assert.equal((await api(who, 'POST', `/providers/${id}/rotate-secret`, {})).status, 403, `${who} rotate`);
    assert.equal((await api(who, 'PATCH', `/providers/${id}`, { config: { direction_mode: 'toggle' } })).status, 403, `${who} edit`);
    assert.equal((await api(who, 'DELETE', `/providers/${id}`)).status, 403, `${who} disconnect`);
  }
  assert.equal(await snapshot(), before, 'nothing changed');
  for (const who of ['owner', 'manager', 'staff']) {
    for (const url of [`/providers/${id}/connector`, '/providers', '/health']) {
      const r = await api(who, 'GET', url);
      assert.equal(r.status, 200, `${who} ${url}`);
      assert.ok(!JSON.stringify(r.json).includes(secret), `${who} ${url} never repeats the secret`);
    }
  }
  assert.equal((await api('trainer', 'GET', `/providers/${id}/connector`)).status, 403);
  await heartbeat(id, secret);   // still the owner's working secret
});

test('mapping members: a manager may, front-desk staff may not; adding a terminal is for the owner', async (t) => {
  const { api, connect } = await start(t);
  const id = (await connect('owner')).json.connector.providerId;
  const device = { name: 'Reception', deviceIdentifier: 'SN-1', deviceType: 'fingerprint', direction: 'both', providerId: id };
  const mapping = { userId: 'trainer', providerId: id, externalUserId: '1001' };
  assert.equal((await api('staff', 'POST', '/devices', device)).status, 403);
  assert.equal((await api('staff', 'POST', '/mappings', mapping)).status, 403);
  assert.equal((await api('manager', 'POST', '/devices', device)).status, 403);
  assert.equal((await api('owner', 'POST', '/devices', device)).status, 201);
  assert.equal((await api('manager', 'POST', '/mappings', mapping)).status, 201);
});

for (const [name, nodeEnv, value] of [
  ['production, not set', 'production', undefined],
  ['preview, not set', 'staging', undefined],
  ['production, too short', 'production', 'short'],
]) {
  test(`no usable ACCESS_SECRET_KEY (${name}): connect and rotate are refused before anything is written`, async (t) => {
    const { api, connect, heartbeat, snapshot, withoutKey } = await start(t);
    // A disconnected connection gives up its name when the terminal is
    // connected again; a refused reconnect must not have renamed it.
    const old = (await connect('owner', 'Back door')).json.connector.providerId;
    assert.equal((await api('owner', 'DELETE', `/providers/${old}`)).status, 200);
    const { providerId: id, secretShownOnce: secret } = (await connect('owner')).json.connector;
    const before = await snapshot();
    await withoutKey(nodeEnv, value, async () => {
      for (const r of [await connect('owner', 'Back door'), await api('owner', 'POST', `/providers/${id}/rotate-secret`, {})]) {
        assert.equal(r.status, 503);
        assert.equal(r.json.code, 'access_secrets_unavailable');
      }
      assert.equal(await snapshot(), before);
    });
    await heartbeat(id, secret);   // the old secret still works
    const again = await api('owner', 'POST', `/providers/${id}/rotate-secret`, {});
    assert.equal(again.status, 200);
    await assert.rejects(heartbeat(id, secret), (e) => e.status === 401, 'with a key, rotation replaces it');
    await heartbeat(id, again.json.shownOnce);
  });
}
