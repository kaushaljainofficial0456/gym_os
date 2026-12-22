// ============================================================
// SETTING UP A GYM ON BARBELL -- the installation checklist.
//
// One list, in the order a gym actually starts: who you are, where you
// are, what you sell, who works here, who your members are, how they get
// in, how they pay, how you reach them, then launch.
//
// NEVER ASKS THE SAME THING TWICE. Each step is DONE because the data is
// already there (a plan exists, a trainer joined, members were imported),
// read live from the same tables the rest of Barbell uses -- not a copy the
// wizard keeps. The only thing stored (gym_setup_progress) is what the
// owner decided by hand: "skip this for now", or "this is done" for steps
// with nothing to detect (attendance rules, notifications). So save and
// resume is simply coming back: every step reflects the gym as it is.
//
// A gym can launch with optional steps incomplete. Required steps are the
// ones a front desk cannot work without: the gym's details and a plan.
// ============================================================
import { now } from '../../ids.js';

export const STEPS = [
  { key: 'gym', title: 'Gym details', required: true, why: 'Name, address and phone on receipts and invites.' },
  { key: 'branch', title: 'Location', required: false, why: 'Only needed if you run more than one branch.' },
  { key: 'plans', title: 'Membership plans', required: true, why: 'Monthly, quarterly, annual -- the prices you sell.' },
  { key: 'trainers', title: 'Trainers', required: false, why: 'Trainers join with your gym QR and see their members.' },
  { key: 'staff', title: 'Managers and receptionists', required: false, why: 'Front-desk logins with only the permissions you give.' },
  { key: 'members', title: 'Your existing members', required: false, why: 'Import your member list with their current expiry dates.' },
  { key: 'attendance', title: 'Check-in', required: false, why: 'Desk check-in works now; add a QR or a door device later.' },
  { key: 'payments', title: 'Payments', required: false, why: 'Cash, UPI and card at the desk work now; online payments need a payout account.' },
  { key: 'notifications', title: 'Member messages', required: false, why: 'Invites and receipts by email; reminders on WhatsApp from the desk.' },
  { key: 'launch', title: 'Review and launch', required: true, why: 'Check what is left and start using Barbell.' },
];
export const STEP_KEYS = new Set(STEPS.map((s) => s.key));

const count = async (q, sql, params) => Number((await q.q1(sql, params).catch(() => null))?.n || 0);

export async function computeSetup(q, orgId) {
  const [org, settings, branches, plans, trainers, staff, members, imported, payouts, saved] = await Promise.all([
    q.q1('SELECT name FROM organizations WHERE id = ?', [orgId]),
    q.q1('SELECT * FROM gym_settings WHERE org_id = ?', [orgId]).catch(() => null),
    count(q, `SELECT COUNT(*) AS n FROM branches WHERE org_id = ? AND status = 'ACTIVE'`, [orgId]),
    count(q, `SELECT COUNT(*) AS n FROM packages WHERE org_id = ? AND LOWER(COALESCE(status, 'active')) <> 'archived'`, [orgId]),
    count(q, `SELECT COUNT(*) AS n FROM users WHERE org_id = ? AND role = 'TRAINER' AND active = 1`, [orgId]),
    count(q, `SELECT COUNT(*) AS n FROM gym_memberships WHERE org_id = ? AND role = 'MANAGER'`, [orgId]),
    count(q, 'SELECT COUNT(*) AS n FROM clients WHERE org_id = ?', [orgId]),
    count(q, 'SELECT COUNT(*) AS n FROM clients WHERE org_id = ? AND import_row_id IS NOT NULL', [orgId]),
    count(q, `SELECT COUNT(*) AS n FROM payment_accounts WHERE org_id = ?`, [orgId]),
    q.q('SELECT step, state, updated_at FROM gym_setup_progress WHERE org_id = ?', [orgId]),
  ]);
  const manual = new Map(saved.map((s) => [s.step, s]));
  const hasDetails = !!(org?.name && settings && (settings.address || settings.city || settings.contact_phone));
  const detected = {
    gym: hasDetails ? 'Gym name and contact details are set.' : null,
    branch: branches ? `${branches} location${branches === 1 ? '' : 's'}.` : null,
    plans: plans ? `${plans} plan${plans === 1 ? '' : 's'} ready to sell.` : null,
    trainers: trainers ? `${trainers} trainer${trainers === 1 ? '' : 's'} joined.` : null,
    staff: staff ? `${staff} manager or receptionist account${staff === 1 ? '' : 's'}.` : null,
    members: members ? `${members.toLocaleString('en-IN')} member${members === 1 ? '' : 's'}${imported ? `, ${imported.toLocaleString('en-IN')} imported` : ''}.` : null,
    attendance: null,
    payments: payouts ? 'Online payments are connected.' : null,
    notifications: null,
    launch: null,
  };
  const steps = STEPS.map((s) => {
    const m = manual.get(s.key);
    const state = detected[s.key] ? 'DONE' : m?.state || 'TODO';
    return { ...s, state, detail: detected[s.key] || (m?.state === 'DONE' ? 'Marked as done.' : m?.state === 'SKIPPED' ? 'Skipped for now. You can come back any time.' : null), updatedAt: m?.updated_at || null };
  });
  const launched = manual.get('launch')?.state === 'DONE';
  const work = steps.filter((s) => s.key !== 'launch');
  const done = work.filter((s) => s.state === 'DONE').length;
  const blocking = work.filter((s) => s.required && s.state !== 'DONE').map((s) => s.key);
  return {
    steps, launched, launchedAt: launched ? manual.get('launch').updated_at : null,
    progress: { done, total: work.length, remaining: work.filter((s) => s.state === 'TODO').map((s) => s.key) },
    canLaunch: blocking.length === 0, blocking,
    counts: { plans, trainers, staff, members, imported, branches },
  };
}

export async function saveStep(db, { orgId, step, state, userId }) {
  if (state === 'TODO') {
    await db.run('DELETE FROM gym_setup_progress WHERE org_id = ? AND step = ?', [orgId, step]);
    return;
  }
  await db.run(
    `INSERT INTO gym_setup_progress (org_id, step, state, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (org_id, step) DO UPDATE SET state = excluded.state, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    [orgId, step, state, userId, now()]);
}
