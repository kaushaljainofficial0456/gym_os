/**
 * JARVIS STATE -- the conversation, the current phase, the pending
 * confirmation and the activity log, all from /api/jarvis.
 *
 * Phases: idle, thinking (waiting for a reply), executing (a confirmed
 * action is running), done, error. Listening is the voice hook's.
 *
 * Everything that changes the gym happens on the server, after the server
 * has checked permissions; this hook only sends what the owner said or
 * tapped and shows what came back.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';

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

function errorTurn(e) {
  const offline = e?.network || (typeof navigator !== 'undefined' && navigator.onLine === false);
  const text = offline
    ? "I couldn't reach the server. Check your connection -- the rest of the app works as usual."
    : (e?.message || 'Something went wrong. Try again.');
  return { id: uid(), role: 'assistant', at: new Date().toISOString(), reply: { text, items: [{ status: 'error', text, title: 'Error' }], ask: null, pending: null } };
}

export default function useJarvis({ onReply } = {}) {
  const [status, setStatus] = useState(null);
  const [statusError, setStatusError] = useState(null);
  const [disabled, setDisabled] = useState(false);
  const [conversationId, setConversationId] = useState(null);
  const [turns, setTurns] = useState([]);
  const [phase, setPhaseState] = useState('idle');
  const [pending, setPending] = useState(null);
  const [audit, setAudit] = useState([]);
  const [conversations, setConversations] = useState(null);
  const [restoring, setRestoring] = useState(true);
  const busyRef = useRef(false);
  const abortRef = useRef(null);
  const runningRef = useRef(null);
  const settleTimer = useRef(0);
  const convRef = useRef(null);
  const onReplyRef = useRef(onReply);
  useEffect(() => { onReplyRef.current = onReply; });
  useEffect(() => { convRef.current = conversationId; }, [conversationId]);

  const setPhase = useCallback((p) => {
    clearTimeout(settleTimer.current);
    setPhaseState(p);
    if (p === 'done') settleTimer.current = setTimeout(() => setPhaseState('idle'), 2400);
  }, []);
  useEffect(() => () => clearTimeout(settleTimer.current), []);

  const refreshAudit = useCallback(async () => {
    try { setAudit((await api('/jarvis/audit?limit=40')).audit || []); } catch { /* the log is a convenience */ }
  }, []);

  /* ── start-up: what Jarvis can do, and the last conversation ── */
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const s = await api('/jarvis/status');
        if (!alive) return;
        setStatus(s);
        if (s.enabled === false) setDisabled(true);
      } catch (e) {
        if (alive) setStatusError(e);
      }
      let last = null;
      try { last = localStorage.getItem(LAST_KEY); } catch { /* */ }
      if (last) {
        try {
          const c = await api(`/jarvis/conversations/${encodeURIComponent(last)}`);
          if (!alive) return;
          setConversationId(c.conversation.id);
          setTurns(c.messages.map(toTurn));
          setPending(c.pending || null);
        } catch {
          try { localStorage.removeItem(LAST_KEY); } catch { /* */ }
        }
      }
      if (alive) setRestoring(false);
      refreshAudit();
    })();
    return () => { alive = false; };
  }, [refreshAudit]);

  const remember = (id) => {
    setConversationId(id);
    try { localStorage.setItem(LAST_KEY, id); } catch { /* */ }
  };

  const handleReply = useCallback((res, { kind } = {}) => {
    const reply = res.reply;
    remember(res.conversationId);
    setTurns((t) => [...t, { id: uid(), role: 'assistant', at: new Date().toISOString(), reply }]);
    setPending(reply.pending || null);
    const items = reply.items || [];
    const failed = items.length > 0 && items.every((i) => ['error', 'refused'].includes(i.status));
    setPhase(failed ? 'error' : reply.pending || reply.ask ? 'idle' : 'done');
    onReplyRef.current?.(reply, { kind });
    refreshAudit();
  }, [refreshAudit, setPhase]);

  const fail = useCallback((e) => {
    if (e?.status === 503 && e?.data?.code === 'jarvis_disabled') setDisabled(true);
    const turn = errorTurn(e);
    setTurns((t) => [...t, turn]);
    setPhase('error');
    onReplyRef.current?.(turn.reply, { kind: 'error' });
  }, [setPhase]);

  /** Say something to Jarvis (typed, spoken, a suggestion or an option). */
  const send = useCallback(async (raw, source = 'text') => {
    const text = String(raw || '').trim().slice(0, 600);
    if (!text || busyRef.current) return false;
    busyRef.current = true;
    setTurns((t) => [...t, { id: uid(), role: 'user', text, source, at: new Date().toISOString() }]);
    setPhase('thinking');
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const res = await api('/jarvis/chat', {
        method: 'POST', signal: ctrl.signal, timeoutMs: CHAT_TIMEOUT_MS,
        body: JSON.stringify({ text, conversationId: convRef.current, source }),
      });
      handleReply(res);
    } catch (e) {
      if (!ctrl.signal.aborted) fail(e);
    } finally {
      busyRef.current = false;
      if (abortRef.current === ctrl) abortRef.current = null;
    }
    return true;
  }, [fail, handleReply, setPhase]);

  /** Confirm or cancel the pending request. */
  const decide = useCallback(async (decision) => {
    const run = pending;
    if (!run || busyRef.current) return;
    busyRef.current = true;
    setTurns((t) => [...t, { id: uid(), role: 'user', text: decision === 'confirm' ? 'Confirm' : 'Cancel', source: 'button', at: new Date().toISOString() }]);
    setPending(null);
    setPhase(decision === 'confirm' ? 'executing' : 'thinking');
    if (decision === 'confirm') runningRef.current = run.runId;
    try {
      const res = await api(`/jarvis/runs/${encodeURIComponent(run.runId)}/confirm`, {
        method: 'POST', timeoutMs: CHAT_TIMEOUT_MS, body: JSON.stringify({ decision }),
      });
      handleReply(res, { kind: decision });
    } catch (e) {
      fail(e);
    } finally { busyRef.current = false; runningRef.current = null; }
  }, [fail, handleReply, pending, setPhase]);

  /** Undo one finished action (within the server's undo window). */
  const undo = useCallback(async (auditId) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setTurns((t) => [
      ...t.map((turn) => (turn.reply ? { ...turn, reply: { ...turn.reply, items: turn.reply.items.map((it) => (it.undo?.auditId === auditId ? { ...it, undo: null, undone: true } : it)) } } : turn)),
      { id: uid(), role: 'user', text: 'Undo', source: 'button', at: new Date().toISOString() },
    ]);
    setPhase('executing');
    try {
      handleReply(await api(`/jarvis/undo/${encodeURIComponent(auditId)}`, { method: 'POST', timeoutMs: CHAT_TIMEOUT_MS }), { kind: 'undo' });
    } catch (e) {
      fail(e);
    } finally { busyRef.current = false; }
  }, [fail, handleReply, setPhase]);

  /** Stop. A confirmed request is asked to stop before its next change
   *  (its reply then says what was and wasn't done); a question in flight
   *  is no longer waited for. */
  const stop = useCallback(() => {
    const running = runningRef.current;
    if (running) {
      runningRef.current = null;
      setTurns((t) => [...t, { id: uid(), role: 'user', text: 'Stop', source: 'button', at: new Date().toISOString() }]);
      api(`/jarvis/runs/${encodeURIComponent(running)}/stop`, { method: 'POST', timeoutMs: 15_000 }).catch(() => {});
      return;
    }
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
      busyRef.current = false;
      const text = 'Stopped waiting for that reply. If a change had already started it will still finish -- Activity shows what happened.';
      setTurns((t) => [...t, { id: uid(), role: 'assistant', at: new Date().toISOString(), reply: { text, items: [{ status: 'cancelled', text, title: 'Stopped' }], ask: null, pending: null } }]);
      setTimeout(refreshAudit, 1500);
    }
    setPhase('idle');
  }, [refreshAudit, setPhase]);

  const newConversation = useCallback(() => {
    if (busyRef.current) return;
    setConversationId(null);
    setTurns([]);
    setPending(null);
    setPhase('idle');
    try { localStorage.removeItem(LAST_KEY); } catch { /* */ }
  }, [setPhase]);

  const loadConversations = useCallback(async () => {
    try { setConversations((await api('/jarvis/conversations')).conversations || []); } catch (e) { setConversations([]); throw e; }
  }, []);

  const openConversation = useCallback(async (id) => {
    if (busyRef.current) return;
    const c = await api(`/jarvis/conversations/${encodeURIComponent(id)}`);
    remember(c.conversation.id);
    setTurns(c.messages.map(toTurn));
    setPending(c.pending || null);
    setPhase('idle');
  }, [setPhase]);

  const deleteConversation = useCallback(async (id) => {
    await api(`/jarvis/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' });
    setConversations((list) => (list || []).filter((c) => c.id !== id));
    if (convRef.current === id) newConversation();
  }, [newConversation]);

  return {
    status, statusError, disabled, restoring, conversationId, turns, phase, pending, audit, conversations,
    send, decide, undo, stop, newConversation, loadConversations, openConversation, deleteConversation, refreshAudit,
    busy: phase === 'thinking' || phase === 'executing',
  };
}
