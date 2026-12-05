// ============================================================
// PROVIDERS -- the ONLY place the engine learns who does the work.
//
// AI Communication is built on five provider-neutral interfaces. The
// engine, the routes and the audio cache talk to these, never to a vendor,
// so replacing a vendor (Sarvam -> IndicF5 -> your own model, or Plivo ->
// another carrier) is a new adapter plus an environment setting -- no
// engine change.
//
//   SPEECH        text -> phone audio, and voices
//     id, label, languages (our codes, or null = any), features { library, design, clone }
//     listVoices() -> [{ voice_id, name, gender, accent, age, description, preview_url }]
//     synthesize({ voiceId, text, language }) -> { audio: Buffer (WAV, 8 kHz mono), model }
//     designVoice?, saveDesignedVoice?, cloneVoice?, deleteVoice?
//
//   TELEPHONY     place a voice-message call that plays the audio and takes one key
//     id, placeMessageCall({ to, callerId, token, timeLimit }) -> { ref, simulated? }
//     parseCallStatus(payload) -> { ref, requestRef?, status, duration }
//     parseDigits(raw) -> '0'..'9' | null
//     fetchCall(ref) -> { ref, status, duration } | null   (a lost callback, read back by the sweep)
//     findCall({ to, callerId, afterMs, beforeMs }) -> { complete, calls } | null
//                                                    (a placement whose outcome is unknown)
//
//   CONVERSATION  two-way AI phone agents
//     id, upsertAgent({ agentId, name, prompt, firstMessage, language, voiceId, maxSecs }) -> providerAgentId
//     startCall({ agentId, lineRef, to, variables }) -> { ref, simulated? }
//     verifyWebhook(rawBody, headers) -> boolean
//     parseResult(rawBody) -> { token, ref, status, duration (null = unknown), outcome, summary } | null
//     fetchResult(ref) -> { final, result? } | null   (a lost webhook, read back by the sweep)
//     findCall({ token, agentId, afterMs, beforeMs }) -> { complete, calls } | null
//
// ERRORS carry `upstream` (the provider's own HTTP status) and, when the
// provider ACCEPTED a request but returned no reference, `ambiguous: true`:
// the engine then treats the contact as an unknown outcome -- kept, looked
// for, never retried blindly (engine.classifyFailure).
//
//   SMS           send(...) -> { ref, segments, simulated? };  parseStatus(payload)
//   WHATSAPP      sendTemplate({ from, to, templateName, language, params, token }) -> { ref, simulated? };
//                 createTemplate(...); templateStatus(...); defaultFrom?()
//
// `simulated` is how TEST mode works without branches in the engine: the
// mock adapters return the outcome at once and the engine applies it
// exactly as it would a provider's webhook.
//
// PROVIDERS FOR NOW (config.js): Plivo for calls and WhatsApp; Sarvam or
// your own server for speech. SMS has no provider (Plivo has no domestic
// India DLT route) and AI conversations run only on your own agent server
// (Plivo's AI agent has no public API yet): outside test mode both show
// "coming soon" -- channelAvailable() / tierAvailable().
//
// VOICES ARE PROVIDER-QUALIFIED: "sarvam:priya", "http:my-voice". Several
// speech providers can be live at once and every voice reaches the engine
// that owns it. A voice of a provider this server no longer has (ElevenLabs
// voices, stored as "elevenlabs:..." or unprefixed) is kept but reported
// as not set up, so the owner is asked to pick another.
//
// Choosing providers (environment):
//   FOLLOWUP_PROVIDER=plivo             calls and WhatsApp on Plivo
//   PLIVO_AUTH_ID, PLIVO_AUTH_TOKEN     the Plivo account
//   SARVAM_API_KEY                      enables Sarvam speech (Indian languages)
//   FOLLOWUP_SPEECH_HTTP_URL            enables your own speech server (see http.js)
//   FOLLOWUP_AGENT_HTTP_URL             your own agent server: AI conversations (see http.js)
// ============================================================
import { setupStatus } from '../config.js';
import * as plivo from './plivo.js';
import * as sarvam from './sarvam.js';
import * as http from './http.js';
import * as mock from './mock.js';

const err = (msg, status = 503) => Object.assign(new Error(msg), { status });

/* ---------------- speech ---------------- */

const SPEECH = { sarvam: sarvam.speech, http: http.speech };
/** Voices of providers this server no longer runs: shown by name, never spoken. */
const RETIRED = { elevenlabs: 'ElevenLabs' };
const retired = (id) => ({ id, label: RETIRED[id] || id, languages: null, features: {}, configured: () => false });

/** Speech engines that are configured right now. */
export function speechProviders() {
  return Object.values(SPEECH).filter((p) => p.configured());
}

/** "sarvam:priya" -> { provider, voiceId }. An unprefixed id is an old ElevenLabs voice. */
export function parseVoiceRef(ref) {
  const s = String(ref || '');
  const i = s.indexOf(':');
  const prefix = i > 0 ? s.slice(0, i) : null;
  if (prefix && SPEECH[prefix]) return { provider: SPEECH[prefix], providerId: prefix, voiceId: s.slice(i + 1) };
  if (prefix && /^[a-z0-9_]{2,30}$/.test(prefix)) return { provider: retired(prefix), providerId: prefix, voiceId: s.slice(i + 1) };
  return { provider: retired('elevenlabs'), providerId: 'elevenlabs', voiceId: s };
}
export const voiceRef = (providerId, voiceId) => `${providerId}:${voiceId}`;

/** Audio for `text` in the voice `ref`. Throws a readable error when that engine is not set up. */
export async function synthesize({ voiceRef: ref, text, language }) {
  const { provider, voiceId } = parseVoiceRef(ref);
  if (!provider.configured()) throw err(`${provider.label} voices are not set up on this server. Pick another voice.`);
  if (provider.languages && !provider.languages.includes(language)) throw err(`${provider.label} does not speak this language. Pick another voice.`, 422);
  return provider.synthesize({ voiceId, text, language });
}

/** Every configured engine's voices, with provider-qualified ids. */
export async function listAllVoices() {
  const out = [];
  const errors = [];
  for (const p of speechProviders()) {
    try {
      for (const v of await p.listVoices()) out.push({ ...v, voice_id: voiceRef(p.id, v.voice_id), provider: p.id, provider_label: p.label, languages: v.languages || p.languages });
    } catch (e) { errors.push(`${p.label}: ${e.message}`); }
  }
  return { voices: out, errors };
}

/** The engine that can design or clone voices (first configured with the feature). */
export const speechWith = (feature) => speechProviders().find((p) => p.features?.[feature]) || null;

/* ---------------- conversation (AI agents) ---------------- */

const CONVERSATION = { http: http.conversation, test: mock.conversation };

/** Who runs a NEW agent: your own agent server when it is set up. Test mode simulates. */
export function defaultConversationId() {
  if (setupStatus().mode === 'test') return 'test';
  const want = String(process.env.FOLLOWUP_AGENT_PROVIDER || 'http').toLowerCase();
  if (CONVERSATION[want]?.configured()) return want;
  return CONVERSATION.http.configured() ? 'http' : null;
}
export function conversationProvider(id) {
  const p = CONVERSATION[id || defaultConversationId()];
  if (!p) throw err('AI conversations are not set up on this server');
  return p;
}

/* ---------------- telephony, SMS, WhatsApp ---------------- */

/** SMS for now: no live provider (Plivo has no domestic India DLT route). Never called outside test mode: channelAvailable('sms') is false. */
const noSms = {
  id: 'none',
  async send() { throw err('SMS is not available yet'); },
  parseStatus: () => ({ ref: null, status: null }),
};

export function telephony() { return setupStatus().mode === 'test' ? mock.telephony : plivo.telephony; }
export function sms() { return setupStatus().mode === 'test' ? mock.sms : noSms; }
export function whatsapp() { return setupStatus().mode === 'test' ? mock.whatsapp : plivo.whatsapp; }

/** Can contacts go out on this channel here? Test mode simulates every channel; SMS has no live provider for now. */
export function channelAvailable(channel) {
  if (setupStatus().mode === 'test') return true;
  return channel !== 'sms';
}

/**
 * Can this product (and tier) run here? Voice and AI-conversation tiers need
 * their engine configured; SMS needs a provider; WhatsApp and caller lines
 * need nothing more. Test mode simulates every tier.
 */
export function tierAvailable(product, tier) {
  if (product === 'voice' || product === 'agent') {
    if (!tier) return false;
    if (setupStatus().mode === 'test') return true;
    if (product === 'voice') return !!SPEECH[tier.provider]?.configured();
    return !!CONVERSATION[tier.provider]?.configured();
  }
  if (product === 'sms') return channelAvailable('sms');
  return true;
}

/**
 * Can anything be SOLD here? Not in `off` mode (production without
 * providers): a gym must never pay real money for calls or messages this
 * server cannot send -- every pack then shows "coming soon".
 */
export const salesOpen = () => setupStatus().mode !== 'off';

/** What is available, for the owner's screens and the admin console. */
export function capabilities() {
  const s = setupStatus();
  const test = s.mode === 'test';
  return {
    mode: s.mode,
    speech: speechProviders().map((p) => ({ id: p.id, label: p.label, languages: p.languages, features: p.features })),
    conversation: defaultConversationId(),
    telephony: test ? 'test' : 'plivo',
    whatsapp: test ? 'test' : 'plivo',
    sms: test ? 'test' : null,
  };
}

export { plivo, sarvam, http, mock };
