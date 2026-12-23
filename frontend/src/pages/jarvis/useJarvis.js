/**
 * JARVIS STATE -- the conversation, the current phase, the pending
 * confirmation and the activity log, all from /api/jarvis.
 *
 * One conversation for the whole workspace: the state lives in this
 * module, not in a component, so the Jarvis page and Jarvis mode (the
 * always-listening panel on every page) show the same turns, and moving
 * between pages loses nothing. Every turn is saved on the server, so the
 * Jarvis page's history has everything said in Jarvis mode too.
 *
 * Phases: idle, thinking (waiting for a reply), executing (a confirmed
 * action is running), done, error. Listening is the voice hooks'.
 *
 * Everything that changes the gym happens on the server, after the server
 * has checked permissions; this module only sends what the owner said or
 * tapped and shows what came back.
 */
import { useSyncExternalStore } from 'react';
import { api, getStoredUser } from '../../api.js';
import { configureSpeech, holdOn } from './speech.js';
import { isPhone } from './hearing.js';

/* A local model is loaded when Jarvis opens, not on the first question
   (a cold start is several seconds). At most every ten minutes. */
let warmedAt = 0;
function warmModel(s) {
  if (s?.brain?.mode !== 'model' || s.brain.providers || Date.now() - warmedAt < 10 * 60_000) return;
  warmedAt = Date.now();
  api('/jarvis/warm', { method: 'POST' }).catch(() => { /* warming is a nicety */ });
}

const LAST_KEY = 'jarvis-last-conversation';
const CHAT_TIMEOUT_MS = 70_000;
let seq = 0;
const uid = () => `t${Date.now().toString(36)}${(seq += 1)}`;

/** A stored message -> a turn on screen. */
function toTurn(m) {
  if (m.role === 'user') return { id: m.id, role: 'user', text: m.text, source: m.data?.source, at: m.createdAt };
  const d = m.data || {};
  return { id: m.id, role: 'assistant', at: m.createdAt, reply: { text: m.text, items: d.items || [], ask: d.ask || null, pending: d.pending || null, navigate: d.navigate || null } };
}

/** Stored messages -> turns, without talk that wasn't for Jarvis: words
 *  overheard in Jarvis mode that it let pass quietly leave no cards. */
function visibleTurns(messages) {
  const out = [];
  for (const m of messages || []) {
    if (m.role === 'assistant' && m.data?.quiet) { if (out.at(-1)?.role === 'user') out.pop(); continue; }
    out.push(toTurn(m));
  }
  return out;
}

function errorTurn(e) {
  const offline = e?.network || (typeof navigator !== 'undefined' && navigator.onLine === false);
  const text = offline
    ? "I couldn't reach the server. Check your connection -- the rest of the app works as usual."
    : (e?.message || 'Something went wrong. Try again.');
  return { id: uid(), role: 'assistant', at: new Date().toISOString(), reply: { text, items: [{ status: 'error', text, title: 'Error' }], ask: null, pending: null } };
}

const EMPTY = {
  status: null, statusError: null, disabled: false, restoring: true,
  conversationId: null, turns: [], phase: 'idle', pending: null, audit: [], conversations: null,
};
let state = { ...EMPTY };
let owner = null; // whose conversation this is: a different sign-in starts clean
let started = false;
const subs = new Set();
const set = (patch) => {
  state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) };
  state.busy = state.phase === 'thinking' || state.phase === 'executing';
  subs.forEach((f) => f());
};
let busy = false;
let abort = null;
let running = null;
let settle = 0;

/* replies go to whoever asked (the page or Jarvis mode) */
const replySubs = new Set();
/** fn(reply, { kind, origin, source }) for every reply. Returns an unsubscribe. */
export const onReply = (fn) => { replySubs.add(fn); return () => replySubs.delete(fn); };
const emit = (reply, meta) => replySubs.forEach((f) => { try { f(reply, meta); } catch { /* a listener's bug is its own */ } });

function setPhase(p) {
  clearTimeout(settle);
  set({ phase: p });
  if (p === 'done') settle = setTimeout(() => set({ phase: 'idle' }), 2400);
}

export async function refreshAudit() {
  try { set({ audit: (await api('/jarvis/audit?limit=40')).audit || [] }); } catch { /* the log is a convenience */ }
}

/** Load once per sign-in: what Jarvis can do, and the last conversation. */
async function start() {
  const me = getStoredUser()?.id || null;
  if (started && owner === me) return;
  started = true;
  owner = me;
  busy = false;
  state = { ...EMPTY };
  set({});
  try {
    const s = await api('/jarvis/status');
    if (owner !== me) return;
    configureSpeech(s.voice);
    set({ status: s, disabled: s.enabled === false });
    warmModel(s);
  } catch (e) {
    if (owner === me) set({ statusError: e });
  }
  let last = null;
  try { last = localStorage.getItem(LAST_KEY); } catch { /* */ }
  if (last) {
    try {
      const c = await api(`/jarvis/conversations/${encodeURIComponent(last)}`);
      if (owner !== me) return;
      // Something said while this was loading stays on screen.
      if (!state.turns.length) set({ conversationId: c.conversation.id, turns: visibleTurns(c.messages), pending: c.pending || null });
    } catch {
      try { localStorage.removeItem(LAST_KEY); } catch { /* */ }
    }
  }
  if (owner === me) set({ restoring: false });
  refreshAudit();
}

const remember = (id) => {
  set({ conversationId: id });
  try { localStorage.setItem(LAST_KEY, id); } catch { /* */ }
};

function handleReply(res, meta) {
  const reply = res.reply;
  remember(res.conversationId);
  if (reply.quiet) {
    // Overheard, not understood, let pass: no card, and the words go too.
    set((s) => { const i = s.turns.map((t) => t.role).lastIndexOf('user'); return { turns: i < 0 ? s.turns : s.turns.filter((_, k) => k !== i) }; });
    setPhase('idle');
    emit(reply, meta);
    return;
  }
  set((s) => ({ turns: [...s.turns, { id: uid(), role: 'assistant', at: new Date().toISOString(), reply, origin: meta.origin }], pending: reply.pending || null }));
  const items = reply.items || [];
  const failed = items.length > 0 && items.every((i) => ['error', 'refused'].includes(i.status));
  setPhase(failed ? 'error' : reply.pending || reply.ask ? 'idle' : 'done');
  emit(reply, meta);
  refreshAudit();
}

function fail(e, meta) {
  if (e?.status === 503 && e?.data?.code === 'jarvis_disabled') set({ disabled: true });
  const turn = errorTurn(e);
  set((s) => ({ turns: [...s.turns, turn] }));
  setPhase('error');
  emit(turn.reply, { ...meta, kind: 'error' });
}

/** Say something to Jarvis (typed, spoken, a suggestion or an option). */
export async function send(raw, source = 'text', { origin = 'page', alts, addressed } = {}) {
  const text = String(raw || '').trim().slice(0, 600);
  if (!text || busy) return false;
  busy = true;
  set((s) => ({ turns: [...s.turns, { id: uid(), role: 'user', text, source, at: new Date().toISOString() }] }));
  setPhase('thinking');
  const ctrl = new AbortController();
  abort = ctrl;
  const meta = { kind: 'chat', origin, source };
  // Spoken to: if the answer takes a moment, Jarvis says so rather than going quiet.
  // (Not for words said without "Jarvis": they may not be for Jarvis at all.)
  // (Nor on a phone in Jarvis mode: it is still listening, and can't do both.)
  const answered = (source === 'voice' || (source === 'wake' && !isPhone())) && addressed !== false ? holdOn() : () => {};
  try {
    const res = await api('/jarvis/chat', {
      method: 'POST', signal: ctrl.signal, timeoutMs: CHAT_TIMEOUT_MS,
      body: JSON.stringify({
        text, conversationId: state.conversationId, source,
        // what else the recogniser thought was said: the server picks the reading it understands
        ...(Array.isArray(alts) && alts.length ? { alts: alts.map((a) => String(a).slice(0, 600)).filter((a) => a && a !== text).slice(0, 5) } : {}),
        ...(addressed === false ? { addressed: false } : {}),
      }),
    });
    handleReply(res, meta);
  } catch (e) {
    if (!ctrl.signal.aborted) fail(e, meta);
  } finally {
    answered();
    busy = false;
    if (abort === ctrl) abort = null;
  }
  return true;
}

/** Confirm or cancel the pending request. */
export async function decide(decision, { origin = 'page' } = {}) {
  const run = state.pending;
  if (!run || busy) return;
  busy = true;
  set((s) => ({ turns: [...s.turns, { id: uid(), role: 'user', text: decision === 'confirm' ? 'Confirm' : 'Cancel', source: 'button', at: new Date().toISOString() }], pending: null }));
  setPhase(decision === 'confirm' ? 'executing' : 'thinking');
  if (decision === 'confirm') running = run.runId;
  const meta = { kind: decision, origin, source: 'button' };
  try {
    const res = await api(`/jarvis/runs/${encodeURIComponent(run.runId)}/confirm`, {
      method: 'POST', timeoutMs: CHAT_TIMEOUT_MS, body: JSON.stringify({ decision }),
    });
    handleReply(res, meta);
  } catch (e) {
    fail(e, meta);
  } finally { busy = false; running = null; }
}

/** Undo one finished action (within the server's undo window). */
export async function undo(auditId, { origin = 'page' } = {}) {
  if (busy) return;
  busy = true;
  set((s) => ({
    turns: [
      ...s.turns.map((turn) => (turn.reply ? { ...turn, reply: { ...turn.reply, items: turn.reply.items.map((it) => (it.undo?.auditId === auditId ? { ...it, undo: null, undone: true } : it)) } } : turn)),
      { id: uid(), role: 'user', text: 'Undo', source: 'button', at: new Date().toISOString() },
    ],
  }));
  setPhase('executing');
  const meta = { kind: 'undo', origin, source: 'button' };
  try {
    handleReply(await api(`/jarvis/undo/${encodeURIComponent(auditId)}`, { method: 'POST', timeoutMs: CHAT_TIMEOUT_MS }), meta);
  } catch (e) {
    fail(e, meta);
  } finally { busy = false; }
}

/** Stop. A confirmed request is asked to stop before its next change
 *  (its reply then says what was and wasn't done); a question in flight
 *  is no longer waited for. */
export function stop() {
  const r = running;
  if (r) {
    running = null;
    set((s) => ({ turns: [...s.turns, { id: uid(), role: 'user', text: 'Stop', source: 'button', at: new Date().toISOString() }] }));
    api(`/jarvis/runs/${encodeURIComponent(r)}/stop`, { method: 'POST', timeoutMs: 15_000 }).catch(() => {});
    return;
  }
  if (abort) {
    abort.abort();
    abort = null;
    busy = false;
    const text = 'Stopped waiting for that reply. If a change had already started it will still finish -- Activity shows what happened.';
    set((s) => ({ turns: [...s.turns, { id: uid(), role: 'assistant', at: new Date().toISOString(), reply: { text, items: [{ status: 'cancelled', text, title: 'Stopped' }], ask: null, pending: null } }] }));
    setTimeout(refreshAudit, 1500);
  }
  setPhase('idle');
}

export function newConversation() {
  if (busy) return;
  set({ conversationId: null, turns: [], pending: null });
  setPhase('idle');
  try { localStorage.removeItem(LAST_KEY); } catch { /* */ }
}

export async function loadConversations() {
  try { set({ conversations: (await api('/jarvis/conversations')).conversations || [] }); } catch (e) { set({ conversations: [] }); throw e; }
}

export async function openConversation(id) {
  if (busy) return;
  const c = await api(`/jarvis/conversations/${encodeURIComponent(id)}`);
  remember(c.conversation.id);
  set({ turns: visibleTurns(c.messages), pending: c.pending || null });
  setPhase('idle');
}

export async function deleteConversation(id) {
  await api(`/jarvis/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' });
  set((s) => ({ conversations: (s.conversations || []).filter((c) => c.id !== id) }));
  if (state.conversationId === id) newConversation();
}

export const jarvisStore = {
  subscribe: (f) => { subs.add(f); return () => subs.delete(f); },
  get: () => state,
  start,
};
const actions = { send, decide, undo, stop, newConversation, loadConversations, openConversation, deleteConversation, refreshAudit };

/** The shared Jarvis state, plus what can be done with it. */
export default function useJarvis() {
  const s = useSyncExternalStore(jarvisStore.subscribe, jarvisStore.get);
  if (!started || owner !== (getStoredUser()?.id || null)) queueMicrotask(start);
  return { ...s, ...actions, busy: s.phase === 'thinking' || s.phase === 'executing' };
}
