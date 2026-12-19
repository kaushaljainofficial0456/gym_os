// ============================================================
// DURABLE LOCAL QUEUE — survives restarts, crashes and power cuts.
//
// SQLite (node:sqlite, built into Node 22) in WAL mode on the gym PC.
// An event is written here BEFORE anything else happens to it, and is
// removed from the pending set only when Barbell has answered for it, so:
//   * the PC losing internet for a day loses nothing;
//   * the PC rebooting mid-delivery loses nothing (rows "in flight" when
//     the process died are simply still pending on restart);
//   * the same device event seen twice (stream reconnect replays) is one
//     row, because event_key is UNIQUE.
//
// What is stored is the whitelisted candidate (events.js) -- no names,
// no images, no FaceRect.
// ============================================================
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const DEFAULT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;   // matches the server's offline limit
const DELIVERED_RETENTION_MS = 3 * 24 * 60 * 60 * 1000;

export function backoffMs(attempts, { baseMs = 5_000, maxMs = 15 * 60_000 } = {}) {
  const exp = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempts - 1));
  return Math.round(exp / 2 + Math.random() * (exp / 2));    // jittered
}

export class EventQueue {
  constructor(file, { maxAgeMs = DEFAULT_MAX_AGE_MS, now = () => Date.now() } = {}) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.now = now;
    this.maxAgeMs = maxAgeMs;
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS events (
        id              TEXT PRIMARY KEY,
        event_key       TEXT NOT NULL UNIQUE,
        device_serial   TEXT NOT NULL,
        payload_json    TEXT NOT NULL,
        status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','delivered','failed')),
        attempts        INTEGER NOT NULL DEFAULT 0,
        next_attempt_at INTEGER NOT NULL,
        last_error      TEXT,
        result          TEXT,
        created_at      INTEGER NOT NULL,
        updated_at      INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_events_due ON events(status, next_attempt_at);
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
    `);
  }

  /** Add an event. Returns { queued: true, id } or { queued: false } for a duplicate. */
  enqueue(key, event) {
    const t = this.now();
    const id = randomUUID();
    const r = this.db.prepare(
      `INSERT OR IGNORE INTO events (id, event_key, device_serial, payload_json, status, attempts, next_attempt_at, created_at, updated_at)
       VALUES (?,?,?,?,'pending',0,?,?,?)`).run(id, key, event.deviceSerial, JSON.stringify({ ...event, clientEventId: id }), t, t, t);
    return Number(r.changes) ? { queued: true, id } : { queued: false };
  }

  /** Pending events whose retry time has come, oldest first. */
  due(limit = 100) {
    return this.db.prepare(
      `SELECT id, event_key, payload_json, attempts, created_at FROM events
        WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY created_at LIMIT ?`).all(this.now(), limit)
      .map((r) => ({ id: r.id, key: r.event_key, attempts: r.attempts, createdAt: r.created_at, event: JSON.parse(r.payload_json) }));
  }

  markDelivered(id, result) {
    this.db.prepare(`UPDATE events SET status = 'delivered', result = ?, last_error = NULL, updated_at = ? WHERE id = ?`)
      .run(String(result || '').slice(0, 120), this.now(), id);
  }

  /** Schedule a retry, or give up when the event is older than the cloud accepts. */
  markRetry(id, error) {
    const row = this.db.prepare('SELECT attempts, created_at FROM events WHERE id = ?').get(id);
    if (!row) return;
    const attempts = row.attempts + 1;
    const t = this.now();
    if (t - row.created_at > this.maxAgeMs) {
      this.db.prepare(`UPDATE events SET status = 'failed', attempts = ?, last_error = ?, updated_at = ? WHERE id = ?`)
        .run(attempts, `expired after ${attempts} attempts: ${String(error || '').slice(0, 200)}`, t, id);
      return;
    }
    this.db.prepare(`UPDATE events SET attempts = ?, next_attempt_at = ?, last_error = ?, updated_at = ? WHERE id = ?`)
      .run(attempts, t + backoffMs(attempts), String(error || '').slice(0, 300), t, id);
  }

  markFailed(id, reason) {
    this.db.prepare(`UPDATE events SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ?`)
      .run(String(reason || '').slice(0, 300), this.now(), id);
  }

  /** Pull every pending event forward (after the cloud comes back). */
  retryNow() {
    this.db.prepare(`UPDATE events SET next_attempt_at = ? WHERE status = 'pending'`).run(this.now());
  }

  stats() {
    const rows = this.db.prepare('SELECT status, COUNT(*) AS n FROM events GROUP BY status').all();
    const by = Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
    const oldest = this.db.prepare(`SELECT MIN(created_at) AS t FROM events WHERE status = 'pending'`).get();
    return {
      pending: by.pending || 0, delivered: by.delivered || 0, failed: by.failed || 0,
      oldestPendingAt: oldest?.t ? new Date(Number(oldest.t)).toISOString() : null,
    };
  }

  /** Drop delivered rows past retention; keeps the file small. */
  prune() {
    this.db.prepare(`DELETE FROM events WHERE status = 'delivered' AND updated_at < ?`).run(this.now() - DELIVERED_RETENTION_MS);
    this.db.prepare(`DELETE FROM events WHERE status = 'failed' AND updated_at < ?`).run(this.now() - 30 * 86400_000);
  }

  getMeta(k) { return this.db.prepare('SELECT v FROM meta WHERE k = ?').get(k)?.v ?? null; }
  setMeta(k, v) { this.db.prepare('INSERT INTO meta (k, v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, String(v)); }

  close() { try { this.db.close(); } catch { /* already closed */ } }
}
