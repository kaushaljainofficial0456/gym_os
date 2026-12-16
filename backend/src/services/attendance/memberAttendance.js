// Member attendance: one row per member per gym per day.
//
// Three paths mark a member present for a day: the front-desk check-in
// (routes/manager.js), QR check-in (services/checkins/checkins.js) and the
// owner's attendance screen (routes/admin.js). Each used to read "is there a
// row for today?" and then insert one, so two of them racing (a desk click
// while the member scans their code) could both see nothing and both insert.
//
// markMemberAttendance closes that race in two layers, inside the caller's
// transaction:
//   1. PostgreSQL: the member's clients row is locked FOR UPDATE first, so
//      writers for the same member queue up and the second one sees the
//      first one's row. (SQLite runs one write transaction at a time.)
//   2. The insert is ON CONFLICT DO NOTHING, and init-db adds a unique index
//      on (org_id, client_id, date) wherever existing data allows it
//      (scripts/lib/gymOperationsSchema.js). With the index in place a
//      duplicate is impossible even for a writer that skips step 1.
//
// Returns { already, created }: already = the member was already marked
// present for that day (nothing changed).

import { id } from '../../ids.js';

const pg = (q) => q.driver === 'postgres';

/** Lock the member row for the rest of the transaction (PostgreSQL). */
export async function lockMemberRow(tx, orgId, clientId) {
  if (pg(tx)) await tx.q1('SELECT id FROM clients WHERE id = ? AND org_id = ? FOR UPDATE', [clientId, orgId]);
}

/**
 * Set a member's attendance for a day. `present` defaults to true. Must run
 * inside a transaction (db.tx / orgWrite) so the lock holds until commit.
 */
export async function markMemberAttendance(tx, { orgId, clientId, day, present = true }) {
  const want = present ? 1 : 0;
  await lockMemberRow(tx, orgId, clientId);
  const prior = await tx.q1('SELECT id, present FROM attendance WHERE org_id = ? AND client_id = ? AND date = ? ORDER BY id LIMIT 1', [orgId, clientId, day]);
  if (prior) {
    if (Number(prior.present) === want) return { already: true, created: false };
    await tx.run('UPDATE attendance SET present = ? WHERE id = ?', [want, prior.id]);
    return { already: false, created: false };
  }
  const res = await tx.run(
    'INSERT INTO attendance (id, org_id, client_id, date, present) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING',
    [id('att'), orgId, clientId, day, want]);
  if (res.changes > 0) return { already: false, created: true };
  // Another writer got there first (only possible without the lock, i.e.
  // the unique index caught it): take its row as the answer.
  const won = await tx.q1('SELECT id, present FROM attendance WHERE org_id = ? AND client_id = ? AND date = ? LIMIT 1', [orgId, clientId, day]);
  if (won && Number(won.present) !== want) await tx.run('UPDATE attendance SET present = ? WHERE id = ?', [want, won.id]);
  return { already: !!won && Number(won.present) === want, created: false };
}
