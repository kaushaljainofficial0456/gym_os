// ============================================================
// VOICE SERVICE CONFIGURATION -- read once from the environment.
//
// This service runs on its own (Railway). It holds the Sarvam and LLM keys
// and Plivo's auth token; it has NO database access and reaches Barbell only
// through signed endpoints. Diagnostics report each setting as present or
// absent, never its value.
// ============================================================

const env = (e, k) => String(e[k] ?? '').trim();
const int = (v, d, lo, hi) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n > 0 ? Math.min(hi, Math.max(lo, n)) : d; };

export function voiceConfig(e = process.env) {
  return {
    port: int(env(e, 'PORT'), 8080, 1, 65535),
    // The public wss:// address Plivo connects to (used to check its signature).
    publicUrl: env(e, 'VOICE_PUBLIC_URL').replace(/\/+$/, ''),
    barbellUrl: env(e, 'BARBELL_API_URL').replace(/\/+$/, ''),
    token: env(e, 'FOLLOWUP_VOICE_TOKEN'),
    metricsToken: env(e, 'VOICE_METRICS_TOKEN') || env(e, 'FOLLOWUP_VOICE_TOKEN'),
    maxSessions: int(env(e, 'VOICE_MAX_SESSIONS'), 50, 1, 2000),
    drainSecs: int(env(e, 'RAILWAY_DEPLOYMENT_DRAINING_SECONDS'), 360, 10, 3600),
    plivo: {
      authId: env(e, 'PLIVO_AUTH_ID'),
      authToken: env(e, 'PLIVO_AUTH_TOKEN'),
      signatureMode: env(e, 'PLIVO_SIGNATURE_MODE') === 'log' ? 'log' : 'enforce',
    },
    sarvam: {
      key: env(e, 'SARVAM_API_KEY'),
      sttUrl: env(e, 'SARVAM_STT_WS_URL') || 'wss://api.sarvam.ai/speech-to-text-realtime/ws',
      sttModel: env(e, 'SARVAM_STT_MODEL') || 'saaras:v3-realtime',
      streamType: ['fast', 'balanced'].includes(env(e, 'SARVAM_STT_STREAM_TYPE')) ? env(e, 'SARVAM_STT_STREAM_TYPE') : 'fast',
      silenceMs: int(env(e, 'SARVAM_STT_SILENCE_MS'), 500, 200, 2000),
    },
    llm: {
      provider: (env(e, 'FOLLOWUP_LLM_PROVIDER') || 'sarvam').toLowerCase(),
      model: env(e, 'FOLLOWUP_LLM_MODEL') || null,
      maxTokens: int(env(e, 'FOLLOWUP_LLM_MAX_TOKENS'), 160, 32, 1024),
      timeoutMs: int(env(e, 'FOLLOWUP_LLM_TIMEOUT_MS'), 4000, 1000, 20000),
    },
    silenceSecs: int(env(e, 'VOICE_SILENCE_SECS'), 12, 4, 60),
  };
}

/** What is missing for real calls (names only). */
export function missingConfig(cfg) {
  const out = [];
  if (!cfg.barbellUrl) out.push('BARBELL_API_URL');
  if (!cfg.token) out.push('FOLLOWUP_VOICE_TOKEN');
  if (!cfg.publicUrl) out.push('VOICE_PUBLIC_URL');
  if (!cfg.plivo.authId || !cfg.plivo.authToken) out.push('PLIVO_AUTH_ID / PLIVO_AUTH_TOKEN');
  if (!cfg.sarvam.key) out.push('SARVAM_API_KEY');
  return out;
}

/** Safe to show anyone with the metrics token: booleans and non-secret choices. */
export function diagnostics(cfg) {
  return {
    barbell_url: !!cfg.barbellUrl,
    voice_token: !!cfg.token,
    public_url: !!cfg.publicUrl,
    plivo: !!(cfg.plivo.authId && cfg.plivo.authToken),
    plivo_signature_mode: cfg.plivo.signatureMode,
    sarvam_key: !!cfg.sarvam.key,
    stt_model: cfg.sarvam.sttModel,
    llm_provider: cfg.llm.provider,
    llm_model: cfg.llm.model || '(provider default)',
    max_sessions: cfg.maxSessions,
  };
}
