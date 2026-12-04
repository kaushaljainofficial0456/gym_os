// ============================================================
// YOUR OWN MODELS -- a plain HTTP contract for self-hosted speech
// (IndicF5, XTTS, any TTS you run) and a self-built AI agent.
//
// Point FOLLOWUP_SPEECH_HTTP_URL / FOLLOWUP_AGENT_HTTP_URL at your server
// and set FOLLOWUP_HTTP_TOKEN; every request carries
// `Authorization: Bearer <token>`. Nothing else in the app changes.
//
// SPEECH contract
//   GET  {url}/voices
//        -> { voices: [{ id, name, gender?, accent?, languages?: ['kn','hi'] }] }
//   POST {url}/synthesize   { voice, text, language }   (language: en, hi, kn, ta, te, mr, bn, gu, ml, pa)
//        -> audio/wav (8 kHz mono preferred; anything WAV works)
//
// AGENT contract (your agent places the call and talks; we decide who and why)
//   PUT  {url}/agents/{id?}   { name, prompt, first_message, language, voice, max_seconds,
//                               tools: [{ name, description, url, parameters (JSON schema) }],
//                               tool_key, data_collection: { field: description } }
//        -> { id }
//        During a call, call a tool by POSTing JSON to its url with header
//        X-Barbell-Tool-Key: <tool_key> and `followup_job` set to the call's
//        variables.followup_job. Say only what the tool's answer allows
//        (e.g. confirm a call back only when it returns status "scheduled").
//   POST {url}/calls          { agent_id, line, to, variables }   (variables.followup_job is opaque: echo it back)
//        -> { id }
//   When the call ends, POST https://<app>/api/followups/hooks/agent/http with JSON
//        { followup_job, call_id, status: completed|no_answer|busy|failed, duration_secs,
//          outcome: renewing|will_pay|coming_back|not_interested|callback_requested|opted_out|wrong_number|question_open|not_understood|no_conversation|other,
//          summary, renewal_interest?: yes|maybe|no|unknown, unanswered_question?, objection?, understood?: boolean,
//          transcript?: [{ role: agent|member, text, secs? }] }
//        and header X-Followup-Signature: hex HMAC-SHA256 of the raw body with FOLLOWUP_HTTP_TOKEN.
//   GET  {url}/calls/{id}     (so a result whose webhook was lost is not lost)
//        -> the same JSON as the result above while the call has ended, or
//           { status: "in_progress" } while it is still running; 404 if unknown.
//        call_id must be {id} and followup_job the one sent: a result that names
//        another call is never billed.
//   GET  {url}/calls?followup_job={token}   (optional: a placement that timed out)
//        -> { calls: [{ id }] } -- every call placed with that followup_job, and
//           complete: false if you could not search everything; 404 if you do
//           not support searching (we then never assume the call was not placed).
//   duration_secs is the length the member was on the call; the AI's own
//        max_seconds is the most that is ever billed.
// ============================================================
import crypto from 'node:crypto';
import { toolKey } from '../config.js';

const env = (k) => String(process.env[k] || '').trim().replace(/\/+$/, '');
const token = () => env('FOLLOWUP_HTTP_TOKEN');
const headers = (json = true) => ({ Authorization: `Bearer ${token()}`, ...(json ? { 'Content-Type': 'application/json' } : {}) });

async function call(base, path, { method = 'GET', body, raw = false, what }) {
  if (!base) throw Object.assign(new Error(`${what}: your server is not configured`), { status: 503 });
  const res = await fetch(`${base}${path}`, { method, headers: headers(!!body), body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw Object.assign(new Error(`${what} failed on your server (${res.status})`), { status: 502, upstream: res.status });
  return raw ? Buffer.from(await res.arrayBuffer()) : res.json();
}

export const speech = {
  id: 'http',
  label: 'Your speech server',
  languages: null,
  features: { library: true, design: false, clone: false },
  configured: () => !!env('FOLLOWUP_SPEECH_HTTP_URL'),
  async listVoices() {
    const r = await call(env('FOLLOWUP_SPEECH_HTTP_URL'), '/voices', { what: 'Listing voices' });
    return (r.voices || []).map((v) => ({ voice_id: String(v.id), name: v.name || String(v.id), gender: v.gender || null, accent: v.accent || null, languages: v.languages || null, description: 'Your own model', preview_url: null }));
  },
  async synthesize({ voiceId, text, language }) {
    const audio = await call(env('FOLLOWUP_SPEECH_HTTP_URL'), '/synthesize', { method: 'POST', raw: true, body: { voice: voiceId, text, language }, what: 'Making the voice message' });
    return { audio, model: 'self-hosted' };
  },
};

export const conversation = {
  id: 'http',
  label: 'Your agent server',
  configured: () => !!env('FOLLOWUP_AGENT_HTTP_URL'),
  async upsertAgent({ agentId, name, prompt, firstMessage, language, voiceId, maxSecs, tools = [], dataCollection = null }) {
    const r = await call(env('FOLLOWUP_AGENT_HTTP_URL'), `/agents${agentId ? `/${encodeURIComponent(agentId)}` : ''}`, {
      method: 'PUT',
      body: { name, prompt, first_message: firstMessage, language, voice: voiceId, max_seconds: maxSecs, tools, tool_key: toolKey(), data_collection: dataCollection },
      what: 'Saving the AI agent',
    });
    return String(r.id);
  },
  async startCall({ agentId, lineRef, to, variables }) {
    const r = await call(env('FOLLOWUP_AGENT_HTTP_URL'), '/calls', { method: 'POST', body: { agent_id: agentId, line: lineRef, to, variables }, what: 'Placing the AI call' });
    // Accepted without an id: the call may be under way -- an unknown outcome, not a failure.
    if (r?.id === undefined || r?.id === null || r?.id === '') throw Object.assign(new Error('Your agent server accepted the call but returned no id'), { status: 502, ambiguous: true, provider: 'http' });
    return { ref: String(r.id) };
  },
  /** A lost result, read back from your agent server. See the contract above. */
  async fetchResult(ref) {
    const base = env('FOLLOWUP_AGENT_HTTP_URL');
    if (!ref || !base) return null;
    const res = await fetch(`${base}/calls/${encodeURIComponent(ref)}`, { headers: headers(false), signal: AbortSignal.timeout(30_000) });
    if (res.status === 404) return null;
    if (!res.ok) throw Object.assign(new Error(`Reading the AI call failed on your server (${res.status})`), { status: 502, upstream: res.status, provider: 'http' });
    const body = await res.text();
    const e = JSON.parse(body);
    if (!['completed', 'no_answer', 'busy', 'failed'].includes(e.status)) return { final: false };
    return { final: true, result: this.parseResult(body) };
  },
  /** Calls placed with this job's token, for a placement that timed out. See the contract above. */
  async findCall({ token }) {
    const base = env('FOLLOWUP_AGENT_HTTP_URL');
    if (!token || !base) return null;
    const res = await fetch(`${base}/calls?${new URLSearchParams({ followup_job: token })}`, { headers: headers(false), signal: AbortSignal.timeout(30_000) });
    if (res.status === 404 || res.status === 405) return null;   // searching not supported
    if (!res.ok) throw Object.assign(new Error(`Searching for the AI call failed on your server (${res.status})`), { status: 502, upstream: res.status, provider: 'http' });
    const j = await res.json().catch(() => ({}));
    const calls = (Array.isArray(j?.calls) ? j.calls : []).filter((c) => c && c.id !== undefined && c.id !== null).map((c) => ({ ref: String(c.id), token }));
    return { complete: j?.complete !== false, calls };
  },
  verifyWebhook(rawBody, hdrs) {
    const sig = String(hdrs['x-followup-signature'] || '');
    if (!token() || !sig) return false;
    const want = crypto.createHmac('sha256', token()).update(rawBody).digest('hex');
    return want.length === sig.length && crypto.timingSafeEqual(Buffer.from(want), Buffer.from(sig));
  },
  parseResult(rawBody) {
    const e = JSON.parse(rawBody);
    const transcript = (Array.isArray(e.transcript) ? e.transcript : []).filter((t) => t && typeof t.text === 'string')
      .map((t) => ({ role: t.role === 'agent' ? 'agent' : 'member', text: t.text, ...(Number.isFinite(Number(t.secs)) ? { secs: Number(t.secs) } : {}) }));
    return {
      provider: 'http', token: e.followup_job, ref: e.call_id === undefined || e.call_id === null ? null : String(e.call_id), status: e.status,
      // Missing is null ("unknown"), never 0: a connected call is not settled at zero.
      duration: e.duration_secs === undefined || e.duration_secs === null || e.duration_secs === '' || !Number.isFinite(Number(e.duration_secs)) ? null : Math.max(0, Math.round(Number(e.duration_secs))),
      outcome: e.outcome || null, summary: e.summary || null,
      renewal_interest: e.renewal_interest || null, unanswered_question: e.unanswered_question || null, objection: e.objection || null,
      understood: typeof e.understood === 'boolean' ? e.understood : null, transcript,
    };
  },
};
