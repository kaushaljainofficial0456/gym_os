// ============================================================
// AI COMMUNICATION -- RECONCILIATION ITEMS (followup_reconciliations).
//
// One row per contact whose charge is not certain. The engine opens it the
// moment it cannot settle a contact for sure, and every step after that is
// appended to its events -- so the founder sees each unresolved contact on
// its own (never "five or more"), with what it may owe, and how it ended.
//
//   lookup_failed      asking the provider for the result failed (retried)
//   result_missing     the provider had no result yet, or no record (one
//                      "not found" is never proof that nothing happened)
//   unknown_outcome    the place-call / send request may or may not have gone
//                      through (a timeout after sending, a 5xx, an accepted
//                      request with no reference): never retried automatically
//   duration_missing   the call connected but its length was never reported
//   duration_rejected  the reported length is longer than the call was
//                      allowed to run: nothing charged automatically
//   mismatch           a result that does not belong to its job: never billed
//
// WHILE AN ITEM IS OPEN the contact's hold is kept and the sweep asks the
// provider again on a bounded backoff (5, 10, 20 ... at most 120 minutes).
// After the RECONCILIATION WINDOW the hold is given back -- released, not
// "nothing owed" -- and the item stays open: a late result is still settled,
// exactly once, through wallet.settleLate. Automatic look-ups stop after
// FOLLOWUP_RECON_MAX_HOURS; the item then waits for the founder, who can
// charge (never above the contact's authorised maximum) or write it off.
//
//   FOLLOWUP_RECON_WINDOW_HOURS       hold kept while the result is unknown (default 6)
//   FOLLOWUP_RECON_MAX_HOURS          automatic look-ups stop (default 72)
//   FOLLOWUP_LOOKUP_CONSISTENCY_MIN   "not found" means nothing before this (default 30)
//   FOLLOWUP_DURATION_GRACE_SECS      a reported length may exceed the limit by this
//                                     much before it is rejected (default 30)
// ============================================================
import { id } from '../../ids.js';

export const RECON_KINDS = ['lookup_failed', 'result_missing', 'unknown_outcome', 'duration_rejected', 'duration_missing', 'mismatch'];

const envNum = (k, dflt, lo, hi) => {
  const raw = process.env[k];
  const n = raw === undefined || String(raw).trim() === '' ? NaN : Number(raw);
  // Zero is a real setting where the range allows it (no duration grace).
  return Number.isFinite(n) && (n > 0 || (n === 0 && lo === 0)) ? Math.min(hi, Math.max(lo, n)) : dflt;
};

/** The reconciliation policy, read from the environment each time (tests change it). */
export function reconConfig() {
  return {
    windowMs: envNum('FOLLOWUP_RECON_WINDOW_HOURS', 6, 1, 72) * 3600_000,
    maxMs: envNum('FOLLOWUP_RECON_MAX_HOURS', 72, 6, 720) * 3600_000,
    consistencyMs: envNum('FOLLOWUP_LOOKUP_CONSISTENCY_MIN', 30, 5, 720) * 60_000,
    graceSecs: Math.round(envNum('FOLLOWUP_DURATION_GRACE_SECS', 30, 0, 600)),
    notFoundChecks: 2,
  };
}

/** The wait before the n-th look-up: 5, 10, 20, 40, 80, then every 120 minutes. */
export const backoffMs = (attempts) => Math.min(120 * 60_000, 5 * 60_000 * 2 ** Math.max(0, Number(attempts) - 1));

/**
 * What may be billed for a reported length. Missing or nonsense: not billable
 * (the caller must not settle it at zero). Longer than the authorised maximum
 * plus a small grace: rejected -- impossible, so nothing is charged
 * automatically. Otherwise the billable length, capped at the maximum.
 */
export function billableDuration(raw, maxSecs, graceSecs = reconConfig().graceSecs) {
  if (raw === null || raw === undefined || raw === '') return { ok: false, reason: 'missing', raw: null };
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return { ok: false, reason: 'missing', raw: null };
  const secs = Math.round(n);
  const max = Number(maxSecs) > 0 ? Number(maxSecs) : null;
  if (max !== null && secs > max + graceSecs) return { ok: false, reason: 'impossible', raw: secs };
  return { ok: true, raw: secs, billable: max === null ? secs : Math.min(secs, max), capped: max !== null && secs > max };
}

const parse = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const iso = (ms) => new Date(ms).toISOString();
const isUnique = (e) => /UNIQUE|duplicate/i.test(String(e?.message || ''));
const clip = (s, n = 300) => (s === null || s === undefined ? null : String(s).slice(0, n));

export const itemFor = (db, jobId) => db.q1('SELECT * FROM followup_reconciliations WHERE job_id = ?', [jobId]);

function withEvent(eventsJson, event, atIso) {
  const list = parse(eventsJson, []);
  if (event) list.push({ at: atIso, ...event });
  return JSON.stringify(list.slice(-40));
}

/**
 * Open the item for a contact, or record a new problem on the one it has.
 * A settled (resolved / written off) item is reopened only with `reopen`
 * (the same contact placed again after it was found never to have been).
 * `look` counts a provider look-up and schedules the next one on the backoff;
 * `miss` counts one that found nothing. Returns the item.
 */
export async function openItem(db, job, {
  kind, error = null, event = null, at = Date.now(), look = false, miss = false, nextCheckAt, rawSecs, billableSecs,
  est = null, lookup = null, reopen = false, providerRef,
} = {}) {
  const ts = iso(at);
  let cur = await itemFor(db, job.id);
  if (!cur) {
    try {
      await db.run(
        `INSERT INTO followup_reconciliations (id, org_id, job_id, channel, provider, provider_ref, kind, status, attempts, misses, next_check_at, last_error,
           raw_duration_secs, billable_secs, est_units, est_charge_inr, est_cost_inr, lookup_json, events_json, opened_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id('frc'), job.org_id, job.id, job.channel, job.provider || null, providerRef ?? job.provider_ref ?? null, kind,
          look ? 1 : 0, miss ? 1 : 0, nextCheckAt !== undefined ? nextCheckAt : iso(at + backoffMs(1)), clip(error),
          rawSecs ?? null, billableSecs ?? null, est?.units ?? null, est?.charge ?? null, est?.cost ?? null,
          lookup ? JSON.stringify(lookup) : null, withEvent(null, { type: 'opened', kind, ...(event || {}), ...(error ? { detail: clip(error, 200) } : {}) }, ts), ts, ts]);
      return itemFor(db, job.id);
    } catch (e) {
      if (!isUnique(e)) throw e;
      cur = await itemFor(db, job.id);
    }
  }
  if (cur.status !== 'open' && !reopen) {
    await db.run('UPDATE followup_reconciliations SET events_json = ?, updated_at = ? WHERE id = ?',
      [withEvent(cur.events_json, { type: event?.type || kind, note: 'after it was settled', ...(error ? { detail: clip(error, 200) } : {}) }, ts), ts, cur.id]);
    return itemFor(db, job.id);
  }
  const attempts = Number(cur.attempts || 0) + (look ? 1 : 0);
  const patch = {
    kind: kind || cur.kind,
    status: 'open',
    attempts,
    misses: miss ? Number(cur.misses || 0) + 1 : (look ? 0 : Number(cur.misses || 0)),
    next_check_at: nextCheckAt !== undefined ? nextCheckAt : (look ? iso(at + backoffMs(attempts)) : cur.next_check_at),
    last_error: error !== null ? clip(error) : cur.last_error,
    provider: job.provider || cur.provider,
    provider_ref: providerRef ?? job.provider_ref ?? cur.provider_ref,
    events_json: withEvent(cur.events_json, event || (kind !== cur.kind || error ? { type: kind, ...(error ? { detail: clip(error, 200) } : {}) } : null), ts),
    ...(rawSecs !== undefined ? { raw_duration_secs: rawSecs } : {}),
    ...(billableSecs !== undefined ? { billable_secs: billableSecs } : {}),
    ...(est ? { est_units: est.units, est_charge_inr: est.charge, est_cost_inr: est.cost } : {}),
    ...(lookup ? { lookup_json: JSON.stringify({ ...parse(cur.lookup_json, {}), ...lookup }) } : {}),
    ...(reopen && cur.status !== 'open' ? { resolution: null, resolved_by: null, resolved_at: null, hold_released_at: null, opened_at: ts } : {}),
  };
  const keys = Object.keys(patch);
  await db.run(`UPDATE followup_reconciliations SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, [...keys.map((k) => patch[k]), ts, cur.id]);
  return itemFor(db, job.id);
}

/** Record something on an item without changing what it is about. No-op when there is none. */
export async function noteItem(db, jobId, event, { at = Date.now(), patch = {} } = {}) {
  const cur = await itemFor(db, jobId);
  if (!cur) return null;
  const ts = iso(at);
  const all = { ...patch, events_json: withEvent(cur.events_json, event, ts) };
  const keys = Object.keys(all);
  await db.run(`UPDATE followup_reconciliations SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, [...keys.map((k) => all[k]), ts, cur.id]);
  return itemFor(db, jobId);
}

/**
 * Close an open item. True only for the caller that closed it, so two
 * deliveries of the same late result cannot both act on it.
 */
export async function resolveItem(db, jobId, { status = 'resolved', resolution, by = null, event = null, at = Date.now() } = {}) {
  const cur = await itemFor(db, jobId);
  if (!cur || cur.status !== 'open') return false;
  const ts = iso(at);
  const r = await db.run(
    `UPDATE followup_reconciliations SET status = ?, resolution = ?, resolved_by = ?, resolved_at = ?, next_check_at = NULL, events_json = ?, updated_at = ?
      WHERE id = ? AND status = 'open'`,
    [status, clip(resolution, 200), by, ts, withEvent(cur.events_json, { type: status, resolution: clip(resolution, 200), ...(event || {}) }, ts), ts, cur.id]);
  return r.changes === 1;
}

/**
 * Undo a resolveItem whose follow-up action failed (the founder's charge
 * threw): the item is open again, its hold state and history kept, and it
 * waits for a person (no automatic look-up is scheduled).
 */
export async function restoreItem(db, jobId, event, { at = Date.now() } = {}) {
  const cur = await itemFor(db, jobId);
  if (!cur || cur.status === 'open') return false;
  const ts = iso(at);
  await db.run(`UPDATE followup_reconciliations SET status = 'open', resolution = NULL, resolved_by = NULL, resolved_at = NULL, events_json = ?, updated_at = ? WHERE id = ?`,
    [withEvent(cur.events_json, event, ts), ts, cur.id]);
  return true;
}

/** Items still waiting, oldest first, with the gym's name. For the founder only. */
export async function listItems(db, { status = 'open', orgId = null, itemId = null, limit = 200 } = {}) {
  const where = [];
  const params = [];
  if (status !== 'all') { where.push('r.status = ?'); params.push(status); }
  if (orgId) { where.push('r.org_id = ?'); params.push(orgId); }
  if (itemId) { where.push('r.id = ?'); params.push(itemId); }
  const rows = await db.q(
    `SELECT r.*, o.name AS gym_name, j.status AS job_status, j.unit AS unit, j.units AS units_charged, j.units_held AS units_held,
            j.duration_secs AS job_duration_secs, j.max_secs AS max_secs, j.segments AS segments, j.dialed_at AS dialed_at, j.is_test AS is_test,
            (SELECT SUM(-l.delta) FROM followup_ledger l WHERE l.job_id = r.job_id AND l.reason = 'usage') AS units_used
       FROM followup_reconciliations r
       LEFT JOIN organizations o ON o.id = r.org_id
       LEFT JOIN followup_jobs j ON j.id = r.job_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY r.opened_at LIMIT ?`, [...params, Math.min(500, Math.max(1, Number(limit) || 200))]);
  return rows.map((r) => ({
    ...r, events: parse(r.events_json, []), events_json: undefined, lookup_json: undefined,
    attempts: Number(r.attempts || 0), misses: Number(r.misses || 0), lookups_stopped: r.status === 'open' && !r.next_check_at,
  }));
}

