// ============================================================
// JARVIS PERSISTENCE -- conversations, messages, pending runs and the audit
// trail. Every read is filtered by org AND user: an owner sees only their
// own conversations, in their own gym.
// ============================================================
import { id, now } from '../../ids.js';

const parse = (s, d = null) => { if (s == null || s === '') return d; try { return JSON.parse(s); } catch { return d; } };
const str = (v) => (v == null ? null : JSON.stringify(v));

export async function getConversation(db, { orgId, userId, conversationId }) {
  if (!conversationId) return null;
  const row = await db.q1('SELECT * FROM jarvis_conversations WHERE id = ? AND org_id = ? AND user_id = ?', [conversationId, orgId, userId]);
  return row ? { ...row, context: parse(row.context_json, {}) || {} } : null;
}

export async function createConversation(db, { orgId, userId, title }) {
  const ts = now();
  const conv = { id: id('jvc'), org_id: orgId, user_id: userId, title: (title || 'Conversation').slice(0, 80), context: {}, created_at: ts, updated_at: ts };
  await db.run(
    `INSERT INTO jarvis_conversations (id, org_id, user_id, title, context_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [conv.id, orgId, userId, conv.title, '{}', ts, ts]);
  return conv;
}

export async function saveContext(db, conv) {
  // Context holds ids and display labels of the last results (for "them",
  // "her"), and a half-filled step waiting for one missing value. Bounded so
  // a long list can never bloat the row.
  const ctx = { ...(conv.context || {}) };
  if (ctx.lastList?.items?.length > 200) ctx.lastList = { ...ctx.lastList, items: ctx.lastList.items.slice(0, 200) };
  await db.run('UPDATE jarvis_conversations SET context_json = ?, updated_at = ? WHERE id = ? AND org_id = ?', [JSON.stringify(ctx), now(), conv.id, conv.org_id]);
}

export async function addMessage(db, conv, { role, text, data }) {
  const mid = id('jvm');
  await db.run(
    `INSERT INTO jarvis_messages (id, conversation_id, org_id, user_id, role, text, data_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [mid, conv.id, conv.org_id, conv.user_id, role, String(text || '').slice(0, 4000), str(data), now()]);
  return mid;
}

export async function listConversations(db, { orgId, userId, limit = 30 }) {
  const rows = await db.q(
    `SELECT id, title, created_at, updated_at FROM jarvis_conversations WHERE org_id = ? AND user_id = ? ORDER BY updated_at DESC LIMIT ?`,
    [orgId, userId, limit]);
  return rows.map((r) => ({ id: r.id, title: r.title, createdAt: r.created_at, updatedAt: r.updated_at }));
}

export async function listMessages(db, conv, { limit = 100 } = {}) {
  const rows = await db.q(
    `SELECT * FROM (SELECT * FROM jarvis_messages WHERE conversation_id = ? AND org_id = ? ORDER BY created_at DESC, id DESC LIMIT ?) m ORDER BY created_at ASC, id ASC`,
    [conv.id, conv.org_id, limit]);
  return rows.map((r) => ({ id: r.id, role: r.role, text: r.text, data: parse(r.data_json), createdAt: r.created_at }));
}

export async function deleteConversation(db, { orgId, userId, conversationId }) {
  const res = await db.run('DELETE FROM jarvis_conversations WHERE id = ? AND org_id = ? AND user_id = ?', [conversationId, orgId, userId]);
  return res.changes > 0;
}

/* ─────────────── pending runs ─────────────── */

export async function createRun(db, conv, { plan, preview, ttlMin }) {
  const rid = id('jvr');
  const ts = new Date();
  const expires = new Date(ts.getTime() + ttlMin * 60_000).toISOString();
  await db.run(
    `INSERT INTO jarvis_runs (id, conversation_id, org_id, user_id, status, plan_json, preview_json, created_at, expires_at)
     VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
    [rid, conv.id, conv.org_id, conv.user_id, JSON.stringify(plan), str(preview), ts.toISOString(), expires]);
  return { id: rid, expiresAt: expires };
}

export async function getRun(db, { orgId, userId, runId }) {
  const row = await db.q1('SELECT * FROM jarvis_runs WHERE id = ? AND org_id = ? AND user_id = ?', [runId, orgId, userId]);
  return row ? { ...row, plan: parse(row.plan_json, null), preview: parse(row.preview_json, null) } : null;
}

/**
 * pending -> confirmed|cancelled, at most once. A single conditional UPDATE:
 * two taps, two tabs or a retried request can only win once.
 */
export async function decideRun(db, run, decision) {
  const next = decision === 'confirm' ? 'confirmed' : 'cancelled';
  const res = await db.run(
    `UPDATE jarvis_runs SET status = ?, decided_at = ? WHERE id = ? AND org_id = ? AND user_id = ? AND status = 'pending' AND expires_at > ?`,
    [next, now(), run.id, run.org_id, run.user_id, now()]);
  return res.changes === 1;
}

export async function finishRun(db, run, { status, result }) {
  await db.run('UPDATE jarvis_runs SET status = ?, result_json = ? WHERE id = ? AND org_id = ?', [status, str(result), run.id, run.org_id]);
}

// A confirmed run is executing: result_json is unused until finishRun
// writes the outcome, so it carries the owner's stop request meanwhile
// (no new status value -- the table's CHECK constraint stays as shipped).
export async function requestRunStop(db, run) {
  await db.run(`UPDATE jarvis_runs SET result_json = ? WHERE id = ? AND org_id = ? AND user_id = ? AND status = 'confirmed'`, [JSON.stringify({ stop: true }), run.id, run.org_id, run.user_id]);
}

export async function runStopRequested(db, { orgId, runId }) {
  const row = await db.q1(`SELECT result_json FROM jarvis_runs WHERE id = ? AND org_id = ? AND status = 'confirmed'`, [runId, orgId]);
  return !!parse(row?.result_json, null)?.stop;
}

export async function expireStaleRuns(db, { orgId, userId }) {
  await db.run(`UPDATE jarvis_runs SET status = 'expired' WHERE org_id = ? AND user_id = ? AND status = 'pending' AND expires_at <= ?`, [orgId, userId, now()]);
}

/** Pending runs of this conversation are superseded by a new request. */
export async function cancelOpenRuns(db, conv) {
  await db.run(`UPDATE jarvis_runs SET status = 'cancelled', decided_at = ? WHERE conversation_id = ? AND org_id = ? AND status = 'pending'`, [now(), conv.id, conv.org_id]);
}

/* ─────────────── audit ─────────────── */

/** Parameters are stored as ids, enums and numbers only -- never a member's
 *  free text and never a credential. */
export function auditParams(params) {
  const out = {};
  for (const [k, v] of Object.entries(params || {})) {
    if (v == null) continue;
    if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'string') out[k] = v.length > 120 ? `${v.slice(0, 117)}...` : v;
    else if (Array.isArray(v)) out[k] = v.slice(0, 50).map((x) => (typeof x === 'object' ? x?.id ?? null : x));
    else if (typeof v === 'object' && v.id) out[k] = v.id;
  }
  return out;
}

export async function writeAudit(db, row) {
  const aid = id('jva');
  await db.run(
    `INSERT INTO jarvis_audit (id, org_id, user_id, conversation_id, run_id, action_id, risk, params_json, confirmation, status, result_json, error, brain, duration_ms, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [aid, row.orgId, row.userId || null, row.conversationId || null, row.runId || null, row.actionId, row.risk, str(auditParams(row.params)),
      row.confirmation || 'none', row.status, str(row.result), row.error ? String(row.error).slice(0, 500) : null, row.brain || null,
      row.durationMs ?? null, now()]);
  return aid;
}

export async function getAudit(db, { orgId, auditId }) {
  const row = await db.q1('SELECT * FROM jarvis_audit WHERE id = ? AND org_id = ?', [auditId, orgId]);
  return row ? { ...row, params: parse(row.params_json, {}), result: parse(row.result_json, null) } : null;
}

export async function markAudit(db, { orgId, auditId, status }) {
  await db.run('UPDATE jarvis_audit SET status = ? WHERE id = ? AND org_id = ?', [status, auditId, orgId]);
}

export async function listAudit(db, { orgId, limit = 100 }) {
  const rows = await db.q(
    `SELECT a.*, u.name AS user_name FROM jarvis_audit a LEFT JOIN users u ON u.id = a.user_id WHERE a.org_id = ? ORDER BY a.created_at DESC LIMIT ?`,
    [orgId, limit]);
  return rows.map((r) => ({
    id: r.id, actionId: r.action_id, risk: r.risk, status: r.status, confirmation: r.confirmation, error: r.error,
    params: parse(r.params_json, {}), user: r.user_name || null, brain: r.brain, durationMs: r.duration_ms, at: r.created_at,
  }));
}
