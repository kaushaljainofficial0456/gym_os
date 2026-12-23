/**
 * THE SECOND EAR -- for browsers that can't turn speech into words
 * themselves (Brave, Firefox, other browsers on an iPhone, the Home Screen
 * app), when the gym has a speech service set up (JARVIS_STT_*).
 *
 * It looks like the browser's own recogniser (start, abort, onresult,
 * onend…), so Jarvis mode uses either without knowing which. Under it: the
 * microphone is watched on this device; when someone speaks, that one
 * sentence is cut out (with the moment before it, so "Jarvis" is whole) and
 * sent to /api/jarvis/stt. Silence and steady noise are never sent.
 */
import { api } from '../../api.js';

const RATE = 16_000;
const PRE_S = 0.45; // kept from before the first sound
const END_S = 0.75; // this much quiet ends the sentence
const MIN_S = 0.35;
const MAX_S = 14;
const PER_MINUTE = 15; // under the server's own limit

let stream = null;
let ctx = null;
let node = null;
let source = null;
let sink = null; // the ear that is listening now
let opening = null;
const sent = [];

/** 16 kHz, one channel: a WAV the speech service takes. */
export function toWav(chunks) {
  const n = chunks.reduce((a, c) => a + c.length, 0);
  const b = new DataView(new ArrayBuffer(44 + n * 2));
  const text = (at, s) => [...s].forEach((ch, i) => b.setUint8(at + i, ch.charCodeAt(0)));
  text(0, 'RIFF'); b.setUint32(4, 36 + n * 2, true); text(8, 'WAVEfmt ');
  b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
  b.setUint32(24, RATE, true); b.setUint32(28, RATE * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true);
  text(36, 'data'); b.setUint32(40, n * 2, true);
  let at = 44;
  for (const c of chunks) for (const v of c) { b.setInt16(at, Math.max(-1, Math.min(1, v)) * 0x7fff, true); at += 2; }
  return new Uint8Array(b.buffer);
}

function base64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function downTo16k(input, rate) {
  const step = rate / RATE;
  const out = new Float32Array(Math.floor(input.length / step));
  for (let i = 0; i < out.length; i += 1) {
    const from = Math.floor(i * step);
    const to = Math.max(from + 1, Math.floor((i + 1) * step));
    let sum = 0;
    for (let k = from; k < to; k += 1) sum += input[k];
    out[i] = sum / (to - from);
  }
  return out;
}

/** Cuts sentences out of a stream of sound. Pure, so it can be tested. */
export function sentenceCutter({ onStart, onLevel, onSentence }) {
  let floor = 0.01;
  let loud = 0;
  let quiet = 0;
  let clip = null;
  let len = 0;
  let pre = [];
  return {
    push(block) {
      const secs = block.length / RATE;
      let sum = 0;
      for (const v of block) sum += v * v;
      const rms = Math.sqrt(sum / block.length);
      const bar = Math.max(0.012, floor * 2.6);
      const voice = rms > (clip ? bar * 0.7 : bar);
      // the room: follows quiet down at once, and loud up slowly, so music
      // that starts and stays becomes the new "quiet"
      floor = rms < floor ? floor * 0.8 + rms * 0.2 : floor + (rms - floor) * Math.min(1, secs / (clip ? 12 : 4));
      onLevel?.(Math.min(1, rms * 7));
      if (!clip) {
        pre.push(block);
        while (pre.reduce((a, b) => a + b.length, 0) / RATE > PRE_S) pre.shift();
        loud = voice ? loud + secs : 0;
        if (loud < 0.08) return;
        clip = pre; pre = []; len = clip.reduce((a, b) => a + b.length, 0) / RATE; quiet = 0; loud = 0;
        onStart?.();
        return;
      }
      clip.push(block);
      len += secs;
      quiet = voice ? 0 : quiet + secs;
      if (quiet < END_S && len < MAX_S) return;
      const done = clip;
      const spoke = len - quiet - PRE_S;
      clip = null;
      if (spoke >= MIN_S) onSentence(done);
    },
    reset() { clip = null; loud = 0; quiet = 0; pre = []; },
  };
}

async function open() {
  if (stream?.getAudioTracks()[0]?.readyState === 'live' && ctx) { if (ctx.state !== 'running') await ctx.resume().catch(() => {}); return; }
  opening ||= (async () => {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC();
    await ctx.resume().catch(() => {});
    source = ctx.createMediaStreamSource(stream);
    node = ctx.createScriptProcessor(2048, 1, 1);
    node.onaudioprocess = (e) => sink?.(downTo16k(e.inputBuffer.getChannelData(0), ctx.sampleRate));
    source.connect(node);
    node.connect(ctx.destination); // it only runs while connected; it plays silence
  })();
  try { await opening; } finally { opening = null; }
}

/** Let go of the microphone (Jarvis mode off, the tab hidden). */
export function closeEar() {
  sink = null;
  try { node?.disconnect(); source?.disconnect(); stream?.getTracks().forEach((t) => t.stop()); ctx?.close(); } catch { /* */ }
  stream = null; ctx = null; node = null; source = null;
}

let levelOut = null;
export const onEarLevel = (f) => { levelOut = f; };

export class ClipEar {
  start() {
    this.live = true;
    const results = [];
    const cut = sentenceCutter({
      onStart: () => this.onspeechstart?.(),
      onLevel: (v) => levelOut?.(v),
      onSentence: async (chunks) => {
        const now = Date.now();
        while (sent.length && now - sent[0] > 60_000) sent.shift();
        if (sent.length >= PER_MINUTE) return;
        sent.push(now);
        try {
          const out = await api('/jarvis/stt', { method: 'POST', body: JSON.stringify({ audio: base64(toWav(chunks)), mime: 'audio/wav', wake: true }) });
          const text = String(out.text || '').trim();
          if (!this.live || !text) return;
          results.push(Object.assign([{ transcript: text, confidence: 1 }], { isFinal: true }));
          this.onresult?.({ resultIndex: results.length - 1, results });
        } catch (e) {
          if (this.live && ['stt_not_configured', 'stt_paid_blocked'].includes(e?.data?.code || e?.code)) { this.onerror?.({ error: 'service-not-allowed' }); this.abort(); }
          // a slow or busy speech service: this sentence is lost, the next is not
        }
      },
    });
    this.push = (block) => cut.push(block);
    open().then(() => {
      if (!this.live) return;
      sink = this.push;
      this.onaudiostart?.();
    }, (e) => {
      if (!this.live) return;
      this.onerror?.({ error: e?.name === 'NotAllowedError' ? 'not-allowed' : 'audio-capture' });
      this.abort();
    });
  }

  abort() {
    if (!this.live) return;
    this.live = false;
    if (sink === this.push) sink = null;
    setTimeout(() => this.onend?.(), 0);
  }

  stop() { this.abort(); }
}
