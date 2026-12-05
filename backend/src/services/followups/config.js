// ============================================================
// FOLLOW-UPS CONFIG -- which providers are configured, which mode the
// feature runs in, and the signing used on every public callback URL.
//
//   live  Plivo keys, a speech engine and a public URL: real calls and
//         WhatsApp messages.
//   test  keys missing, outside production: everything is simulated
//         (providers/mock.js) so the whole flow can be tried end to end.
//   off   keys missing in production: owners can set things up; nothing
//         is ever sent and nothing is simulated (a simulated call in
//         production would be a lie told to a paying owner).
//
// PROVIDERS FOR NOW (December 2026): Plivo places the calls and sends the
// WhatsApp messages; Sarvam (or your own speech server) speaks. Two things
// have no live provider yet, so they show "coming soon" outside test mode:
//   SMS                Plivo no longer sends domestic India (DLT) SMS.
//   AI conversations   Plivo's AI agent has no public API yet; they run
//                      only on your own agent server (FOLLOWUP_AGENT_HTTP_URL).
//
// Secrets are read from the environment only. Nothing here is ever sent
// to the browser except booleans saying what is configured.
// ============================================================
import crypto from 'node:crypto';
import { config } from '../../config.js';

const env = (k) => String(process.env[k] || '').trim();

export function plivoEnv() {
  return {
    authId: env('PLIVO_AUTH_ID'),
    authToken: env('PLIVO_AUTH_TOKEN'),
    base: (env('PLIVO_API_BASE') || 'https://api.plivo.com').replace(/\/+$/, ''),
    callerId: env('PLIVO_CALLER_ID'),           // the platform's own line, for gyms without one
    whatsappFrom: env('PLIVO_WHATSAPP_FROM'),   // the platform's WhatsApp sender, for gyms without one
    wabaId: env('PLIVO_WABA_ID'),               // the WhatsApp Business account templates are submitted to
  };
}

/** Where providers call us back. Same host as the app on Vercel. */
export function publicBase() {
  return (env('PUBLIC_BASE_URL') || config.frontendUrl || '').replace(/\/+$/, '');
}

const isHttpsPublic = (u) => /^https:\/\//.test(u) && !/localhost|127\.0\.0\.1/.test(u);

/** What is configured, as booleans, plus the mode. Safe to show an owner. */
export function setupStatus() {
  const pl = plivoEnv();
  const wanted = env('FOLLOWUP_PROVIDER').toLowerCase();
  const calls = !!(pl.authId && pl.authToken);
  const voice = !!(env('SARVAM_API_KEY') || env('FOLLOWUP_SPEECH_HTTP_URL'));
  const base = isHttpsPublic(publicBase());
  const live = wanted === 'plivo' && calls && voice && base;
  const production = config.nodeEnv === 'production';
  const mode = live ? 'live' : (production ? 'off' : 'test');
  const missing = [];
  if (wanted !== 'plivo') missing.push('FOLLOWUP_PROVIDER=plivo');
  if (!calls) missing.push('Plivo account (PLIVO_AUTH_ID and PLIVO_AUTH_TOKEN)');
  if (!voice) missing.push('a speech provider (Sarvam or your own)');
  if (!base) missing.push('PUBLIC_BASE_URL (https)');
  return {
    mode,
    missing: live ? [] : missing,
    voicePreviews: voice,                           // "Hear it" works whenever a speech engine is set
    agentCalls: live && !!env('FOLLOWUP_AGENT_HTTP_URL'), // AI conversations: only your own agent server for now
    whatsapp: live,                                 // the sender is per gym (or the platform's); checked when sending
    sms: false,                                     // no SMS provider for now (Plivo has no domestic India DLT route)
    platformLine: !!pl.callerId,
  };
}

export const followupMode = () => setupStatus().mode;

/* ---- signing: every public URL we hand a provider carries a MAC ---- */
const signingKey = () => crypto.createHmac('sha256', String(config.jwtSecret || 'dev')).update('followups:v1').digest();

export function sign(value) {
  return crypto.createHmac('sha256', signingKey()).update(String(value)).digest('base64url').slice(0, 22);
}

export function verify(value, mac) {
  if (!value || !mac) return false;
  const a = Buffer.from(sign(value));
  const b = Buffer.from(String(mac));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * The key the platform's agent tools are called with (header
 * X-Barbell-Tool-Key). Derived from the server secret, so it is never stored
 * and rotates with it; each request ALSO carries the call's signed job token.
 */
export const toolKey = () => sign('agent-tools:v1');
export const checkToolKey = (k) => verify('agent-tools:v1', String(k || ''));

/**
 * `<jobId>.<mac>` -- carried in every callback URL we hand a provider for a
 * contact (`?j=`), so each callback is tied to its job and cannot be forged.
 */
export const jobToken = (jobId) => `${jobId}.${sign(jobId)}`;
export function readJobToken(token) {
  const s = String(token || '').replace(/^"+|"+$/g, '').trim();
  const dot = s.lastIndexOf('.');
  if (dot < 1) return null;
  const jobId = s.slice(0, dot);
  return verify(jobId, s.slice(dot + 1)) ? jobId : null;
}

export default { plivoEnv, publicBase, setupStatus, followupMode, sign, verify, jobToken, readJobToken };
