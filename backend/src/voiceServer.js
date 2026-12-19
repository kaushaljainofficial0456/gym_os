// ============================================================
// BARBELL VOICE SERVICE -- entry point (Railway: `node src/voiceServer.js`,
// never `npm start`, which swallows SIGTERM).
//
// Runs the AI phone calls' real-time audio: Plivo <-> Sarvam Saaras (STT),
// the configured LLM, Sarvam Bulbul (TTS). It has no database; everything it
// needs comes from Barbell over signed endpoints. Configuration and
// deployment: docs/AI_COMMUNICATION_PROVIDER_SETUP.md.
// ============================================================
import { voiceConfig, missingConfig, diagnostics } from './voice/config.js';
import { createVoiceServer, jsonLog } from './voice/server.js';
import { makeBarbell } from './voice/barbell.js';
import { openStt } from './voice/stt.js';
import { synthMulaw } from './voice/tts.js';
import { chatRaw } from './services/intelligence/aiProvider.js';
import { hangupCall } from './services/followups/providers/plivo.js';

const log = jsonLog();
const cfg = voiceConfig();
const missing = missingConfig(cfg);
if (missing.length) log('config_missing', { missing });
log('config', diagnostics(cfg));

const service = createVoiceServer({
  cfg,
  log,
  deps: {
    barbell: makeBarbell({ baseUrl: cfg.barbellUrl, token: cfg.token }),
    openStt,
    synth: synthMulaw,
    chat: chatRaw,
    hangup: hangupCall,
  },
});

const port = await service.listen(cfg.port);
log('listening', { port });

let stopping = false;
const stop = async (signal) => {
  if (stopping) return;
  stopping = true;
  log('signal', { signal });
  await service.drain();
  process.exit(0);
};
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));
// One call's bug must never take the others down.
process.on('unhandledRejection', (e) => log('unhandled_rejection', { message: String(e?.message || e).slice(0, 200) }));
process.on('uncaughtException', (e) => log('uncaught_exception', { message: String(e?.message || e).slice(0, 200) }));
