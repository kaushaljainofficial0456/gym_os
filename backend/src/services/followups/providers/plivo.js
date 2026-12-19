// ============================================================
// PLIVO -- calls, a TELEPHONY adapter (providers/index.js).
//
// Verified against Plivo's documentation, 15 November 2026:
//   Make a call   POST https://api.plivo.com/v1/Account/{auth_id}/Call/
//                 (HTTP Basic auth_id:auth_token) { from, to, answer_url,
//                 answer_method, hangup_url, hangup_method, ring_timeout,
//                 time_limit, machine_detection } -> { request_uuid }; the
//                 CallUUID arrives in the callbacks.
//   Call detail   GET  .../Call/{call_uuid}/  (call_duration, bill_duration,
//                 total_amount, hangup_cause_name)
//   Hang up       DELETE .../Call/{call_uuid}/
//   XML           <GetInput inputType="dtmf"> with nested <Play>; <Stream
//                 bidirectional="true" keepCallAlive="true"
//                 contentType="audio/x-mulaw;rate=8000">wss://...</Stream>
//   Signatures    X-Plivo-Signature-V3 (comma-separated when several tokens)
//                 + X-Plivo-Signature-V3-Nonce: base64 HMAC-SHA256 with the
//                 auth token over "<url>.<nonce>", where for GET <url> is the
//                 base URL + "?" + the query sorted by key ("k=v&k=v"), as in
//                 Plivo's own SDK (plivo-python signature_v3.py).
// Every callback we hand Plivo is a GET carrying our own signed job token
// (`j`), so a callback is authenticated twice: Plivo's signature and ours.
//
// India: the account must be in Plivo's India data region with KYC, and
// `from` must be a rented Indian number whose compliance is accepted.
// ============================================================
import crypto from 'node:crypto';

const env = (k) => String(process.env[k] || '').trim();
const TIMEOUT_MS = 15_000;

export function plivoEnv() {
  return {
    authId: env('PLIVO_AUTH_ID'),
    authToken: env('PLIVO_AUTH_TOKEN'),
    callerId: env('PLIVO_CALLER_ID'),                       // the platform's own rented number
    base: (env('PLIVO_API_BASE') || 'https://api.plivo.com').replace(/\/+$/, ''),
    // enforce (default): reject callbacks whose Plivo signature does not
    // verify; log: accept on our own signed token alone but log a warning
    // (for diagnosing the first test call). Never "off" in production.
    signatureMode: env('PLIVO_SIGNATURE_MODE') === 'log' ? 'log' : 'enforce',
    // AI calls only, opt-in: `hangup` stops the AI talking to voicemail, but
    // detection can hold the greeting for seconds after a person says hello.
    // Off by default; evaluate on the first test calls.
    machineDetection: env('PLIVO_MACHINE_DETECTION') || 'off',
  };
}

export const configured = () => { const e = plivoEnv(); return !!(e.authId && e.authToken); };

function auth() {
  const e = plivoEnv();
  if (!e.authId || !e.authToken) throw Object.assign(new Error('Plivo is not configured'), { status: 503 });
  return { e, header: `Basic ${Buffer.from(`${e.authId}:${e.authToken}`).toString('base64')}` };
}

async function readError(res, what) {
  let msg = '';
  try { const j = await res.json(); msg = j?.error || j?.message || ''; } catch { /* not JSON */ }
  const status = res.status === 401 || res.status === 403 ? 502 : res.status === 429 ? 429 : 502;
  return Object.assign(new Error(`${what} failed (${res.status})${msg ? `: ${String(msg).slice(0, 200)}` : ''}`), { status, provider: 'plivo' });
}

/** POST .../Call/ -> the request uuid (the call uuid comes in the callbacks). */
async function makeCall(body) {
  const { e, header } = auth();
  const res = await fetch(`${e.base}/v1/Account/${encodeURIComponent(e.authId)}/Call/`, {
    method: 'POST', headers: { Authorization: header, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw await readError(res, 'Placing the call');
  const j = await res.json().catch(() => ({}));
  const ref = j.request_uuid || (Array.isArray(j.request_uuid) ? j.request_uuid[0] : null);
  if (!ref) throw Object.assign(new Error('Plivo accepted the call but returned no request id'), { status: 502 });
  return String(Array.isArray(ref) ? ref[0] : ref);
}

const hookUrl = (base, path, token, extra = '') => `${base}/api/followups/hooks/plivo/${path}?j=${encodeURIComponent(token)}${extra}`;

/**
 * A prerecorded (keypad) call. `publicBase` is where Plivo reaches us; the
 * answer hook returns the XML that plays the audio made before dialling.
 */
export async function placeMessageCall({ to, callerId, token, publicBase, ringTimeout = 30, timeLimit = 180 }) {
  const ref = await makeCall({
    from: callerId, to,
    answer_url: hookUrl(publicBase, 'answer', token), answer_method: 'GET',
    hangup_url: hookUrl(publicBase, 'hangup', token), hangup_method: 'GET',
    ring_timeout: ringTimeout, time_limit: timeLimit,
  });
  return { ref };
}

/** An AI call: the answer hook returns the <Stream> to the voice service. */
export async function placeAgentCall({ to, callerId, token, publicBase, maxSecs = 180, ringTimeout = 30 }) {
  const e = plivoEnv();
  const ref = await makeCall({
    from: callerId, to,
    answer_url: hookUrl(publicBase, 'answer', token, '&m=agent'), answer_method: 'GET',
    hangup_url: hookUrl(publicBase, 'hangup', token), hangup_method: 'GET',
    ring_timeout: ringTimeout, time_limit: Math.min(600, Math.max(60, Math.round(maxSecs) + 30)),
    ...(e.machineDetection === 'hangup' || e.machineDetection === 'true' ? { machine_detection: e.machineDetection } : {}),
  });
  return { ref };
}

/** Hang up a live call (the voice service ends its own call after the goodbye). */
export async function hangupCall(callUuid) {
  if (!callUuid) return false;
  const { e, header } = auth();
  const res = await fetch(`${e.base}/v1/Account/${encodeURIComponent(e.authId)}/Call/${encodeURIComponent(callUuid)}/`, {
    method: 'DELETE', headers: { Authorization: header }, signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (res.status === 404) return false;                      // already over
  if (!res.ok && res.status !== 204) throw await readError(res, 'Hanging up');
  return true;
}

/* ---------------- callbacks ---------------- */

const num = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

/** Plivo's call status / hangup cause -> our job status. */
function mapStatus(status, cause, duration) {
  const s = String(status || '').toLowerCase();
  const c = String(cause || '').toLowerCase();
  if (/machine/.test(c)) return 'no_answer';                 // answering machine detected and hung up
  if (s === 'busy' || /busy/.test(c)) return 'busy';
  if (s === 'no-answer' || s === 'timeout' || /no answer|no_answer|timeout|unanswered/.test(c)) return 'no_answer';
  if (s === 'cancel' || s === 'canceled' || s === 'cancelled' || s === 'failed') return 'failed';
  if (s === 'completed') return duration === 0 && /reject|invalid|unallocated|fail/.test(c) ? 'failed' : 'completed';
  if (s === 'in-progress' || s === 'answered') return 'answered';
  if (s === 'ringing' || s === 'queued' || s === 'early-media') return null;
  return s ? 'failed' : null;
}

/**
 * A hangup callback as { ref, requestRef, status, duration, price }.
 * Duration: the billed seconds when Plivo sends them, else the call's
 * seconds; null when Plivo did not say (the engine then reconciles through
 * fetchCall instead of billing zero).
 */
export function parseCallStatus(payload) {
  const p = payload || {};
  const duration = num(p.BillDuration) ?? num(p.Duration);
  const talk = num(p.Duration);
  return {
    ref: p.CallUUID || null,
    requestRef: p.RequestUUID || null,
    status: mapStatus(p.CallStatus, p.HangupCauseName || p.HangupCause, talk),
    duration: talk ?? duration,
    billedSecs: num(p.BillDuration),
    price: num(p.TotalCost),
    answered: !!p.AnswerTime,
    cause: p.HangupCauseName || p.HangupCause || null,
  };
}

/** Call Detail record -> { status, duration, price } (null when not found). */
export async function fetchCall(callUuid) {
  if (!callUuid) return null;
  const { e, header } = auth();
  const res = await fetch(`${e.base}/v1/Account/${encodeURIComponent(e.authId)}/Call/${encodeURIComponent(callUuid)}/`, {
    headers: { Authorization: header, Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw await readError(res, 'Reading the call');
  const c = await res.json().catch(() => ({}));
  const duration = num(c.call_duration);
  const status = mapStatus(c.call_status || (duration > 0 ? 'completed' : ''), c.hangup_cause_name, duration);
  return { status, duration, price: num(c.total_amount) };
}

/** The key pressed, from a GetInput action: '0'..'9' or null. */
export function parseDigits(raw) {
  const m = String(raw ?? '').match(/[0-9]/);
  return m ? m[0] : null;
}

/* ---------------- XML ---------------- */

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const xml = (body) => `<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`;

/**
 * The prerecorded call: the message (notice + recording + menu) with keys
 * collected while it plays, then the menu once more. `mainSecs` sets how
 * long the first input window stays open (it covers the playback).
 */
export function messageXml({ mainUrl, menuUrl, digitsUrl, mainSecs = 20 }) {
  const input = (url, secs) => `<GetInput action="${esc(digitsUrl)}" method="GET" inputType="dtmf" numDigits="1" digitEndTimeout="5" executionTimeout="${Math.min(60, Math.max(5, Math.ceil(secs)))}" redirect="true"><Play>${esc(url)}</Play></GetInput>`;
  return xml(`${input(mainUrl, mainSecs + 6)}${menuUrl ? input(menuUrl, 8) : ''}`);
}

/** After a key: the matching thank-you line, then the call ends. */
export const afterXml = (url) => xml(url ? `<Play>${esc(url)}</Play>` : '');

const SPEAK_LANG = { en: 'en-IN', hi: 'hi-IN' };
/**
 * An AI call: stream both ways to the voice service. keepCallAlive makes
 * the lines after <Stream> run only if the stream ends without the voice
 * service hanging up: an apology (Plivo's own TTS, free on India routes)
 * and a hang-up, so a member never sits in silence.
 */
export function streamXml({ wsUrl, maxSecs = 180, language = 'en' }) {
  // Promises nothing: when the voice service ends a call on purpose after a
  // failure, it has already asked a person to call back.
  const apology = language === 'hi'
    ? 'क्षमा करें, यह कॉल जारी नहीं रह सकी। धन्यवाद।'
    : 'Sorry, we could not continue this call. Thank you.';
  return xml(
    `<Stream bidirectional="true" keepCallAlive="true" contentType="audio/x-mulaw;rate=8000" streamTimeout="${Math.round(maxSecs) + 15}">${esc(wsUrl)}</Stream>`
    + `<Speak language="${SPEAK_LANG[language] || 'en-IN'}">${esc(apology)}</Speak><Hangup/>`);
}

export const hangupXml = () => xml('<Hangup/>');

/* ---------------- signatures (V3) ---------------- */

/** "k=v&k=v", keys sorted, repeated keys' values sorted (as Plivo's SDKs). */
export function sortedQuery(params) {
  const keys = Object.keys(params).sort();
  const parts = [];
  for (const k of keys) {
    const v = params[k];
    for (const one of (Array.isArray(v) ? [...v].map(String).sort() : [String(v)])) parts.push(`${k}=${one}`);
  }
  return parts.join('&');
}

/** The string Plivo signs for a GET to `url` (scheme://host/path?sorted). */
export function signedUrlForGet(url) {
  const u = new URL(url);
  const params = {};
  for (const [k, v] of u.searchParams) {
    if (params[k] === undefined) params[k] = v;
    else params[k] = [].concat(params[k], v);
  }
  const q = sortedQuery(params);
  return `${u.protocol}//${u.host}${u.pathname}${q ? `?${q}` : ''}`;
}

export function signatureV3(url, nonce, authToken) {
  return crypto.createHmac('sha256', authToken).update(`${signedUrlForGet(url)}.${nonce}`).digest('base64');
}

/**
 * Check X-Plivo-Signature-V3 for a GET to `url` (the full public URL Plivo
 * called, query included). Several comma-separated signatures may be sent
 * (one per auth token); any match is enough.
 */
export function verifyV3({ url, nonce, signature, authToken = plivoEnv().authToken }) {
  if (!authToken || !nonce || !signature) return false;
  const want = Buffer.from(signatureV3(url, nonce, authToken));
  return String(signature).split(',').map((s) => s.trim()).some((s) => {
    const got = Buffer.from(s);
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  });
}

export const telephony = {
  id: 'plivo',
  label: 'Plivo',
  configured,
  placeMessageCall,
  placeAgentCall,
  parseCallStatus,
  fetchCall,
  parseDigits,
  hangupCall,
};
