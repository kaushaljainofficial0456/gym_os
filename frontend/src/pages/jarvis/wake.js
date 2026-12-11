/**
 * JARVIS MODE -- always listening once the owner turns it on, acting only
 * when they say "Jarvis".
 *
 *   off -> standby ("Jarvis is listening")
 *   "Jarvis, who owes money?" -> awake (the request is caught as it's said)
 *   -> working (sent to the server) -> speaking (the summary) -> standby
 *
 * After a question or a confirmation, Jarvis listens for the answer for a
 * few seconds without needing its name again ("follow-up").
 *
 * Privacy, said in the switch's own words: nothing listens until the owner
 * turns it on; it is off again after a reload until they tap, it pauses
 * while the tab is hidden, and speech is only ACTED on after "Jarvis". The
 * browser's speech service (Google's for Chrome, Microsoft's for Edge)
 * hears the microphone while the mode is on -- the switch says so.
 *
 * Only the browser's own recogniser can listen continuously for free, so
 * Jarvis mode needs Chrome, Edge or Safari. One recogniser at a time: while
 * the mode is on, the Jarvis page's mic button wakes this one instead of
 * starting its own.
 */
import * as jarvis from './useJarvis.js';
import { speak, stopSpeaking, chime, unlockAudio, speechStore, setMuted, setRate } from './speech.js';

// Looked up when needed, not at load: tests (and a fake mic) can stand in.
const getSR = () => (typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null);
export const MODE_KEY = 'jarvis-mode';
const FOLLOW_UP_MS = 12_000;
const AWAKE_EMPTY_MS = 7_000;
// How long a pause ends the request. Short when the sentence sounds
// finished ("show pending payments"), longer when it plainly isn't
// ("renew Rahul for", "remind Priya and") -- so Jarvis neither waits
// around nor cuts the owner off mid-thought.
const FINAL_GAP_MS = 450;
const FINAL_GAP_OPEN_MS = 1_150;
const INTERIM_GAP_MS = 1_150;
const INTERIM_GAP_OPEN_MS = 1_900;
const OPEN_END = /\b(and|or|but|so|also|then|plus|to|for|of|with|by|from|in|on|at|about|than|the|a|an|my|his|her|their|our|this|that|these|those|who|whose|which|is|are|was|were|has|have|had|will|be|me|him|them|paid|pay|renew|remind|add|show|send|record|check|give|set|change|make|tell|find|get|list|move|update|ko|ka|ki|ke|se|aur|ya|rupees|rs|from|until|till|um+|uh+|er+|hmm+)$/i;
/** Does what was heard so far sound like the owner is still mid-sentence? */
export function soundsUnfinished(command) {
  const c = String(command || '').toLowerCase().replace(/[.,!?]+$/, '').trim();
  if (!c) return true;
  return OPEN_END.test(c) || /[,:-]$/.test(String(command).trim());
}
const MAX_COMMAND_MS = 20_000;

/* "Jarvis", and how speech services tend to mishear it. */
const WAKE = /\b(?:(?:hey|hi|ok|okay|yo)\s+)?(?:jarvis|jarvi|jervis|jarvish|jarviss|javis|jarvas|jarves|jarwis|jaarvis|charvis|jar\s+vis|j\.?a\.?r\.?v\.?i\.?s)\b[\s,.!?:;-]*/gi;
const STOP = /^(?:(?:please\s+)?(?:stop|cancel|quiet|be quiet|enough|wait|hold on|pause|shut up|never ?mind|forget it|that'?s all|nothing))\b[\s.!?]*(?:it|that|now|please)?[\s.!?]*$/i;
const SLEEP = /^(?:please\s+)?(?:go to sleep|sleep|turn (?:yourself )?off|switch off|stop listening|goodbye|good bye|bye(?: bye)?|log off|power down|shut down|turn off jarvis(?: mode)?)(?:\s+(?:now|please|for now|jarvis mode))*$/i;
const REPEAT = /^(?:repeat(?: that)?|say (?:that|it) again|what did you say|come again|pardon)\b/i;
const MUTE = /^(?:mute|be silent|don'?t speak|no voice)\b/i;
const UNMUTE = /^(?:unmute|speak again|talk to me|voice on)\b/i;
const SLOWER = /^(?:slow(?:er| down)|speak slower|talk slower)\b/i;
const FASTER = /^(?:fast(?:er)|speed up|speak faster|talk faster)\b/i;
const OPEN_CHAT = /^(?:open|show|go to)\s+(?:the\s+)?(?:jarvis|chat|conversation|history)\b/i;

/* Near misses the list above can't foresee ("jarvus", "garvis", "jarvees"):
   one letter off "jarvis", or two when it starts like it. Only at the start
   of what was said, where a name is used to call someone. */
function editDistance(a, b) {
  const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let prev = d[0];
    d[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cur = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return d[b.length];
}
export function nearJarvis(word) {
  const w = String(word || '').toLowerCase().replace(/[^a-z]/g, '');
  if (w.length < 5 || w.length > 8) return false;
  const d = editDistance(w, 'jarvis');
  return d <= 1 || (d === 2 && /^(?:jar|jer|jaa|jor)/.test(w));
}

/** "hey jarvis, who owes money" -> { woke: true, command: 'who owes money' } */
export function splitWake(text) {
  const t = String(text || '');
  WAKE.lastIndex = 0;
  let m;
  let end = -1;
  while ((m = WAKE.exec(t))) end = m.index + m[0].length;
  if (end < 0) {
    const lead = t.match(/^\s*(?:(?:hey|hi|ok|okay|yo)\s+)?([A-Za-z.'-]+)[\s,.!?:;-]*/);
    if (lead && nearJarvis(lead[1])) end = lead[0].length;
  }
  if (end < 0) return { woke: false, command: '' };
  const command = t.slice(end).replace(/^(?:please|can you|could you|would you)\s+/i, (x) => x).trim();
  return { woke: true, command };
}

/** Is what the mic heard just Jarvis's own reply coming back through the speakers? */
export function isEcho(heard, spoken) {
  const words = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9₹ ]+/g, ' ').split(/\s+/).filter((w) => w.length > 2);
  const h = words(heard);
  if (!h.length) return true;
  const said = new Set(words(spoken));
  return h.filter((w) => said.has(w)).length / h.length >= 0.6;
}

/** What to say when the mode turns on. */
export function welcomeLine(now = new Date()) {
  const h = now.getHours();
  const part = h < 5 ? 'Working late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  return `${part}. Jarvis is online and listening. Just say Jarvis, then tell me what to do.`;
}

/* ── state ── */
let snap = {
  supported: !!getSR(),
  on: false,
  state: 'off', // off | paused | starting | standby | awake | working | speaking | followup | error
  heard: '', // the request being said, live
  lastCommand: '',
  lastReply: null, // { reply, at }
  error: null,
  resumable: false, // turned on before a reload: one tap resumes
};
const subs = new Set();
const set = (patch) => {
  snap = { ...snap, ...patch };
  subs.forEach((f) => f());
  try { window.dispatchEvent(new CustomEvent('jarvis:mode', { detail: { on: snap.on, state: snap.state } })); } catch { /* */ }
};
export const wakeStore = { subscribe: (f) => { subs.add(f); return () => subs.delete(f); }, get: () => snap };

try { if (sessionStorage.getItem(MODE_KEY) === '1') snap = { ...snap, resumable: true, state: 'paused' }; } catch { /* */ }

let rec = null;
let segStart = 0; // results before this index are already dealt with
let timer = 0;
let followTimer = 0;
let commandSince = 0;
let quickEnds = 0;
let startedAt = 0;
let restartTimer = 0;
let navigateFn = null;
let recycling = false;
let turn = 0; // a newer turn (barge-in, stop) wins over an older reply still being said
let heardAlts = []; // the recogniser's other guesses at the request, for the server to choose from

/* Hearing better, where the browser allows it (each is detected, and
   dropped for the session if the browser refuses it):
   - a microphone track with echo cancellation and noise suppression, so
     Jarvis hears the owner over the gym's music and not its own voice
     (Chrome and Edge on a computer; phones keep the plain microphone);
   - a nudge toward the words owners say to Jarvis ("contextual biasing").
     Only fixed gym words: member names are never sent to the browser's
     speech service this way. */
let micStream = null;
let usingTrack = false;
let noTrack = false;
let noPhrases = false;
const BIAS = [['Jarvis', 5], ['renew', 2], ['membership', 2], ['UPI', 2], ['GPay', 2], ['PhonePe', 2], ['Paytm', 2], ['check in', 2], ['freeze', 2], ['unfreeze', 2], ['enquiry', 2], ['quarterly', 2], ['attendance', 2], ['pending payments', 2], ['revenue', 2], ['trainer', 2], ['refund', 2], ['reminder', 2]];
const desktopChromium = () => typeof navigator !== 'undefined' && /Chrome\/|Edg\//.test(navigator.userAgent || '') && !/Mobile|Android/i.test(navigator.userAgent || '');

async function prepareMic() {
  if (micStream || noTrack || !desktopChromium() || !navigator.mediaDevices?.getUserMedia) return;
  try {
    const stream = await Promise.race([
      navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 4000)),
    ]);
    if (!snap.on) { stream.getTracks().forEach((t) => t.stop()); return; }
    micStream = stream;
  } catch { noTrack = true; }
}
function releaseMic() {
  try { micStream?.getTracks().forEach((t) => t.stop()); } catch { /* */ }
  micStream = null;
  usingTrack = false;
}

/** The panel registers the router's navigate here, for "open payments". */
export const setNavigator = (fn) => { navigateFn = fn; };

/* Is the workspace (and so the panel) still on screen? Leaving it --
   signing out -- ends Jarvis mode. Counted here, not in the panel, and
   checked a moment later, so a remount (React's dev double-mount, a hot
   reload) never switches it off. */
let hosts = 0;
export function attachHost() {
  hosts += 1;
  return () => {
    hosts -= 1;
    setTimeout(() => { if (hosts <= 0 && snap.on) turnOff(); }, 50);
  };
}

const clearTimers = () => { clearTimeout(timer); timer = 0; };

/* ── the recogniser ── */
function startRec() {
  const SR = getSR();
  if (!snap.on || rec || !SR) return;
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
  const r = new SR();
  r.lang = 'en-IN';
  r.continuous = true;
  r.interimResults = true;
  r.maxAlternatives = 4;
  segStart = 0;
  if (!noPhrases && typeof window !== 'undefined' && typeof window.SpeechRecognitionPhrase === 'function' && 'phrases' in r) {
    try { r.phrases = BIAS.map(([p, b]) => new window.SpeechRecognitionPhrase(p, b)); } catch { noPhrases = true; }
  }
  r.onresult = (e) => onResult(e);
  r.onerror = (e) => {
    if (e.error === 'aborted' || e.error === 'no-speech') return;
    // A browser that won't take the hints or the track: drop it and carry on.
    if (e.error === 'phrases-not-supported') { noPhrases = true; recycling = true; return; }
    if (e.error === 'audio-capture' && usingTrack) { noTrack = true; releaseMic(); recycling = true; return; }
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
      fault('The microphone is blocked for this site. Allow it in the browser\'s site settings, then turn Jarvis mode on again.');
    } else if (e.error === 'audio-capture') {
      fault('No microphone was found. Plug one in, then turn Jarvis mode on again.');
    } else if (e.error === 'language-not-supported') {
      fault("This browser can't recognise English (India) speech.");
    }
    // network and the rest: onend restarts, with a growing pause
  };
  r.onend = () => {
    if (rec !== r) return;
    rec = null;
    if (!snap.on) return;
    if (recycling) { recycling = false; quickEnds = 0; } else quickEnds = Date.now() - startedAt < 1500 ? quickEnds + 1 : 0;
    if (quickEnds >= 6) { fault("The browser's speech service keeps stopping. Check your connection, then turn Jarvis mode on again."); return; }
    clearTimeout(restartTimer);
    restartTimer = setTimeout(startRec, quickEnds ? Math.min(4000, 250 * 2 ** quickEnds) : 60);
  };
  rec = r;
  startedAt = Date.now();
  const track = !noTrack && micStream?.getAudioTracks?.()[0];
  usingTrack = false;
  try {
    if (track && track.readyState === 'live') { r.start(track); usingTrack = true; } else r.start();
  } catch {
    try { r.start(); } catch { rec = null; }
  }
  if (snap.state === 'starting' || snap.state === 'paused') set({ state: 'standby', error: null });
}

/** Drop what was heard so far and listen fresh (after Jarvis speaks, so its own voice isn't taken as a request). */
function recycle() {
  const r = rec;
  if (!r) { startRec(); return; }
  recycling = true;
  try { r.abort(); } catch { /* */ }
}

function stopRec() {
  clearTimeout(restartTimer);
  const r = rec;
  rec = null;
  if (r) { try { r.abort(); } catch { /* */ } }
}

function fault(message) {
  stopRec();
  releaseMic();
  clearTimers();
  set({ on: false, state: 'error', error: message, heard: '' });
  try { sessionStorage.removeItem(MODE_KEY); } catch { /* */ }
  chime('error');
}

/* ── hearing ── */
function onResult(e) {
  let text = '';
  let final = true;
  const alts = ['', '', ''];
  for (let i = Math.max(segStart, 0); i < e.results.length; i += 1) {
    const res = e.results[i];
    text += `${res[0].transcript} `;
    for (let k = 0; k < 3; k += 1) alts[k] += `${(res[k + 1] || res[0]).transcript} `;
    if (!res.isFinal) final = false;
  }
  text = text.replace(/\s+/g, ' ').trim();
  const others = [...new Set(alts.map((a) => a.replace(/\s+/g, ' ').trim()))].filter((a) => a && a !== text);
  if (!text) return;
  const s = snap.state;
  // The best guess didn't hear "Jarvis" but another guess did: go with that one.
  // While Jarvis talks, its own voice can come back through the speakers,
  // so there a second guess may only stop it, never start a new request.
  if ((s === 'standby' || s === 'speaking' || s === 'working') && !splitWake(text).woke) {
    const alt = others.find((a) => { const w = splitWake(a); return w.woke && (s === 'standby' || STOP.test(w.command || 'stop')); });
    if (alt) { others.splice(others.indexOf(alt), 1, text); text = alt; }
  }
  heardAlts = others.map((a) => { const w = splitWake(a); return w.woke ? w.command : a; }).filter(Boolean);

  // While Jarvis talks or works, its own voice may come back through the
  // speakers: "Jarvis, stop" always counts; a new "Jarvis, …" request cuts
  // in only if it isn't what Jarvis itself is saying.
  if (s === 'speaking' || s === 'working') {
    const { woke, command } = splitWake(text);
    if (!woke) return;
    if (STOP.test(command || 'stop')) {
      turn += 1;
      segStart = e.results.length;
      stopSpeaking();
      if (s === 'working') jarvis.stop();
      chime('off');
      toStandby();
      return;
    }
    if (s === 'speaking' && final && command && !isEcho(command, speechStore.get().text)) {
      turn += 1;
      stopSpeaking();
      chime('wake');
      take(e.results.length, command);
    }
    return;
  }

  if (s === 'standby') {
    const { woke, command } = splitWake(text);
    if (!woke) {
      // Not for Jarvis: forget it once it's finished.
      if (final) segStart = e.results.length;
      return;
    }
    chime('wake');
    commandSince = Date.now();
    set({ state: 'awake', heard: command });
    schedule(e, final, command);
    return;
  }

  if (s === 'awake' || s === 'followup') {
    let { woke, command } = splitWake(text);
    if (!woke) command = text;
    if (s === 'followup') { clearTimeout(followTimer); commandSince = Date.now(); set({ state: 'awake' }); }
    set({ heard: command });
    schedule(e, final, command);
  }
}

function schedule(e, final, command) {
  clearTimers();
  const n = e.results.length;
  if (Date.now() - commandSince > MAX_COMMAND_MS) { take(n, command); return; }
  const open = soundsUnfinished(command);
  const gap = final ? (open ? FINAL_GAP_OPEN_MS : FINAL_GAP_MS) : (open ? INTERIM_GAP_OPEN_MS : INTERIM_GAP_MS);
  timer = setTimeout(() => take(n, snap.heard || command), gap);
}

/** The owner has finished saying something to Jarvis. */
function take(n, raw) {
  clearTimers();
  turn += 1;
  segStart = n;
  const command = String(raw || '').replace(/^[\s,.!?-]+/, '').trim();
  if (!command) {
    // Just "Jarvis": ask what they need, and wait a little.
    set({ state: 'awake', heard: '' });
    commandSince = Date.now();
    say('Yes?', { then: 'awake' });
    timer = setTimeout(() => { if (snap.state === 'awake' && !snap.heard) toStandby(); }, AWAKE_EMPTY_MS);
    return;
  }
  set({ heard: '', lastCommand: command });
  if (local(command)) return;
  set({ state: 'working' });
  const alts = heardAlts.filter((a) => a && a !== command).slice(0, 4);
  heardAlts = [];
  jarvis.send(command, 'wake', { origin: 'mode', alts }).then((ok) => { if (!ok) say("I'm still on the last one. Give me a moment."); });
}

/* Things Jarvis mode does itself, without the server. */
function local(command) {
  const c = command.toLowerCase().replace(/[.!?]+$/, '').trim();
  if (STOP.test(c)) { stopSpeaking(); chime('off'); toStandby(); return true; }
  if (SLEEP.test(c)) { turnOff({ say: 'Going quiet. Turn Jarvis mode on when you need me.' }); return true; }
  if (REPEAT.test(c)) { const r = snap.lastReply?.reply; say(r ? (r.speak || r.text) : "I haven't said anything yet."); return true; }
  if (MUTE.test(c)) { say("Voice off. I'll show my answers on screen.").then(() => setMuted(true)); return true; }
  if (UNMUTE.test(c)) { setMuted(false); say('Voice on.'); return true; }
  if (SLOWER.test(c)) { setRate(speechStore.get().rate - 0.1); say('Is this better?'); return true; }
  if (FASTER.test(c)) { setRate(speechStore.get().rate + 0.1); say('Is this better?'); return true; }
  if (OPEN_CHAT.test(c)) { navigateFn?.('/app/trainer/jarvis'); say('Here is our conversation.'); return true; }
  return false;
}

function toStandby() {
  clearTimers();
  clearTimeout(followTimer);
  set({ state: snap.on ? 'standby' : 'off', heard: '' });
}

/** Speak, then carry on listening (fresh, so the echo is dropped). */
async function say(text, { then = 'standby' } = {}) {
  const my = (turn += 1);
  set({ state: 'speaking' });
  await speak(text);
  if (!snap.on || my !== turn) return;
  recycle();
  if (then === 'followup') {
    set({ state: 'followup' });
    clearTimeout(followTimer);
    followTimer = setTimeout(() => { if (snap.state === 'followup') toStandby(); }, FOLLOW_UP_MS);
  } else if (then === 'awake') {
    set({ state: 'awake' });
  } else toStandby();
}

/* ── replies to what was said in Jarvis mode ── */
jarvis.onReply((reply, meta) => {
  if (meta.origin !== 'mode') return;
  set({ lastReply: { reply, at: Date.now() } });
  if (!snap.on) return;
  const nav = reply.navigate;
  if (nav?.now && navigateFn) navigateFn(nav);
  const failed = meta.kind === 'error' || (reply.items || []).some((i) => ['error', 'refused'].includes(i.status));
  chime(failed ? 'error' : 'done');
  // A question, or a yes/no Jarvis may hear: listen for the answer.
  const waits = !!reply.ask || !!(reply.pending && reply.pending.voiceConfirm);
  say(reply.speak || reply.text || 'Done.', { then: waits ? 'followup' : 'standby' });
});

/* ── on and off ── */
export async function turnOn({ welcome = true } = {}) {
  if (!getSR()) { set({ state: 'error', error: 'Jarvis mode needs Chrome, Edge or Safari: this browser can\'t listen continuously. You can still type or tap the mic on the Jarvis page.' }); return false; }
  unlockAudio();
  try { sessionStorage.setItem(MODE_KEY, '1'); } catch { /* */ }
  set({ on: true, state: 'starting', error: null, resumable: false, heard: '' });
  jarvis.jarvisStore.start();
  quickEnds = 0;
  chime('on');
  // The cleaner microphone is ready by the time the welcome ends; the
  // recogniser picks it up when it starts afresh after speaking.
  prepareMic();
  if (welcome) {
    set({ state: 'speaking' });
    // Listening starts while the welcome plays: "Jarvis, stop" works at once.
    startRec();
    set({ state: 'speaking' });
    await speak(welcomeLine());
    if (!snap.on) return true;
    recycle();
    toStandby();
  } else {
    startRec();
  }
  return true;
}

export function turnOff({ say: line } = {}) {
  try { sessionStorage.removeItem(MODE_KEY); } catch { /* */ }
  stopRec();
  releaseMic();
  clearTimers();
  clearTimeout(followTimer);
  set({ on: false, state: 'off', heard: '', resumable: false });
  chime('off');
  if (line) speak(line); else stopSpeaking();
}

export function toggle() { return snap.on ? (turnOff(), false) : turnOn(); }

/** Tap the orb in Jarvis mode: same as saying "Jarvis". */
export function summon() {
  if (!snap.on) return;
  stopSpeaking();
  chime('wake');
  clearTimers();
  segStart = Number.MAX_SAFE_INTEGER; // ignore what's mid-flight; recycle resets it
  recycle();
  commandSince = Date.now();
  set({ state: 'awake', heard: '' });
  timer = setTimeout(() => { if (snap.state === 'awake' && !snap.heard) toStandby(); }, AWAKE_EMPTY_MS + 3000);
}

/* Pause while the tab is hidden; carry on when it's back. */
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (!snap.on) return;
    if (document.visibilityState === 'visible') {
      startRec();
      if (snap.state === 'paused') toStandby();
      prepareMic(); // used from the next fresh start
    } else { stopRec(); releaseMic(); stopSpeaking(); set({ state: 'paused', heard: '' }); }
  });
}
