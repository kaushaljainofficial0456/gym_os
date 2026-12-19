// ============================================================
// SARVAM BULBUL -- the AI's voice, as 8 kHz μ-law for Plivo.
//
// Uses the existing Sarvam adapter (providers/sarvam.js: POST
// /text-to-speech, speech_sample_rate 8000, WAV out), then encodes to
// μ-law. Replies are short and spoken sentence by sentence, so the first
// sentence is playing while the next is being made. Fixed lines (the
// greeting, "are you still there?", goodbyes) are cached in memory.
// ============================================================
import { speech as sarvam } from '../services/followups/providers/sarvam.js';
import { wavToMulaw } from './mulaw.js';

const CACHE_MAX = 300;
const cache = new Map();

/** Split a reply into sentences (Latin and Devanagari full stops). */
export function sentences(text) {
  return String(text || '').replace(/\s+/g, ' ').trim()
    .split(/(?<=[.!?।])\s+/u)
    .map((s) => s.trim()).filter(Boolean);
}

/**
 * Text -> { mulaw, chars, cached }. `chars` counts only characters actually
 * sent to Sarvam (0 from the cache): it is what Sarvam bills.
 */
export async function synthMulaw({ text, language = 'en', voice = 'priya', cacheable = false, synthesize = sarvam.synthesize }) {
  const t = String(text || '').trim().slice(0, 600);
  if (!t) return { mulaw: Buffer.alloc(0), chars: 0, cached: false };
  const key = `${voice}|${language}|${t}`;
  if (cacheable && cache.has(key)) {
    const hit = cache.get(key);
    cache.delete(key);
    cache.set(key, hit);                        // most recently used last
    return { mulaw: hit, chars: 0, cached: true };
  }
  const { audio } = await synthesize({ voiceId: voice, text: t, language });
  const mulaw = wavToMulaw(audio);
  if (cacheable) {
    cache.set(key, mulaw);
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  }
  return { mulaw, chars: t.length, cached: false };
}

export const _clearCache = () => cache.clear();
