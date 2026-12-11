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
 *     The reply is sent in two parts -- the first sentence alone, then the
 *     rest -- so Jarvis starts talking while the rest is still being made.
 *  2. The most natural voice this browser has: Edge's "Natural" voices and
 *     Chrome's Google voices first, then any British or other English
 *     voice. Windows' old desktop voices (the robotic ones) come last.
 * If the server voice fails (no key, credits used up, offline), the
 * browser's voice says the rest and the server is left alone for a while.
 *
 * Stock voices only: nothing here clones or imitates a real person.
 */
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

/* ── level: the orb listens to this without re-rendering React ── */
const levelSubs = new Set();
export const onLevel = (f) => { levelSubs.add(f); return () => levelSubs.delete(f); };
const emitLevel = (v) => levelSubs.forEach((f) => f(v));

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
  if (c?.state === 'suspended') c.resume().catch(() => {});
}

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

async function fetchClip(text) {
  const body = { text, speed: snap.rate };
  if (snap.serverVoice) body.voice = snap.serverVoice;
  const res = await fetch('/api/jarvis/tts', {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!res.ok) { const e = new Error('tts'); e.status = res.status; throw e; }
  return res.blob();
}

function playClip(blob, my) {
  return new Promise((resolve, reject) => {
    if (my !== token) { resolve(); return; }
    const url = URL.createObjectURL(blob);
    const el = new Audio(url);
    audio = el;
    const done = (ok) => {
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

function speakBrowser(parts, my) {
  return new Promise((resolve) => {
    if (!synth || !parts.length) { resolve(); return; }
    const all = synth.getVoices();
    const voice = all.find((v) => v.voiceURI === snap.voiceURI) || rankVoices(all)[0];
    // Short utterances: Chrome cuts a long one off after ~15 seconds.
    const bits = parts.join(' ').match(/[^.!?\n]+[.!?]*/g)?.map((x) => x.trim()).filter(Boolean) || parts;
    let pulse = 0;
    bits.forEach((part, i) => {
      const u = new SpeechSynthesisUtterance(part);
      u.lang = voice?.lang || 'en-GB';
      if (voice) u.voice = voice;
      u.rate = snap.rate;
      u.pitch = 0.98;
      u.onboundary = () => { if (my === token) { pulse = pulse > 0.5 ? 0.35 : 0.75; emitLevel(pulse); } };
      if (i === bits.length - 1) {
        u.onend = () => { emitLevel(0); resolve(); };
        u.onerror = () => { emitLevel(0); resolve(); };
      }
      synth.speak(u);
    });
  });
}

/**
 * Say something. Resolves when it has been said (or stopped). A newer
 * speak() or stopSpeaking() ends this one.
 */
export async function speak(text, { force = false } = {}) {
  stopSpeaking();
  const my = token;
  const parts = speechParts(text);
  if (!parts.length || (snap.muted && !force)) return;
  set({ speaking: true, text: parts.join(' ') });
  try {
    let i = 0;
    if (snap.engine !== 'browser' && Date.now() > serverDownUntil) {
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
