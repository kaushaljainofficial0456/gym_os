// ============================================================
// A DOOR SCAN IS A VISIT -- and the rest of Barbell reads visits from the
// `attendance` table (one row per member per gym day): the Attendance page,
// front-desk check-ins, dashboards, member history, follow-ups.
//
// This writes that same row. It is not a second attendance system: a member
// checked in at the desk and then scanning at the door is ONE visit, and
// whichever happens first creates the row.
//
// Called for every brand: ingest.js for a live scan, scan.js for one that is
// matched to its member later. Simulated (demo) scans never get here.
//
//   * the day is the GYM's day, from the time of the scan (not of arrival
//     here: a scan held offline overnight belongs to yesterday);
//   * staff have no client row, so nothing is written for them;
//   * idempotent, also between two servers: the id is derived from member
//     and day, so two concurrent scans cannot count one visit twice.
// ============================================================
import { dayKey } from '../../utils/time.js';

/**
 * Mark a member present on the day of a scan.
 *
 * overrideAbsent: a NEW arrival proves a member marked absent did come, so
 * it turns that mark around. A repeat, a redelivery or an old scan being
 * reconciled does not: staff may have corrected the day since.
 */
export async function markPresentFromScan(db, { orgId, clientId, occurredAt, tz, overrideAbsent = false }) {
  if (!clientId) return null;
  const date = dayKey(new Date(occurredAt), tz);
  if (overrideAbsent) {
    await db.run('UPDATE attendance SET present = 1 WHERE org_id = ? AND client_id = ? AND date = ? AND present = 0',
      [orgId, clientId, date]);
  }
  await db.run(
    `INSERT INTO attendance (id, org_id, client_id, date, present)
     SELECT ?, ?, ?, ?, 1
      WHERE NOT EXISTS (SELECT 1 FROM attendance WHERE org_id = ? AND client_id = ? AND date = ?)
     ON CONFLICT (id) DO NOTHING`,
    [`att_scan_${clientId}_${date}`, orgId, clientId, date, orgId, clientId, date]);
  return date;
}

export default { markPresentFromScan };
