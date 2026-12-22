#!/usr/bin/env node
/**
 * Do the keys Jarvis has been given actually work?
 *
 *   cd backend && node scripts/jarvis-keys-check.js
 *
 * Reads the same environment the server does, sends each configured service
 * one tiny request (a few tokens; the voice check lists the voice, it makes
 * no audio) and prints OK or what is wrong. Never prints a key, and never
 * sends anything about a gym.
 */
import { jarvisConfig } from '../src/services/jarvis/config.js';
import { activeProviders, PROVIDERS, modelOf, think, canSearch } from '../src/services/jarvis/brain.js';
import { masker } from '../src/services/jarvis/mask.js';
import { ALL_PERMISSIONS } from '../src/services/manager/permissions.js';

try { process.loadEnvFile(); } catch { /* no .env: the real environment is enough */ }
const cfg = jarvisConfig();
const line = (ok, name, text) => console.log(`${ok === null ? '--  ' : ok ? 'OK  ' : 'FAIL'} ${name.padEnd(22)} ${text}`);
let bad = 0;

console.log('\nAI brain');
if (cfg.llmProvider !== 'cloud') line(null, 'off', `JARVIS_LLM_PROVIDER is "${cfg.llmProvider}". Set it to "cloud" to use the keys below.`);
if (process.env.ALLOW_PAID_AI !== 'true') line(null, 'paid AI is off', 'Set ALLOW_PAID_AI=true to allow hosted models.');
const on = activeProviders({ ...cfg, llmProvider: 'cloud' });
for (const [id, p] of Object.entries(PROVIDERS)) {
  if (!p.keyEnv) { if (cfg.llmBaseUrl) line(null, p.label, `at JARVIS_LLM_BASE_URL, model ${cfg.llmModel || '(none set)'}`); continue; }
  if (!String(process.env[p.keyEnv] || '').trim()) { line(null, p.label, `no ${p.keyEnv}`); continue; }
  if (!on.includes(id)) continue;
  const notes = [];
  const t0 = Date.now();
  // the real question a gym owner might ask, through the real path, this provider only
  const r = await think({ ...cfg, llmProvider: 'cloud', cloudOrder: [id], webSearch: false, cloudTimeoutMs: 20_000 }, {
    say: 'who still has to pay us', mask: masker([]), portal: { permissions: ALL_PERMISSIONS }, penv: { today: new Date().toISOString().slice(0, 10), tz: 'Asia/Kolkata' }, when: 'today',
    log: (_e, _id, why) => notes.push(why),
  });
  const ok = r?.kind === 'steps' && r.steps[0].action === 'payments.pending';
  if (!r) bad += 1;
  line(!!r, p.label, `${modelOf(id, cfg)} · ${r ? `${Date.now() - t0} ms · ${ok ? 'understood a gym request' : 'answered, but did not pick the right action'}` : notes.join('; ') || 'no answer'}`);
}
line(null, 'web look-ups', canSearch({ ...cfg, llmProvider: 'cloud' }) ? `on, up to ${cfg.webSearchDaily} a day per gym` : 'off (needs a Claude, Groq or OpenAI key)');

console.log('\nVoice');
if (cfg.ttsEngine === 'elevenlabs') {
  try {
    // free: reads the voice's name, makes no audio
    const res = await fetch(`https://api.elevenlabs.io/v1/voices/${encodeURIComponent(cfg.elevenVoice)}`, { headers: { 'xi-api-key': cfg.elevenKey }, signal: AbortSignal.timeout(10_000) });
    if (res.ok) line(true, 'ElevenLabs', `voice "${(await res.json()).name}" · ${cfg.elevenModel} · up to ${cfg.ttsDailyChars} characters a day per gym`);
    else {
      const code = (await res.json().catch(() => null))?.detail?.status;
      // a key limited to Text to Speech can't read voices, and that is the right way to make one
      const limited = code === 'missing_permissions';
      if (!limited) bad += 1;
      line(limited ? null : false, 'ElevenLabs', limited ? 'the key is limited to speaking (as it should be), so it can only be checked by pressing "Test voice" in Jarvis' : res.status === 401 ? 'the key was refused' : `answered ${res.status}`);
    }
  } catch { bad += 1; line(false, 'ElevenLabs', 'not reachable'); }
} else line(null, 'ElevenLabs', process.env.ELEVENLABS_API_KEY ? 'there is a key, but JARVIS_TTS_PROVIDER is not "elevenlabs"' : "off: Jarvis speaks with the browser's own voice");
line(null, 'hearing', cfg.sttUrl ? `server (${new URL(cfg.sttUrl).hostname}, ${cfg.sttModel})` : "the browser's own (Chrome, Edge, Safari)");
console.log(bad ? `\n${bad} to fix.\n` : '\nNothing to fix.\n');
process.exitCode = bad ? 1 : 0;
