// ============================================================
// ONE TERMINAL: connect, stream, classify, queue — forever.
//
//   loop:
//     GET deviceInfo        (serial is the device's identity in Barbell)
//     GET System/time       (clock offset, best effort)
//     GET alertStream       (persistent multipart/mixed)
//       each part -> parse -> whitelist -> classify -> queue
//     on error / end / idle  -> back off (exponential, jittered) -> again
//
// The backoff grows only while the terminal keeps failing: a stream that
// stayed up for stream.stableAfterMs (default 60 s) before it dropped is
// a healthy device whose stream ended (idle timeout, device closed it),
// so the next attempt starts again from the shortest delay. Without that
// reset, every quiet-period idle drop lengthened the next wait, until a
// daytime drop left the gym unmonitored for up to 5 minutes.
//
// A wrong password backs off for minutes (Hikvision locks accounts after
// repeated failures). A device answering with a different serial than
// configured is refused -- someone swapped the device or its IP.
// ============================================================
import { EventEmitter } from 'node:events';
import { getDeviceInfo, getClockOffsetMs, openAlertStream, AuthError } from './isapi.js';
import { MultipartParser, boundaryFrom } from './multipart.js';
import { parsePartJson, toCandidate, classify, isHistorical, eventKey } from './events.js';

const sleep = (ms, signal) => new Promise((resolve) => {
  if (signal?.aborted) return resolve();
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});

export function reconnectDelay(attempt, maxMs = 300_000, baseMs = 2_000) {
  const exp = Math.min(maxMs, baseMs * 2 ** Math.min(attempt, 16));
  return Math.round(exp / 2 + Math.random() * (exp / 2));
}

export class DeviceWorker extends EventEmitter {
  constructor(device, { queue, log, eventsCfg = {}, streamCfg = {}, now = () => Date.now(), sleepImpl = sleep }) {
    super();
    this.device = device;
    this.queue = queue;
    this.log = log;
    this.eventsCfg = eventsCfg;
    this.streamCfg = { idleTimeoutMs: 120_000, maxBackoffMs: 300_000, authBackoffMs: 15 * 60_000, stableAfterMs: 60_000, ...streamCfg };
    this.now = now;
    this.sleep = sleepImpl;
    this.streamOpenedAt = null;      // when the current stream went live; null when none
    this.abort = new AbortController();
    this.state = {
      name: device.name, serial: null, model: null, firmware: null,
      online: false, streamConnected: false, lastContactAt: null, lastEventAt: null,
      reconnects: 0, lastError: null, lastDisconnectReason: null, lastDisconnectAt: null, clockOffsetMs: null,
    };
    this.ignored = {};
    this.counts = { queued: 0, duplicates: 0, parts: 0 };
    this.loopPromise = null;
    this.stream = null;
  }

  count(reason) { this.ignored[reason] = (this.ignored[reason] || 0) + 1; }

  start() {
    if (!this.loopPromise) this.loopPromise = this.loop();
    return this.loopPromise;
  }

  async stop() {
    this.abort.abort();
    try { this.stream?.destroy(); } catch { /* closing */ }
    await this.loopPromise?.catch(() => {});
  }

  async loop() {
    let attempt = 0;
    const { signal } = this.abort;
    while (!signal.aborted) {
      try {
        await this.connectOnce();
        attempt = 0;                       // only reached on shutdown: a live stream always ends by throwing
      } catch (e) {
        if (signal.aborted) break;
        // A stream that ran long enough to count as stable resets the
        // backoff; a failed login, an unreachable device or a stream that
        // keeps dropping straight away keeps growing it.
        const openedAt = this.streamOpenedAt;
        this.streamOpenedAt = null;
        if (openedAt != null && this.now() - openedAt >= this.streamCfg.stableAfterMs) attempt = 0;
        this.state.online = e?.code === 'idle' || e?.code === 'stream_ended' ? this.state.online : false;
        this.state.streamConnected = false;
        this.state.lastError = String(e?.message || e).slice(0, 200);
        // Kept after a successful reconnect, unlike lastError.
        this.state.lastDisconnectReason = this.state.lastError;
        this.state.lastDisconnectAt = new Date(this.now()).toISOString();
        this.emit('state', { connected: false, error: this.state.lastError });
        const auth = e instanceof AuthError;
        const delay = auth ? this.streamCfg.authBackoffMs : reconnectDelay(attempt, this.streamCfg.maxBackoffMs);
        attempt += 1;
        this.log.warn(auth ? 'device authentication failed; backing off' : 'device stream interrupted; reconnecting',
          { device: this.device.name, host: this.device.host, error: this.state.lastError, retryInMs: delay });
        await this.sleep(delay, signal);
        if (!signal.aborted) this.state.reconnects += 1;
      }
    }
    this.state.streamConnected = false;
  }

  async connectOnce() {
    const { signal } = this.abort;
    this.streamOpenedAt = null;
    const info = await getDeviceInfo(this.device, { signal });
    if (this.device.expectedSerial && info.serialNumber !== this.device.expectedSerial) {
      throw new Error(`device at ${this.device.host} reports serial ${info.serialNumber}, expected ${this.device.expectedSerial}; refusing its events`);
    }
    Object.assign(this.state, {
      serial: info.serialNumber, model: info.model, firmware: info.firmwareVersion,
      online: true, lastContactAt: new Date(this.now()).toISOString(), lastError: null,
    });
    this.state.clockOffsetMs = await getClockOffsetMs(this.device, { signal });
    if (this.state.clockOffsetMs != null && Math.abs(this.state.clockOffsetMs) > 120_000) {
      this.log.warn('device clock differs from this PC by more than 2 minutes; set the terminal time (NTP) to keep attendance accurate',
        { device: this.device.name, offsetSeconds: Math.round(this.state.clockOffsetMs / 1000) });
    }
    this.log.info('device connected', { device: this.device.name, serial: info.serialNumber, model: info.model, firmware: info.firmwareVersion });

    const res = await openAlertStream(this.device, { signal });
    this.stream = res;
    const boundary = boundaryFrom(res.headers['content-type']);
    if (!boundary) { res.destroy(); throw new Error(`alertStream content-type has no boundary: ${res.headers['content-type']}`); }
    this.state.streamConnected = true;
    this.streamOpenedAt = this.now();
    this.log.info('event stream open', { device: this.device.name });
    this.emit('state', { connected: true });

    const parser = new MultipartParser(boundary, {
      onPart: (headers, body) => this.handlePart(body),
      onDiagnostic: (code) => this.count(code),
    });

    await new Promise((resolve, reject) => {
      let idle = null;
      const arm = () => {
        clearTimeout(idle);
        idle = setTimeout(() => {
          res.destroy(Object.assign(new Error(`no data from device for ${Math.round(this.streamCfg.idleTimeoutMs / 1000)} s`), { code: 'idle' }));
        }, this.streamCfg.idleTimeoutMs);
      };
      arm();
      res.on('data', (chunk) => {
        arm();
        this.state.lastContactAt = new Date(this.now()).toISOString();
        parser.push(chunk);
      });
      res.on('end', () => { clearTimeout(idle); reject(Object.assign(new Error('device closed the event stream'), { code: 'stream_ended' })); });
      res.on('error', (e) => { clearTimeout(idle); reject(e); });
      res.on('close', () => { clearTimeout(idle); if (signal.aborted) resolve(); else reject(Object.assign(new Error('event stream closed'), { code: 'stream_ended' })); });
    });
  }

  /** One multipart body. Never throws. */
  handlePart(body) {
    this.counts.parts += 1;
    const parsed = parsePartJson(body);
    if (!parsed.ok) { this.count(parsed.reason); return; }
    const receivedAt = new Date(this.now()).toISOString();
    const c = toCandidate(parsed.envelope, { deviceSerial: this.state.serial, receivedAt, clockOffsetMs: this.state.clockOffsetMs });
    if (c.ignore) { this.count(c.ignore); return; }
    const cls = classify(c.event, this.eventsCfg);
    if (cls.kind === 'ignored') { this.count(cls.reason); return; }
    const only = this.eventsCfg.onlyEmployeeNos;
    if (only && !only.includes(c.event.employeeNo)) { this.count('not_in_test_filter'); return; }
    if (isHistorical(c.event, this.eventsCfg.historicalWindowMs)) { this.count('historical_replay'); return; }
    let r;
    try { r = this.queue.enqueue(eventKey(c.event), c.event); } catch (e) {
      // Nowhere to keep it: say so loudly, a silent gap looks like a no-show.
      this.count('queue_write_failed');
      this.log.error('a scan could not be saved on this PC and is lost; check free disk space', { device: this.device.name, serialNo: c.event.serialNo, error: e?.message });
      return;
    }
    if (r.queued) {
      this.counts.queued += 1;
      this.state.lastEventAt = receivedAt;
      this.log.info('event queued', { device: this.device.name, kind: cls.kind, minor: c.event.subEventType, serialNo: c.event.serialNo });
      this.emit('queued');
    } else {
      this.counts.duplicates += 1;
      this.count('duplicate_from_device');
    }
  }

  snapshot() {
    return {
      serial: this.state.serial || `unidentified:${this.device.name}`,
      name: this.device.name,
      model: this.state.model,
      firmware: this.state.firmware,
      online: this.state.online,
      streamConnected: this.state.streamConnected,
      lastContactAt: this.state.lastContactAt,
      lastEventAt: this.state.lastEventAt,
      reconnects: this.state.reconnects,
      lastError: this.state.lastError,
      clockOffsetMs: this.state.clockOffsetMs,
    };
  }
}
