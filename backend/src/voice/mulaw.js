// ============================================================
// G.711 μ-law <-> 16-bit linear PCM, 8 kHz phone audio.
//
// Plivo streams the call as μ-law (audio/x-mulaw;rate=8000) and Sarvam's
// real-time speech-to-text accepts it as it is, so caller audio is never
// decoded. Only the AI's replies are converted: Sarvam Bulbul returns 8 kHz
// 16-bit PCM WAV, which is encoded to μ-law here before Plivo plays it.
// ============================================================
import { toPhoneWav } from '../services/followups/wav.js';

const BIAS = 0x84;
const CLIP = 32635;
// Segment (exponent) of a biased magnitude's high byte: floor(log2(i)), 0 for 0.
const EXP = new Uint8Array(256);
for (let i = 1; i < 256; i++) EXP[i] = Math.floor(Math.log2(i));

export function linearToMulaw(sample) {
  let s = Math.max(-32768, Math.min(32767, Math.round(sample)));
  const sign = s < 0 ? 0x80 : 0;
  if (sign) s = -s;
  if (s > CLIP) s = CLIP;
  s += BIAS;
  const exponent = EXP[(s >> 7) & 0xff];
  const mantissa = (s >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

export function mulawToLinear(byte) {
  const u = ~byte & 0xff;
  const sign = u & 0x80;
  const exponent = (u >> 4) & 0x07;
  const mantissa = u & 0x0f;
  const s = (((mantissa << 3) + BIAS) << exponent) - BIAS;
  return sign ? -s : s;
}

/** 16-bit little-endian PCM -> μ-law bytes (one byte per sample). */
export function pcm16ToMulaw(pcm) {
  const n = Math.floor(pcm.length / 2);
  const out = Buffer.alloc(n);
  for (let i = 0; i < n; i++) out[i] = linearToMulaw(pcm.readInt16LE(i * 2));
  return out;
}

/** μ-law bytes -> 16-bit little-endian PCM. */
export function mulawToPcm16(mu) {
  const out = Buffer.alloc(mu.length * 2);
  for (let i = 0; i < mu.length; i++) out.writeInt16LE(mulawToLinear(mu[i]), i * 2);
  return out;
}

/** Any PCM WAV (a TTS reply) -> 8 kHz μ-law, ready for Plivo. */
export function wavToMulaw(wav) {
  const phone = toPhoneWav(wav).wav;          // 8 kHz, mono, 16-bit, 44-byte header
  return pcm16ToMulaw(phone.subarray(44));
}

/** Milliseconds of 8 kHz μ-law audio. */
export const mulawMs = (bytes) => Math.round((bytes / 8000) * 1000);
