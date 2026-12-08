// ============================================================
// CROSS-TENANT ISOLATION FUZZER (Phase 0, backlog BL-05)
//
// Boots the REAL app (buildApp, every route module, real middleware) on a
// throwaway SQLite file, seeds two gyms, and then calls EVERY authenticated
// route that takes a path parameter as each of gym B's people -- owner,
// manager (all grantable permissions), trainer and member -- substituting
// gym A's ids for every parameter.
//
// Two independent oracles decide whether gym B reached gym A's data:
//
//   READ  -- the response body contains a gym-A-only sentinel: an id of
//            one of gym A's private rows, a gym A user's email, or a
//            distinctive gym A person's name. Ids that the request itself
//            carried are removed first, so an echo in an error message
//            ("Client c_123 not found") is not counted.
//   WRITE -- SQLite triggers record any INSERT/UPDATE/DELETE that touches
//            a row belonging to gym A (by org_id, or by client_id/user_id
//            pointing at gym A's members). Checked after every request.
//
// Routes are enumerated from the live Express routers, not from a list in
// this file, so a NEW route is fuzzed automatically. Routes that are
// cross-gym BY DESIGN live in ALLOW below, each with its reason; anything
// else that leaks fails this test.
//
// Limits (stated, not hidden): ids in request BODIES/QUERIES are fuzzed
// only through a fixed set of common field names; a route whose validator
// rejects that body (400) is exercised through its path params only. Tables
// gym A has no rows in cannot be probed -- the test reports them.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xtenant-'));
const dbFile = path.join(tmp, 'xtenant.db');

// Must be set before config.js is first imported (it reads env once).
process.env.SQLITE_PATH = dbFile;
delete process.env.DATABASE_URL;
const childEnv = { ...process.env, SQLITE_PATH: dbFile, DATABASE_URL: '' };
for (const script of ['scripts/init-db.js', 'scripts/seed.js', 'scripts/seed-beta-gym.js']) {
  const r = spawnSync(process.execPath, [script], { cwd: backendDir, env: childEnv, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${script} failed:\n${r.stderr || r.stdout}`);
}

const { DatabaseSync } = await import('node:sqlite');
const raw = new DatabaseSync(dbFile);
const all = (sql, ...p) => raw.prepare(sql).all(...p);
const one = (sql, ...p) => raw.prepare(sql).all(...p)[0];
const NOW = new Date().toISOString();

const orgA = one(`SELECT id FROM organizations WHERE slug = 'ironforge-fitness'`).id;
const orgB = one(`SELECT id FROM organizations WHERE slug = 'bastards-of-weightlifting'`).id;
const ownerA = one(`SELECT id FROM users WHERE org_id = ? AND role = 'GYM_OWNER'`, orgA).id;
const ownerB = one(`SELECT id FROM users WHERE org_id = ? AND role = 'GYM_OWNER'`, orgB).id;
const trainerB = one(`SELECT id FROM users WHERE org_id = ? AND role = 'TRAINER'`, orgB).id;

// Gym B needs a member and a manager of its own (the beta seed has neither).
const clientBUser = 'u_xt_clientb', clientB = 'c_xt_clientb', managerB = 'u_xt_managerb';
raw.prepare(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at, terms_accepted_at, terms_version)
             VALUES (?, ?, ?, 'x', 'CLIENT', 'Bravo Member', 1, ?, ?, 'v1')`).run(clientBUser, orgB, 'bravo.member@b.test', NOW, NOW);
raw.prepare(`INSERT INTO clients (id, user_id, org_id, trainer_id, goal, created_at) VALUES (?, ?, ?, ?, 'FAT_LOSS', ?)`)
  .run(clientB, clientBUser, orgB, trainerB, NOW);
raw.prepare(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at, terms_accepted_at, terms_version)
             VALUES (?, ?, ?, 'x', 'MANAGER', 'Bravo Manager', 1, ?, ?, 'v1')`).run(managerB, orgB, 'bravo.manager@b.test', NOW, NOW);
const { GRANTABLE } = await import('../src/services/manager/permissions.js');
raw.prepare(`INSERT INTO gym_memberships (id, user_id, org_id, role, status, joined_at, created_at, updated_at, permissions_json)
             VALUES ('gm_xt_mgr', ?, ?, 'MANAGER', 'ACTIVE', ?, ?, ?, ?)`).run(managerB, orgB, NOW, NOW, NOW, JSON.stringify([...GRANTABLE]));

// Gym A gets a row in the Manager Portal tables the demo seed leaves empty,
// so those routes have a victim to aim at.
const clientsA = all('SELECT id, user_id FROM clients WHERE org_id = ?', orgA);
raw.prepare(`INSERT INTO gym_leads (id, org_id, name, phone, created_at, updated_at) VALUES ('lead_xt_a', ?, 'Alpha Lead Person', '9990001112', ?, ?)`).run(orgA, NOW, NOW);
// A PRIVATE custom exercise: the library is shared, but a gym's own rows are
// not (exercise_library.org_id). This is how the trainer-builder hole was found.
raw.prepare(`INSERT INTO exercise_library (id, org_id, name, primary_muscle, equipment, instructions, is_global)
             VALUES ('exl_xt_alpha_custom', ?, 'Alpha Secret Press', 'chest', 'barbell', 'alpha private cue sheet', 0)`).run(orgA);
raw.prepare(`INSERT INTO member_notes (id, org_id, client_id, body, created_by, created_at) VALUES ('note_xt_a', ?, ?, 'alpha private note', ?, ?)`).run(orgA, clientsA[0].id, ownerA, NOW);

// ---------- sentinels: what gym B must never see ----------
const tables = all(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).map((r) => r.name);
const cols = (t) => new Set(all(`SELECT name FROM pragma_table_info('${t}')`).map((r) => r.name));

/* Generic filler: the demo seed leaves many tables empty for gym A, and an
   empty table has no id to aim at. Give each one a single schema-valid row
   owned by gym A: NOT NULL columns get a value of their type, a CHECK (x IN
   (...)) column gets its first allowed value, and a foreign key points at an
   existing gym-A row of the referenced table (or any row, for shared tables).
   Repeated passes let a child table be filled after its parent. Tables that
   still cannot be filled are reported, not silently skipped. */
function checkValues(t) {
  const sql = one(`SELECT sql FROM sqlite_master WHERE name = ?`, t)?.sql || '';
  const out = {};
  for (const m of sql.matchAll(/(\w+)\s+[A-Z ]*?CHECK\s*\(\s*\w+\s+IN\s*\(([^)]*)\)/gi)) out[m[1]] = m[2].split(',')[0].trim().replace(/^'|'$/g, '');
  return out;
}
function ownedRow(table) {
  const c = cols(table);
  if (c.has('org_id')) return one(`SELECT * FROM ${table} WHERE org_id = ? LIMIT 1`, orgA);
  if (c.has('client_id')) return one(`SELECT * FROM ${table} WHERE client_id IN (SELECT id FROM clients WHERE org_id = ?) LIMIT 1`, orgA);
  if (c.has('user_id')) return one(`SELECT * FROM ${table} WHERE user_id IN (SELECT id FROM users WHERE org_id = ?) LIMIT 1`, orgA);
  return one(`SELECT * FROM ${table} LIMIT 1`);
}
const unfillable = {};
for (let pass = 0; pass < 4; pass++) {
  for (const t of tables) {
    const c = cols(t);
    if (!(c.has('org_id') || c.has('client_id') || c.has('user_id')) || !c.has('id') || ownedRow(t)) continue;
    const info = all(`SELECT * FROM pragma_table_info('${t}')`);
    const fks = Object.fromEntries(all(`SELECT * FROM pragma_foreign_key_list('${t}')`).map((f) => [f.from, f]));
    const checks = checkValues(t);
    const row = {};
    let ok = true;
    for (const col of info) {
      if (col.name === 'id') { if (!/INT/i.test(col.type)) row.id = `${t.slice(0, 6)}_xt_a_${t.length}`; continue; }
      if (col.name === 'org_id') { row.org_id = orgA; continue; }
      if (col.name === 'client_id') { row.client_id = clientsA[0].id; continue; }
      if (col.name === 'user_id') { row.user_id = clientsA[0].user_id; continue; }
      if (fks[col.name]) {
        const ref = ownedRow(fks[col.name].table);
        if (ref) { row[col.name] = ref[fks[col.name].to || 'id']; continue; }
        if (col.notnull) { ok = false; break; }
        continue;
      }
      if (!col.notnull || col.dflt_value != null) continue;
      if (checks[col.name] != null) row[col.name] = checks[col.name];
      else if (/INT|REAL|NUM/i.test(col.type)) row[col.name] = 1;
      else if (/_at$|date|time/i.test(col.name)) row[col.name] = NOW;
      else if (/json/i.test(col.name)) row[col.name] = '{}';
      else row[col.name] = `xt ${t} ${col.name}`;
    }
    if (!ok) { unfillable[t] = 'needs a parent row that does not exist yet'; continue; }
    try {
      const keys = Object.keys(row);
      raw.prepare(`INSERT INTO ${t} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...keys.map((k) => row[k]));
      delete unfillable[t];
    } catch (e) { unfillable[t] = e.message; }
  }
}
// Shared reference data: rows a gym can legitimately read whoever created them.
// (exercise_library and foods are NOT here: their global rows have org_id
// NULL, so the org_id = gym A condition below only ever selects gym A's own.)
const GLOBAL_TABLES = new Set(['organizations', 'exercises', 'muscles', 'exercise_aliases', 'food_aliases',
  'sk_packages', 'feature_flags', 'platform_announcements', 'events']);
const aClientIds = new Set(clientsA.map((c) => c.id));
const aUserIds = new Set(all('SELECT id FROM users WHERE org_id = ?', orgA).map((r) => r.id));
const pools = {};             // table -> up to 3 gym-A ids (the probes)
const sentinelIds = new Set(); // every gym-A private id (the read oracle)
const ownership = {};          // table -> SQL condition matching gym A rows (the write oracle)
for (const t of tables) {
  const c = cols(t);
  let cond = null;
  if (c.has('org_id')) cond = `org_id = '${orgA}'`;
  else if (c.has('client_id')) cond = `client_id IN (SELECT id FROM clients WHERE org_id = '${orgA}')`;
  else if (c.has('user_id')) cond = `user_id IN (SELECT id FROM users WHERE org_id = '${orgA}')`;
  if (!cond) continue;
  ownership[t] = cond;
  if (!c.has('id') || GLOBAL_TABLES.has(t)) continue;
  const ids = all(`SELECT id FROM ${t} WHERE ${cond}`).map((r) => String(r.id));
  for (const i of ids) if (i.length >= 6) sentinelIds.add(i);
  if (ids.length) pools[t] = ids.slice(0, 3);
}
const sentinelText = new Set([
  ...all('SELECT email FROM users WHERE org_id = ?', orgA).map((r) => r.email),
  ...all('SELECT name FROM users WHERE org_id = ?', orgA).map((r) => r.name).filter((n) => n && n.length >= 8),
  'Alpha Lead Person', 'alpha private note', 'Alpha Secret Press', 'alpha private cue sheet',
]);

// ---------- write oracle: triggers on every gym-A-owned row ----------
raw.exec('CREATE TABLE _xt_audit (tbl TEXT, op TEXT)');
const q = (s) => s.replace(/\b(org_id|client_id|user_id)\b/, 'ROWREF.$1');
for (const [t, cond] of Object.entries(ownership)) {
  for (const [op, ref] of [['INSERT', 'NEW'], ['UPDATE', 'OLD'], ['UPDATE', 'NEW'], ['DELETE', 'OLD']]) {
    raw.exec(`CREATE TRIGGER _xt_${t}_${op}_${ref} AFTER ${op} ON ${t} FOR EACH ROW WHEN ${q(cond).replace('ROWREF', ref)}
              BEGIN INSERT INTO _xt_audit VALUES ('${t}', '${op}'); END`);
  }
}

// ---------- the app, with rate limits neutralised for the test only ----------
const { setRateLimitStore } = await import('../src/rateLimit.js');
setRateLimitStore({ increment: async () => ({ count: 0, resetAt: Date.now() }), get: async () => null, set: async () => {}, delete: async () => {} });
// The access log prints one line per request (20k+ here); keep the rest.
const realLog = console.log;
console.log = (...a) => { if (!(typeof a[0] === 'string' && a[0].startsWith('[req]'))) realLog(...a); };
const { buildApp } = await import('../src/index.js');
const { config } = await import('../src/config.js');
const jwt = (await import('jsonwebtoken')).default;
const app = await buildApp();
const server = app.listen(0);
await new Promise((r) => server.on('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;
const tokenFor = (sub, role) => jwt.sign({ sub, role, org: orgB, name: 'B' }, config.jwtSecret, { algorithm: 'HS256', expiresIn: '1h' });
const CALLERS = {
  owner: tokenFor(ownerB, 'GYM_OWNER'),
  manager: tokenFor(managerB, 'MANAGER'),
  trainer: tokenFor(trainerB, 'TRAINER'),
  member: tokenFor(clientBUser, 'CLIENT'),
};

// ---------- route enumeration from the live routers ----------
const indexSrc = fs.readFileSync(path.join(backendDir, 'src', 'index.js'), 'utf8');
const importMap = {}; // factory name -> { file, named }
for (const m of indexSrc.matchAll(/^import (\w+)(?:, \{ ([^}]+) \})? from '\.\/routes\/(\w+)\.js';/gm)) {
  importMap[m[1]] = { file: m[3], named: false };
  for (const n of (m[2] || '').split(',').map((s) => s.trim()).filter(Boolean)) importMap[n] = { file: m[3], named: true };
}
const mounts = [];
for (const m of indexSrc.matchAll(/app\.use\((\[[^\]]+\]|'[^']+')\s*,\s*(\w+)\(db\)\)/g)) {
  const prefixes = m[1].startsWith('[') ? [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]) : [m[1].slice(1, -1)];
  mounts.push({ prefixes, factory: m[2] });
}
const NESTED_PREFIXES = ['/me', '/trainer', '/coupons', '/communication'];
function walk(router, prefix, out) {
  for (const layer of router.stack || []) {
    if (layer.route) {
      const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
      const schema = layer.route.stack.map((l) => l.handle?.schema).find(Boolean) || null;
      for (const p of paths) for (const method of Object.keys(layer.route.methods)) out.push({ method: method.toUpperCase(), path: prefix + p, schema });
    } else if (layer.handle?.stack && layer.matchers) {
      const hit = NESTED_PREFIXES.find((n) => layer.matchers.some((fn) => fn(n + '/x')));
      if (hit) walk(layer.handle, prefix + hit, out);
    }
  }
}
const appDb = app.get('db');
const routes = [];
for (const { prefixes, factory } of mounts) {
  const info = importMap[factory];
  const mod = await import(pathToFileURL(path.join(backendDir, 'src', 'routes', `${info.file}.js`)).href);
  const router = (info.named ? mod[factory] : mod.default)(appDb);
  for (const prefix of prefixes) walk(router, prefix, routes);
}
const seen = new Set();
const paramRoutes = routes.filter((r) => {
  const k = `${r.method} ${r.path}`;
  if (seen.has(k) || !/:\w+/.test(r.path)) return false;
  seen.add(k);
  return true;
});

// ---------- by-design cross-gym routes (each needs a reason) ----------
// Empty on purpose. A first run with entries for tournaments, friend
// communities, invites and app-shares found NO cross-gym read or write on
// any of them (XT_NO_ALLOW=1 runs with no exemptions), so none is needed.
// Add an entry ONLY for a route that crosses gyms by design, with the reason:
//   [/^GET /api/example/:code$/, 'why another gym may see this'],
const ALLOW = [];
const allowed = (k) => (process.env.XT_NO_ALLOW ? null : ALLOW.find(([re]) => re.test(k)));

// Heuristic: the path segment before a param names its table; fall back to every pool.
const SEG_TABLES = { members: ['clients'], clients: ['clients'], client: ['clients'], leads: ['gym_leads'], notes: ['member_notes'],
  plans: ['packages', 'nutrition_plans', 'training_programs'], packages: ['packages'], subscriptions: ['subscriptions'],
  payments: ['payments'], receipts: ['payments', 'receipts'], staff: ['users', 'gym_memberships'], trainers: ['users', 'trainers'] };
function candidatesFor(pathStr, param) {
  const segs = pathStr.split('/');
  const before = segs[segs.indexOf(`:${param}`) - 1] || '';
  const direct = SEG_TABLES[before] || Object.keys(pools).filter((t) => before.length > 3 && (t.includes(before) || before.includes(t.replace(/s$/, ''))));
  const ids = new Set(direct.flatMap((t) => pools[t] || []));
  if (/client/i.test(param)) for (const i of pools.clients || []) ids.add(i);
  if (/user|trainer/i.test(param)) for (const i of pools.users || []) ids.add(i);
  if (ids.size < 2) for (const t of Object.keys(pools)) for (const i of pools[t].slice(0, 1)) ids.add(i);
  return [...ids];
}
const bodyIdsFor = () => {
  const c = pools.clients?.[0];
  return { client_id: c, clientId: c, member_id: c, memberId: c, subscription_id: pools.subscriptions?.[0], package_id: pools.packages?.[0],
    plan_id: pools.packages?.[0], trainer_id: pools.users?.[0], user_id: pools.users?.[0], payment_id: pools.payments?.[0], workout_id: pools.workouts?.[0] };
};

/* A body that PASSES the route's own zod schema, so the handler runs -- the
   first version of this test sent only id fields, which most validators
   reject (422) before the handler, and a planted hole behind a validator
   went undetected. Id-like keys get gym A's ids; everything else a value of
   the right shape. Coverage is reported, not assumed. */
const REGEX_TRIES = ['00:00', '06:30', '2026-01-15', NOW, 'xt', 'ABCDE1234F', '#112233', '9876543210', '+919876543210', 'XT1', 'a'];
function idFor(key) {
  if (/exercise/i.test(key)) return 'exl_xt_alpha_custom';
  if (/food/i.test(key)) return pools.foods?.[0];
  if (/client|member/i.test(key)) return pools.clients?.[0];
  if (/subscription/i.test(key)) return pools.subscriptions?.[0];
  if (/package|plan/i.test(key)) return pools.packages?.[0];
  if (/payment/i.test(key)) return pools.payments?.[0];
  if (/workout/i.test(key)) return pools.workouts?.[0];
  if (/lead/i.test(key)) return pools.gym_leads?.[0];
  if (/user|trainer|staff/i.test(key)) return pools.users?.[0];
  if (/_id$|Id$/.test(key)) return pools.clients?.[0];
  return undefined;
}
function sample(t, key = '') {
  const d = t?._def; if (!d) return 'xt';
  switch (d.typeName) {
    case 'ZodObject': { const o = {}; for (const [k, v] of Object.entries(t.shape)) o[k] = sample(v, k); return o; }
    case 'ZodOptional': case 'ZodNullable': case 'ZodDefault': case 'ZodCatch': case 'ZodBranded': case 'ZodReadonly': return sample(d.innerType, key);
    case 'ZodEffects': return sample(d.schema, key);
    case 'ZodPipeline': return sample(d.in, key);
    case 'ZodLazy': return sample(d.getter(), key);
    case 'ZodString': {
      const id = idFor(key); const checks = d.checks || [];
      const has = (k) => checks.find((c) => c.kind === k);
      if (has('email')) return 'xt@b.test';
      if (has('url')) return 'https://example.com/x';
      if (has('uuid')) return '00000000-0000-4000-8000-000000000000';
      if (has('datetime')) return NOW;
      const re = has('regex');
      if (re) return REGEX_TRIES.find((c) => re.regex.test(c)) ?? 'xt';
      if (id && /id$/i.test(key)) return id;
      if (/date|_on$|day$/i.test(key)) return NOW.slice(0, 10);
      const min = has('min')?.value || 0; const max = has('max')?.value ?? 1e6;
      const v = id || (min > 2 ? 'x'.repeat(min) : 'xt sample');
      return v.length > max ? v.slice(0, max) : v;
    }
    case 'ZodNumber': { const c = d.checks || []; const min = c.find((x) => x.kind === 'min'); const max = c.find((x) => x.kind === 'max');
      let v = min ? (min.inclusive ? min.value : min.value + 1) : 1; if (max && v > max.value) v = max.value; return v; }
    case 'ZodBigInt': return 1;
    case 'ZodBoolean': return true;
    case 'ZodDate': return new Date(NOW);
    case 'ZodEnum': return d.values[0];
    case 'ZodNativeEnum': return Object.values(d.values)[0];
    case 'ZodLiteral': return d.value;
    case 'ZodArray': { const n = Math.max(1, d.minLength?.value || 0); return Array.from({ length: n }, () => sample(d.type, key)); }
    case 'ZodTuple': return d.items.map((i) => sample(i, key));
    case 'ZodUnion': case 'ZodDiscriminatedUnion': { const opts = d.options instanceof Map ? [...d.options.values()] : d.options;
      for (const o of opts) { const v = sample(o, key); if (o.safeParse(v).success) return v; } return sample(opts[0], key); }
    case 'ZodIntersection': return { ...sample(d.left, key), ...sample(d.right, key) };
    case 'ZodRecord': return {};
    default: return idFor(key) ?? 'xt';
  }
}
const coverage = { validated: 0, sampleValid: 0, invalid: [] };
function bodyFor(r) {
  if (!r.schema) return bodyIdsFor();
  coverage.validated++;
  let b; try { b = sample(r.schema); } catch { b = null; }
  if (b && r.schema.safeParse(b).success) { coverage.sampleValid++; return typeof b === 'object' && !Array.isArray(b) ? { ...bodyIdsFor(), ...b } : b; }
  coverage.invalid.push(`${r.method} ${r.path}`);
  return bodyIdsFor();
}

const findings = [];
const stats = { requests: 0, routes: paramRoutes.length, byStatus: {} };
test.after(() => { server.close(); try { raw.close(); } catch { /* */ } });

test('cross-tenant: gym B can neither read nor change gym A\'s data through any id-taking route', { timeout: 30 * 60_000 }, async () => {
  for (const r of paramRoutes) {
    const key = `${r.method} ${r.path}`;
    const params = [...r.path.matchAll(/:(\w+)/g)].map((m) => m[1]);
    const lists = params.map((p) => candidatesFor(r.path, p));
    const body = ['GET', 'DELETE', 'HEAD'].includes(r.method) ? undefined : bodyFor(r);
    const combos = lists.reduce((acc, list) => acc.flatMap((a) => list.slice(0, params.length > 1 ? 2 : 50).map((v) => [...a, v])), [[]]);
    for (const combo of combos) {
      let url = r.path;
      params.forEach((p, i) => { url = url.replace(`:${p}`, encodeURIComponent(combo[i])); });
      for (const [who, token] of Object.entries(CALLERS)) {
        raw.exec('DELETE FROM _xt_audit');
        const hasBody = !['GET', 'DELETE', 'HEAD'].includes(r.method);
        const res = await fetch(base + url, {
          method: r.method,
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: hasBody && body !== undefined ? JSON.stringify(body) : undefined,
        }).catch((e) => ({ status: 0, text: async () => String(e) }));
        const text = await res.text();
        stats.requests++;
        stats.byStatus[res.status] = (stats.byStatus[res.status] || 0) + 1;
        ((stats.perRoute ??= {})[key] ??= {})[res.status] = (stats.perRoute[key][res.status] || 0) + 1;
        // 500 (or no response) is a crash. 502/503 are deliberate: an upstream
        // (AI estimate) or a feature (Google sign-in) not configured in tests.
        if (res.status === 500 || res.status === 0) (stats.errors ??= {})[key] = (stats.errors[key] || 0) + 1;
        if (res.status >= 200 && res.status < 300) (stats.ok ??= {})[key] = (stats.ok[key] || 0) + 1;
        const echoed = new Set([...combo, ...Object.values(bodyIdsFor()), ...Object.values(body && typeof body === 'object' ? body : {})].map(String));
        const readHit = res.status >= 200 && res.status < 300
          && ([...sentinelIds].find((s) => !echoed.has(s) && text.includes(s)) || [...sentinelText].find((s) => text.includes(s)));
        const writes = all('SELECT tbl, op, COUNT(*) n FROM _xt_audit GROUP BY tbl, op');
        if ((readHit || writes.length) && !allowed(key)) {
          findings.push({ route: key, url, who, status: res.status, read: readHit || null, writes });
        }
      }
    }
  }
  const unprobed = Object.keys(ownership).filter((t) => !pools[t] && !GLOBAL_TABLES.has(t) && cols(t).has('id'));
  console.log(`[xtenant] routes with params: ${stats.routes}; requests: ${stats.requests}; statuses: ${JSON.stringify(stats.byStatus)}`);
  console.log(`[xtenant] gym-A tables with no rows to probe (${unprobed.length}): ${unprobed.join(', ')}`);
  console.log(`[xtenant] path pass: ${coverage.sampleValid}/${coverage.validated} validated routes got a schema-valid body; not built: ${coverage.invalid.join(', ') || 'none'}`);
  console.log(`[xtenant] allow-listed cross-gym routes: ${paramRoutes.filter((r) => allowed(`${r.method} ${r.path}`)).length}`);
  console.log(`[xtenant] tables the filler could not seed: ${JSON.stringify(unfillable)}`);
  console.log(`[xtenant] routes answering 5xx to foreign ids: ${JSON.stringify(stats.errors || {})}`);
  console.log(`[xtenant] routes answering 2xx to foreign ids: ${JSON.stringify(stats.ok || {})}`);
  if (process.env.XT_REPORT) fs.writeFileSync(process.env.XT_REPORT, JSON.stringify({ stats, unfillable, routes: stats.perRoute }, null, 2));
  fs.writeFileSync(path.join(tmp, 'findings.json'), JSON.stringify(findings, null, 2));
  if (findings.length) console.log(`[xtenant] FINDINGS (${findings.length}):\n` + findings.slice(0, 40).map((f) => `  ${f.who.padEnd(7)} ${f.status} ${f.url}  read=${f.read || '-'} writes=${JSON.stringify(f.writes)}`).join('\n'));
  assert.deepEqual(stats.errors || {}, {}, 'a foreign id must be answered with a 4xx, never a 5xx (5xx hides the reason and logs a false server_error)');
  assert.equal(findings.length, 0, `gym B reached gym A's data on ${findings.length} request(s); see the list above`);
  assert.ok(stats.routes > 200, `expected to enumerate 200+ id-taking routes, found ${stats.routes} -- the enumerator may be broken`);
});

// Second pass: ids carried in the BODY or QUERY of routes with no path
// parameter (POST /business/payments { client_id }, GET ...?clientId=). Runs
// after the path pass because some of these legitimately change gym B's own
// state. Non-param DELETEs and logout are skipped: they take no foreign id and
// would end the callers' sessions part-way through.
test('cross-tenant: gym A ids in request bodies and query strings reach nothing of gym A', { timeout: 10 * 60_000 }, async () => {
  const bodyRoutes = [];
  const seen2 = new Set();
  for (const r of routes) {
    const k = `${r.method} ${r.path}`;
    // cron ticks authenticate with a shared secret, not a session, and answer 503 when it is unset
    if (seen2.has(k) || /:\w+/.test(r.path) || r.method === 'DELETE' || /logout|\/demo\/|\/cron\/tick/.test(r.path)) continue;
    seen2.add(k);
    bodyRoutes.push(r);
  }
  const ids = bodyIdsFor();
  const qs = new URLSearchParams(Object.entries(ids).filter(([, v]) => v)).toString();
  const echoed = new Set(Object.values(ids).map(String));
  const found = [];
  let n = 0;
  for (const r of bodyRoutes) {
    const key = `${r.method} ${r.path}`;
    for (const [who, token] of Object.entries(CALLERS)) {
      raw.exec('DELETE FROM _xt_audit');
      const isGet = r.method === 'GET';
      const res = await fetch(`${base}${r.path}${isGet ? `?${qs}` : ''}`, {
        method: r.method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: isGet ? undefined : JSON.stringify(bodyFor(r)),
      }).catch((e) => ({ status: 0, text: async () => String(e) }));
      const text = await res.text();
      n++;
      const readHit = res.status >= 200 && res.status < 300
        && ([...sentinelIds].find((s) => !echoed.has(s) && text.includes(s)) || [...sentinelText].find((s) => text.includes(s)));
      const writes = all('SELECT tbl, op, COUNT(*) n FROM _xt_audit GROUP BY tbl, op');
      if ((readHit || writes.length || res.status === 500 || res.status === 0) && !allowed(key)) found.push({ route: key, who, status: res.status, read: readHit || null, writes });
    }
  }
  console.log(`[xtenant] body/query pass: ${bodyRoutes.length} routes, ${n} requests, ${found.length} finding(s)`);
  if (found.length) console.log(found.slice(0, 40).map((f) => `  ${f.who.padEnd(7)} ${f.status} ${f.route} read=${f.read || '-'} writes=${JSON.stringify(f.writes)}`).join('\n'));
  assert.equal(found.length, 0, 'gym B reached gym A through a body/query id, or a route crashed (5xx)');
});
