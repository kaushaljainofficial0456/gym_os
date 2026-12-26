// ============================================================
// People (Admin Console): who signed up, who is using Barbell.
//
// Mounted from routes/console.js at /users, behind that router's
// SUPER_ADMIN gate and rate limit. Read-only; the CSV export takes names,
// emails and phone numbers out of the console, so it is audited.
// ============================================================
import { Router } from 'express';
import { rateLimit } from '../rateLimit.js';
import { toCsv } from '../services/platform/csv.js';
import { peopleSummary, listPeople, getPerson, PEOPLE_ROLES, PEOPLE_STATUS } from '../services/platform/people.js';
import { visitSummary } from '../services/platform/visits.js';

const EXPORT_MAX = 10_000;
// People choose their own names: one starting with = + - @ must not run as
// a formula when the file opens in Excel.
const plain = (v) => (/^[=+\-@\t\r]/.test(String(v ?? '')) ? `'${v}` : v);

export default function consoleUserRoutes(db, { writeAuditLog }) {
  const r = Router();

  const filters = (query) => ({
    search: String(query.search || '').trim().slice(0, 100),
    role: PEOPLE_ROLES.includes(query.role) ? query.role : null,
    status: PEOPLE_STATUS.includes(query.status) ? query.status : null,
  });

  r.get('/summary', async (req, res) => {
    const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
    const [people, visits] = await Promise.all([peopleSummary(db, { days }), visitSummary(db, { days })]);
    res.json({ ...people, visits });
  });

  r.get('/export.csv', rateLimit({ windowMs: 60_000, max: 5, keyFn: (req) => req.user?.sub || 'anon' }), async (req, res) => {
    const { people } = await listPeople(db, { ...filters(req.query), limit: EXPORT_MAX });
    const csv = toCsv(people, [
      { header: 'name', value: (p) => plain(p.name) }, { header: 'email', value: (p) => plain(p.email) },
      { header: 'phone', value: (p) => plain(p.phone) }, { header: 'role', value: 'role' },
      { header: 'gym', value: (p) => plain(p.gym?.name || (p.independent ? 'Training alone' : '')) },
      { header: 'signed_up_with', value: 'signupMethod' }, { header: 'joined_by_self', value: (p) => (p.joinedSelf ? 'yes' : 'no') },
      { header: 'email_verified', value: (p) => (p.emailVerified ? 'yes' : 'no') },
      { header: 'joined_at', value: 'joinedAt' }, { header: 'last_active_at', value: 'lastActiveAt' }, { header: 'sign_ins', value: 'signIns' },
    ]);
    await writeAuditLog(db, req, { action: 'data_export', entityType: 'export', after: { export: 'people', rowCount: people.length } });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="people.csv"');
    res.send(`\uFEFF${csv}`); // the BOM makes Excel read UTF-8 names
  });

  r.get('/', async (req, res) => {
    const limit = Math.min(100, Math.max(1, Math.trunc(Number(req.query.limit)) || 50));
    const offset = Math.max(0, Math.trunc(Number(req.query.offset)) || 0);
    res.json(await listPeople(db, { ...filters(req.query), limit, offset }));
  });

  r.get('/:id', async (req, res) => {
    const person = await getPerson(db, req.params.id);
    if (!person) return res.status(404).json({ error: 'Account not found' });
    res.json({ person });
  });

  return r;
}
