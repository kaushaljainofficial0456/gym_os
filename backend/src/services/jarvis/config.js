// ============================================================
// JARVIS CONFIGURATION -- read per call (not frozen at import) so tests and
// a redeploy with new env pick changes up. Every default is the free,
// local, deterministic choice; see JARVIS_ARCHITECTURE.md section 4.
// ============================================================
const num = (v, d, lo, hi) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return d;
  return Math.min(hi, Math.max(lo, Math.round(n)));
};

// 'cloud': the chain of hosted models in brain.js, whichever have a key.
export const LLM_PROVIDERS = ['rules', 'cloud', 'ollama', 'openai_compat', 'groq', 'gemini', 'openrouter', 'openai'];

/** ElevenLabs stock ("premade") voices: usable by any API key, never cloned. */
// ElevenLabs' own stock ("premade") voices, which every plan may use over
// the API. The first six are the ones ElevenLabs lists for conversation;
// Eric, "perfect for agentic use cases", is the default. Never a cloned or
// imitated voice.
export const ELEVEN_VOICES = {
  eric: { id: 'cjVigY5qzO86Huf0OWal', label: 'Eric · smooth, conversational' },
  chris: { id: 'iP95p4xoKVk53GoZ742B', label: 'Chris · natural, down-to-earth' },
  jessica: { id: 'cgSgspJ2msm6clMCkdW9', label: 'Jessica · warm, bright' },
  will: { id: 'bIHbv24MWmeRgasZH58o', label: 'Will · relaxed' },
  roger: { id: 'CwhRBWXzGAHq8TQ4Fs17', label: 'Roger · laid-back' },
  river: { id: 'SAz9YHcvj6GT2YYXdXww', label: 'River · calm, neutral' },
  george: { id: 'JBFqnCBsd6RMkjVDRZzb', label: 'George · warm British' },
  daniel: { id: 'onwK4e9ZLuTAKqWW03F9', label: 'Daniel · calm British' },
};
// Flash v2.5: ElevenLabs' real-time model (about 0.1 s), with Hindi. Any
// other model the operator picks (eleven_v4_turbo, the most expressive)
// falls back to it if ElevenLabs refuses that model for streaming.
export const ELEVEN_FAST = 'eleven_flash_v2_5';

export function jarvisConfig(env = process.env) {
  const provider = String(env.JARVIS_LLM_PROVIDER || 'rules').trim().toLowerCase();
  const groqStt = String(env.JARVIS_STT_PROVIDER || '').trim().toLowerCase() === 'groq' && !!String(env.GROQ_API_KEY || '').trim() && env.ALLOW_PAID_AI === 'true';
  const cfg = {
    enabled: String(env.JARVIS_ENABLED ?? 'true').trim().toLowerCase() !== 'false',
    llmProvider: LLM_PROVIDERS.includes(provider) ? provider : 'rules',
    llmBaseUrl: String(env.JARVIS_LLM_BASE_URL || '').trim().replace(/\/+$/, ''),
    llmModel: String(env.JARVIS_LLM_MODEL || '').trim(),
    // Conversation ("what is creatine", "why do members quit"): a fast
    // non-thinking model answers in about a second; a reasoning model is slow
    // to talk with. Defaults to the planning model.
    talkModel: String(env.JARVIS_TALK_MODEL || '').trim(),
    llmKey: String(env.JARVIS_LLM_KEY || '').trim(),
    llmTimeoutMs: num(env.JARVIS_LLM_TIMEOUT_MS, 8000, 1000, 30_000),
    // fallback: the model is asked only when the rules can't place the
    // request. primary: the model plans first, the rules catch failures.
    llmMode: String(env.JARVIS_LLM_MODE || '').trim().toLowerCase() === 'primary' ? 'primary' : 'fallback',
    // ── the cloud brain (brain.js), JARVIS_LLM_PROVIDER=cloud ──
    // Which provider is asked first, then second...: "groq,anthropic".
    cloudOrder: String(env.JARVIS_CLOUD_ORDER || '').toLowerCase().split(/[\s,]+/).filter(Boolean),
    cloudTimeoutMs: num(env.JARVIS_CLOUD_TIMEOUT_MS, 9000, 2000, 30_000),
    // none: hosted models never see a figure from the gym. totals: a few
    // totals (members, money this month), never a name or a record.
    cloudData: String(env.JARVIS_CLOUD_DATA || '').trim().toLowerCase() === 'totals' ? 'totals' : 'none',
    // Turns one gym may send to a hosted model in a day; after that Jarvis
    // answers from what is built in until tomorrow.
    dailyModelCalls: num(env.JARVIS_DAILY_MODEL_CALLS, 300, 0, 20_000),
    // Weather, news, scores, prices: about a rupee each, so on a daily limit.
    webSearch: !['off', 'false', '0', 'no'].includes(String(env.JARVIS_WEB_SEARCH || '').trim().toLowerCase()),
    webSearchDaily: num(env.JARVIS_WEB_SEARCH_DAILY, 40, 0, 5000),
    // General answers are kept and given to the next owner who asks the same,
    // instead of paying for them again (answers.js). Nothing of a gym is in them.
    keepAnswers: !['off', 'false', '0', 'no'].includes(String(env.JARVIS_KEEP_ANSWERS || '').trim().toLowerCase()),
    undoWindowMin: num(env.JARVIS_UNDO_WINDOW_MIN, 15, 1, 120),
    maxSteps: num(env.JARVIS_MAX_STEPS, 6, 1, 10),
    stepTimeoutMs: num(env.JARVIS_STEP_TIMEOUT_MS, 15_000, 2000, 60_000),
    turnBudgetMs: num(env.JARVIS_TURN_BUDGET_MS, 45_000, 5000, 120_000),
    confirmTtlMin: num(env.JARVIS_CONFIRM_TTL_MIN, 10, 1, 60),
    // Reminders Jarvis may send for one gym in one gym-day, across every
    // request and every staff member. A runaway loop or a mistaken "remind
    // everyone" repeated ten times stops here.
    dailyMessageCap: num(env.JARVIS_DAILY_MESSAGE_CAP, 300, 10, 5000),
    // JARVIS_STT_PROVIDER=groq: the mic button's speech goes to Groq's
    // Whisper with the GROQ_API_KEY already there. Chosen on purpose, never
    // switched on by the key alone: it sends the owner's voice out.
    sttUrl: String(env.JARVIS_STT_URL || (groqStt ? 'https://api.groq.com/openai/v1/audio/transcriptions' : '')).trim(),
    sttKey: String(env.JARVIS_STT_KEY || (groqStt ? env.GROQ_API_KEY : '')).trim(),
    sttModel: String(env.JARVIS_STT_MODEL || (groqStt ? 'whisper-large-v3-turbo' : 'whisper-1')).trim(),
    ttsUrl: String(env.JARVIS_TTS_URL || '').trim(),
    ttsKey: String(env.JARVIS_TTS_KEY || '').trim(),
    ttsModel: String(env.JARVIS_TTS_MODEL || 'kokoro').trim(),
    ttsVoice: String(env.JARVIS_TTS_VOICE || 'af_heart').trim(),
    // ElevenLabs: only when the operator picks it AND gives a key. The key
    // stays on the server; the browser only ever gets the audio.
    elevenKey: String(env.JARVIS_TTS_PROVIDER || '').trim().toLowerCase() === 'elevenlabs' ? String(env.ELEVENLABS_API_KEY || '').trim() : '',
    elevenVoice: String(env.ELEVENLABS_VOICE_ID || ELEVEN_VOICES.eric.id).trim(),
    elevenModel: String(env.ELEVENLABS_MODEL || ELEVEN_FAST).trim(),
    // Characters one gym may have spoken by a hosted voice in a day, so a
    // stuck loop can't use up the account's credits.
    ttsDailyChars: num(env.JARVIS_TTS_DAILY_CHARS, 20_000, 500, 2_000_000),
    maxTextChars: 600,
  };
  cfg.ttsEngine = cfg.elevenKey ? 'elevenlabs' : cfg.ttsUrl ? 'server' : 'browser';
  return cfg;
}
