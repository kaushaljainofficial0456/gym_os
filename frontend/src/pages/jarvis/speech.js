/**
 * SPEECH -- how Jarvis sounds, shared by the Jarvis page and Jarvis mode.
 *
 * One speaker for the whole app (module state, not per component), so a
 * reply started on one page can be stopped from another and the two never
 * talk over each other.
 *
 * Voices, best first:
 *  1. The server's voice (/api/jarvis/tts), when the operator set one up:
 *     ElevenLabs with a stock voice, or their own OpenAI-compatible server.
 *     The audio streams: playback starts on the first chunk, a few hundred
 *     ms in, and the whole reply is one take, so it flows like speech
 *     rather than sentence-by-sentence. Where a browser can't play a
 *     stream, the reply goes in two parts -- the first sentence alone, then
 *     the rest -- so Jarvis still starts talking early.
 *  2. The most natural voice this browser has: Edge's "Natural" voices and
 *     Chrome's Google voices first, then any British or other English
 *     voice. Windows' old desktop voices (the robotic ones) come last.
 * If the server voice fails (no key, credits used up, offline), the
 * browser's voice says the rest and the server is left alone for a while.
 *
 * Stock voices only: nothing here clones or imitates a real person.
 */
import { isPhone } from './hearing.js';

const MUTE_KEY = 'jarvis-muted';
const VOICE_KEY = 'jarvis-voice';
const RATE_KEY = 'jarvis-rate';
const SERVER_VOICE_KEY = 'jarvis-server-voice';
const read = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const write = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };

/* ── a tiny store: useSyncExternalStore-compatible ── */
let snap = {
  speaking: false,
  muted: read(MUTE_KEY, '0') === '1',
  voiceURI: read(VOICE_KEY, ''),
  rate: Math.min(1.4, Math.max(0.7, Number(read(RATE_KEY, '1')) || 1)),
  serverVoice: read(SERVER_VOICE_KEY, ''),
  engine: 'browser', // browser | server | elevenlabs (from /jarvis/status)
  serverVoices: [],
  voices: [],
  using: 'browser', // what the last reply was actually spoken with
};
const subs = new Set();
const set = (patch) => { snap = { ...snap, ...patch }; subs.forEach((f) => f()); };
export const speechStore = {
  subscribe: (f) => { subs.add(f); return () => subs.delete(f); },
  get: () => snap,
};

/* ── level: the bar listens to this without re-rendering React ── */
const levelSubs = new Set();
export const onLevel = (f) => { levelSubs.add(f); return () => levelSubs.delete(f); };
const emitLevel = (v) => levelSubs.forEach((f) => f(v));

/* ── the same for the owner's voice, while Jarvis mode listens ── */
const micSubs = new Set();
let micTimer = 0;
export const onMic = (f) => { micSubs.add(f); return () => micSubs.delete(f); };
/** `forMs`: back to silence by itself after this long. */
export function emitMic(v, forMs = 0) {
  clearTimeout(micTimer);
  micSubs.forEach((f) => f(v));
  if (forMs) micTimer = setTimeout(() => micSubs.forEach((f) => f(0)), forMs);
}

/* ── the browser's voices, best first ── */
const NATURAL = /natural|neural|online|premium|enhanced|wavenet|studio/i;
const NOVELTY = /espeak|robot|compact|novelty|whisper|bad news|good news|bells|boing|bubbles|cellos|zarvox|trinoids|albert|jester|organ|superstar|wobble|deranged|hysterical|bahh|fred|junior|ralph|kathy|grandma|grandpa|eddy|flo|reed|rocko|sandy|shelley/i;
export function scoreVoice(v) {
  const n = String(v.name || '');
  const lang = String(v.lang || '').replace('_', '-');
  let s = 0;
  if (NATURAL.test(n)) s += 40;
  if (/^Google/i.test(n)) s += 25;
  if (/^en-GB/i.test(lang)) s += 12; else if (/^en-(US|AU|IE|CA)/i.test(lang)) s += 6; else if (/^en-IN/i.test(lang)) s += 4;
  // A calm male voice suits a butler-style assistant; it's only a tie-break.
  if (/\b(ryan|thomas|daniel|george|oliver|arthur|guy|brian|christopher|andrew|eric|roger|william|prabhat)\b/i.test(n)) s += 6;
  // Windows' old desktop voices (Microsoft David, Zira, Ravi, Heera…) sound robotic.
  if (/Microsoft/i.test(n) && !NATURAL.test(n)) s -= 25;
  if (NOVELTY.test(n)) s -= 60;
  return s;
}
export const isNatural = (v) => NATURAL.test(String(v.name || '')) || /^Google/i.test(String(v.name || ''));
export function rankVoices(list) {
  return [...list].filter((v) => /^en/i.test(v.lang || '')).sort((a, b) => scoreVoice(b) - scoreVoice(a) || String(a.name).localeCompare(String(b.name)));
}

const synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
function loadVoices() {
  if (!synth) return;
  const ranked = rankVoices(synth.getVoices());
  set({ voices: ranked.map((v) => ({ uri: v.voiceURI, name: v.name, lang: v.lang, local: v.localService, natural: isNatural(v) })) });
}
if (synth) { loadVoices(); synth.addEventListener?.('voiceschanged', loadVoices); }

/** From /jarvis/status: which server voice there is, if any. */
export function configureSpeech(voice) {
  const engine = voice?.engine || (voice?.tts === 'server' ? 'server' : 'browser');
  if (engine !== snap.engine || (voice?.voices || []).length !== snap.serverVoices.length) set({ engine, serverVoices: voice?.voices || [] });
}

/* ── settings ── */
export function setMuted(m) { set({ muted: !!m }); write(MUTE_KEY, m ? '1' : '0'); if (m) stopSpeaking(); }
export function setVoiceURI(uri) { set({ voiceURI: uri }); write(VOICE_KEY, uri); }
export function setServerVoice(id) { set({ serverVoice: id }); write(SERVER_VOICE_KEY, id); }
export function setRate(r) { const v = Math.min(1.4, Math.max(0.7, Number(r) || 1)); set({ rate: v }); write(RATE_KEY, String(v)); }

/* ── splitting a reply into what to say first ── */
export function speechParts(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 900);
  if (!t) return [];
  const sentences = t.match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g)?.map((x) => x.trim()).filter(Boolean) || [t];
  if (sentences.length === 1) return sentences;
  // The first sentence alone (starts fast); the rest together (sounds natural).
  let first = sentences[0];
  let i = 1;
  while (first.length < 24 && i < sentences.length) { first = `${first} ${sentences[i]}`; i += 1; }
  const rest = sentences.slice(i).join(' ');
  return rest ? [first, rest] : [first];
}

/* ── playing ── */
let token = 0;
let audio = null;
let ac = null;
let raf = 0;
let serverDownUntil = 0;

function audioCtx() {
  if (ac) return ac;
  const AC = typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null;
  if (!AC) return null;
  try { ac = new AC(); } catch { ac = null; }
  return ac;
}

/** Call from a click: browsers only allow sound after the person has
 *  interacted with the page, and this "spends" that permission early. */
export function unlockAudio() {
  const c = audioCtx();
  if (c && c.state !== 'running') c.resume().catch(() => {});
  // A phone's own voice is blocked until something is said straight after a tap.
  if (synth && !voiceUnlocked && isPhone()) {
    voiceUnlocked = true;
    try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; synth.speak(u); } catch { /* */ }
  }
}
let voiceUnlocked = false;

function stopMeter() { cancelAnimationFrame(raf); raf = 0; emitLevel(0); }

function meter(el) {
  const c = audioCtx();
  // Routed through a suspended context, the clip would play silently: the
  // meter is only added when sound is already allowed.
  if (!c || c.state !== 'running') return;
  try {
    const src = c.createMediaElementSource(el);
    const an = c.createAnalyser();
    an.fftSize = 256;
    src.connect(an);
    an.connect(c.destination);
    const buf = new Uint8Array(an.fftSize);
    const tick = () => {
      an.getByteTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i += 1) { const v = (buf[i] - 128) / 128; sum += v * v; }
      emitLevel(Math.min(1, Math.sqrt(sum / buf.length) * 5));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  } catch { /* no meter: the sound still plays */ }
}

function ttsRequest(text, signal) {
  const body = { text, speed: snap.rate };
  if (snap.serverVoice) body.voice = snap.serverVoice;
  return fetch('/api/jarvis/tts', {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  }).then((res) => { if (!res.ok) { const e = new Error('tts'); e.status = res.status; throw e; } return res; });
}

async function fetchClip(text) {
  return (await ttsRequest(text, typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(15_000) : undefined)).blob();
}

/** Can this browser play audio while it is still downloading? */
export function canStreamAudio() {
  try { return typeof window !== 'undefined' && !!window.MediaSource && window.MediaSource.isTypeSupported('audio/mpeg'); } catch { return false; }
}

/**
 * The whole reply in one take, played as it arrives: the first sound in a
 * few hundred ms, and natural flow across sentences. Resolves when it has
 * been said; rejects (before any sound) if the server voice failed.
 */
function streamSay(text, my) {
  const ctl = new AbortController();
  // A voice server that never answers must not leave Jarvis "speaking"
  // (and so not listening for new requests): give up, use the browser's voice.
  const slow = setTimeout(() => ctl.abort(), 12_000);
  return ttsRequest(text, ctl.signal).then((res) => new Promise((resolve, reject) => {
    if (my !== token) { ctl.abort(); resolve(); return; }
    if (!res.body?.getReader) { res.blob().then((b) => playClip(b, my)).then(resolve, reject); return; }
    const ms = new window.MediaSource();
    const url = URL.createObjectURL(ms);
    const el = new Audio();
    audio = el;
    let started = false;
    let settled = false;
    const cap = setTimeout(() => finish(started), 90_000);
    const finish = (ok, err) => {
      if (settled) return;
      settled = true;
      clearTimeout(slow);
      clearTimeout(cap);
      stopMeter();
      ctl.abort();
      URL.revokeObjectURL(url);
      if (audio === el) audio = null;
      if (ok || started) resolve(); else reject(err || new Error('play'));
    };
    el.onended = () => finish(true);
    el.onerror = () => finish(false);
    el.onpause = () => { if (my !== token) finish(true); };
    ms.addEventListener('sourceopen', async () => {
      let sb;
      try { sb = ms.addSourceBuffer('audio/mpeg'); } catch (e) { finish(false, e); return; }
      const reader = res.body.getReader();
      const append = (chunk) => new Promise((ok, bad) => {
        sb.addEventListener('updateend', ok, { once: true });
        sb.addEventListener('error', bad, { once: true });
        sb.appendBuffer(chunk);
      });
      try {
        for (;;) {
          if (my !== token) { finish(true); return; }
          const { done, value } = await reader.read();
          if (done) break;
          if (!value?.byteLength) continue;
          await append(value);
          if (!started) {
            started = true;
            clearTimeout(slow);
            meter(el);
            el.play().catch((e) => finish(false, e));
          }
        }
        if (ms.readyState === 'open') ms.endOfStream();
        if (!started) finish(false);
      } catch (e) {
        if (ms.readyState === 'open') { try { ms.endOfStream(); } catch { /* */ } }
        if (!started) finish(false, e);
      }
    }, { once: true });
    el.src = url;
  }), (e) => { clearTimeout(slow); throw e; });
}

function playClip(blob, my) {
  return new Promise((resolve, reject) => {
    if (my !== token) { resolve(); return; }
    const url = URL.createObjectURL(blob);
    const el = new Audio(url);
    audio = el;
    let over = false;
    const cap = setTimeout(() => done(true), 60_000);
    const done = (ok) => {
      if (over) return;
      over = true;
      clearTimeout(cap);
      stopMeter();
      URL.revokeObjectURL(url);
      if (audio === el) audio = null;
      if (ok) resolve(); else reject(new Error('play'));
    };
    el.onended = () => done(true);
    el.onerror = () => done(false);
    el.onpause = () => { if (my !== token) done(true); };
    meter(el);
    el.play().catch(() => done(false));
  });
}

/**
 * A reply in as few utterances as possible: every break between two is a
 * pause the listener hears, and sentence-by-sentence sounds robotic.
 * Chrome's online Google voices stop after ~15 seconds, so for those a
 * piece stays under ~180 characters; other voices take ~420.
 */
export function browserChunks(text, limit = 420) {
  const sentences = String(text || '').replace(/\s+/g, ' ').trim().match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g)?.map((x) => x.trim()).filter(Boolean) || [];
  const out = [];
  for (const x of sentences) {
    const last = out[out.length - 1];
    if (last && (last.length + 1 + x.length) <= limit) out[out.length - 1] = `${last} ${x}`;
    else if (x.length > limit) out.push(...(x.match(new RegExp(`.{1,${limit}}(?:[,;:]\\s|\\s|$)`, 'g')) || [x]).map((y) => y.trim()).filter(Boolean));
    else out.push(x);
  }
  return out;
}

function speakBrowser(parts, my) {
  return new Promise((resolve) => {
    if (!synth || !parts.length) { resolve(); return; }
    const all = synth.getVoices();
    const voice = all.find((v) => v.voiceURI === snap.voiceURI) || rankVoices(all)[0];
    const online = /^Google/i.test(voice?.name || '') || voice?.localService === false;
    const bits = browserChunks(parts.join(' '), online ? 180 : 420);
    if (!bits.length) { resolve(); return; }
    let pulse = 0;
    // Chrome's voices sometimes never say they finished (or never start
    // after a pause): don't wait for ever -- Jarvis listens again after.
    let over = false;
    const end = () => { if (over) return; over = true; clearTimeout(guard); clearTimeout(unheard); emitLevel(0); resolve(); };
    const guard = setTimeout(() => { if (my === token) { try { synth.cancel(); } catch { /* */ } } end(); }, Math.min(60_000, 3000 + (bits.join(' ').length * 95) / (snap.rate || 1)));
    // Blocked (no tap yet, a voice that isn't there): it never begins.
    // Jarvis carries on listening instead of waiting for it.
    let began = false;
    const unheard = setTimeout(() => { if (!began && my === token) { try { synth.cancel(); } catch { /* */ } end(); } }, 4000);
    try { if (synth.paused) synth.resume(); } catch { /* */ }
    bits.forEach((part, i) => {
      const u = new SpeechSynthesisUtterance(part);
      u.lang = voice?.lang || 'en-GB';
      if (voice) u.voice = voice;
      u.rate = snap.rate;
      u.pitch = 1;
      u.onstart = () => { began = true; clearTimeout(unheard); };
      u.onboundary = () => { if (my === token) { pulse = pulse > 0.5 ? 0.35 : 0.75; emitLevel(pulse); } };
      if (i === bits.length - 1) {
        u.onend = end;
        u.onerror = end;
      }
      synth.speak(u);
    });
  });
}

/**
 * Say something. Resolves when it has been said (or stopped). A newer
 * speak() or stopSpeaking() ends this one.
 */
export async function speak(text, { force = false, filler = false } = {}) {
  // A "one moment" already playing finishes first: cutting it mid-word
  // sounds like a glitch. It's short, and never held for long.
  if (!filler && holding) await Promise.race([holding, new Promise((r) => setTimeout(r, 1500))]);
  stopSpeaking();
  const my = token;
  const parts = speechParts(text);
  if (!parts.length || (snap.muted && !force)) return;
  set({ speaking: true, text: parts.join(' ') });
  try {
    let i = 0;
    if (snap.engine !== 'browser' && Date.now() > serverDownUntil && canStreamAudio()) {
      try {
        set({ using: snap.engine });
        await streamSay(parts.join(' '), my);
        return;
      } catch (e) {
        if (my !== token) return;
        if (!e.status || e.status >= 500 || e.status === 429 || e.status === 501) serverDownUntil = Date.now() + 3 * 60_000;
      }
    } else if (snap.engine !== 'browser' && Date.now() > serverDownUntil) {
      try {
        let next = fetchClip(parts[0]);
        for (; i < parts.length; i += 1) {
          const blob = await next;
          if (my !== token) return;
          if (i + 1 < parts.length) next = fetchClip(parts[i + 1]);
          set({ using: snap.engine });
          await playClip(blob, my);
          if (my !== token) return;
        }
        return;
      } catch (e) {
        if (my !== token) return;
        // No server voice for a while: no point waiting on it every reply.
        if (!e.status || e.status >= 500 || e.status === 429 || e.status === 501) serverDownUntil = Date.now() + 3 * 60_000;
      }
    }
    set({ using: 'browser' });
    await speakBrowser(parts.slice(i), my);
  } finally {
    if (my === token) set({ speaking: false });
  }
}

/* ── "One moment": when an answer is slow, say so instead of going silent ── */
const FILLERS = ['One moment.', 'Let me check.', 'Just a second.', 'On it.', 'Give me a second.'];
let holding = null;
let lastFiller = -1;
/**
 * Call when a spoken request goes to the server. If no answer has come
 * after `delay` ms, Jarvis says a short "One moment." Returns a function to
 * call when the answer is in (it cancels the cue if it hasn't started).
 */
export function holdOn(delay = 1400) {
  const t = setTimeout(() => {
    if (snap.speaking || snap.muted) return;
    lastFiller = (lastFiller + 1 + Math.floor(Math.random() * (FILLERS.length - 1))) % FILLERS.length;
    const p = speak(FILLERS[lastFiller], { filler: true });
    holding = p;
    p.finally(() => { if (holding === p) holding = null; });
  }, delay);
  return () => clearTimeout(t);
}

export function stopSpeaking() {
  token += 1;
  try { synth?.cancel(); } catch { /* */ }
  if (audio) { const a = audio; audio = null; try { a.pause(); } catch { /* */ } }
  stopMeter();
  if (snap.speaking) set({ speaking: false });
}

/* ── chimes: short, quiet, made on the spot (no sound files) ── */
const CHIMES = {
  wake: [[660, 0, 0.07], [990, 0.075, 0.11]],
  done: [[880, 0, 0.08], [1320, 0.08, 0.12]],
  error: [[392, 0, 0.12], [262, 0.12, 0.18]],
  on: [[523, 0, 0.08], [659, 0.08, 0.08], [784, 0.16, 0.14]],
  off: [[784, 0, 0.08], [523, 0.08, 0.14]],
};
export function chime(kind) {
  // a phone in a loud gym: feel that it's listening, or that it went wrong
  try { if (isPhone()) navigator.vibrate?.({ wake: 14, on: 14, done: 10, error: [18, 70, 18] }[kind] || 0); } catch { /* not on this phone */ }
  const c = audioCtx();
  const notes = CHIMES[kind];
  if (!c || !notes || snap.muted) return;
  try {
    if (c.state === 'suspended') c.resume().catch(() => {});
    const t0 = c.currentTime + 0.01;
    for (const [f, at, len] of notes) {
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = 'sine';
      o.frequency.value = f;
      g.gain.setValueAtTime(0, t0 + at);
      g.gain.linearRampToValueAtTime(0.05, t0 + at + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + len);
      o.connect(g); g.connect(c.destination);
      o.start(t0 + at); o.stop(t0 + at + len + 0.02);
    }
  } catch { /* sound is a nicety */ }
}
