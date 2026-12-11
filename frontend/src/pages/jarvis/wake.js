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
const FINAL_GAP_MS = 750;
const INTERIM_GAP_MS = 1_700;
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

/** "hey jarvis, who owes money" -> { woke: true, command: 'who owes money' } */
export function splitWake(text) {
  const t = String(text || '');
  WAKE.lastIndex = 0;
  let m;
  let end = -1;
  while ((m = WAKE.exec(t))) end = m.index + m[0].length;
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
  r.maxAlternatives = 1;
  segStart = 0;
  r.onresult = (e) => onResult(e);
  r.onerror = (e) => {
    if (e.error === 'aborted' || e.error === 'no-speech') return;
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
  try { r.start(); } catch { rec = null; }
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
  clearTimers();
  set({ on: false, state: 'error', error: message, heard: '' });
  try { sessionStorage.removeItem(MODE_KEY); } catch { /* */ }
  chime('error');
}

/* ── hearing ── */
function onResult(e) {
  let text = '';
  let final = true;
  for (let i = Math.max(segStart, 0); i < e.results.length; i += 1) {
    text += `${e.results[i][0].transcript} `;
    if (!e.results[i].isFinal) final = false;
  }
  text = text.replace(/\s+/g, ' ').trim();
  if (!text) return;
  const s = snap.state;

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
  timer = setTimeout(() => take(n, snap.heard || command), final ? FINAL_GAP_MS : INTERIM_GAP_MS);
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
  jarvis.send(command, 'wake', { origin: 'mode' }).then((ok) => { if (!ok) say("I'm still on the last one. Give me a moment."); });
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
    if (document.visibilityState === 'visible') { startRec(); if (snap.state === 'paused') toStandby(); } else { stopRec(); stopSpeaking(); set({ state: 'paused', heard: '' }); }
  });
}
