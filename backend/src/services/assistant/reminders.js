// ============================================================
// OWNER ASSISTANT — sending reminders (the only write it can make).
//
// The chat endpoint never writes. It returns a DRAFT (ownerTools.js's
// proposeReminders); the owner reads it and presses Send, which calls
// this. Nothing in the draft is trusted here: the request carries only
// member ids and a reason, and every id is re-checked against THIS org
// and every message is re-composed from the member's current row -- a
// tampered request can at most remind this gym's own members, which the
// owner could do anyway.
//
// Delivery is what the rest of the app already does for an owner/coach
// message (routes/reports.js): an in-app notification that opens the
// member's Membership screen, plus a message in their thread, so they
// can reply. WhatsApp/SMS are not wired in this codebase (see the
// messages.channel column) -- when they are, this is the one place that
// needs a second channel.
//
// One reminder per member per reason per day. dedup_key is the same
// mechanism notificationGenerator.js uses, so a double tap -- or an
// owner asking twice in one morning -- cannot spam a member.
// ============================================================
import { id, now } from '../../ids.js';
import { track } from '../events.js';
import { REMINDER_GROUPS, reminderText, membersWhoOwe } from './ownerTools.js';

export const MAX_REMINDERS_PER_SEND = 200;

export async function sendMemberReminders(db, { orgId, senderId, reason, memberIds, today, gymName }) {
  if (!REMINDER_GROUPS.includes(reason)) return { ok: false, error: 'Unknown reminder type' };
  const ids = [...new Set((memberIds || []).map(String))].slice(0, MAX_REMINDERS_PER_SEND);
  if (!ids.length) return { ok: false, error: 'No members selected' };

  const inClause = ids.map(() => '?').join(',');
  const [members, subs] = await Promise.all([
    db.q(`SELECT c.id, c.user_id, u.name FROM clients c JOIN users u ON u.id = c.user_id
           WHERE c.org_id = ? AND c.id IN (${inClause})`, [orgId, ...ids]),
    db.q(`SELECT client_id, plan_name, amount, end_date, status, lifecycle_status, payment_status
            FROM subscriptions WHERE org_id = ? AND client_id IN (${inClause})
           ORDER BY end_date DESC`, [orgId, ...ids]),
  ]);
  // The member's current plan: a live row before a finished one, then
  // the latest -- same preference admin.js uses for "this membership".
  const live = (s) => s.status === 'active' && !['CANCELLED', 'EXPIRED', 'REFUNDED', 'TRANSFERRED'].includes(s.lifecycle_status);
  const subBy = new Map();
  for (const s of subs) {
    const cur = subBy.get(s.client_id);
    if (!cur || (!live(cur) && live(s))) subBy.set(s.client_id, s);
  }

  // A payment reminder names what is STILL owed, which is what the owner saw
  // in the draft -- the plan's full price would ask a part-paid member to
  // pay twice.
  const owedBy = reason === 'dues'
    ? new Map((await membersWhoOwe(db, { orgId, today, clientIds: ids })).rows.map((r) => [r.client_id, r])) : null;

  const sent = [];
  const skipped = [];
  for (const m of members) {
    const s = subBy.get(m.id);
    if (s && ['PAUSED', 'SUSPENDED'].includes(s.lifecycle_status)) {
      skipped.push({ name: m.name, why: `membership is ${s.lifecycle_status.toLowerCase()}` });
      continue;
    }
    const due = owedBy?.get(m.id);
    if (owedBy && !due) { skipped.push({ name: m.name, why: 'nothing left to pay' }); continue; }
    const dedupKey = `owner_reminder:${reason}:${m.id}:${today}`;
    const already = await db.q1('SELECT id FROM notifications WHERE user_id = ? AND dedup_key = ?', [m.user_id, dedupKey]);
    if (already) { skipped.push({ name: m.name, why: 'already reminded today' }); continue; }
    const text = reminderText(reason, { name: m.name, plan: due ? due.plan_name : s?.plan_name, endDate: s?.end_date, amount: due ? due.amount : s?.amount, gymName });
    const at = now();
    await db.run(
      `INSERT INTO notifications (id, org_id, user_id, client_id, type, title, body, data_json, dedup_key, read, created_at)
       VALUES (?, ?, ?, ?, 'membership_reminder', ?, ?, ?, ?, 0, ?)`,
      [id('ntf'), orgId, m.user_id, m.id, text.title, text.body,
        JSON.stringify({ link: '/app/client/membership', reason }), dedupKey, at]);
    await db.run(
      `INSERT INTO messages (id, org_id, from_user, to_user, client_id, type, body, channel, read, created_at)
       VALUES (?, ?, ?, ?, ?, 'message', ?, 'inapp', 0, ?)`,
      [id('msg'), orgId, senderId, m.user_id, m.id, text.body, at]);
    sent.push(m.name);
  }
  const notFound = ids.length - members.length;
  // Counts only -- never names or message text in the event log.
  await track(db, { type: 'assistant_reminders_sent', orgId, userId: senderId, data: { reason, sent: sent.length, skipped: skipped.length, notFound } }).catch(() => {});
  return { ok: true, sent: sent.length, sentNames: sent.slice(0, 10), skipped, notFound };
}
