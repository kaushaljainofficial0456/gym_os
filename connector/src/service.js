// ============================================================
// THE CONNECTOR SERVICE — devices in, Barbell out.
//
//   DeviceWorker(s) ──enqueue──▶ EventQueue (SQLite) ──deliver──▶ Barbell
//                                      ▲                           │
//                                      └──── retry / backoff ◀─────┘
//
// Delivery rules, per event Barbell answers for:
//   accepted | duplicate | ignored        -> delivered (done)
//   rejected, retryable:false             -> failed (kept for diagnosis)
//   terminal not registered               -> that terminal held, then retried
//   rejected, retryable:true | error      -> that event retried with backoff
//   no answer (network, 5xx, 401, 429)    -> whole batch retried with backoff,
//                                            at once after a good heartbeat
// Batches and held terminals keep their order: Barbell works out arriving or
// leaving from the order scans come in. A single event it cannot process
// holds back only the same person's later scans, and not for ever.
// A 401 never drops events: a rotated secret is fixed by updating the
// config, and everything queued meanwhile is delivered afterwards.
//
// Health goes to Barbell every heartbeat and to <dataDir>/status.json for
// the local `status` command.
// ============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventQueue } from './queue.js';
import { CloudClient } from './cloud.js';
import { DeviceWorker } from './device.js';

export const VERSION = '1.1.0';
const UNREGISTERED_HOLD_MS = 60_000;

const sleep = (ms, signal) => new Promise((resolve) => {
  if (signal?.aborted) return resolve();
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});

export class ConnectorService {
  /** notify(type, data): 'result' per scan answered, 'heartbeat', 'unreachable'. For a person watching. */
  constructor(cfg, { log, fetchImpl, queue, workers, notify = () => {} } = {}) {
    this.cfg = cfg;
    this.notify = notify;
    this.log = log;
    this.queue = queue || new EventQueue(path.join(cfg.dataDir, 'queue.sqlite'));
    this.cloud = new CloudClient({
      baseUrl: cfg.barbell.url, providerId: cfg.barbell.connectionId, secret: cfg.barbell.secret,
      timeoutMs: cfg.barbell.timeoutMs, allowInsecureHttp: cfg.barbell.allowInsecureHttp, fetchImpl,
    });
    this.workers = workers || cfg.devices.map((d) => new DeviceWorker(d, {
      queue: this.queue, log, eventsCfg: cfg.events, streamCfg: cfg.stream,
    }));
    this.abort = new AbortController();
    this.wake = null;
    this.endBackoff = null;          // set while delivery waits after a failure
    this.startedAt = new Date().toISOString();
    this.stats = {
      lastDeliveryAt: null, lastDeliveryError: null, deliveryFailures: 0,
      cloudReachable: null, cloudAuthOk: null, lastHeartbeatAt: null, failedRejected: 0,
    };
    this.batchSize = cfg.batchSize || 50;
    for (const w of this.workers) w.on?.('queued', () => this.nudge());
  }

  nudge() { const w = this.wake; this.wake = null; w?.(); }

  async start() {
    this.log.info('connector starting', { version: VERSION, devices: this.cfg.devices.length, pid: process.pid });
    // A restart is a fresh try for everything waiting.
    try { this.queue.retryNow(); } catch (e) { this.log.error('local queue error; will try again', { error: e?.message }); }
    this.workerPromises = this.workers.map((w) => w.start());
    this.deliveryPromise = this.deliveryLoop();
    this.heartbeatPromise = this.heartbeatLoop();
  }

  async stop({ timeoutMs = 15_000 } = {}) {
    if (this.abort.signal.aborted) return;
    this.log.info('connector stopping');
    this.abort.abort();
    this.nudge();
    const done = Promise.allSettled([
      ...this.workers.map((w) => w.stop()),
      this.deliveryPromise, this.heartbeatPromise,
    ]);
    let timer;
    const timedOut = new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), timeoutMs); });
    const how = await Promise.race([done.then(() => 'done'), timedOut]);
    clearTimeout(timer);
    if (how === 'timeout') this.log.warn('shutdown timed out waiting for workers; closing anyway', { timeoutMs });
    this.writeStatus();
    this.queue.close();
    this.log.info('connector stopped', { queue: 'closed' });
  }

  /* ── delivery ─────────────────────────────────────────────────── */

  async deliveryLoop() {
    const { signal } = this.abort;
    let failures = 0;
    let lastPrune = 0;
    while (!signal.aborted) {
      if (Date.now() - lastPrune > 3600_000) { try { this.queue.prune(); } catch { /* best effort */ } lastPrune = Date.now(); }
      let ok = false;
      try {
        const batch = this.queue.due(this.batchSize);
        if (!batch.length) {
          await new Promise((resolve) => { this.wake = resolve; setTimeout(resolve, this.cfg.idlePollMs || 5_000).unref?.(); });
          continue;
        }
        ok = await this.deliverBatch(batch);
      } catch (e) {
        // The local queue could not be read or written (disk full, file
        // locked). Without this the loop would end and nothing would ever
        // be delivered again, while the heartbeat still looked healthy.
        if (signal.aborted) break;
        this.stats.lastDeliveryError = `local queue: ${e?.message || e}`.slice(0, 200);
        this.log.error('local queue error; will try again', { error: e?.message || String(e) });
      }
      if (ok) { failures = 0; continue; }
      failures += 1;
      const backoff = new AbortController();
      this.endBackoff = () => backoff.abort();
      await sleep(Math.min(300_000, (this.cfg.deliveryRetryBaseMs || 2_000) * 2 ** Math.min(failures, 8)), AbortSignal.any([signal, backoff.signal]));
      this.endBackoff = null;
    }
  }

  /** Send one batch. Returns false when the whole batch could not be delivered. */
  async deliverBatch(batch) {
    let res;
    try {
      res = await this.cloud.sendEvents(batch.map((b) => b.event));
    } catch (e) {
      this.stats.cloudReachable = e.code !== 'network' ? true : false;
      if (e.code === 'auth') this.stats.cloudAuthOk = false;
      if (e.code === 'too_large') { this.batchSize = Math.max(1, Math.floor(this.batchSize / 2)); }
      this.stats.deliveryFailures += 1;
      this.stats.lastDeliveryError = e.message;
      for (const b of batch) this.queue.markRetry(b.id, e.message, { wait: false });
      this.log.warn('delivery failed; events kept for retry', { error: e.message, count: batch.length });
      this.notify('unreachable', { error: e.message });
      return false;
    }
    this.stats.cloudReachable = true;
    this.stats.cloudAuthOk = true;
    this.stats.lastDeliveryAt = new Date().toISOString();
    this.stats.lastDeliveryError = null;
    const byId = new Map((res.results || []).map((r) => [r.clientEventId, r]));
    let accepted = 0;
    const unregistered = new Set();
    for (const b of batch) {
      const r = byId.get(b.id);
      if (!r) { this.queue.markRetry(b.id, 'no result for this event'); continue; }
      this.notify('result', { event: b.event, result: r });
      if (['accepted', 'duplicate', 'ignored'].includes(r.status)) {
        this.queue.markDelivered(b.id, `${r.status}${r.outcome ? `:${r.outcome}` : ''}${r.reason ? `:${r.reason}` : ''}`);
        if (r.status === 'accepted') accepted += 1;
      } else if (r.status === 'rejected' && !r.retryable) {
        this.queue.markFailed(b.id, r.reason);
        this.stats.failedRejected += 1;
        this.log.warn('event rejected by Barbell', { reason: r.reason, serialNo: b.event.serialNo });
      } else if (r.reason === 'waiting_for_earlier_scan') {
        this.queue.markRetry(b.id, r.reason, { wait: false });     // goes out with the scan it waits for
      } else if (r.reason === 'device_not_registered') {
        this.queue.markRetry(b.id, r.reason, { wait: false });
        unregistered.add(b.event.deviceSerial);
      } else {
        this.queue.markRetry(b.id, r.reason || r.status);
      }
    }
    for (const serial of unregistered) {
      this.queue.holdDevice(serial, UNREGISTERED_HOLD_MS);
      this.log.warn('Barbell does not know this terminal yet: add it under Access -> Devices with its serial number', { serial });
    }
    this.log.info('delivered', { sent: batch.length, accepted, duplicates: res.duplicates, ignored: res.ignored, rejected: res.rejected });
    return true;
  }

  /* ── health ───────────────────────────────────────────────────── */

  ignoredByReason() {
    const out = {};
    for (const w of this.workers) for (const [k, n] of Object.entries(w.ignored || {})) out[k] = (out[k] || 0) + n;
    return out;
  }

  snapshot() {
    const devices = this.workers.map((w) => w.snapshot());
    const q = this.queue.stats();
    return {
      version: VERSION,
      hostname: os.hostname(),
      startedAt: this.startedAt,
      lastDeliveryAt: this.stats.lastDeliveryAt,
      lastEventAt: devices.map((d) => d.lastEventAt).filter(Boolean).sort().at(-1) || null,
      queue: { pending: q.pending, failed: q.failed, oldestPendingAt: q.oldestPendingAt },
      devices,
      diagnostics: {
        ignoredByReason: this.ignoredByReason(),
        deliveryFailures: this.stats.deliveryFailures,
        lastDeliveryError: this.stats.lastDeliveryError,
      },
    };
  }

  writeStatus() {
    try {
      fs.mkdirSync(this.cfg.dataDir, { recursive: true });
      const s = { ...this.snapshot(), cloud: { reachable: this.stats.cloudReachable, authOk: this.stats.cloudAuthOk, lastHeartbeatAt: this.stats.lastHeartbeatAt }, writtenAt: new Date().toISOString(), pid: process.pid };
      fs.writeFileSync(path.join(this.cfg.dataDir, 'status.json'), JSON.stringify(s, null, 2));
    } catch { /* status file is advisory */ }
  }

  async heartbeatOnce() {
    try {
      const r = await this.cloud.heartbeat(this.snapshot());
      const wasDown = this.stats.cloudReachable === false || this.stats.cloudAuthOk === false;
      this.stats.cloudReachable = true;
      this.stats.cloudAuthOk = true;
      this.stats.lastHeartbeatAt = new Date().toISOString();
      if (r?.unregisteredDevices?.length) {
        this.log.warn('Barbell does not know these terminals yet; add them under Access -> Devices',
          { serials: r.unregisteredDevices });
      }
      this.notify('heartbeat', { unregistered: r?.unregisteredDevices || [], devices: this.workers.map((w) => w.snapshot()) });
      if (wasDown) { this.queue.retryNow(); this.nudge(); }
      this.endBackoff?.();           // Barbell answers again: do not sit out the rest of the wait
    } catch (e) {
      this.stats.cloudReachable = e.code !== 'network';
      if (e.code === 'auth') this.stats.cloudAuthOk = false;
      this.log.warn('heartbeat failed', { error: e.message });
      this.notify('unreachable', { error: e.message });
    }
    this.writeStatus();
  }

  async heartbeatLoop() {
    const { signal } = this.abort;
    await sleep(this.cfg.heartbeatInitialDelayMs ?? 2_000, signal);
    while (!signal.aborted) {
      await this.heartbeatOnce();
      await sleep(this.cfg.heartbeatMs || 60_000, signal);
    }
  }
}
