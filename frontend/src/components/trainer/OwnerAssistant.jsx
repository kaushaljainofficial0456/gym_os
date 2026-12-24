import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api.js';
import { Sheet, Button } from '../UI.jsx';
import Icon from '../Icon.jsx';
import { useSpeech } from '../nutrition/logger/useSpeech.js';

/**
 * ASK BARBELL — the owner's assistant (backend: routes/assistant.js).
 *
 * A sheet, not a page: an owner asks "who's due?" from whatever screen
 * they are on, taps a name, and lands on that member -- the answer is a
 * way INTO the app, not a dead end beside it.
 *
 * Every answer arrives with the rows it was computed from, rendered as a
 * list under the sentence, so the owner never has to take the wording on
 * trust. Reminders come back as a DRAFT with the exact message text; only
 * the Send button here calls the one endpoint that writes.
 *
 * The conversation lives in sessionStorage -- a per-tab convenience so
 * closing the sheet doesn't lose it. Nothing is stored server-side.
 */

const STORE_KEY = 'sk-os-owner-assistant';
const FALLBACK_STARTERS = ["How's the gym today?", 'Who is due this week?', "Who hasn't paid?", 'How much did we collect this month?'];
const TONE = { warn: 'rgb(var(--warn-rgb))', bad: 'rgb(var(--bad-rgb))' };
let seq = 0;
const nextId = () => `m${Date.now()}_${seq += 1}`;

function loadThread() {
  try { return JSON.parse(sessionStorage.getItem(STORE_KEY) || '[]') || []; } catch { return []; }
}
function saveThread(messages) {
  try { sessionStorage.setItem(STORE_KEY, JSON.stringify(messages.slice(-30))); } catch { /* storage unavailable -- the thread is a convenience */ }
}

function ResultCard({ result, onOpen }) {
  const [all, setAll] = useState(false);
  const items = result.items || [];
  const shown = all ? items : items.slice(0, 6);
  if (!items.length && !result.stats?.length) return null;
  return (
    <div className="mt-2.5 rounded-xl border overflow-hidden" style={{ borderColor: 'var(--line)', background: 'var(--bg2)' }}>
      <div className="px-3 pt-2.5 pb-2 flex items-center justify-between gap-2">
        <span className="t-micro" style={{ color: 'var(--mute)' }}>{result.title}</span>
      </div>
      {result.stats?.length > 0 && (
        <div className="px-3 pb-2.5 flex flex-wrap gap-x-5 gap-y-1.5">
          {result.stats.map((s) => (
            <div key={s.label} className="min-w-0">
              <div className="font-grotesk font-bold tabular-nums text-[15px] leading-tight" style={{ color: 'var(--ink)' }}>{s.value}</div>
              <div className="text-[12px]" style={{ color: 'var(--faint)' }}>{s.label}</div>
            </div>
          ))}
        </div>
      )}
      {shown.length > 0 && (
        <ul className="border-t" style={{ borderColor: 'var(--line)' }}>
          {shown.map((it, i) => {
            const row = (
              <>
                <span className="w-1.5 h-1.5 rounded-full shrink-0 mt-[7px]" style={{ background: TONE[it.tone] || 'var(--line)' }} aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-semibold font-grotesk truncate" style={{ color: 'var(--ink)' }}>{it.name}</span>
                  <span className="block text-[12px] truncate" style={{ color: 'var(--mute)' }}>{it.detail}</span>
                </span>
                {it.value && <span className="text-[12px] font-grotesk font-semibold tabular-nums shrink-0" style={{ color: 'var(--ink)' }}>{it.value}</span>}
              </>
            );
            return (
              <li key={`${it.clientId || it.name}_${i}`} className="border-b last:border-b-0" style={{ borderColor: 'var(--line)' }}>
                {it.href
                  ? <button type="button" onClick={() => onOpen(it.href)} className="w-full flex items-start gap-2.5 px-3 py-2 text-left transition-colors hover:bg-[rgb(var(--tint-rgb)/.05)]">{row}</button>
                  : <div className="flex items-start gap-2.5 px-3 py-2">{row}</div>}
              </li>
            );
          })}
        </ul>
      )}
      {(!all && items.length > shown.length) && (
        <button type="button" className="w-full text-[12px] font-grotesk font-semibold py-2 border-t" style={{ borderColor: 'var(--line)', color: 'var(--accent)' }}
          onClick={() => setAll(true)}>
          Show all {items.length}
        </button>
      )}
      {/* The server caps a list at 50 rows; say so rather than imply
          the list is complete. */}
      {result.more > 0 && shown.length === items.length && (
        <div className="text-[12px] px-3 py-2 border-t" style={{ borderColor: 'var(--line)', color: 'var(--faint)' }}>
          {result.more} more not shown — see the full list in Business.
        </div>
      )}
      {result.note && <div className="text-[12px] px-3 pb-2" style={{ color: 'var(--faint)' }}>{result.note}</div>}
    </div>
  );
}

function ProposalCard({ proposal, state, onSend, onDismiss }) {
  return (
    <div className="mt-2.5 rounded-xl border p-3" style={{ borderColor: 'rgb(var(--accent-rgb) / .35)', background: 'rgb(var(--accent-rgb) / .05)' }}>
      <div className="t-micro" style={{ color: 'var(--accent)' }}>Draft · not sent</div>
      <div className="text-[13px] font-semibold font-grotesk mt-1" style={{ color: 'var(--ink)' }}>{proposal.label}</div>
      <blockquote className="text-[12px] mt-2 pl-2.5 border-l-2 leading-relaxed" style={{ borderColor: 'rgb(var(--accent-rgb) / .4)', color: 'var(--mute)' }}>
        {proposal.preview}
      </blockquote>
      {proposal.names?.length > 0 && (
        <div className="text-[12px] mt-2" style={{ color: 'var(--faint)' }}>
          To: {proposal.names.join(', ')}{proposal.memberIds.length > proposal.names.length ? ` and ${proposal.memberIds.length - proposal.names.length} more` : ''}
        </div>
      )}
      <div className="text-[12px] mt-1" style={{ color: 'var(--faint)' }}>Arrives as an in-app notification and a message they can reply to. Each name is personalised.</div>
      {state === 'sent' ? null : state === 'dismissed' ? (
        <div className="text-[12px] mt-2.5" style={{ color: 'var(--faint)' }}>Not sent.</div>
      ) : (
        <div className="flex gap-2 mt-3">
          <Button size="sm" loading={state === 'sending'} onClick={onSend}>Send</Button>
          <Button size="sm" variant="ghost" disabled={state === 'sending'} onClick={onDismiss}>Not now</Button>
        </div>
      )}
    </div>
  );
}

export default function OwnerAssistant({ open, onClose }) {
  const navigate = useNavigate();
  const [messages, setMessages] = useState(loadThread);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState(null);
  const endRef = useRef(null);
  const inputRef = useRef(null);
  const messagesRef = useRef(messages);
  useEffect(() => { messagesRef.current = messages; saveThread(messages); }, [messages]);

  useEffect(() => {
    if (!open || status) return;
    api('/assistant/status').then(setStatus, () => setStatus({ mode: 'instant', starters: FALLBACK_STARTERS }));
  }, [open, status]);

  useEffect(() => {
    if (open) endRef.current?.scrollIntoView({ block: 'end' });
  }, [open, messages.length, busy]);

  const patch = (id, change) => setMessages((all) => all.map((m) => (m.id === id ? { ...m, ...change } : m)));

  const ask = useCallback(async (raw) => {
    const question = String(raw || '').trim();
    if (!question || busy) return;
    const history = messagesRef.current.slice(-8).map(({ role, text: t, tool, args }) => ({ role, text: t, tool: tool || null, args: args || null }));
    setMessages((all) => [...all, { id: nextId(), role: 'user', text: question }]);
    setText('');
    setBusy(true);
    try {
      const out = await api('/assistant/ask', { method: 'POST', body: JSON.stringify({ text: question, history }) });
      setMessages((all) => [...all, {
        id: nextId(), role: 'assistant', text: out.reply, results: out.results, proposal: out.proposal,
        proposalState: out.proposal ? 'draft' : null, suggestions: out.suggestions, mode: out.mode, tool: out.tool, args: out.args,
      }]);
    } catch (e) {
      setMessages((all) => [...all, { id: nextId(), role: 'assistant', text: e.message || 'Something went wrong. Try again.', error: true }]);
    } finally {
      setBusy(false);
      inputRef.current?.focus({ preventScroll: true });
    }
  }, [busy]);

  const speech = useSpeech({ onFinal: (t) => ask(t) });

  const send = async (m) => {
    patch(m.id, { proposalState: 'sending' });
    try {
      const out = await api('/assistant/reminders', { method: 'POST', body: JSON.stringify({ reason: m.proposal.reason, memberIds: m.proposal.memberIds }) });
      patch(m.id, { proposalState: 'sent' });
      const skipped = out.skipped?.length
        ? ` ${out.skipped.length} skipped (${[...new Set(out.skipped.map((s) => s.why))].join(', ')}).` : '';
      setMessages((all) => [...all, {
        id: nextId(), role: 'assistant',
        text: out.sent ? `Sent to ${out.sent} member${out.sent === 1 ? '' : 's'}.${skipped}` : `Nothing sent.${skipped}`,
        suggestions: ["How's the gym today?", "Who hasn't paid?"],
      }]);
    } catch (e) {
      patch(m.id, { proposalState: 'draft' });
      setMessages((all) => [...all, { id: nextId(), role: 'assistant', text: e.message || 'Could not send. Nothing went out.', error: true }]);
    }
  };

  const openHref = (href) => { onClose(); navigate(href); };
  const clear = () => { setMessages([]); setText(''); };
  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
  const starters = status?.starters?.length ? status.starters : FALLBACK_STARTERS;

  return (
    <Sheet
      open={open}
      onClose={onClose}
      wide
      title="Ask Barbell"
      sub={status?.mode === 'ai' ? 'Answers from your gym\'s data · AI on' : 'Answers from your gym\'s data'}
      footer={(
        <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); ask(text); }}>
          <label className="sr-only" htmlFor="owner-assistant-input">Ask about your gym</label>
          <input
            id="owner-assistant-input"
            ref={inputRef}
            className="input flex-1"
            value={speech.listening ? speech.interim : text}
            onChange={(e) => setText(e.target.value)}
            placeholder={speech.listening ? 'Listening…' : 'Who is due this week?'}
            maxLength={500}
            autoComplete="off"
            disabled={busy}
          />
          {speech.supported && (
            <button type="button" className="chrome-btn btn-icon justify-center shrink-0 border" style={{ borderColor: 'var(--line)', color: speech.listening ? 'var(--accent)' : undefined }}
              onClick={speech.listening ? speech.stop : speech.start} aria-label={speech.listening ? 'Stop listening' : 'Ask by voice'} aria-pressed={speech.listening} disabled={busy}>
              <Icon name="mic" size={17} />
            </button>
          )}
          <Button type="submit" className="shrink-0" loading={busy} disabled={!text.trim()}>Ask</Button>
        </form>
      )}
    >
      <div className="space-y-4" aria-live="polite">
        {/* At the TOP, not beside the input: at the bottom it sat exactly
            where a thumb lands to start typing, and one stray tap wiped
            the thread (found while testing this sheet). */}
        {messages.length > 0 && (
          <div className="flex justify-end -mt-1 -mb-2">
            <button type="button" className="btn-ghost !min-h-0 !py-1 text-[12px]" onClick={clear} disabled={busy}>New conversation</button>
          </div>
        )}
        {!messages.length && (
          <div className="py-2">
            <div className="flex items-center gap-2" style={{ color: 'var(--accent)' }}>
              <Icon name="sparkle" size={18} />
              <span className="font-grotesk font-bold text-[15px]" style={{ color: 'var(--ink)' }}>What do you want to know?</span>
            </div>
            <p className="t-sub mt-1.5">Renewals, dues, collections, who stopped coming, any member by name — in English or Hinglish. Every answer comes from your gym's records.</p>
            <div className="flex flex-wrap gap-2 mt-4">
              {starters.map((s) => <button key={s} type="button" className="chip hover:text-[var(--ink)]" onClick={() => ask(s)}>{s}</button>)}
            </div>
          </div>
        )}

        {messages.map((m) => (m.role === 'user' ? (
          <div key={m.id} className="flex justify-end">
            <div className="max-w-[85%] rounded-2xl rounded-br-md px-3.5 py-2 text-[13px]" style={{ background: 'rgb(var(--accent-rgb) / .12)', color: 'var(--ink)' }}>{m.text}</div>
          </div>
        ) : (
          <div key={m.id} className="max-w-full">
            <div className="text-[13.5px] leading-relaxed" style={{ color: m.error ? 'rgb(var(--bad-rgb))' : 'var(--ink)' }}>{m.text}</div>
            {(m.results || []).map((r, i) => <ResultCard key={`${m.id}_${i}`} result={r} onOpen={openHref} />)}
            {m.proposal && (
              <ProposalCard proposal={m.proposal} state={m.proposalState}
                onSend={() => send(m)} onDismiss={() => patch(m.id, { proposalState: 'dismissed' })} />
            )}
            {m === lastAssistant && !busy && m.suggestions?.length > 0 && (
              <div className="flex flex-wrap gap-2 mt-3">
                {m.suggestions.map((s) => <button key={s} type="button" className="chip hover:text-[var(--ink)]" onClick={() => ask(s)}>{s}</button>)}
              </div>
            )}
          </div>
        )))}

        {busy && (
          <div className="flex items-center gap-2 text-[12px]" style={{ color: 'var(--faint)' }} role="status">
            <span className="w-3.5 h-3.5 rounded-full border-2" style={{ borderColor: 'var(--line)', borderTopColor: 'var(--accent)', animation: 'so-spin .7s linear infinite' }} />
            Checking your records…
          </div>
        )}

        <div ref={endRef} />
      </div>
    </Sheet>
  );
}
