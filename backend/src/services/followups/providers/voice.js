// ============================================================
// BARBELL VOICE -- AI calls on Plivo + Sarvam + a configurable LLM, a
// CONVERSATION adapter (providers/index.js).
//
// Unlike ElevenLabs, nothing is stored at a provider: the agent's prompt,
// greeting, tools and the call's details are built per call by this
// backend and handed to the voice service (backend/src/voice, on Railway)
// when the call's audio stream opens (POST /hooks/agent/voice/session).
//
//   startCall   places the Plivo call; Plivo's answer hook returns a
//               <Stream> to FOLLOWUP_VOICE_WS_URL with the signed job token
//   tools       the voice service calls the existing /hooks/tools/:tool
//   result      POST /hooks/agent/voice, body signed with
//               FOLLOWUP_VOICE_TOKEN (X-Followup-Signature: hex HMAC-SHA256)
// ============================================================
import crypto from 'node:crypto';
import { voiceEnv, publicBase } from '../config.js';
import * as plivo from './plivo.js';

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Math.max(0, Number(v)));
const int = (v) => (num(v) === null ? null : Math.round(num(v)));

/** Sign a body for (or check a body from) the voice service. */
export const signBody = (raw, secret = voiceEnv().token) => crypto.createHmac('sha256', secret).update(raw).digest('hex');
export function verifyBody(raw, sig, secret = voiceEnv().token) {
  if (!secret || !sig) return false;
  const want = signBody(raw, secret);
  const got = String(sig);
  return want.length === got.length && crypto.timingSafeEqual(Buffer.from(want), Buffer.from(got));
}

export const conversation = {
  id: 'voice',
  label: 'Barbell voice (Plivo + Sarvam)',
  configured: () => {
    const v = voiceEnv();
    return plivo.configured() && !!v.token && /^wss:\/\//.test(v.wsUrl);
  },
  // The prompt is built per call (engine.voiceSession), so there is nothing
  // to upload: the id only marks the agent as set up for this runtime.
  async upsertAgent({ agentId }) { return agentId || `voice_${crypto.randomBytes(6).toString('hex')}`; },
  async startCall({ to, callerId, token, maxSecs }) {
    if (!callerId) throw Object.assign(new Error('No caller number is set up for AI calls'), { status: 503 });
    const r = await plivo.placeAgentCall({ to, callerId, token, publicBase: publicBase(), maxSecs });
    return { ref: r.ref };
  },
  verifyWebhook(rawBody, hdrs) { return verifyBody(rawBody, hdrs['x-followup-signature']); },
  parseResult(rawBody) {
    const e = JSON.parse(rawBody);
    const transcript = (Array.isArray(e.transcript) ? e.transcript : []).filter((t) => t && typeof t.text === 'string')
      .slice(0, 400)
      .map((t) => ({ role: t.role === 'agent' ? 'agent' : 'member', text: String(t.text).slice(0, 1000), ...(Number.isFinite(Number(t.secs)) ? { secs: Number(t.secs) } : {}) }));
    const llmIn = int(e.llm_input_tokens);
    const llmOut = int(e.llm_output_tokens);
    return {
      provider: 'voice', token: e.followup_job, ref: e.call_id || null,
      status: ['completed', 'no_answer', 'busy', 'failed'].includes(e.status) ? e.status : 'failed',
      duration: num(e.duration_secs) || 0,
      outcome: e.outcome || null, intent: e.intent || null, summary: e.summary ? String(e.summary).slice(0, 500) : null,
      renewal_interest: e.renewal_interest || null, unanswered_question: e.unanswered_question || null, objection: e.objection || null,
      understood: typeof e.understood === 'boolean' ? e.understood : null,
      transcript,
      error: e.error ? String(e.error).slice(0, 200) : null,
      // What the call used, as the voice service measured it.
      stt_secs: num(e.stt_secs),
      tts_chars: int(e.tts_chars),
      llm_input_tokens: llmIn,
      llm_output_tokens: llmOut,
      llm_tokens: llmIn !== null || llmOut !== null ? (llmIn || 0) + (llmOut || 0) : null,
      cost: e.latency && typeof e.latency === 'object' ? { latency: e.latency, llm_model: e.llm_model || null } : (e.llm_model ? { llm_model: e.llm_model } : null),
    };
  },
};
