/**
 * JARVIS MODE -- always listening once the owner turns it on, acting only
 * when they say "Jarvis".
 *
 *   off -> standby ("Jarvis is listening")
 *   "Jarvis, who owes money?" -> awake (the request is caught as it's said)
 *   -> working (sent to the server) -> speaking (the summary) -> standby
 *
 * After every reply the conversation stays open for a few seconds: the
 * owner just carries on talking, without saying "Jarvis" again, the way
 * people do ("follow-up"). What is said then is sent marked as not
 * addressed: the server makes any change wait for Confirm, and a sentence
 * it doesn't understand gets no spoken reply -- it was probably said to
 * someone else -- and the conversation closes quietly.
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
const FOLLOW_UP_MS = 12_000; // after a question: time to answer it
const KEEP_OPEN_MS = 8_000; // after any other reply: time to carry on
export const KEEP_KEY = 'jarvis-keep-listening';
/** Keep the conversation open after a reply (on unless the owner turned it off). */
export const keepListening = () => { try { return localStorage.getItem(KEEP_KEY) !== '0'; } catch { return true; } };
export function setKeepListening(on) { try { localStorage.setItem(KEEP_KEY, on ? '1' : '0'); } catch { /* */ } set({ keepOpen: !!on }); }
const AWAKE_EMPTY_MS = 8_000; // after a bare "Jarvis": time to say the request
// How long a pause ends the request. Short when the sentence sounds
// finished ("show pending payments"), longer when it plainly isn't
// ("renew Rahul for", "remind Priya and") -- so Jarvis neither waits
// around nor cuts the owner off mid-thought.
// (Chrome's final result itself comes a second or so after the words stop.
// 450 ms after it cut owners off -- "listen completely, then answer".)
const FINAL_GAP_MS = 700;
const FINAL_GAP_OPEN_MS = 1_400;
const INTERIM_GAP_MS = 1_150;
const INTERIM_GAP_OPEN_MS = 1_900;
const OPEN_END = /\b(and|or|but|so|also|then|plus|to|for|of|with|by|from|in|on|at|about|than|the|a|an|my|his|her|their|our|this|that|these|those|who|whose|which|is|are|was|were|has|have|had|will|be|me|him|them|paid|pay|renew|remind|add|show|send|record|check|give|set|change|make|tell|find|get|list|move|update|ko|ka|ki|ke|se|aur|ya|rupees|rs|from|until|till|um+|uh+|er+|hmm+)$/i;
/** Does what was heard so far sound like the owner is still mid-sentence? */
export function soundsUnfinished(command) {
  const c = String(command || '').toLowerCase().replace(/[.,!?]+$/, '').trim();
  if (!c) return true;
  // "98375" -- a number said in groups, with a pause between them
  return OPEN_END.test(c) || /[,:-]$/.test(String(command).trim()) || /\d$/.test(c);
}
// Said straight after a request, while Jarvis works on it: the rest of
// what the owner meant ("…, her number is 98375 37472"), not chatter.
const CONTINUE_MS = 4_000;
const MAX_COMMAND_MS = 20_000;

/* "Jarvis", and how speech services tend to mishear it. */
const WAKE = /\b(?:(?:hey|hi|hello|ok|okay|yo|oye|arre)\s+)?(?:jarvis(?:'s)?|jarvi|jervis|jarvish|jarviss|jarviz|jarbis|javis|jarvas|jarves|jarwis|jaarvis|jaavis|jahrvis|jarvees|jarvies|jarvice|zarvis|charvis|jar\s+vis|jar\s+wis|j\.?a\.?r\.?v\.?i\.?s)\b[\s,.!?:;-]*/gi;
/* What a recogniser makes of "Jarvis" when it starts a sentence -- real
   words elsewhere, so only at the start, where a name calls someone. */
const LEAD_ALIASES = new Set(['travis', 'davis']);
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
  let start = -1;
  WAKE.lastIndex = 0;
  while ((m = WAKE.exec(t))) start = m.index;
  if (end < 0) {
    const lead = t.match(/^\s*(?:(?:hey|hi|hello|ok|okay|yo)\s+)?([A-Za-z.'-]+)[\s,.!?:;-]+/);
    // "service" and "travis" only with "hey"/"ok" before them, or a pause after
    const word = lead?.[1]?.toLowerCase().replace(/[^a-z]/g, '');
    if (lead && (nearJarvis(lead[1]) || (LEAD_ALIASES.has(word) && /^(?:\s*(?:hey|hi|hello|ok|okay|yo)\s+)|[,.!?:;-]\s*$/i.test(lead[0])))) { end = lead[0].length; start = 0; }
  }
  if (end < 0) return { woke: false, command: '' };
  let command = t.slice(end).trim();
  // "show pending payments, Jarvis": the name at the end of a short request
  if (!command && start > 0) {
    const before = t.slice(0, start).replace(/[\s,.!?:;-]+$/, '').trim();
    if (before.split(/\s+/).length >= 2 && before.split(/\s+/).length <= 14) command = before;
  }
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

/* An app's built-in browser (the Claude app's pane, other Electron shells)
   usually has no microphone at all: say so, and where it works. */
const embedded = () => typeof navigator !== 'undefined' && /\b(?:Electron|Claude)\//.test(navigator.userAgent || '');
export function blockedMessage() {
  return embedded()
    ? "This window can't use the microphone. Open the app in Chrome or Edge to talk to Jarvis."
    : 'The microphone is blocked for this site. Click the icon at the left of the address bar, allow Microphone, then turn Jarvis mode on again.';
}

/** What to say when the mode turns on. */
export function welcomeLine(now = new Date()) {
  const h = now.getHours();
  const part = h < 5 ? 'Working late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  return `${part}. Jarvis is online. Say Jarvis and what you need, and after I answer, just keep talking.`;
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
  keepOpen: true, // the conversation stays open after a reply
  overheard: '', // just heard, not for Jarvis (no "Jarvis" in it): shown briefly, never sent
  queued: '', // asked while Jarvis was still working on the last one
};
const subs = new Set();
let stateSince = 0;
const set = (patch) => {
  const was = snap;
  snap = { ...snap, ...patch };
  if (snap.state !== was.state) stateSince = Date.now();
  subs.forEach((f) => f());
  // The sidebar switch listens for this: only when it would show something new.
  if (snap.on !== was.on || snap.state !== was.state || snap.error !== was.error) {
    try { window.dispatchEvent(new CustomEvent('jarvis:mode', { detail: { on: snap.on, state: snap.state, error: snap.error } })); } catch { /* */ }
  }
};
export const wakeStore = { subscribe: (f) => { subs.add(f); return () => subs.delete(f); }, get: () => snap };

try { if (sessionStorage.getItem(MODE_KEY) === '1') snap = { ...snap, resumable: true, state: 'paused' }; } catch { /* */ }
snap = { ...snap, keepOpen: keepListening() };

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
let addressed = true; // was the request being said started with "Jarvis" (or a tap)?
let seenResults = 0; // how many results the recogniser has given in this session
let queuedCmd = null; // { command, alts, more? }: said while Jarvis was working
let dispatchedAt = 0;
let overTimer = 0;
let heardSpeech = false; // this session: the recogniser noticed speech
let trackProven = false; // the recorded track has given words at least once
let quietTimer = 0; // a fresh session once the room is quiet after something was heard
let audioBegan = false; // this session: the recogniser said its audio started
let trackMisses = 0; // sessions on the cleaner microphone that heard speech and returned no words
let watchdog = 0;
/*
 * ONE THING HEARD PER SESSION. Measured with Chrome's real speech service
 * (scripts/jarvis-hearing): a session kept open goes on hearing only the
 * first request well. After a pause -- even 2 seconds -- it clips the start
 * of the next one ("Hey Jarvis, how many members" came back as "how many
 * members") or loses it entirely: 2 of 7 requests heard in one long
 * session, 7 of 7 with a fresh session for each. So the recogniser is
 * restarted once the room goes quiet after anything it heard, after each
 * request it takes, and after Jarvis speaks. A restart is a few
 * milliseconds; the session that is hearing someone mid-sentence is never cut.
 */
const QUIET_RESTART_MS = 600;
function restartWhenQuiet() {
  clearTimeout(quietTimer);
  quietTimer = setTimeout(() => { quietTimer = 0; if (snap.on && rec && ['standby', 'followup', 'working'].includes(snap.state)) recycle(); }, QUIET_RESTART_MS);
}

/* The microphone, on a computer's Chrome or Edge: a track with echo
   cancellation (Jarvis doesn't hear its own voice, so the owner can cut in)
   and automatic gain (a quiet or distant voice is brought up) -- but NO
   noise suppression. Measured with Chrome's real speech service
   (scripts/jarvis-hearing): with noise suppression on, it dropped whole
   requests and cut "Jarvis" off the front of others; the speech service
   copes with a noisy room far better than the browser's noise filter
   does. Phones keep the plain microphone. (Word hints -- "phrases" -- were
   tried too: Chrome's online recogniser refuses them.) */
let micStream = null;
let usingTrack = false;
let noTrack = false;
export const MIC = { echoCancellation: true, noiseSuppression: false, autoGainControl: true };
const desktopChromium = () => typeof navigator !== 'undefined' && /Chrome\/|Edg\//.test(navigator.userAgent || '') && !/Mobile|Android/i.test(navigator.userAgent || '');

let micPending = null;
/** Open the microphone track; waits at most 4 s (an "Allow" prompt may take
 *  longer: the track is then picked up at the recogniser's next start). */
function prepareMic() {
  if (micStream || noTrack || !desktopChromium() || !navigator.mediaDevices?.getUserMedia) return Promise.resolve();
  if (!micPending) {
    micPending = navigator.mediaDevices.getUserMedia({ audio: { ...MIC } }).then((stream) => {
      micPending = null;
      if (!snap.on) { stream.getTracks().forEach((t) => t.stop()); return; }
      micStream = stream;
    }, () => { micPending = null; noTrack = true; });
  }
  return Promise.race([micPending, new Promise((r) => setTimeout(r, 4000))]);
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
  seenResults = 0;
  r.onresult = (e) => { if (usingTrack) trackProven = true; onResult(e); };
  r.onaudiostart = () => { if (rec === r) audioBegan = true; };
  r.onspeechstart = () => { if (rec === r) heardSpeech = true; };
  r.onerror = (e) => {
    if (e.error === 'aborted' || e.error === 'no-speech') return;
    // A browser that won't take the track: drop it and carry on.
    if (e.error === 'audio-capture' && usingTrack) { noTrack = true; releaseMic(); recycling = true; return; }
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
      fault(blockedMessage());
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
    // A browser that takes the track but never gives words from it (three
    // sessions that noticed speech, none with words, and never any words
    // from the track): back to the plain microphone. Music without words
    // also "notices speech", so once the track has given words it stays.
    if (usingTrack && !trackProven) {
      trackMisses = heardSpeech && !seenResults ? trackMisses + 1 : trackMisses;
      if (trackMisses >= 3) { noTrack = true; releaseMic(); }
    }
    const fresh = recycling;
    if (recycling) { recycling = false; quickEnds = 0; } else quickEnds = Date.now() - startedAt < 1500 ? quickEnds + 1 : 0;
    if (quickEnds >= 6) { fault("The browser's speech service keeps stopping. Check your connection, then turn Jarvis mode on again."); return; }
    // a deliberate fresh session starts at once: every millisecond here is deafness
    restartSoon(fresh ? 0 : quickEnds ? Math.min(4000, 250 * 2 ** quickEnds) : 60);
  };
  rec = r;
  startedAt = Date.now();
  heardSpeech = false;
  audioBegan = false;
  const track = !noTrack && micStream?.getAudioTracks?.()[0];
  usingTrack = false;
  let started = false;
  try {
    if (track && track.readyState === 'live') { r.start(track); usingTrack = true; } else r.start();
    started = true;
  } catch {
    usingTrack = false;
    try { r.start(); started = true; } catch { /* below */ }
  }
  if (!started) {
    // A browser that won't start with the track: try again shortly
    // without it -- never stay on and deaf.
    rec = null;
    try { r.abort(); } catch { /* */ }
    noTrack = noTrack || !!track;
    quickEnds += 1;
    if (quickEnds >= 6) { fault("The browser's speech service won't start. Reload the page, then turn Jarvis mode on again."); return; }
    restartSoon(Math.min(4000, 250 * 2 ** quickEnds));
    return;
  }
  if (snap.state === 'starting' || snap.state === 'paused') set({ state: 'standby', error: null });
}

function restartSoon(ms) {
  clearTimeout(restartTimer);
  restartTimer = setTimeout(() => { restartTimer = 0; startRec(); }, ms);
}

/*
 * Every few seconds, check Jarvis mode is really listening, and put it
 * right if not -- the browser's speech service can stop without a word:
 *   - no recogniser, and none on its way: start one;
 *   - started on the cleaner microphone and the browser never said its
 *     audio began: use the plain microphone;
 *   - Jarvis's voice finished (or never started) but the mode still says
 *     it is speaking: listen again;
 *   - a reply that never came: stop waiting for it.
 */
function check() {
  if (!snap.on || (typeof document !== 'undefined' && document.visibilityState !== 'visible')) return;
  const now = Date.now();
  if (!rec && !restartTimer) { startRec(); return; }
  if (rec && usingTrack && !audioBegan && now - startedAt > 5000) { noTrack = true; releaseMic(); recycle(); return; }
  if (snap.state === 'speaking' && !speechStore.get().speaking && now - stateSince > 4000) { turn += 1; freshAfterSpeaking(); toStandby(); return; }
  if (snap.state === 'working' && now - stateSince > 80_000) { turn += 1; queuedCmd = null; toStandby(); }
}

/** After Jarvis speaks: a fresh session (its own voice, heard through the
 *  speakers, is dropped with the old one; a fresh session hears the start
 *  of the owner's next words, a long one doesn't). */
function freshAfterSpeaking() {
  recycle();
}

/** Drop what was heard so far and listen fresh, restarting the recogniser. */
function recycle() {
  clearTimeout(quietTimer);
  quietTimer = 0;
  const r = rec;
  if (!r) { startRec(); return; }
  recycling = true;
  try { r.abort(); } catch { /* */ }
}

function stopRec() {
  clearTimeout(restartTimer);
  restartTimer = 0;
  const r = rec;
  rec = null;
  if (r) { try { r.abort(); } catch { /* */ } }
}

function fault(message) {
  stopRec();
  releaseMic();
  clearTimers();
  clearInterval(watchdog);
  queuedCmd = null;
  set({ on: false, state: 'error', error: message, heard: '', overheard: '', queued: '' });
  try { sessionStorage.removeItem(MODE_KEY); } catch { /* */ }
  chime('error');
}

/* ── hearing ── */
function onResult(e) {
  seenResults = e.results.length;
  // something is being said: no fresh session until it's quiet again
  clearTimeout(quietTimer);
  quietTimer = 0;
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
    // "Stop" / "wait" alone cuts Jarvis off too -- unless it is Jarvis's own word coming back.
    if (!woke && final && s === 'speaking' && STOP.test(text.replace(/[.!?]+$/, '').trim()) && !isEcho(text, speechStore.get().text)) {
      turn += 1;
      segStart = e.results.length;
      stopSpeaking();
      chime('off');
      toStandby();
      return;
    }
    if (!woke) {
      if (final && s === 'working') {
        segStart = e.results.length;
        // The owner is still going ("add Ritika Singh … her number is …"):
        // keep it for after the answer. Later, without "Jarvis", it's chatter.
        if (text && (Date.now() - dispatchedAt < CONTINUE_MS || queuedCmd?.more) && (!queuedCmd || queuedCmd.more)) {
          queuedCmd = { command: queuedCmd ? `${queuedCmd.command} ${text}` : text, alts: [], more: true };
          set({ queued: queuedCmd.command });
        }
        restartWhenQuiet();
      }
      return;
    }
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
      return;
    }
    // Still working on the last one: this one is next (the latest wins).
    if (s === 'working' && final && command) {
      segStart = e.results.length;
      queuedCmd = { command, alts: heardAlts, more: false };
      heardAlts = [];
      chime('wake');
      set({ queued: command });
    }
    return;
  }

  if (s === 'standby') {
    const { woke, command } = splitWake(text);
    if (!woke) {
      // Not for Jarvis: show it for a moment (proof the microphone hears),
      // and forget it once it's finished.
      overhear(text);
      // finished, and not for Jarvis: a fresh session once it's quiet
      if (final) { segStart = e.results.length; restartWhenQuiet(); }
      return;
    }
    clearTimeout(overTimer);
    chime('wake');
    commandSince = Date.now();
    addressed = true;
    set({ state: 'awake', heard: command, overheard: '' });
    schedule(e, final, command);
    return;
  }

  if (s === 'awake' || s === 'followup') {
    let { woke, command } = splitWake(text);
    if (!woke) command = text;
    if (s === 'followup') { clearTimeout(followTimer); commandSince = Date.now(); addressed = woke; set({ state: 'awake' }); }
    else if (woke) addressed = true;
    set({ heard: command });
    schedule(e, final, command);
  }
}

/** Heard, but no "Jarvis" in it: on screen for a few seconds, never sent. */
function overhear(text) {
  const t = text.length > 90 ? `…${text.slice(-88)}` : text;
  if (snap.overheard !== t) set({ overheard: t });
  clearTimeout(overTimer);
  overTimer = setTimeout(() => { if (snap.overheard) set({ overheard: '' }); }, 5000);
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
    // Just "Jarvis": the chime already said "listening". Wait quietly for
    // the request -- a spoken "Yes?" landed on top of the owner's first
    // words (the speech service reports the name a second or two late)
    // and they were lost.
    set({ state: 'awake', heard: '' });
    commandSince = Date.now();
    timer = setTimeout(() => { if (snap.state === 'awake' && !snap.heard) toStandby(); }, AWAKE_EMPTY_MS);
    return;
  }
  dispatch(command, heardAlts);
}

function dispatch(command, others = []) {
  set({ heard: '', lastCommand: command, overheard: '', queued: '' });
  heardAlts = [];
  if (local(command)) return;
  set({ state: 'working' });
  dispatchedAt = Date.now();
  // the request is complete: a fresh session for whatever comes next
  recycle();
  const alts = others.filter((a) => a && a !== command).slice(0, 4);
  const said = addressed;
  addressed = true;
  jarvis.send(command, 'wake', { origin: 'mode', alts, ...(said ? {} : { addressed: false }) }).then((ok) => { if (!ok) say("I'm still on the last one. Give me a moment."); });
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
async function say(text, { then = 'standby', window: open = FOLLOW_UP_MS } = {}) {
  const my = (turn += 1);
  set({ state: 'speaking' });
  await speak(text);
  if (!snap.on || my !== turn) return;
  freshAfterSpeaking();
  if (then === 'followup') {
    set({ state: 'followup' });
    clearTimeout(followTimer);
    followTimer = setTimeout(() => { if (snap.state === 'followup') toStandby(); }, open);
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
  // Asked something else while this one was on its way: the card shows
  // this answer; Jarvis gets on with the newer request.
  if (queuedCmd) {
    const q = queuedCmd;
    queuedCmd = null;
    chime(failed ? 'error' : 'done');
    turn += 1;
    // the rest of the owner's sentence: an answer if Jarvis asked something,
    // else "maybe for Jarvis" (a change waits for Confirm; not understood, quiet)
    addressed = !q.more || !!reply.ask;
    // next tick: the last request has only just let go of the chat
    setTimeout(() => { if (snap.on) dispatch(q.command, q.alts); }, 0);
    return;
  }
  // Said without "Jarvis" and not understood: probably not meant for Jarvis.
  // No spoken reply; the conversation closes quietly (the card still shows).
  if (reply.quiet) { chime('off'); toStandby(); return; }
  chime(failed ? 'error' : 'done');
  // A question, or a yes/no Jarvis may hear: listen for the answer. Any
  // other reply: the conversation stays open a few seconds, unless the
  // owner turned that off.
  const waits = !!reply.ask || !!(reply.pending && reply.pending.voiceConfirm);
  const open = waits || keepListening();
  say(reply.speak || reply.text || 'Done.', { then: open ? 'followup' : 'standby', window: waits ? FOLLOW_UP_MS : KEEP_OPEN_MS });
});

/* ── on and off ── */
export async function turnOn({ welcome = true } = {}) {
  if (!getSR()) { set({ state: 'error', error: 'Jarvis mode needs Chrome, Edge or Safari: this browser can\'t listen continuously. You can still type or tap the mic on the Jarvis page.' }); return false; }
  unlockAudio();
  // Blocked outright (a denied site, an app's built-in browser): say why
  // now, instead of announcing "online" and then going quiet.
  let mic = '';
  try { mic = (await Promise.race([navigator.permissions.query({ name: 'microphone' }), new Promise((r) => setTimeout(r, 400))]))?.state || ''; } catch { /* not every browser can tell */ }
  if (mic === 'denied') {
    set({ on: false, state: 'error', error: blockedMessage(), heard: '' });
    chime('error');
    return false;
  }
  try { sessionStorage.setItem(MODE_KEY, '1'); } catch { /* */ }
  set({ on: true, state: 'starting', error: null, resumable: false, heard: '', overheard: '', queued: '' });
  jarvis.jarvisStore.start();
  quickEnds = 0;
  trackMisses = 0;
  queuedCmd = null;
  clearInterval(watchdog);
  watchdog = setInterval(check, 3000);
  chime('on');
  // The microphone first (a moment; at most 4 s), so the recogniser starts
  // on the echo-cancelled track and Jarvis's welcome isn't heard as speech.
  await prepareMic();
  if (!snap.on) return false;
  if (welcome) {
    const my = (turn += 1);
    set({ state: 'speaking' });
    // Listening starts while the welcome plays: "Jarvis, stop" works at once.
    startRec();
    set({ state: 'speaking' });
    await speak(welcomeLine());
    // A request said over the welcome already moved on: leave it be.
    if (!snap.on || my !== turn) return true;
    freshAfterSpeaking();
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
  clearInterval(watchdog);
  queuedCmd = null;
  set({ on: false, state: 'off', heard: '', resumable: false, overheard: '', queued: '' });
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
