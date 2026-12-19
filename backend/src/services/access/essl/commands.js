// ============================================================
// DEVICE COMMAND QUEUE — what Barbell asked an access system to do to one
// person, and how far it is known to have got.
//
//   REQUESTED     decided, not yet accepted by the provider
//   SENT          the provider accepted it (eBioServerNew answered success)
//   ACKNOWLEDGED  the provider confirmed the DEVICE applied it
//   FAILED        refused, or the retry budget ran out (dead letter; an
//                 owner can retry it by hand)
//   EXPIRED       could not be sent while it was still worth sending
//   SUPERSEDED    a newer decision replaced it before it went out
//   CANCELLED     an owner stopped it
//
// SENT IS NOT ACKNOWLEDGED. eBioServerNew's documented API has no way to
// ask whether a block reached the terminal, so its commands stop at SENT
// and the owner is told exactly that. Nothing here, and nothing in the UI
// built on it, says "access disabled" on the strength of SENT.
//
// NEVER THE SAME COMMAND TWICE. A command is only created when the latest
// one for that person, device and kind says something different; the
// idempotency key includes the id of that latest command, so two
// evaluations racing to create the same one collide on the unique index
// instead of both going out. A FAILED command is not re-issued
// automatically -- re-sending a refused block every tick is how a gym's
// eBioServer gets hammered -- it waits for an owner's retry.
//
// RETRIES with exponential backoff (1, 2, 4, 8 minutes) for failures that
// look transient (network, timeout, 5xx); a refusal is final at once.
// ============================================================
import { randomUUID } from 'node:crypto';
import { getProvider } from '../providers/index.js';
import { writeAudit } from '../audit.js';
import { providerTrafficAllowed } from './feature.js';

export const COMMAND_TTL_MS = 24 * 3600_000;
export const BACKOFF_BASE_MS = 60_000;
export const MAX_ATTEMPTS = 5;

const iso = (ms) => new Date(ms).toISOString();
const safeParse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
const ACCESS_OPS = ['BLOCK', 'UNBLOCK'];
const LIVE = ['REQUESTED', 'SENT', 'ACKNOWLEDGED', 'FAILED'];

export function backoffMs(attempt) {
  return BACKOFF_BASE_MS * 2 ** Math.max(0, attempt - 1);
}

async function latestFor(db, { orgId, providerId, mappingId, deviceId, ops }) {
  return db.q1(
    `SELECT * FROM access_device_commands
      WHERE org_id = ? AND provider_id = ? AND mapping_id = ?
        AND (device_id = ? OR (device_id IS NULL AND CAST(? AS TEXT) IS NULL))
        AND operation IN (${ops.map(() => '?').join(',')})
      ORDER BY created_at DESC, id DESC LIMIT 1`,
    [orgId, providerId, mappingId, deviceId, deviceId, ...ops]);
}

/**
 * Make sure the latest command for this person / device / kind says
 * `operation` (with `payload`). Returns { command, created }.
 */
export async function ensureCommand(db, {
  orgId, providerId, deviceId = null, mappingId, externalUserId, operation, payload = null, actorUserId = null, now = Date.now(),
}) {
  const ops = operation === 'SET_VALIDITY' ? ['SET_VALIDITY'] : ACCESS_OPS;
  const latest = await latestFor(db, { orgId, providerId, mappingId, deviceId, ops });
  const sig = payload ? JSON.stringify(payload) : '';
  if (latest && latest.operation === operation && LIVE.includes(latest.status)
      && (operation !== 'SET_VALIDITY' || (latest.payload_json || '') === sig)) {
    return { command: latest, created: false };
  }
  // Anything still waiting to go out that says something DIFFERENT is
  // replaced. (Not an identical one: a concurrent evaluation may have just
  // queued exactly this, and superseding it would delay the command a tick.)
  await db.run(
    `UPDATE access_device_commands SET status = 'SUPERSEDED', updated_at = ?
      WHERE org_id = ? AND provider_id = ? AND mapping_id = ? AND (device_id = ? OR (device_id IS NULL AND CAST(? AS TEXT) IS NULL))
        AND operation IN (${ops.map(() => '?').join(',')}) AND status = 'REQUESTED'
        AND NOT (operation = ? AND COALESCE(payload_json, '') = ?)`,
    [iso(now), orgId, providerId, mappingId, deviceId, deviceId, ...ops, operation, sig]);
  const key = `${providerId}:${mappingId}:${deviceId || '-'}:${operation}:${sig}:after:${latest?.id || 'none'}`;
  const id = randomUUID();
  // Strictly after the command it follows, so "latest" is never a tie --
  // even for two decisions inside one millisecond.
  const createdMs = latest ? Math.max(now, Date.parse(latest.created_at) + 1) : now;
  try {
    await db.run(
      `INSERT INTO access_device_commands (id, org_id, provider_id, device_id, mapping_id, external_user_id, operation, payload_json,
         idempotency_key, status, attempts, max_attempts, next_attempt_at, expires_at, requested_by, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,'REQUESTED',0,?,?,?,?,?,?)`,
      [id, orgId, providerId, deviceId, mappingId, String(externalUserId), operation, sig || null, key, MAX_ATTEMPTS,
        iso(now), iso(now + COMMAND_TTL_MS), actorUserId, iso(createdMs), iso(now)]);
  } catch (e) {
    if (!/UNIQUE|duplicate key/i.test(String(e?.message || ''))) throw e;
    const existing = await db.q1('SELECT * FROM access_device_commands WHERE org_id = ? AND idempotency_key = ?', [orgId, key]);
    return { command: existing, created: false };
  }
  return { command: await db.q1('SELECT * FROM access_device_commands WHERE id = ?', [id]), created: true };
}

/**
 * Try to send one REQUESTED command. Claims it first (a conditional
 * update on the attempt counter), so two ticks cannot send it twice.
 */
export async function dispatchCommand(db, cmd, { now = Date.now() } = {}) {
  if (cmd.status !== 'REQUESTED') return cmd;
  if (cmd.next_attempt_at && Date.parse(cmd.next_attempt_at) > now) return cmd;
  if (Date.parse(cmd.expires_at) <= now) {
    await db.run("UPDATE access_device_commands SET status = 'EXPIRED', updated_at = ? WHERE id = ? AND status = 'REQUESTED'", [iso(now), cmd.id]);
    return db.q1('SELECT * FROM access_device_commands WHERE id = ?', [cmd.id]);
  }
  const provider = await db.q1('SELECT * FROM access_providers WHERE id = ? AND org_id = ?', [cmd.provider_id, cmd.org_id]);
  if (!provider || provider.status === 'DISABLED') {
    await db.run(`UPDATE access_device_commands SET status = 'CANCELLED', last_error = ?, updated_at = ? WHERE id = ? AND status = 'REQUESTED'`,
      ['The connection was disconnected.', iso(now), cmd.id]);
    return db.q1('SELECT * FROM access_device_commands WHERE id = ?', [cmd.id]);
  }
  // The rollout gate: a gym switched off keeps its queue, unsent.
  if (!providerTrafficAllowed(provider)) return cmd;
  /* The mapping this command was decided for must still say the same
     thing. Removed (or the member deleted, which cascades) means the
     decision no longer stands: sending it could block whoever that eSSL
     code really belongs to. */
  const mapping = cmd.mapping_id
    ? await db.q1('SELECT external_user_id FROM access_member_mappings WHERE id = ? AND org_id = ?', [cmd.mapping_id, cmd.org_id])
    : null;
  if (!mapping || String(mapping.external_user_id) !== String(cmd.external_user_id)) {
    await db.run(`UPDATE access_device_commands SET status = 'CANCELLED', last_error = ?, updated_at = ? WHERE id = ? AND status = 'REQUESTED'`,
      ['The member mapping was removed or changed.', iso(now), cmd.id]);
    return db.q1('SELECT * FROM access_device_commands WHERE id = ?', [cmd.id]);
  }
  const adapter = getProvider(provider.provider_key);
  if (!adapter || typeof adapter.executeCommand !== 'function') {
    await db.run(`UPDATE access_device_commands SET status = 'FAILED', last_error = ?, updated_at = ? WHERE id = ? AND status = 'REQUESTED'`,
      ['This connection cannot carry device commands.', iso(now), cmd.id]);
    return db.q1('SELECT * FROM access_device_commands WHERE id = ?', [cmd.id]);
  }
  const claimed = await db.run(
    'UPDATE access_device_commands SET attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = ? AND attempts = ?',
    [iso(now), cmd.id, 'REQUESTED', cmd.attempts]);
  if (!claimed.changes) return db.q1('SELECT * FROM access_device_commands WHERE id = ?', [cmd.id]);
  const attempt = cmd.attempts + 1;

  const device = cmd.device_id ? await db.q1('SELECT * FROM access_devices WHERE id = ? AND org_id = ?', [cmd.device_id, cmd.org_id]) : null;
  let out;
  try {
    out = await adapter.executeCommand(
      { db, orgId: cmd.org_id, provider: { ...provider, config: safeParse(provider.config_json) || {} } },
      { ...cmd, payload: safeParse(cmd.payload_json) || {}, deviceIdentifier: device?.device_identifier || null });
  } catch (e) {
    out = { outcome: 'retry', message: e?.code === 'unsafe_url' ? e.message : `Could not reach the provider (${e?.cause?.code || e?.name || 'network error'}).` };
  }
  const message = String(out?.message || '').slice(0, 300) || null;
  const ts = iso(now);
  if (out?.outcome === 'acknowledged') {
    await db.run(`UPDATE access_device_commands SET status = 'ACKNOWLEDGED', sent_at = COALESCE(sent_at, ?), acknowledged_at = ?,
                   provider_ref = ?, last_response = ?, last_error = NULL, updated_at = ? WHERE id = ?`,
    [ts, ts, out.ref || null, message, ts, cmd.id]);
  } else if (out?.outcome === 'sent') {
    await db.run(`UPDATE access_device_commands SET status = 'SENT', sent_at = ?, provider_ref = ?, last_response = ?, last_error = NULL,
                   updated_at = ? WHERE id = ?`, [ts, out.ref || null, message, ts, cmd.id]);
  } else if (out?.outcome === 'rejected' || attempt >= cmd.max_attempts) {
    await db.run(`UPDATE access_device_commands SET status = 'FAILED', last_error = ?, updated_at = ? WHERE id = ?`,
      [message || 'The provider refused the command.', ts, cmd.id]);
    await writeAudit(db, {
      orgId: cmd.org_id, action: 'access.command.failed', entityType: 'access_device_command', entityId: cmd.id,
      reason: message, result: 'FAILED', after: { operation: cmd.operation, attempts: attempt },
    });
  } else {
    await db.run(`UPDATE access_device_commands SET next_attempt_at = ?, last_error = ?, updated_at = ? WHERE id = ?`,
      [iso(now + backoffMs(attempt)), message, ts, cmd.id]);
  }
  return db.q1('SELECT * FROM access_device_commands WHERE id = ?', [cmd.id]);
}

/** Send what is due for one gym (optionally one person). Bounded and sequential. */
export async function processDueCommands(db, orgId, { limit = 20, now = Date.now(), mappingId = null } = {}) {
  await db.run(
    "UPDATE access_device_commands SET status = 'EXPIRED', updated_at = ? WHERE org_id = ? AND status = 'REQUESTED' AND expires_at <= ?",
    [iso(now), orgId, iso(now)]);
  const rows = mappingId
    ? await db.q(`SELECT * FROM access_device_commands WHERE org_id = ? AND mapping_id = ? AND status = 'REQUESTED'
                   AND (next_attempt_at IS NULL OR next_attempt_at <= ?) ORDER BY created_at LIMIT ?`, [orgId, mappingId, iso(now), limit])
    : await db.q(`SELECT * FROM access_device_commands WHERE org_id = ? AND status = 'REQUESTED'
                   AND (next_attempt_at IS NULL OR next_attempt_at <= ?) ORDER BY created_at LIMIT ?`, [orgId, iso(now), limit]);
  const summary = { due: rows.length, sent: 0, acknowledged: 0, failed: 0, retrying: 0 };
  for (const c of rows) {
    const after = await dispatchCommand(db, c, { now });
    if (after?.status === 'SENT') summary.sent += 1;
    else if (after?.status === 'ACKNOWLEDGED') summary.acknowledged += 1;
    else if (after?.status === 'FAILED') summary.failed += 1;
    else if (after?.status === 'REQUESTED') summary.retrying += 1;
  }
  return summary;
}

/**
 * What the device is KNOWN to have been told, from the latest command per
 * device. Used to set the mapping's access_status honestly.
 */
export function accessStateFrom(commands, desired) {
  if (!commands.length) return null;
  if (commands.some((c) => c.status === 'FAILED')) {
    const err = commands.find((c) => c.status === 'FAILED')?.last_error;
    return { accessStatus: 'SYNC_FAILED', syncStatus: 'FAILED', syncError: err || 'The provider refused the command.', message: err };
  }
  if (commands.every((c) => c.status === 'ACKNOWLEDGED')) {
    return { accessStatus: desired, syncStatus: 'OK', syncError: null, message: null };
  }
  const allSent = commands.every((c) => c.status === 'SENT' || c.status === 'ACKNOWLEDGED');
  return {
    accessStatus: 'PENDING_SYNC',
    syncStatus: 'PENDING',
    syncError: null,
    message: allSent
      ? 'Sent to eBioServer. eSSL does not report whether the terminal applied it -- check at the device.'
      : 'Waiting to send to eBioServer.',
  };
}

export async function retryCommand(db, { orgId, commandId, actorUserId, now = Date.now() }) {
  const c = await db.q1('SELECT * FROM access_device_commands WHERE id = ? AND org_id = ?', [commandId, orgId]);
  if (!c) return null;
  if (!['FAILED', 'EXPIRED'].includes(c.status)) return { error: `Only failed or expired commands can be retried (this one is ${c.status.toLowerCase()}).` };
  // Not if a newer decision has replaced it since.
  const newer = await db.q1(
    `SELECT id FROM access_device_commands WHERE org_id = ? AND provider_id = ? AND mapping_id = ?
       AND (device_id = ? OR (device_id IS NULL AND CAST(? AS TEXT) IS NULL)) AND created_at > ? LIMIT 1`,
    [orgId, c.provider_id, c.mapping_id, c.device_id, c.device_id, c.created_at]);
  if (newer) return { error: 'A newer command for this member has replaced this one.' };
  await db.run(`UPDATE access_device_commands SET status = 'REQUESTED', attempts = 0, next_attempt_at = ?, expires_at = ?, last_error = NULL,
                 updated_at = ? WHERE id = ?`, [iso(now), iso(now + COMMAND_TTL_MS), iso(now), c.id]);
  await writeAudit(db, { orgId, actorUserId, action: 'access.command.retried', entityType: 'access_device_command', entityId: c.id });
  return { command: await dispatchCommand(db, await db.q1('SELECT * FROM access_device_commands WHERE id = ?', [c.id]), { now }) };
}

export async function cancelCommand(db, { orgId, commandId, actorUserId, now = Date.now() }) {
  const c = await db.q1('SELECT * FROM access_device_commands WHERE id = ? AND org_id = ?', [commandId, orgId]);
  if (!c) return null;
  if (c.status !== 'REQUESTED') return { error: 'Only a command that has not been sent can be cancelled.' };
  await db.run("UPDATE access_device_commands SET status = 'CANCELLED', updated_at = ? WHERE id = ? AND status = 'REQUESTED'", [iso(now), c.id]);
  await writeAudit(db, { orgId, actorUserId, action: 'access.command.cancelled', entityType: 'access_device_command', entityId: c.id });
  return { command: await db.q1('SELECT * FROM access_device_commands WHERE id = ?', [c.id]) };
}

export function publicCommand(c) {
  return {
    id: c.id,
    providerId: c.provider_id,
    deviceId: c.device_id,
    device: c.device_name || null,
    mappingId: c.mapping_id,
    member: c.user_name || null,
    externalUserId: c.external_user_id,
    operation: c.operation,
    status: c.status,
    attempts: c.attempts,
    maxAttempts: c.max_attempts,
    nextAttemptAt: c.status === 'REQUESTED' ? c.next_attempt_at : null,
    expiresAt: c.expires_at,
    lastError: c.last_error,
    lastResponse: c.last_response,
    sentAt: c.sent_at,
    acknowledgedAt: c.acknowledged_at,
    createdAt: c.created_at,
    // Spelled out so no screen has to infer it.
    deviceConfirmed: c.status === 'ACKNOWLEDGED',
  };
}

export default {
  ensureCommand, dispatchCommand, processDueCommands, accessStateFrom, retryCommand, cancelCommand, publicCommand,
  backoffMs, COMMAND_TTL_MS, MAX_ATTEMPTS,
};
