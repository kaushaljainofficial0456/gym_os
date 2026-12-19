// ============================================================
// THE VOICE SERVICE -- HTTP + WebSocket on one port.
//
//   GET /healthz   the process is alive (Railway's deploy-time check)
//   GET /readyz    taking calls: not draining, a free seat, configured
//   GET /metrics   counters and latency (Authorization: Bearer <token>)
//   WS  /stream?j=<job token>   Plivo's bidirectional audio for one call
//
// A stream is accepted only when Plivo's handshake signature verifies
// (X-Plivo-Signature-V3 over the public URL), the service is not draining
// and a seat is free. The job token is checked by Barbell itself when the
// session is fetched, so a forged URL gets nothing.
// ============================================================
import http from 'node:http';
import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';
import { verifyV3 } from '../services/followups/providers/plivo.js';
import { CallSession } from './session.js';
import { diagnostics, missingConfig } from './config.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function jsonLog(level = 'info') {
  return (msg, fields = {}) => {
    try { process.stdout.write(`${JSON.stringify({ t: new Date().toISOString(), level, msg, ...fields })}\n`); } catch { /* logging must never throw */ }
  };
}

export function makeMetrics() {
  const counters = {};
  const samples = {};
  const pct = (arr, p) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };
  return {
    inc(name, by = 1) { counters[name] = (counters[name] || 0) + by; },
    observe(name, v) { const a = (samples[name] ||= []); a.push(v); if (a.length > 1000) a.shift(); },
    snapshot() {
      return {
        counters: { ...counters },
        latency: Object.fromEntries(Object.entries(samples).map(([k, a]) => [k, { n: a.length, p50: pct(a, 50), p95: pct(a, 95) }])),
      };
    },
  };
}

export function createVoiceServer({ cfg, deps, log = jsonLog() }) {
  const sessions = new Set();
  const metrics = makeMetrics();
  let draining = false;

  const json = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
  const bearerOk = (req) => {
    const got = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!cfg.metricsToken || !got) return false;
    const a = Buffer.from(crypto.createHash('sha256').update(got).digest('hex'));
    const b = Buffer.from(crypto.createHash('sha256').update(cfg.metricsToken).digest('hex'));
    return crypto.timingSafeEqual(a, b);
  };

  const server = http.createServer((req, res) => {
    const path = new URL(req.url, 'http://local').pathname;
    if (path === '/healthz') return json(res, 200, { ok: true });
    if (path === '/readyz') {
      const missing = missingConfig(cfg);
      const ready = !draining && sessions.size < cfg.maxSessions && missing.length === 0;
      return json(res, ready ? 200 : 503, { ready, draining, sessions: sessions.size, max_sessions: cfg.maxSessions, missing });
    }
    if (path === '/metrics') {
      if (!bearerOk(req)) return json(res, 401, { error: 'unauthorised' });
      return json(res, 200, { ...metrics.snapshot(), sessions: sessions.size, draining, config: diagnostics(cfg) });
    }
    return json(res, 404, { error: 'not found' });
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const reject = (code, text) => { metrics.inc(`rejected.${code}`); socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
    let u;
    try { u = new URL(req.url, 'http://local'); } catch { return reject(400, 'Bad Request'); }
    if (u.pathname !== '/stream') return reject(404, 'Not Found');
    if (draining) return reject(503, 'Service Unavailable');
    if (sessions.size >= cfg.maxSessions) return reject(503, 'Service Unavailable');
    const token = u.searchParams.get('j');
    if (!token) return reject(400, 'Bad Request');
    if (cfg.plivo.authToken) {
      const ok = verifyV3({
        url: `${cfg.publicUrl}${req.url}`, nonce: req.headers['x-plivo-signature-v3-nonce'],
        signature: req.headers['x-plivo-signature-v3'], authToken: cfg.plivo.authToken,
      });
      if (!ok) {
        if (cfg.plivo.signatureMode !== 'log') return reject(403, 'Forbidden');
        log('plivo_signature_unverified', { mode: 'log' });
      }
    }
    return wss.handleUpgrade(req, socket, head, (ws) => {
      const s = new CallSession({ ws, token, cfg, deps, log, metrics });
      sessions.add(s);
      metrics.inc('sessions_started');
      s.onClosed = () => sessions.delete(s);
      let alive = true;
      ws.on('pong', () => { alive = true; });
      const ping = setInterval(() => {
        if (!alive) { s.end('stream_lost'); return; }
        alive = false;
        try { ws.ping(); } catch { /* closing */ }
      }, 20_000);
      ws.on('message', (d) => { alive = true; s.handleMessage(d); });   // media every 20 ms is proof of life
      ws.on('close', () => { clearInterval(ping); s.end('member_hung_up'); });
      ws.on('error', () => { clearInterval(ping); s.end('stream_error'); });
    });
  });

  return {
    server,
    sessions,
    metrics,
    listen(port = cfg.port) {
      return new Promise((resolve) => server.listen(port, () => resolve(server.address().port)));
    },
    /**
     * Graceful shutdown (SIGTERM): take no new calls, let live ones finish,
     * and end the stragglers politely before the platform's deadline.
     */
    async drain() {
      draining = true;
      const deadline = Date.now() + Math.max(5, cfg.drainSecs - 20) * 1000;
      log('draining', { sessions: sessions.size });
      while (sessions.size && Date.now() < deadline) await sleep(500);
      await Promise.all([...sessions].map((s) => s.shutdown().catch(() => {})));
      await new Promise((r) => server.close(() => r()));
      log('stopped', {});
    },
    close() {
      for (const s of sessions) s.end('shutdown', { report: false }).catch(() => {});
      return new Promise((r) => { wss.close(); server.close(() => r()); server.closeAllConnections?.(); });
    },
  };
}
