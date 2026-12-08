// Real app (buildApp) on PGlite, the whole session switched to a NOSUPERUSER NOBYPASSRLS
// role, pool size 1, requests strictly sequential. Manager Portal + identity flows over HTTP.
// usage: node sec-http-probe.mjs <backendDir> <port>
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const backend = process.argv[2]; const port = process.argv[3];
const require = createRequire(backend + '/package.json');
const { Client } = require('pg');
const url = `postgres://postgres@127.0.0.1:${port}/postgres`;
const c = new Client({ connectionString: url }); await c.connect();
const q = async (sql, p = []) => (await c.query(sql, p)).rows;
const now = new Date().toISOString(); const A = 'org_ha', B = 'org_hb';
const ins = async (t, row) => { const k = Object.keys(row); await q(`INSERT INTO ${t} (${k.join(',')}) VALUES (${k.map((_, i) => '$' + (i + 1)).join(',')})`, Object.values(row)); };
for (const o of [A, B]) {
  await ins('organizations', { id: o, name: 'Gym ' + o.slice(-1).toUpperCase(), slug: o + '-s', type: 'gym', created_at: now });
  await ins('users', { id: o + '_owner', org_id: o, email: o + 'o@t.invalid', password_hash: 'x', role: 'GYM_OWNER', name: 'Owner', active: 1, terms_accepted_at: now, terms_version: '1.0', created_at: now });
  await ins('users', { id: o + '_u', org_id: o, email: o + 'u@t.invalid', password_hash: 'x', role: 'CLIENT', name: 'Member', active: 1, terms_accepted_at: now, terms_version: '1.0', created_at: now });
  await ins('clients', { id: o + '_c', user_id: o + '_u', org_id: o, goal: 'GENERAL', created_at: now });
  await ins('member_notes', { id: o + '_note', org_id: o, client_id: o + '_c', body: 'private ' + o, created_at: now });
}
await q(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='probe_app') THEN CREATE ROLE probe_app NOLOGIN NOSUPERUSER NOBYPASSRLS; END IF; END $$`);
await q('GRANT USAGE ON SCHEMA public TO probe_app');
await q('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO probe_app');
await q('SET ROLE probe_app');

process.env.DATABASE_URL = url; process.env.PG_POOL_MAX = '1';
const imp = (p) => import(pathToFileURL(`${backend}/${p}`).href);
const { buildApp } = await imp('src/index.js');
const { getDb, runAsPlatform } = await imp('src/db.js');
const { signToken } = await imp('src/auth.js');
const { _mockOutbox } = await imp('src/services/notifications/emailProvider.js');
const app = await buildApp(); const db = await getDb();
const server = app.listen(0); await new Promise((r) => server.on('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api`;
const call = async (method, p, body, token) => {
  const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let json; try { json = JSON.parse(text); } catch { json = text; } return { status: r.status, json };
};
const res = []; let fails = 0;
const check = async (name, fn) => { try { const d = await fn(); res.push(['PASS', name, d ?? '']); } catch (e) { fails++; res.push(['FAIL', name, String(e.message).slice(0, 400)]); } };
const want = (r, codes, m) => { if (!codes.includes(r.status)) throw new Error(`${m}: HTTP ${r.status} ${JSON.stringify(r.json).slice(0, 250)}`); return r; };
const ownerA = signToken({ id: A + '_owner', role: 'GYM_OWNER', org_id: A, name: 'Owner', email: A + 'o@t.invalid' });
try {
  await check('pool connection is the restricted role', async () => { const r = await runAsPlatform('t', () => db.q1('SELECT current_user u, rolsuper s, rolbypassrls b FROM pg_roles WHERE rolname = current_user')); if (r.u !== 'probe_app' || r.s || r.b) throw new Error(JSON.stringify(r)); return r.u; });
  await check('owner A lists Manager Portal members: own gym only', async () => { const r = want(await call('GET', '/manager/members', undefined, ownerA), [200], 'members'); const ids = JSON.stringify(r.json); if (ids.includes(B)) throw new Error('B visible'); return `total=${r.json.total}`; });
  await check('staff create with ANOTHER gym\'s email -> 409 (not 500, not a silent create)', async () => want(await call('POST', '/manager/staff', { name: 'Dup Person', email: B + 'u@t.invalid' }, ownerA), [409], 'dup').json.error);
  let newcomer; let newcomerEmail = 'gymless@t.invalid';
  await check('gym-less sign-up works (pre-auth platform scope)', async () => { const r = want(await call('POST', '/auth/register', { name: 'Gym Less', email: newcomerEmail, password: 'correct-horse-9' }), [200, 201], 'register'); newcomer = r.json.token; return `orgId=${r.json.user.orgId}`; });
  await check('staff create with a GYM-LESS person\'s email -> 409', async () => want(await call('POST', '/manager/staff', { name: 'Gym Less', email: newcomerEmail }, ownerA), [409], 'gymless').json.error);
  await check('gym-less user: /auth/me works (ownIdentity)', async () => want(await call('GET', '/auth/me', undefined, newcomer), [200], 'me') && 'ok');
  await check('gym-less user: /auth/logout-all -> 200, old token then 401', async () => {
    await new Promise((r) => setTimeout(r, 1100));
    want(await call('POST', '/auth/logout-all', {}, newcomer), [200], 'logout-all');
    const me = await call('GET', '/auth/me', undefined, newcomer);
    if (me.status !== 401) throw new Error('old token still works: HTTP ' + me.status); return 'old token 401'; });
  let payload; const mgrEmail = 'newmanager@t.invalid';
  await check('staff create with a fresh email -> 201 and an invite email', async () => {
    want(await call('POST', '/manager/staff', { name: 'New Manager', email: mgrEmail }, ownerA), [201], 'staff');
    const mail = _mockOutbox().filter((m) => m.to === mgrEmail).pop(); if (!mail) throw new Error('no invite mail');
    payload = decodeURIComponent(/token=([^\s"<&]+)/.exec(mail.text || mail.html)[1]); return 'invite issued'; });
  await check('invite preview with NO session -> 200, names the right gym', async () => { const r = want(await call('GET', `/manager/invites/preview?token=${encodeURIComponent(payload)}`), [200], 'preview'); if (r.json.gymName !== 'Gym A' || r.json.email !== mgrEmail) throw new Error(JSON.stringify(r.json)); return `${r.json.gymName} / ${r.json.kind}`; });
  await check('invite preview with a wrong secret -> 422', async () => want(await call('GET', `/manager/invites/preview?token=${encodeURIComponent(payload.split('.')[0] + '.nope')}`), [422], 'bad').json.reason);
  await check('invite accept with NO session -> 200; second use -> 422 used', async () => {
    want(await call('POST', '/manager/invites/accept', { token: payload, password: 'manager-pass-123' }), [200], 'accept');
    return want(await call('POST', '/manager/invites/accept', { token: payload, password: 'manager-pass-456' }), [422], 'reuse').json.reason; });
  await check('the new manager signs in with the chosen password', async () => { const r = want(await call('POST', '/auth/login', { email: mgrEmail, password: 'manager-pass-123' }), [200], 'login'); return r.json.user?.role; });
  await check('the claim wrote an audit row in gym A only', async () => runAsPlatform('t', async () => { const r = await db.q("SELECT org_id FROM gym_audit_logs WHERE action = 'account.claimed'"); if (r.length !== 1 || r[0].org_id !== A) throw new Error(JSON.stringify(r)); return 'gym A'; }));
  await check('owner A cannot open gym B\'s member through the portal', async () => { const r = await call('GET', `/manager/members/${B}_c`, undefined, ownerA); if (![403, 404].includes(r.status)) throw new Error(`HTTP ${r.status}`); return `HTTP ${r.status}`; });
  await check('owner A change-password (ownIdentity) -> 200', async () => {
    await runAsPlatform('t', async () => { const { hashPassword } = await imp('src/auth.js'); await db.run('UPDATE users SET password_hash = ? WHERE id = ?', [await hashPassword('old-pass-12345'), A + '_owner']); });
    return want(await call('POST', '/auth/change-password', { current_password: 'old-pass-12345', new_password: 'new-pass-67890' }, ownerA), [200], 'change').status; });
} finally {
  server.closeAllConnections?.(); await new Promise((r) => server.close(r));
  await db.raw?.end?.().catch(() => {});
  await q('RESET ROLE').catch(() => {}); await c.end();
}
for (const [s, n, d] of res) console.log(`${s}  ${n}${d ? '  -- ' + d : ''}`);
console.log(`\n${res.length - fails}/${res.length} passed`);
process.exit(fails ? 1 : 0);
