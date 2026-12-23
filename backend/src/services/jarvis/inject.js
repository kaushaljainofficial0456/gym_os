// ============================================================
// IN-PROCESS DISPATCH -- how Jarvis runs a real operation.
//
// Every Jarvis action calls the SAME route the owner's own screens call
// (/api/manager/*, /api/admin/*, /api/clients/*, /api/messages ...), inside
// this process, through the same Express app. Nothing is re-implemented:
// requireAuth (deactivated accounts, suspended gyms, demo sessions), the
// Manager Portal's resolvePortalAccess + can(permission), zod validation,
// rate limits, idempotency keys, transactions with app.org_id (RLS) and the
// route's own gym_audit_logs entry all run again for every call. Jarvis can
// therefore never be more permissive than the screen it stands in for.
//
// Mechanics: a node:http IncomingMessage on an unconnected socket (so
// body-parser sees "already finished" and keeps the body we set), and a
// ServerResponse whose write/end are captured in memory. Own-property
// overrides survive Express swapping the prototypes in app.handle().
//
// The caller's credential (the token requireAuth just verified) is
// forwarded as a bearer header. It stays on the server: it is never put
// in a plan, a prompt, a log line or a response.
// ============================================================
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { SERVER_SESSION } from '../../auth.js';

export const JARVIS_CALL_HEADER = 'x-jarvis-call';

const toBuf = (chunk, enc) => (Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof enc === 'string' ? enc : 'utf8'));

/**
 * Run one request through `app` in process.
 * @returns {Promise<{ status:number, headers:object, body:any }>}
 */
export function inject(app, { method = 'GET', url, headers = {}, body, ip = '127.0.0.1', timeoutMs = 15_000, serverSession = false }) {
  return new Promise((resolve, reject) => {
    const socket = new Socket();
    Object.defineProperty(socket, 'remoteAddress', { value: ip, configurable: true });
    const req = new IncomingMessage(socket);
    req.method = String(method).toUpperCase();
    req.url = url;
    req.httpVersionMajor = 1;
    req.httpVersionMinor = 1;
    req.httpVersion = '1.1';
    const h = {};
    for (const [k, v] of Object.entries(headers)) if (v != null) h[k.toLowerCase()] = String(v);
    if (body !== undefined) h['content-type'] = 'application/json';
    req.headers = h;
    if (body !== undefined) req.body = body;
    if (serverSession) req[SERVER_SESSION] = true; // auth.js: a server-held credential, read-only
    req.complete = true;
    req.push(null);

    const res = new ServerResponse(req);
    const chunks = [];
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      const e = new Error(`The ${req.method} ${url.split('?')[0]} call did not answer within ${Math.round(timeoutMs / 1000)}s.`);
      e.code = 'jarvis_step_timeout';
      reject(e);
    }, timeoutMs);
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const raw = Buffer.concat(chunks);
      const type = String(res.getHeader('content-type') || '');
      let parsed = raw;
      if (type.includes('json')) {
        try { parsed = raw.length ? JSON.parse(raw.toString('utf8')) : null; } catch { parsed = null; }
      } else if (type.startsWith('text/')) {
        parsed = raw.toString('utf8');
      }
      resolve({ status: res.statusCode, headers: res.getHeaders(), body: parsed });
    };
    res.write = function write(chunk, enc, cb) {
      if (chunk != null) chunks.push(toBuf(chunk, enc));
      if (typeof enc === 'function') enc(); else if (typeof cb === 'function') cb();
      return true;
    };
    res.end = function end(chunk, enc, cb) {
      if (typeof chunk === 'function') { cb = chunk; chunk = null; } else if (typeof enc === 'function') { cb = enc; enc = undefined; }
      if (chunk != null) chunks.push(toBuf(chunk, enc));
      if (!this.headersSent) { try { this.writeHead(this.statusCode); } catch { /* headers are informational here */ } }
      this.finished = true;
      finish();
      if (typeof cb === 'function') cb();
      process.nextTick(() => this.emit('finish'));
      return this;
    };

    try {
      app.handle(req, res, (err) => {
        // Only reached when nothing answered (the app's own 404/error
        // handlers normally do).
        if (settled) return;
        res.statusCode = err ? (err.status || 500) : 404;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ error: err ? 'Internal server error' : 'Not found' }));
      });
    } catch (e) {
      if (!settled) { settled = true; clearTimeout(timer); reject(e); }
    }
  });
}

/** The verified credential of the outer request, for forwarding. */
export function credentialOf(req) {
  const header = req.headers?.authorization || '';
  if (header.startsWith('Bearer ')) return header.slice(7);
  return req.cookies?.sk_token || null;
}

const qs = (query) => {
  if (!query) return '';
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

/**
 * A caller bound to the signed-in owner's request: ctx.call('GET',
 * '/manager/members', { query }). Paths are relative to /api.
 *
 * An inner 401 is never passed through as 401: the frontend signs the user
 * out on any 401 (api.js), and the outer request was already authenticated
 * -- an inner 401 means the session ended mid-turn, which the route layer
 * reports as a refusal instead.
 */
export function makeCaller(req, { timeoutMs = 15_000, onCall } = {}) {
  return makeTokenCaller(req.app, credentialOf(req), { timeoutMs, onCall, ip: req.ip });
}

/**
 * The same caller for a credential the server holds itself (the morning
 * briefing runs while the owner is away). readOnly refuses anything but
 * GET before it reaches a route, so such a caller can never change data.
 * serverSession: the credential is signServerSession's, not a sign-in.
 */
export function makeTokenCaller(app, token, { timeoutMs = 15_000, onCall, ip, readOnly = false, serverSession = false } = {}) {
  return async function call(method, path, { body, query } = {}) {
    if (!path.startsWith('/')) throw new Error('jarvis: path must start with /');
    if (readOnly && String(method).toUpperCase() !== 'GET') {
      const e = new Error('This only reads: it cannot change anything.');
      e.code = 'jarvis_read_only';
      throw e;
    }
    const started = Date.now();
    const out = await inject(app, {
      method,
      url: `/api${path}${qs(query)}`,
      headers: {
        authorization: token ? `Bearer ${token}` : undefined,
        [JARVIS_CALL_HEADER]: '1',
        'user-agent': 'gym-os-jarvis',
      },
      body,
      ip: ip || '127.0.0.1',
      timeoutMs,
      serverSession,
    });
    if (onCall) onCall({ method, path, status: out.status, ms: Date.now() - started });
    return out;
  };
}
