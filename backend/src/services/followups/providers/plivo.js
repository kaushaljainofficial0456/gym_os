// ============================================================
// PLIVO -- the phone calls and the WhatsApp messages.
//
// VOICE-MESSAGE CALLS. One Voice API call per contact
// (POST /v1/Account/{auth_id}/Call/, JSON, Basic auth). When the member
// picks up, Plivo asks our answer URL what to do; we answer with Plivo XML
// that plays the message (already made: a signed WAV URL) inside
// <GetDigits>, so one key press comes back to our keypress URL, and then
// hangs up. How the call ended comes to our hangup URL. Every URL carries
// the contact's signed job token (?j=), so each callback is tied to its job
// and cannot be forged.
//
// CALL IDS. Placing a call returns a request_uuid. Plivo's own call id
// (CallUUID) exists only once the call starts, and its records can be read
// only by CallUUID -- there is no look-up by request_uuid. Every callback
// carries both, so the first one for a contact swaps its reference to the
// CallUUID (engine.adoptCallRef) and later look-ups use that. A contact
// whose placement outcome is unknown is searched for by number and time
// (findCall).
//
// WHATSAPP. Meta-approved templates through the Messages API
// (type "whatsapp"). Delivery reports come to our URL with the job token;
// member replies come to the WhatsApp Business account's webhook (set once
// in the Plivo console, with a signed key -- see the admin console).
//
// NO SMS. Plivo no longer sends domestic India SMS over DLT routes, so there
// is no SMS adapter here; SMS shows "coming soon" (providers/index.js).
//
// Written from Plivo's public docs (2026-12) and NOT yet verified on a live
// account: callback fields and formats the docs do not pin down are read
// defensively (docs/FOLLOWUPS.md, "Things to verify on the live account").
// ============================================================
import { plivoEnv, publicBase } from '../config.js';
import { toMetaBody } from '../render.js';

const TIMEOUT_MS = 20_000;

function auth() {
  const pl = plivoEnv();
  if (!pl.authId || !pl.authToken) { const e = new Error('Plivo is not configured'); e.status = 503; throw e; }
  return { pl, header: `Basic ${Buffer.from(`${pl.authId}:${pl.authToken}`).toString('base64')}` };
}

/** One request to the account's API. Never logs or returns the credentials. */
async function api(path, { method = 'GET', body } = {}) {
  const { pl, header } = auth();
  return fetch(`${pl.base}/v1/Account/${encodeURIComponent(pl.authId)}${path}`, {
    method,
    headers: { Authorization: header, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

async function readError(res, what) {
  const text = await res.text().catch(() => '');
  let msg = '';
  try {
    const j = JSON.parse(text);
    msg = typeof j?.error === 'string' ? j.error : j?.error ? JSON.stringify(j.error) : (j?.message || '');
  } catch { msg = text.replace(/<[^>]+>/g, ' ').trim(); }
  const e = new Error(`${what} failed (${res.status})${msg ? `: ${String(msg).slice(0, 200)}` : ''}`);
  e.status = res.status === 429 ? 429 : 502;
  e.upstream = res.status;   // the provider's own status: 5xx/429 is an outage, 401/403 our keys, other 4xx this contact
  e.provider = 'plivo';
  return e;
}

/** A 2xx without an id: Plivo ACCEPTED the request, so it may well be under way -- an unknown outcome, never a failure to retry. */
const accepted = (msg) => Object.assign(new Error(msg), { status: 502, ambiguous: true, provider: 'plivo' });

/** "+91 98765 00001" -> "919876500001": Plivo takes E.164 digits without the plus. */
export const e164 = (n) => String(n || '').replace(/\D/g, '');
const digits10 = (n) => String(n || '').replace(/\D/g, '').slice(-10);
const pick = (o, ...keys) => { for (const k of keys) if (o?.[k] !== undefined && o[k] !== null && o[k] !== '') return o[k]; return undefined; };

/** Seconds, or null when the payload does not say (never a silent 0). */
function seconds(...values) {
  for (const v of values) {
    if (v === undefined || v === null || v === '') continue;
    const n = Number(v);
    if (Number.isFinite(n) && n >= 0) return Math.round(n);
  }
  return null;
}

/* ---------------- voice-message calls ---------------- */

const hook = (path, token) => `${publicBase()}/api/followups/hooks/plivo/${path}?j=${encodeURIComponent(token)}`;

/** The callback URLs of one contact's call, each signed with its job token. */
export const callUrls = (token) => ({ answer: hook('answer', token), hangup: hook('status', token), keypress: hook('keypress', token) });

/**
 * Place one call. `timeLimit` is the longest it may run (seconds) -- the
 * authorised maximum the engine bills at most. Returns { ref: request_uuid }.
 */
export async function placeCall({ to, callerId, answerUrl, hangupUrl, timeLimit = 120, ringTimeout = 30 }) {
  const res = await api('/Call/', {
    method: 'POST',
    body: {
      from: e164(callerId), to: e164(to),
      answer_url: answerUrl, answer_method: 'POST',
      hangup_url: hangupUrl, hangup_method: 'POST',
      ring_timeout: ringTimeout, time_limit: timeLimit,
    },
  });
  if (!res.ok) throw await readError(res, 'Placing the call');
  const j = await res.json().catch(() => ({}));
  const ref = Array.isArray(j?.request_uuid) ? j.request_uuid[0] : j?.request_uuid;
  // Accepted without its id: the call may be ringing. The engine keeps the
  // hold and waits for the callbacks (they carry our signed token) or finds
  // the call (findCall).
  if (!ref) throw accepted('Plivo accepted the call but returned no request id');
  return { ref: String(ref) };
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const XML = '<?xml version="1.0" encoding="UTF-8"?>';
/** The keys a voice message offers: 1 call me back, 2 on it, 9 stop calls (render.js). */
const KEYS = '129';

/**
 * What the member hears once they pick up: the message, waiting for one
 * key; then the keypad menu once more; then goodbye. A key goes to
 * `keypressUrl` (Plivo posts Digits there and plays what it answers).
 */
export function messageXml({ main, menu, keypressUrl }) {
  const gather = (audio) => `<GetDigits action="${esc(keypressUrl)}" method="POST" numDigits="1" timeout="6" retries="1" validDigits="${KEYS}" redirect="true"><Play>${esc(audio)}</Play></GetDigits>`;
  return `${XML}<Response>${gather(main)}${menu ? gather(menu) : ''}<Hangup/></Response>`;
}

/** Play one line (or nothing) and hang up. */
export function playXml(audio = null) {
  return `${XML}<Response>${audio ? `<Play>${esc(audio)}</Play>` : ''}<Hangup/></Response>`;
}

/** "2" -> "2"; anything but a keypad digit -> null. The first key pressed is the choice. */
export function parseDigits(raw) {
  const m = String(raw ?? '').match(/[0-9]/);
  return m ? m[0] : null;
}

// Plivo's CallStatus values (XML request parameters): ringing, in-progress,
// completed, busy, failed, timeout, no-answer -- plus cancel for a call
// hung up before it was answered.
const STATUS_MAP = {
  completed: 'completed', 'in-progress': 'answered', answered: 'answered', ringing: null, 'early-media': null, queued: null,
  busy: 'busy', 'no-answer': 'no_answer', timeout: 'no_answer', failed: 'failed', cancel: 'failed', canceled: 'failed', cancelled: 'failed',
};
const mapStatus = (raw) => { const k = String(raw || '').trim().toLowerCase(); return k in STATUS_MAP ? STATUS_MAP[k] : (k ? 'failed' : null); };

/**
 * Normalise an answer or hangup callback: { ref (CallUUID), requestRef
 * (RequestUUID), status, duration }. Plivo's hangup request carries
 * Duration and BillDuration (seconds the call was connected); a missing
 * length is null -- "unknown" -- and the engine keeps the hold and asks
 * Plivo's call record (fetchCall) instead of billing 0 minutes.
 */
export function parseCallStatus(payload) {
  const p = payload || {};
  return {
    ref: pick(p, 'CallUUID', 'CallUuid', 'call_uuid') || null,
    requestRef: pick(p, 'RequestUUID', 'RequestUuid', 'request_uuid') || null,
    status: mapStatus(pick(p, 'CallStatus', 'Status', 'call_status')),
    duration: seconds(pick(p, 'BillDuration', 'bill_duration'), pick(p, 'Duration', 'duration')),
  };
}

/**
 * A call record's outcome. Plivo's records have no status field: an
 * answered call has an answer time and a bill_duration (seconds); otherwise
 * hangup_cause_code says why it did not connect (3010/3100 busy, 3000 no
 * answer, 6010 ring timeout; docs: voice/troubleshooting/hangup-causes).
 */
function recordOutcome(c) {
  const secs = seconds(c?.bill_duration, c?.call_duration);
  const answerTime = String(c?.answer_time || '').trim();
  if ((secs !== null && secs > 0) || (answerTime && !/^0{4}/.test(answerTime))) return { status: 'completed', duration: secs };
  const code = Number(c?.hangup_cause_code);
  const name = String(c?.hangup_cause_name || '').toLowerCase();
  if (code === 3010 || code === 3100 || /busy/.test(name)) return { status: 'busy', duration: 0 };
  if (code === 3000 || code === 6010 || /no answer|ring timeout/.test(name)) return { status: 'no_answer', duration: 0 };
  return { status: 'failed', duration: 0 };
}

/**
 * Plivo's own record of a call (GET /Call/{call_uuid}/), the fallback when
 * the hangup callback is late or lost. A call still on is read from the live
 * calls (?status=live). Returns { ref, status, duration } or null when Plivo
 * has no such call -- which is also the answer for a reference that is still
 * the request_uuid (Plivo cannot be asked by that), so it is never taken as
 * "did not happen" on its own (engine.lookupCall).
 */
export async function fetchCall(callUuid) {
  if (!callUuid) return null;
  const path = `/Call/${encodeURIComponent(callUuid)}/`;
  let res = await api(path);
  if (res.status === 404) {
    res = await api(`${path}?status=live`);
    if (res.status === 404) return null;
    if (!res.ok) throw await readError(res, 'Reading the call');
    const live = await res.json().catch(() => ({}));
    return { ref: live.call_uuid || null, status: 'answered', duration: null };
  }
  if (!res.ok) throw await readError(res, 'Reading the call');
  const c = await res.json().catch(() => ({}));
  return { ref: c.call_uuid || null, ...recordOutcome(c) };
}

const IST_MS = 5.5 * 3600_000;
/** Plivo's filters take "YYYY-MM-DD HH:mm:ss". */
const plivoTime = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
/**
 * A record's time as epoch ms. The docs do not say which time zone record
 * times are in, so a time without a zone is read both as UTC and as India
 * time: a call is never missed because of the zone.
 */
function timesOf(s) {
  const str = String(s || '').trim();
  if (!str) return [];
  if (/(?:[zZ]|[+-]\d\d:?\d\d)$/.test(str)) { const t = Date.parse(str.replace(' ', 'T')); return Number.isFinite(t) ? [t] : []; }
  const t = Date.parse(`${str.replace(' ', 'T')}Z`);
  return Number.isFinite(t) ? [t, t - IST_MS] : [];
}

/**
 * Find a call whose placement outcome is unknown (the request timed out, or
 * Plivo accepted it without an id): the account's call records
 * (GET /Call/), filtered by the member's number and a widened end-time
 * window, then matched on the number (either leg), our caller line when
 * known, and the placement time. Records exist only for calls that ended.
 * Returns { complete, calls: [{ ref, to, from, status, duration }] }:
 * `complete` false when there were more pages than we read, so an empty
 * answer is not evidence.
 */
export async function findCall({ to, callerId = null, afterMs, beforeMs }) {
  const want = digits10(to);
  if (!want) return { complete: true, calls: [] };
  const line = digits10(callerId);
  const slack = 6 * 3600_000;
  const q = { to_number: e164(to), end_time__gte: plivoTime(afterMs - slack), end_time__lte: plivoTime(beforeMs + slack), limit: '20' };
  const calls = [];
  for (let page = 0; page < 5; page++) {
    const res = await api(`/Call/?${new URLSearchParams({ ...q, offset: String(page * 20) })}`);
    if (!res.ok) throw await readError(res, 'Searching for the call');
    const j = await res.json().catch(() => ({}));
    const objs = Array.isArray(j?.objects) ? j.objects : [];
    for (const c of objs) {
      const legs = [digits10(c?.to_number), digits10(c?.from_number)];
      if (!legs.includes(want)) continue;
      if (line && !legs.includes(line)) continue;
      const t = timesOf(c.initiation_time || c.end_time);
      if (t.length && !t.some((x) => x >= afterMs - 5 * 60_000 && x <= beforeMs + 10 * 60_000)) continue;
      calls.push({ ref: c.call_uuid || null, to: c.to_number || null, from: c.from_number || null, ...recordOutcome(c), token: null });
    }
    const more = j?.meta ? !!j.meta.next : objs.length >= 20;
    if (!more) return { complete: true, calls };
  }
  return { complete: false, calls };
}

/* ---------------- WhatsApp ---------------- */

/** Send one approved template. Returns { ref: message_uuid }. */
export async function sendTemplate({ from, to, templateName, language, params = [], statusUrl = null }) {
  const res = await api('/Message/', {
    method: 'POST',
    body: {
      src: e164(from), dst: e164(to), type: 'whatsapp',
      template: {
        name: templateName,
        language,
        components: params.length ? [{ type: 'body', parameters: params.map((t) => ({ type: 'text', text: String(t) })) }] : [],
      },
      ...(statusUrl ? { url: statusUrl, method: 'POST' } : {}),
    },
  });
  if (!res.ok) throw await readError(res, 'Sending the WhatsApp message');
  const j = await res.json().catch(() => ({}));
  const ref = Array.isArray(j?.message_uuid) ? j.message_uuid[0] : j?.message_uuid;
  if (!ref) throw accepted('Plivo accepted the WhatsApp message but returned no message id');
  return { ref: String(ref) };
}

const templateState = (raw, allowed) => { const s = String(raw || '').toLowerCase(); return allowed.includes(s) ? s : 'pending'; };

function waba() {
  const { pl } = auth();
  if (!pl.wabaId) { const e = new Error('The WhatsApp Business account id (PLIVO_WABA_ID) is not configured'); e.status = 503; throw e; }
  return pl.wabaId;
}

/** Submit a template to Meta (through Plivo's WhatsApp Templates API) for approval. */
export async function createTemplate({ name, language, category, body, examples = {}, quickReplies = [] }) {
  const id = waba();
  const meta = toMetaBody(body);
  const components = [{ type: 'BODY', text: meta.text, ...(meta.order.length ? { example: { body_text: [meta.order.map((k) => String(examples[k] || k))] } } : {}) }];
  if (quickReplies?.length) components.push({ type: 'BUTTONS', buttons: quickReplies.map((t) => ({ type: 'QUICK_REPLY', text: String(t).slice(0, 25) })) });
  const res = await api(`/WhatsApp/Template/${encodeURIComponent(id)}/`, {
    method: 'POST',
    body: { name, language, category: String(category || 'UTILITY').toUpperCase(), components },
  });
  if (!res.ok) throw await readError(res, 'Submitting the template');
  const j = await res.json().catch(() => ({}));
  return { status: templateState(j?.template_status, ['approved', 'rejected', 'pending']) };
}

/** Meta's verdict on a submitted template. */
export async function templateStatus({ name }) {
  const id = waba();
  const res = await api(`/WhatsApp/Template/${encodeURIComponent(id)}/?${new URLSearchParams({ template_name: name, limit: '20' })}`);
  if (!res.ok) throw await readError(res, 'Checking the template');
  const j = await res.json().catch(() => ({}));
  const list = [j?.objects, j?.templates, j?.data].find(Array.isArray) || [];
  const t = list.find((x) => (x?.name || x?.template_name) === name) || list[0] || {};
  return { status: templateState(t.status || t.template_status, ['approved', 'rejected', 'pending', 'paused', 'disabled']), reason: t.rejected_reason || t.reason || null };
}

/**
 * A message delivery report: { ref, status }. Plivo's states are queued,
 * sent, delivered, undelivered, failed and (WhatsApp only) read. Failure is
 * read first -- "undelivered" contains "deliver", and taking it for a
 * delivery would keep a failed message's charge instead of refunding it.
 */
export function parseMessageStatus(payload) {
  const p = payload || {};
  const raw = String(pick(p, 'Status', 'status', 'MessageState', 'message_state') || '').toLowerCase();
  const status = /fail|undeliv|reject|expired/.test(raw) ? 'failed' : raw === 'read' ? 'read' : /deliver/.test(raw) ? 'delivered' : raw === 'sent' ? 'sent' : null;
  return { ref: pick(p, 'MessageUUID', 'MessageUuid', 'message_uuid') || null, status };
}

const phone = (v) => (v === undefined || v === null ? null : String(v).replace(/^whatsapp:/i, '').slice(0, 30));

/**
 * The WhatsApp Business account's webhook (member replies, and any delivery
 * report sent there) as provider-neutral events:
 * { statuses: [{ ref, status }], replies: [{ from, to, text }] }. Plivo
 * posts From, To, Text, Type and MessageUUID; a button reply's field is not
 * documented, so its known names are tried. Anything else is ignored, never
 * thrown on.
 */
export function parseWhatsAppEvents(body) {
  const b = body && typeof body === 'object' ? body : {};
  const items = Array.isArray(b) ? b : Array.isArray(b.messages) ? b.messages : Array.isArray(b.statuses) ? b.statuses : [b];
  const out = { statuses: [], replies: [] };
  for (const m of items) {
    if (!m || typeof m !== 'object') continue;
    const type = String(pick(m, 'Type', 'MessageType', 'type', 'message_type') || '').toLowerCase();
    if (type && type !== 'whatsapp') continue;                    // another channel's event
    const text = pick(m, 'Text', 'Body', 'ButtonText', 'ButtonPayload', 'text', 'body');
    const from = phone(pick(m, 'From', 'from'));
    if (typeof text === 'string' && text.trim() && from) {
      out.replies.push({ from, to: phone(pick(m, 'To', 'to')), text: text.slice(0, 200) });
      continue;
    }
    const s = parseMessageStatus(m);
    if (s.ref && s.status) out.statuses.push({ ref: String(s.ref).slice(0, 200), status: s.status });
  }
  return out;
}

/* ---------------- provider-neutral adapters (see ./index.js) ---------------- */

export const telephony = {
  id: 'plivo',
  placeMessageCall({ to, callerId, token, timeLimit }) {
    const u = callUrls(token);
    return placeCall({ to, callerId, answerUrl: u.answer, hangupUrl: u.hangup, ...(timeLimit ? { timeLimit } : {}) });
  },
  parseCallStatus,
  parseDigits,
  fetchCall,
  findCall,
  messageXml,
  playXml,
  callUrls,
};

export const whatsapp = {
  id: 'plivo',
  defaultFrom: () => plivoEnv().whatsappFrom || null,
  sendTemplate: ({ token, ...rest }) => sendTemplate({ ...rest, statusUrl: token ? hook('message', token) : null }),
  createTemplate,
  templateStatus,
  toMetaBody,
  parseEvents: parseWhatsAppEvents,
  parseStatus: parseMessageStatus,
};
