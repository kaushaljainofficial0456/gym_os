// ============================================================
// VOICE LATENCY BENCHMARK -- run on the voice service's host (Railway
// staging, Singapore) to measure what a member would wait for.
//
//   npm run voice:bench -- --yes [--turns 10] [--lang en]
//
// For each test phrase it: makes the phrase's audio with Sarvam Bulbul
// (time to audio), streams that audio to Sarvam Saaras in real time as
// 20 ms μ-law frames like Plivo does (time from the end of speech to the
// final transcript), and asks the configured LLM for one turn (time to the
// answer). It then prints p50/p95 per step and the estimated response time.
//
// It PLACES NO PHONE CALL. It does use a little Sarvam and LLM credit
// (about 10 turns: ~1 minute of STT, ~1,500 TTS characters, ~10 LLM calls),
// so it refuses to run without --yes. Keys are read from the environment
// (SARVAM_API_KEY, FOLLOWUP_LLM_PROVIDER/MODEL and that provider's key,
// ALLOW_PAID_AI=true) and never printed.
// ============================================================
import { voiceConfig } from '../src/voice/config.js';
import { openStt } from '../src/voice/stt.js';
import { synthMulaw } from '../src/voice/tts.js';
import { llmTurn } from '../src/voice/llm.js';

const args = process.argv.slice(2);
const flag = (name, d) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : d; };
if (!args.includes('--yes')) {
  console.log('This benchmark uses a little Sarvam and LLM credit (no phone call). Run again with --yes to proceed.');
  process.exit(1);
}
const cfg = voiceConfig();
if (!cfg.sarvam.key) { console.log('SARVAM_API_KEY is not set.'); process.exit(1); }
const turns = Math.max(1, Math.min(30, Number(flag('turns', 10)) || 10));
const lang = flag('lang', 'en');
const BCP = { en: 'en-IN', hi: 'hi-IN' };
const PHRASES = {
  en: ['I will renew next Wednesday.', 'Yes, call me at six in the evening.', 'What are the plans and prices?', 'I already renewed yesterday at the desk.', 'Please stop calling me.'],
  hi: ['मैं अगले बुधवार को रिन्यू करूँगा।', 'हाँ, शाम छह बजे कॉल कीजिए।', 'प्लान और कीमतें क्या हैं?', 'मैंने कल ही रिन्यू कर दिया।', 'कृपया मुझे कॉल मत कीजिए।'],
}[lang] || [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };
const out = { tts_first_audio_ms: [], stt_final_after_speech_ms: [], llm_turn_ms: [] };

async function transcribe(mulaw) {
  return new Promise((resolve) => {
    let endAt = 0;
    const stt = openStt({
      key: cfg.sarvam.key, url: cfg.sarvam.sttUrl, model: cfg.sarvam.sttModel, language: BCP[lang] || 'en-IN',
      streamType: cfg.sarvam.streamType, silenceMs: cfg.sarvam.silenceMs,
      onEvent: (e) => {
        if (e.type === 'final' && e.text) { stt.close(); resolve({ text: e.text, ms: endAt ? Date.now() - endAt : null }); }
        if (e.type === 'error' && e.fatal) { stt.close(); resolve({ text: '', ms: null, error: e.code }); }
      },
    });
    stt.ready.then(async (ok) => {
      if (!ok) return resolve({ text: '', ms: null, error: 'connect' });
      for (let i = 0; i < mulaw.length; i += 160) { stt.send(mulaw.subarray(i, i + 160).toString('base64')); await sleep(20); }
      endAt = Date.now();
      // Trailing silence so voice-activity detection can close the turn.
      const quiet = Buffer.alloc(160, 0xff).toString('base64');
      for (let i = 0; i < 75; i++) { stt.send(quiet); await sleep(20); }
      setTimeout(() => { stt.close(); resolve({ text: '', ms: null, error: 'timeout' }); }, 8000);
    });
  });
}

console.log(`Voice benchmark: ${turns} turns, language ${lang}, STT ${cfg.sarvam.sttModel} (${cfg.sarvam.streamType}, ${cfg.sarvam.silenceMs} ms silence), LLM ${cfg.llm.provider}/${cfg.llm.model || 'default'}`);
for (let i = 0; i < turns; i++) {
  const phrase = PHRASES[i % PHRASES.length];
  const t0 = Date.now();
  const spoken = await synthMulaw({ text: phrase, language: lang, voice: 'priya' });
  out.tts_first_audio_ms.push(Date.now() - t0);
  const heard = await transcribe(spoken.mulaw);
  if (heard.ms !== null) out.stt_final_after_speech_ms.push(heard.ms);
  const t1 = Date.now();
  try {
    await llmTurn({
      ...cfg.llm,
      messages: [
        { role: 'system', content: 'You are a gym\'s assistant on a phone call about a membership that ended yesterday. Reply with one JSON object {"say": "...", "tool": null, "end": false, "intent": "other"}; "say" at most two short sentences.' },
        { role: 'user', content: heard.text || phrase },
      ],
    });
    out.llm_turn_ms.push(Date.now() - t1);
  } catch (e) { console.log(`  LLM turn failed: ${String(e.message).slice(0, 120)}`); }
  console.log(`  ${i + 1}. tts ${out.tts_first_audio_ms.at(-1)} ms · stt ${heard.ms ?? heard.error} ms · llm ${out.llm_turn_ms.at(-1) ?? '-'} ms · heard: ${heard.text ? 'yes' : 'no'}`);
}
const row = (k) => `${k.padEnd(28)} p50 ${String(pct(out[k], 50) ?? '-').padStart(6)} ms   p95 ${String(pct(out[k], 95) ?? '-').padStart(6)} ms   (${out[k].length})`;
console.log('\nResults');
for (const k of Object.keys(out)) console.log(row(k));
const est = (p) => (pct(out.stt_final_after_speech_ms, p) ?? 0) + (pct(out.llm_turn_ms, p) ?? 0) + (pct(out.tts_first_audio_ms, p) ?? 0) + 100;
console.log(`\nEstimated reply time after the member stops speaking (+100 ms to Plivo and the phone): p50 ${est(50)} ms, p95 ${est(95)} ms`);
console.log('The TTS figure is a whole sentence over REST; streaming would lower it.');
process.exit(0);
