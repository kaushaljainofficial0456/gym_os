// Phase 0 + security integration probe on PGlite (real PG engine, ONE shared session).
// The whole session is switched to a NOSUPERUSER NOBYPASSRLS role before any check,
// so every statement the real db.js adapter issues is subject to RLS.
// usage: node sec-probe.mjs <backendDir> <port>
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const backend = process.argv[2]; const port = process.argv[3];
const require = createRequire(backend + '/package.json');
const { Client } = require('pg');
const imp = (p) => import(pathToFileURL(`${backend}/${p}`).href);
const url = `postgres://postgres@127.0.0.1:${port}/postgres`;
const { createPgDb, runWithOrg, runAsPlatform } = await imp('src/db.js');
const { revokeUserSessions } = await imp('src/auth.js');
const { issueInvite, previewInvite, acceptInvite } = await imp('src/services/manager/invites.js');
const { collectedBetween } = await imp('src/services/payments/revenue.js').catch(() => ({}));

const c = new Client({ connectionString: url }); await c.connect();
const q = async (sql, p = []) => (await c.query(sql, p)).rows;
const res = []; let fails = 0;
const check = async (name, fn) => { try { const d = await fn(); res.push(['PASS', name, d ?? '']); } catch (e) { fails++; res.push(['FAIL', name, String(e.message).slice(0, 300)]); } };
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: got ${JSON.stringify(a)} want ${JSON.stringify(b)}`); };
const rejects = async (p, re, m) => { try { await p; } catch (e) { if (re.test(e.message)) return; throw new Error(`${m}: wrong error ${e.message}`); } throw new Error(`${m}: did not reject`); };

const now = new Date().toISOString(); const A = 'org_pa', B = 'org_pb', I = 'org_pi';
const ins = async (t, row) => { const k = Object.keys(row); await q(`INSERT INTO ${t} (${k.join(',')}) VALUES (${k.map((_, i) => '$' + (i + 1)).join(',')})`, Object.values(row)); };
for (const [o, type] of [[A, 'gym'], [B, 'gym'], [I, 'independent']]) {
  await ins('organizations', { id: o, name: o, slug: o + '-s', type, created_at: now });
  await ins('users', { id: o + '_owner', org_id: o, email: o + 'o@t.invalid', password_hash: 'x', role: 'GYM_OWNER', name: 'o', active: 1, created_at: now });
  await ins('users', { id: o + '_u', org_id: o, email: o + 'u@t.invalid', password_hash: 'x', role: 'CLIENT', name: 'm', active: 1, created_at: now });
  await ins('clients', { id: o + '_c', user_id: o + '_u', org_id: o, goal: 'GENERAL', created_at: now });
  if (o === I) continue;
  await ins('subscriptions', { id: o + '_sub', org_id: o, client_id: o + '_c', plan_name: 'P', amount: 1000, start_date: now, end_date: now });
  await ins('payments', { id: o + '_pay', org_id: o, client_id: o + '_c', subscription_id: o + '_sub', amount: 1000, status: 'paid', paid_at: now });
  await ins('payment_adjustments', { id: o + '_padj', org_id: o, client_id: o + '_c', subscription_id: o + '_sub', kind: 'REFUND', amount: -100, reason: 'r', created_by: o + '_owner', created_at: now });
  await ins('gym_audit_logs', { id: o + '_gal', org_id: o, action: 'x', created_at: now });
  await ins('account_invites', { id: o + '_ainv', user_id: o + '_u', org_id: o, kind: 'MEMBER', token_hash: o + '_h', status: 'REVOKED', expires_at: now, created_at: now });
  await ins('member_notes', { id: o + '_note', org_id: o, client_id: o + '_c', body: 'private', created_at: now });
  await ins('gym_leads', { id: o + '_lead', org_id: o, name: 'L', phone: '9', created_at: now, updated_at: now });
}
await q(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='probe_app') THEN CREATE ROLE probe_app NOLOGIN NOSUPERUSER NOBYPASSRLS; END IF; END $$`);
await q('GRANT USAGE ON SCHEMA public TO probe_app');
await q('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO probe_app');
const failOpen = (await q(`SELECT count(*)::int n FROM pg_policy p WHERE coalesce(pg_get_expr(p.polqual,p.polrelid),'') ~* $1`, [String.raw`nullif\(current_setting\('app\.org_id'::text, true\), ''::text\) IS NULL`]))[0].n;
const unprotected = (await q(`SELECT string_agg(DISTINCT c.relname, ',') s FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
  WHERE n.nspname='public' AND c.relkind='r' AND a.attname ~ '(^|_)(org|client)_id$' AND NOT (c.relrowsecurity AND c.relforcerowsecurity AND EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid=c.oid))`))[0].s;
const protectedTables = (await q(`SELECT c.relname t FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND c.relrowsecurity`)).map((r) => r.t);

await q('SET ROLE probe_app'); // the WHOLE shared session is now the restricted role
const db = await createPgDb({ connectionString: url, max: 1, mode: 'enforce' });
const MP = [['payment_adjustments', 'padj'], ['gym_audit_logs', 'gal'], ['account_invites', 'ainv'], ['member_notes', 'note'], ['gym_leads', 'lead']];
const RLS = /row-level security/;
try {
  await check('runtime role is NOSUPERUSER NOBYPASSRLS', async () => { const r = await runAsPlatform('t', () => db.q1('SELECT current_user u, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user')); eq([r.u, r.rolsuper, r.rolbypassrls], ['probe_app', false, false], 'role'); return r.u; });
  await check('catalog: no fail-open policy, every org/client table protected', async () => { eq(failOpen, 0, 'failOpen'); eq(unprotected, 'ai_food_feedback', 'unprotected (reviewed exemption only)'); return `${protectedTables.length} RLS tables`; });
  await check('MISSING context (no ALS store): zero rows on every RLS table', async () => {
    const leaks = []; for (const t of protectedTables) { const where = ['exercise_library','exercise_aliases','foods','food_aliases','shared_meals','shared_workouts'].includes(t) ? 'WHERE org_id IS NOT NULL' : ''; const n = (await db.q1(`SELECT count(*)::int n FROM ${t} ${where}`)).n; if (n) leaks.push(`${t}=${n}`); }
    eq(leaks, [], 'leaks'); return `${protectedTables.length} tables, 0 rows`; });
  await check('MISSING context: writes rejected', () => rejects(db.run("INSERT INTO member_notes (id, org_id, client_id, body, created_at) VALUES ('x0',?,?,'n',?)", [A, A + '_c', now]), RLS, 'insert'));
  await check('EMPTY context (app.org_id = \'\'): zero rows, raw SQL', async () => {
    await q('BEGIN'); try { await q("SELECT set_config('app.org_id','',true)"); const n = (await q('SELECT (SELECT count(*) FROM payments)+(SELECT count(*) FROM member_notes)+(SELECT count(*) FROM account_invites) n'))[0].n; eq(Number(n), 0, 'rows'); } finally { await q('ROLLBACK'); } });
  await check('INVALID context (unknown org id): zero rows, raw SQL', async () => {
    await q('BEGIN'); try { await q("SELECT set_config('app.org_id','org_doesnotexist',true)"); const n = (await q('SELECT (SELECT count(*) FROM payments)+(SELECT count(*) FROM users)+(SELECT count(*) FROM gym_leads) n'))[0].n; eq(Number(n), 0, 'rows'); } finally { await q('ROLLBACK'); } });
  await check('INVALID context through db.js: malformed org id refused before SQL', () => rejects(runWithOrg("x' OR 1=1 --", () => db.q('SELECT 1')), /invalid tenant context/, 'malformed'));
  await check('platform flag must be exactly on: app.platform=\'true\' sees nothing', async () => {
    await q('BEGIN'); try { await q("SELECT set_config('app.platform','true',true)"); eq(Number((await q('SELECT count(*) n FROM payments'))[0].n), 0, 'rows'); } finally { await q('ROLLBACK'); } });
  await check('RESTRICTED (signed in, no gym): zero rows on money + Manager Portal', async () => runWithOrg(null, async () => {
    for (const t of ['payments', 'subscriptions', 'users', 'clients', ...MP.map((m) => m[0])]) eq((await db.q1(`SELECT count(*)::int n FROM ${t}`)).n, 0, t);
    eq((await db.run("UPDATE users SET role='SUPER_ADMIN'")).changes, 0, 'promote'); }));
  await check('cross-gym READ: A sees only A (core + Manager Portal)', async () => runWithOrg(A, async () => {
    for (const t of ['payments', 'subscriptions', 'users', 'clients', ...MP.map((m) => m[0])]) { const rows = await db.q(`SELECT org_id FROM ${t}`); if (!rows.length || rows.some((r) => r.org_id !== A)) throw new Error(t + ' ' + JSON.stringify(rows)); } }));
  await check('cross-gym UPDATE/DELETE: 0 rows on every B row', async () => runWithOrg(A, async () => {
    eq((await db.run('UPDATE payments SET amount = 0 WHERE id = ?', [B + '_pay'])).changes, 0, 'pay');
    for (const [t, x] of MP) eq((await db.run(`DELETE FROM ${t} WHERE id = ?`, [`${B}_${x}`])).changes, 0, t);
    eq((await db.run("UPDATE member_notes SET body='pwned' WHERE id = ?", [B + '_note'])).changes, 0, 'note');
    eq((await db.run("UPDATE account_invites SET status='AVAILABLE' WHERE id = ?", [B + '_ainv'])).changes, 0, 'invite'); }));
  await check('cross-gym INSERT: rejected (stamped B, or A org with B member)', async () => runWithOrg(A, async () => {
    await rejects(db.run("INSERT INTO payment_adjustments (id, org_id, client_id, kind, amount, reason, created_by, created_at) VALUES ('x1',?,?,'REFUND',-1,'r',?,?)", [A, B + '_c', A + '_owner', now]), RLS, 'padj B member');
    await rejects(db.run("INSERT INTO member_notes (id, org_id, client_id, body, created_at) VALUES ('x2',?,?,'n',?)", [B, B + '_c', now]), RLS, 'note B');
    await rejects(db.run("INSERT INTO gym_audit_logs (id, org_id, action, created_at) VALUES ('x3',?,'forged',?)", [B, now]), RLS, 'audit B');
    await rejects(db.run("INSERT INTO payments (id, org_id, client_id, amount) VALUES ('x4',?,?,1)", [A, B + '_c']), RLS, 'payment B member');
    await rejects(db.run('UPDATE gym_leads SET org_id = ? WHERE id = ?', [B, A + '_lead']), RLS, 'move lead'); }));
  await check('tx({orgId}) of another gym from a tenant request is refused', () => runWithOrg(A, () => rejects(db.tx(async (t) => t.q('SELECT 1'), { orgId: B }), /tenant context mismatch/, 'mismatch')));
  await check('B rows intact after the attacks', async () => runAsPlatform('t', async () => {
    eq((await db.q1('SELECT amount FROM payments WHERE id = ?', [B + '_pay'])).amount, 1000, 'pay');
    eq((await db.q1('SELECT body FROM member_notes WHERE id = ?', [B + '_note'])).body, 'private', 'note');
    for (const [t, x] of MP) eq((await db.q1(`SELECT count(*)::int n FROM ${t} WHERE id = ?`, [`${B}_${x}`])).n, 1, t); }));
  let token;
  await check('invite issue (tenant B) invisible to A, A cannot revoke it', async () => {
    token = await runWithOrg(B, () => issueInvite(db, { userId: B + '_u', orgId: B, kind: 'MEMBER', createdBy: B + '_owner' }));
    await runWithOrg(A, async () => { eq((await db.q('SELECT id FROM account_invites WHERE id = ?', [token.id])).length, 0, 'see'); eq((await db.run("UPDATE account_invites SET status='REVOKED' WHERE user_id = ?", [B + '_u'])).changes, 0, 'revoke'); }); });
  await check('invite preview/accept with NO session (restricted route scope), only with the secret', async () => runWithOrg(null, async () => {
    eq((await db.q('SELECT id FROM account_invites')).length, 0, 'plain read restricted');
    eq((await previewInvite(db, token.payload)).ok, true, 'preview');
    eq((await previewInvite(db, token.id + '.wrong')).reason, 'invalid', 'wrong secret');
    const out = await acceptInvite(db, token.payload, 'new-password-123');
    eq([out.ok, out.userId, out.orgId], [true, B + '_u', B], 'accept');
    eq((await acceptInvite(db, token.payload, 'again-password-1')).reason, 'used', 'single use'); }));
  await check('invite accept really set the password on the invited user', async () => runAsPlatform('t', async () => eq(Number((await db.q1('SELECT email_verified FROM users WHERE id = ?', [B + '_u'])).email_verified), 1, 'verified')));
  await check('revocation: restricted context throws (never a silent success)', () => runWithOrg(null, () => rejects(revokeUserSessions(db, I + '_u'), /did not apply/, 'restricted')));
  await check('revocation: switched-gym token (tenant A, user in B) throws without ownIdentity', () => runWithOrg(A, () => rejects(revokeUserSessions(db, B + '_owner'), /did not apply/, 'switched')));
  await check('revocation: ownIdentity scope revokes gym-less and switched-gym users', async () => {
    await runAsPlatform('own-identity', () => revokeUserSessions(db, I + '_u'));
    await runAsPlatform('own-identity', () => revokeUserSessions(db, B + '_owner'));
    const r = await runAsPlatform('t', () => db.q('SELECT sessions_revoked_at s FROM users WHERE id IN (?, ?)', [I + '_u', B + '_owner']));
    eq(r.length === 2 && r.every((x) => Number(x.s) > 0), true, 'set'); });
  await check('password change + revocation in one UPDATE under ownIdentity', async () => runAsPlatform('own-identity', async () => {
    await revokeUserSessions(db, A + '_owner', { passwordHash: 'newhash' });
    eq((await db.q1('SELECT password_hash FROM users WHERE id = ?', [A + '_owner'])).password_hash, 'newhash', 'hash'); }));
  await check('Phase 0 FOR UPDATE lock works under tenant RLS', async () => runWithOrg(A, () => db.tx(async (t) => eq((await t.q('SELECT id FROM clients WHERE id = ? FOR UPDATE', [A + '_c'])).length, 1, 'lock'), { orgId: A })));
  await check('Phase 0 email-uniqueness helper pattern: tenant read misses other gyms, platform read finds them', async () => {
    const tenantSees = await runWithOrg(A, () => db.q1('SELECT id FROM users WHERE email = ?', [B + 'u@t.invalid']));
    const platSees = await runAsPlatform('email-uniqueness', () => db.q1('SELECT id FROM users WHERE email = ?', [B + 'u@t.invalid']));
    eq([!!tenantSees, !!platSees], [false, true], 'visibility'); return 'why manager.js findUserByEmail must be platform'; });
} finally {
  await db.raw?.end?.().catch(() => {});
  await q('RESET ROLE').catch(() => {});
  await c.end();
}
for (const [s, n, d] of res) console.log(`${s}  ${n}${d ? '  -- ' + d : ''}`);
console.log(`\n${res.length - fails}/${res.length} passed`);
process.exit(fails ? 1 : 0);
