// READ-ONLY list of accounts whose email was never proven, worst first.
//   node scripts/audit-emails.js          -> CSV on stdout
// Uses DATABASE_URL when set, otherwise the dev SQLite file. Changes and
// deletes nothing. "unverified" alone is normal for older accounts: a
// password reset (Forgot password) marks an address proven.
import { getDb } from '../src/db.js';
import { domainAcceptsMail } from '../src/services/signupVerification.js';

const db = await getDb();
const users = await db.q(
  'SELECT id, email, role, active, created_at FROM users WHERE email_verified = 0 ORDER BY created_at');
const domains = new Map();
const rows = [];
for (const u of users) {
  const domain = String(u.email).split('@').pop().toLowerCase();
  if (!domains.has(domain)) domains.set(domain, await domainAcceptsMail(domain));
  rows.push({ ...u, finding: domains.get(domain) ? 'unverified' : 'SUSPICIOUS: domain cannot receive mail' });
}
rows.sort((a, b) => b.finding.startsWith('S') - a.finding.startsWith('S'));
const cell = (v) => `"${String(v ?? '').replace(/"/g, '""').replace(/^[=+\-@]/, "'$&")}"`;
console.log('id,email,role,active,created_at,finding');
for (const r of rows) console.log([r.id, r.email, r.role, r.active, r.created_at, r.finding].map(cell).join(','));
console.error(`${rows.length} unverified account(s), ${rows.filter((r) => r.finding.startsWith('S')).length} with an address that cannot receive mail.`);
process.exit(0);
