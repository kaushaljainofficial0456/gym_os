// ============================================================
// INDEX BENCHMARK -- hot per-member lookups, before and after the
// 2026-12 audit indexes (database/migrations/2026-12-05_hot_path_indexes.sql).
//
//   node scripts/index-benchmark.mjs [gyms=50] [membersPerGym=200] [days=60]
//
// Seeds a THROWAWAY in-memory SQLite database from database/schema.sql (never
// the dev database, never the network), runs the exact queries the routes
// run (file:line beside each), and prints, per query, the query plan and the
// median / p95 time of 300 random lookups -- first without, then with the
// proposed indexes.
//
// SQLite is a stand-in for Postgres here: absolute numbers differ, but the
// shape does not -- a lookup on a column with no index is a full scan of the
// table on both engines (Postgres does not index foreign keys by itself), and
// the scan grows with the number of gyms on the platform rather than with the
// size of one member's history. That growth is what this measures.
// ============================================================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..', '..');
const schema = fs.readFileSync(path.join(root, 'database', 'schema.sql'), 'utf8');
const migration = fs.readFileSync(path.join(root, 'database', 'migrations', '2026-12-05_hot_path_indexes.sql'), 'utf8');

const GYMS = Number(process.argv[2] || 50);
const MEMBERS = Number(process.argv[3] || 200);
const DAYS = Number(process.argv[4] || 60);
const TRAINERS = 5;
const LOOKUPS = 300;

// The migration is written for Postgres (CONCURRENTLY, outside a transaction);
// SQLite gets the same index definitions without that keyword.
const indexSql = migration
  .split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')
  .split(';').map((s) => s.trim()).filter(Boolean)
  .map((s) => s.replace(/CONCURRENTLY\s+/i, ''));
// schema.sql now carries the same indexes; "before" is schema.sql WITHOUT them.
const indexNames = indexSql.map((s) => s.match(/IF NOT EXISTS\s+(\w+)/i)[1]);
const schemaBefore = schema.split('\n')
  .filter((l) => !indexNames.some((n) => new RegExp(`CREATE INDEX IF NOT EXISTS ${n}\\b`).test(l)))
  .join('\n');

const QUERIES = [
  ['clients.js:405 member subscriptions', `SELECT id, plan_name, amount, currency, start_date, end_date, renewal_date, status, payment_status
     FROM subscriptions WHERE client_id = ? ORDER BY start_date DESC`, (c) => [c]],
  ['clients.js:408 member payments', `SELECT id, amount, currency, method, status, paid_at
     FROM payments WHERE client_id = ? ORDER BY paid_at DESC LIMIT 24`, (c) => [c]],
  ['clients.js:410 member visits, 90 days', `SELECT date FROM attendance WHERE client_id = ? AND present = 1 AND date >= ?
     ORDER BY date DESC`, (c) => [c, '2026-01-01']],
  ['clients.js:412 member visit count', 'SELECT COUNT(*) AS n FROM attendance WHERE client_id = ? AND present = 1', (c) => [c]],
  ['admin.js:720 current membership', `SELECT * FROM subscriptions WHERE client_id = ? ORDER BY end_date DESC LIMIT 1`, (c) => [c]],
  ['notifications.js:130 bell list', 'SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 30', (_c, u) => [u]],
  ['messages.js:33 thread', `SELECT * FROM (
       SELECT m.*, fu.name AS from_name FROM messages m JOIN users fu ON fu.id = m.from_user
        WHERE m.client_id = ? ORDER BY m.created_at DESC, m.id DESC LIMIT 200
     ) recent ORDER BY recent.created_at ASC`, (c) => [c]],
  ['messages.js:100 unread badge', `SELECT client_id, COUNT(*) AS n FROM messages WHERE to_user = ? AND read = 0 GROUP BY client_id`, (_c, _u, t) => [t]],
  ['console.js:169 gym owner', `SELECT id, name, email FROM users WHERE org_id = ? AND role = 'GYM_OWNER' LIMIT 1`, (_c, _u, _t, o) => [o]],
  ['console.js:171 trainer count', 'SELECT COUNT(*) AS n FROM trainers WHERE org_id = ?', (_c, _u, _t, o) => [o]],
];

const { DatabaseSync } = await import('node:sqlite');
const db = new DatabaseSync(':memory:');
db.exec('PRAGMA foreign_keys = OFF;'); // seeding speed only; the shape of the data is what matters
db.exec(schemaBefore);
// What production already has beyond schema.sql: init-db.js adds this one
// (scripts/init-db.js:806/895), so "before" must include it to be honest.
db.exec('CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, read)');

const ts = '2026-01-01T00:00:00Z';
const pick = (n) => Math.floor(Math.random() * n);
const dayKey = (i) => new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);

console.log(`Seeding ${GYMS} gyms x ${MEMBERS} members (${GYMS * MEMBERS} members), ${DAYS} days of visits ...`);
const t0 = Date.now();
db.exec('BEGIN');
const ins = {
  org: db.prepare('INSERT INTO organizations (id, name, slug, created_at) VALUES (?,?,?,?)'),
  user: db.prepare(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES (?,?,?,'x',?,?,1,?)`),
  trainer: db.prepare('INSERT INTO trainers (user_id, org_id) VALUES (?,?)'),
  client: db.prepare('INSERT INTO clients (id, user_id, org_id, trainer_id, created_at) VALUES (?,?,?,?,?)'),
  sub: db.prepare(`INSERT INTO subscriptions (id, org_id, client_id, plan_name, amount, start_date, end_date, status, payment_status) VALUES (?,?,?,'Monthly',1500,?,?,?,'paid')`),
  pay: db.prepare(`INSERT INTO payments (id, org_id, client_id, amount, status, paid_at) VALUES (?,?,?,1500,'paid',?)`),
  att: db.prepare('INSERT INTO attendance (id, org_id, client_id, date, present) VALUES (?,?,?,?,1)'),
  notif: db.prepare(`INSERT INTO notifications (id, org_id, user_id, client_id, type, title, body, read, created_at) VALUES (?,?,?,?,'info','t','b',?,?)`),
  msg: db.prepare(`INSERT INTO messages (id, org_id, from_user, to_user, client_id, type, body, read, created_at) VALUES (?,?,?,?,?,'message','hi',?,?)`),
};
const sample = [];
let n = 0;
const nid = (p) => `${p}${++n}`;
for (let g = 0; g < GYMS; g++) {
  const org = `org${g}`;
  ins.org.run(org, org, org, ts);
  ins.user.run(`own${g}`, org, `own${g}@x.in`, 'GYM_OWNER', 'Owner', ts);
  const trainers = [];
  for (let t = 0; t < TRAINERS; t++) {
    const tid = `trn${g}_${t}`;
    ins.user.run(tid, org, `${tid}@x.in`, 'TRAINER', 'Trainer', ts);
    ins.trainer.run(tid, org);
    trainers.push(tid);
  }
  for (let m = 0; m < MEMBERS; m++) {
    const uid = `u${g}_${m}`;
    const cid = `c${g}_${m}`;
    const trainer = trainers[m % TRAINERS];
    ins.user.run(uid, org, `${uid}@x.in`, 'CLIENT', 'Member', ts);
    ins.client.run(cid, uid, org, trainer, ts);
    ins.sub.run(nid('s'), org, cid, '2025-12-01', '2025-12-31', 'expired');
    ins.sub.run(nid('s'), org, cid, '2026-01-01', '2026-01-31', 'active');
    for (let p = 0; p < 3; p++) ins.pay.run(nid('p'), org, cid, dayKey(p * 20));
    for (let d = 0; d < DAYS; d++) if (Math.random() < 0.5) ins.att.run(nid('a'), org, cid, dayKey(d));
    for (let k = 0; k < 20; k++) ins.notif.run(nid('n'), org, uid, cid, k % 3 ? 1 : 0, dayKey(k));
    for (let k = 0; k < 10; k++) ins.msg.run(nid('m'), org, k % 2 ? trainer : uid, k % 2 ? uid : trainer, cid, k % 4 ? 1 : 0, dayKey(k));
    if (m % 20 === 0) sample.push([cid, uid, trainer, org]);
  }
}
db.exec('COMMIT');
const count = (t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
console.log(`  seeded in ${((Date.now() - t0) / 1000).toFixed(1)}s -- attendance ${count('attendance')}, notifications ${count('notifications')}, messages ${count('messages')}, subscriptions ${count('subscriptions')}, payments ${count('payments')}, users ${count('users')}\n`);

function plan(sql, params) {
  return db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params).map((r) => r.detail).join(' / ');
}
function measure(sql, argsFor) {
  const stmt = db.prepare(sql);
  const times = [];
  for (let i = 0; i < LOOKUPS; i++) {
    const s = sample[pick(sample.length)];
    const params = argsFor(...s);
    const a = process.hrtime.bigint();
    stmt.all(...params);
    times.push(Number(process.hrtime.bigint() - a) / 1e6);
  }
  times.sort((x, y) => x - y);
  return { median: times[Math.floor(times.length / 2)], p95: times[Math.floor(times.length * 0.95)] };
}
function run(label) {
  const out = {};
  for (const [name, sql, argsFor] of QUERIES) {
    out[name] = { ...measure(sql, argsFor), plan: plan(sql, argsFor(...sample[0])) };
  }
  console.log(`== ${label}`);
  return out;
}

const before = run('before (schema.sql without the audit indexes)');
for (const s of indexSql) db.exec(s);
db.exec('ANALYZE');
const after = run(`after (${indexSql.length} indexes from the migration)`);

const fmt = (v) => (v < 1 ? `${(v * 1000).toFixed(0)} us` : `${v.toFixed(2)} ms`);
console.log('\n| Query | Before: median / p95 | After: median / p95 | Speed-up (median) | Plan before -> after |');
console.log('|---|---|---|---|---|');
for (const [name] of QUERIES) {
  const b = before[name];
  const a = after[name];
  const scanB = /SCAN (subscriptions|payments|attendance|notifications|messages|users|trainers|m)\b/.test(b.plan) ? 'full scan' : 'index';
  const scanA = /SCAN (subscriptions|payments|attendance|notifications|messages|users|trainers|m)\b/.test(a.plan) ? 'full scan' : 'index';
  console.log(`| ${name} | ${fmt(b.median)} / ${fmt(b.p95)} | ${fmt(a.median)} / ${fmt(a.p95)} | ${(b.median / Math.max(a.median, 1e-6)).toFixed(0)}x | ${scanB} -> ${scanA} |`);
}
