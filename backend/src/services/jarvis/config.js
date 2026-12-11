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

export const LLM_PROVIDERS = ['rules', 'ollama', 'openai_compat', 'groq', 'gemini', 'openrouter', 'openai'];

export function jarvisConfig(env = process.env) {
  const provider = String(env.JARVIS_LLM_PROVIDER || 'rules').trim().toLowerCase();
  return {
    enabled: String(env.JARVIS_ENABLED ?? 'true').trim().toLowerCase() !== 'false',
    llmProvider: LLM_PROVIDERS.includes(provider) ? provider : 'rules',
    llmBaseUrl: String(env.JARVIS_LLM_BASE_URL || '').trim().replace(/\/+$/, ''),
    llmModel: String(env.JARVIS_LLM_MODEL || '').trim(),
    llmKey: String(env.JARVIS_LLM_KEY || '').trim(),
    llmTimeoutMs: num(env.JARVIS_LLM_TIMEOUT_MS, 8000, 1000, 30_000),
    // fallback: the model is asked only when the rules can't place the
    // request. primary: the model plans first, the rules catch failures.
    llmMode: String(env.JARVIS_LLM_MODE || '').trim().toLowerCase() === 'primary' ? 'primary' : 'fallback',
    undoWindowMin: num(env.JARVIS_UNDO_WINDOW_MIN, 15, 1, 120),
    maxSteps: num(env.JARVIS_MAX_STEPS, 6, 1, 10),
    stepTimeoutMs: num(env.JARVIS_STEP_TIMEOUT_MS, 15_000, 2000, 60_000),
    turnBudgetMs: num(env.JARVIS_TURN_BUDGET_MS, 45_000, 5000, 120_000),
    confirmTtlMin: num(env.JARVIS_CONFIRM_TTL_MIN, 10, 1, 60),
    // Reminders Jarvis may send for one gym in one gym-day, across every
    // request and every staff member. A runaway loop or a mistaken "remind
    // everyone" repeated ten times stops here.
    dailyMessageCap: num(env.JARVIS_DAILY_MESSAGE_CAP, 300, 10, 5000),
    sttUrl: String(env.JARVIS_STT_URL || '').trim(),
    sttKey: String(env.JARVIS_STT_KEY || '').trim(),
    sttModel: String(env.JARVIS_STT_MODEL || 'whisper-1').trim(),
    ttsUrl: String(env.JARVIS_TTS_URL || '').trim(),
    ttsKey: String(env.JARVIS_TTS_KEY || '').trim(),
    ttsModel: String(env.JARVIS_TTS_MODEL || 'kokoro').trim(),
    ttsVoice: String(env.JARVIS_TTS_VOICE || 'af_heart').trim(),
    maxTextChars: 600,
  };
}
