// ============================================================
// FOLLOW-UPS CONFIG -- which providers are configured, which mode the
// feature runs in, and the signing used on every public callback URL.
//
//   live  Exotel + ElevenLabs keys and a public URL: real calls/messages.
//   test  keys missing, outside production: everything is simulated
//         (providers/mock.js) so the whole flow can be tried end to end.
//   off   keys missing in production: owners can set things up; nothing
//         is ever sent and nothing is simulated (a simulated call in
//         production would be a lie told to a paying owner).
//
// Secrets are read from the environment only. Nothing here is ever sent
// to the browser except booleans saying what is configured.
// ============================================================
import crypto from 'node:crypto';
import { config } from '../../config.js';

const env = (k) => String(process.env[k] || '').trim();

export function exotelEnv() {
  return {
    sid: env('EXOTEL_SID'),
    apiKey: env('EXOTEL_API_KEY'),
    apiToken: env('EXOTEL_API_TOKEN'),
    subdomain: env('EXOTEL_SUBDOMAIN') || 'api.in.exotel.com',
    callerId: env('EXOTEL_CALLER_ID'),          // the platform's own line, for gyms without one
    flowAppId: env('EXOTEL_FLOW_APP_ID'),
    whatsappFrom: env('EXOTEL_WHATSAPP_FROM'),
    wabaId: env('EXOTEL_WABA_ID'),
  };
}

export function elevenEnv() {
  return {
    apiKey: env('ELEVENLABS_API_KEY'),
    agentPhoneId: env('ELEVENLABS_AGENT_PHONE_ID'), // the platform line's id in ElevenLabs
    webhookSecret: env('ELEVENLABS_WEBHOOK_SECRET'),
    base: env('ELEVENLABS_API_BASE') || 'https://api.elevenlabs.io',
  };
}

/** Barbell's Meta app: each gym connects its OWN WhatsApp number to it (providers/meta.js). */
export function metaEnv() {
  return {
    appId: env('META_APP_ID'),
    appSecret: env('META_APP_SECRET'),
    configId: env('META_WA_CONFIG_ID'),              // Embedded Signup configuration
    verifyToken: env('META_WEBHOOK_VERIFY_TOKEN'),
    graphVersion: env('META_GRAPH_VERSION') || 'v21.0',
    signupFeature: env('META_WA_SIGNUP_FEATURE'),    // optional: whatsapp_business_app_onboarding
  };
}
export const metaConfigured = () => { const m = metaEnv(); return !!(m.appId && m.appSecret); };

/** Where providers call us back. Same host as the app on Vercel. */
export function publicBase() {
  return (env('PUBLIC_BASE_URL') || config.frontendUrl || '').replace(/\/+$/, '');
}

const isHttpsPublic = (u) => /^https:\/\//.test(u) && !/localhost|127\.0\.0\.1/.test(u);

/** What is configured, as booleans, plus the mode. Safe to show an owner. */
export function setupStatus() {
  const ex = exotelEnv();
  const el = elevenEnv();
  const wanted = env('FOLLOWUP_PROVIDER').toLowerCase();
  const calls = !!(ex.sid && ex.apiKey && ex.apiToken && ex.flowAppId);
  const voice = !!(el.apiKey || env('SARVAM_API_KEY') || env('FOLLOWUP_SPEECH_HTTP_URL'));
  const base = isHttpsPublic(publicBase());
  // Two independent ways to be live: calls (Exotel + a speech engine), or
  // WhatsApp on Meta's Cloud API (each gym's own number). A gym that only
  // sends WhatsApp fee reminders needs no calling setup at all.
  const callsLive = wanted === 'exotel' && calls && voice && base;
  const cloudLive = metaConfigured() && base;
  const live = callsLive || cloudLive;
  const production = config.nodeEnv === 'production';
  const mode = live ? 'live' : (production ? 'off' : 'test');
  const missing = [];
  if (!cloudLive) {
    if (wanted !== 'exotel') missing.push('FOLLOWUP_PROVIDER=exotel');
    if (!calls) missing.push('Exotel account and call flow');
    if (!voice) missing.push('a speech provider (ElevenLabs, Sarvam or your own)');
    if (!metaConfigured()) missing.push('or, for WhatsApp only: META_APP_ID and META_APP_SECRET');
  }
  if (!base) missing.push('PUBLIC_BASE_URL (https)');
  return {
    mode,
    missing: live ? [] : missing,
    voicePreviews: voice,                           // "Hear it" works whenever ElevenLabs is set
    calls: mode === 'test' || callsLive,            // voice calls and AI conversations can be placed
    sms: mode === 'test' || callsLive,              // SMS goes through the same Exotel account
    agentCalls: callsLive && !!(el.webhookSecret || env('FOLLOWUP_AGENT_HTTP_URL')), // AI conversations also need their result webhook
    whatsapp: live,                                 // the sender is per gym (its own number, or the platform's); checked per gym
    whatsappCloud: cloudLive,                       // gyms can connect their own number (Embedded Signup)
    platformLine: !!ex.callerId,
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

/** `<jobId>.<mac>` -- what goes in Exotel's CustomField (max 128 chars). */
export const jobToken = (jobId) => `${jobId}.${sign(jobId)}`;
export function readJobToken(token) {
  const s = String(token || '').replace(/^"+|"+$/g, '').trim();
  const dot = s.lastIndexOf('.');
  if (dot < 1) return null;
  const jobId = s.slice(0, dot);
  return verify(jobId, s.slice(dot + 1)) ? jobId : null;
}

/**
 * A member's pay link token: `p1.<clientId>.<mac>`. It opens /pay/<token>,
 * which shows what that member owes right now and the gym's UPI. Nothing
 * else about the member is reachable through it.
 */
export const payToken = (clientId) => `p1.${clientId}.${sign(`pay:${clientId}`)}`;
export function readPayToken(token) {
  const m = /^p1\.([A-Za-z0-9_-]{1,80})\.([A-Za-z0-9_-]{22})$/.exec(String(token || ''));
  return m && verify(`pay:${m[1]}`, m[2]) ? m[1] : null;
}
export const payLink = (clientId) => `${publicBase()}/pay/${payToken(clientId)}`;

export default { exotelEnv, elevenEnv, metaEnv, publicBase, setupStatus, followupMode, sign, verify, jobToken, readJobToken, payToken, readPayToken, payLink };
