// ============================================================
// WHO IS MAPPED AND WHO IS NOT -- the Member mapping screen.
//
// One row per person at the gym: members with a login, members the gym
// imported who have none, and trainers. "Mapped" means a number on a
// connection that is still live (or on "any connection").
// ============================================================
import { localToUtcIso } from './adms.js';
import { EMPLOYEE_NO, takenNumbers, mapOnTerminal } from './identity.js';

const last10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);
const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');

/** Everyone who could be mapped, each with their live mappings. */
export async function loadPeople(db, orgId) {
  const [clients, trainers, mappings] = await Promise.all([
    db.q(`SELECT c.id AS client_id, c.user_id, c.status, u.active, COALESCE(u.name, c.display_name) AS name,
                 COALESCE(u.phone, c.phone) AS phone, COALESCE(u.email, c.email) AS email
            FROM clients c LEFT JOIN users u ON u.id = c.user_id WHERE c.org_id = ?`, [orgId]),
    db.q(`SELECT u.id AS user_id, u.active, u.name, u.phone, u.email FROM users u
           WHERE u.org_id = ? AND u.role = 'TRAINER'`, [orgId]),
    db.q(`SELECT m.*, p.display_name AS provider_name, p.status AS provider_status
            FROM access_member_mappings m LEFT JOIN access_providers p ON p.id = m.provider_id
           WHERE m.org_id = ? ORDER BY m.created_at, m.id`, [orgId]),
  ]);
  const byClient = new Map();
  const byUser = new Map();
  const push = (map, k, v) => { if (!k) return; if (!map.has(k)) map.set(k, []); map.get(k).push(v); };
  for (const m of mappings) {
    if (m.provider_id && m.provider_status === 'DISABLED') continue;
    if (m.user_id) push(byUser, m.user_id, m); else push(byClient, m.client_id, m);
  }
  const person = (r, role) => {
    const own = [...(byUser.get(r.user_id) || []), ...(byClient.get(r.client_id) || [])];
    return {
      key: r.client_id || r.user_id, userId: r.user_id || null, clientId: r.client_id || null,
      name: r.name || 'Unnamed member', phone: r.phone || null, email: r.email || null, role,
      noLogin: !r.user_id,
      inactive: r.user_id ? !Number(r.active) : r.status === 'INACTIVE',
      mappings: own.map((m) => ({
        id: m.id, employeeNo: m.external_user_id, providerId: m.provider_id, providerName: m.provider_name || null,
        desiredAccess: m.desired_access || null, overrideAccess: m.override_access || null, overrideReason: m.override_reason || null,
        accessStatus: m.access_status, syncStatus: m.sync_status, syncError: m.sync_error,
      })),
    };
  };
  return [...clients.map((c) => person(c, 'CLIENT')), ...trainers.map((u) => person(u, 'TRAINER'))]
    // Someone who has left is only worth showing while they still hold a number.
    .filter((p) => !p.inactive || p.mappings.length);
}

export const mappingCounts = (people) => {
  const mapped = people.filter((p) => p.mappings.length).length;
  return { mapped, unmapped: people.length - mapped };
};

export function searchPeople(people, { q = '', status = 'all' } = {}) {
  const text = norm(q);
  const digits = String(q).replace(/\D/g, '');
  return people
    .filter((p) => (status === 'mapped' ? p.mappings.length : status === 'unmapped' ? !p.mappings.length : true))
    .filter((p) => !text || norm(p.name).includes(text) || norm(p.email).includes(text)
      || (digits.length >= 3 && String(p.phone || '').replace(/\D/g, '').includes(digits))
      || p.mappings.some((m) => m.employeeNo.toLowerCase() === text || m.employeeNo.toLowerCase().startsWith(text)))
    .sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
}

/**
 * Match a list of { employeeNo, name?, phone?, email? } to the gym's people.
 * Phone and email identify a person; a name does only when exactly one
 * person has it. Anything uncertain is reported, never guessed.
 */
export function matchList(people, taken, provider, rows) {
  const index = (key) => {
    const m = new Map();
    for (const p of people) { const k = key(p); if (k) m.set(k, [...(m.get(k) || []), p]); }
    return m;
  };
  const active = people.filter((p) => !p.inactive);
  people = active;
  const [phones, emails, names] = [index((p) => (last10(p.phone).length === 10 ? last10(p.phone) : '')), index((p) => norm(p.email)), index((p) => norm(p.name))];
  const seenNo = new Map();
  const seenPerson = new Map();
  return rows.map((r, i) => {
    const employeeNo = String(r.employeeNo ?? '').trim();
    const out = { row: i + 1, employeeNo, given: r.name || r.phone || r.email || '' };
    if (!EMPLOYEE_NO.test(employeeNo)) return { ...out, status: 'invalid', message: 'The Employee No. is missing or has characters a machine does not use.' };
    if (seenNo.has(employeeNo)) return { ...out, status: 'conflict', message: `Same Employee No. as row ${seenNo.get(employeeNo)}.` };
    const phone = last10(r.phone);
    const hits = (phone.length === 10 && phones.get(phone)) || (r.email && emails.get(norm(r.email))) || (r.name && names.get(norm(r.name))) || [];
    if (!hits.length) return { ...out, status: 'not_found', message: 'No member with this phone, email or name.' };
    // A family can share a phone: the name then has to settle it.
    const p = hits.length === 1 ? hits[0] : hits.filter((x) => norm(x.name) === norm(r.name)).length === 1 ? hits.find((x) => norm(x.name) === norm(r.name)) : null;
    if (!p) return { ...out, status: 'ambiguous', message: `${hits.length} members match. Map this one by hand.` };
    const person = { ...out, name: p.name, userId: p.userId, clientId: p.clientId };
    seenNo.set(employeeNo, i + 1);
    const mine = p.mappings.find((m) => m.providerId === provider.id || !m.providerId);
    if (mine) {
      return mine.employeeNo === employeeNo ? { ...person, status: 'already', message: 'Already mapped.' }
        : { ...person, status: 'conflict', message: `Already mapped as ${mine.employeeNo}.` };
    }
    if (taken.has(employeeNo)) return { ...person, status: 'conflict', message: `This number belongs to ${taken.get(employeeNo)}.` };
    if (seenPerson.has(p.key)) return { ...person, status: 'conflict', message: `Same member as row ${seenPerson.get(p.key)}.` };
    seenPerson.set(p.key, i + 1);
    return { ...person, status: 'ready', message: '' };
  });
}

/** Preview (dryRun) or apply a list on one terminal connection. */
export async function mapList(db, { orgId, provider, rows, dryRun, actorUserId, actorRole }) {
  const results = matchList(await loadPeople(db, orgId), await takenNumbers(db, { orgId, provider }), provider, rows);
  if (!dryRun) {
    for (const r of results) {
      if (r.status !== 'ready') continue;
      const m = await mapOnTerminal(db, {
        orgId, provider, externalUserId: r.employeeNo, userId: r.userId, clientId: r.clientId, actorUserId, actorRole, via: 'list',
      });
      r.status = m.status;
      if (m.status === 'conflict') r.message = `This number belongs to ${m.holder}.`;
    }
  }
  const count = (s) => results.filter((r) => r.status === s).length;
  return {
    results: results.map(({ userId: _u, clientId: _c, ...r }) => r),
    summary: { ready: count('ready'), mapped: count('mapped'), already: count('already'), problems: results.length - count('ready') - count('mapped') - count('already') },
  };
}

/** A gym day ("2026-12-22") as UTC instants [from, to). */
export function dayRange(from, to, tz) {
  const start = from ? localToUtcIso(`${from} 00:00:00`, tz) : null;
  let end = null;
  if (to) {
    const next = new Date(`${to}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    end = localToUtcIso(`${next.toISOString().slice(0, 10)} 00:00:00`, tz);
  }
  return { start, end };
}
