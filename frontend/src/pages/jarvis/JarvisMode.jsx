/**
 * JARVIS MODE -- the owner's assistant: speak or type, see what it found
 * or did, confirm changes, undo the last one.
 *
 * Lazy: nobody downloads any of this until they open it. Everything that
 * changes the gym runs on the server through the same routes as the rest
 * of the app; if Jarvis is switched off or unreachable, this page says so
 * and the rest of the app carries on.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Sheet } from '../../components/UI.jsx';
import useJarvis from './useJarvis.js';
import useVoice, { audioRoute } from './useVoice.js';
import Orb, { STATE_LABEL } from './Orb.jsx';
import { ResultCard } from './Results.jsx';
import ConfirmSheet from './ConfirmSheet.jsx';
import Activity from './Activity.jsx';
import JIcon from './icons.jsx';
import { hrefFor } from './navRegistry.js';
import './jarvis.css';

/** One-tap follow-ups after a list of members. */
const FOLLOW_UPS = {
  'members.expiring': ['Send them a renewal reminder', 'Only the ones who owe money'],
  'payments.pending': ['Send them a payment reminder'],
  'insights.inactive_members': ['Send them a reminder'],
  'finance.revenue': ['Compare this month with last month'],
  'workflows.renewal_desk': ['Send the ready ones a renewal reminder', 'Send the ones who owe a payment reminder'],
  'workflows.collections': ['Send them a payment reminder'],
  'workflows.win_back': ['Send them a come-back message'],
  'insights.at_risk': ['Exclude those who owe money', 'Send them a reminder'],
  'insights.attendance_drop': ['Which members are at risk of leaving?'],
  'workflows.briefing': ['Who expires this week? Separate the ones who owe money'],
  'leads.due': ['Show open enquiries'],
  'staff.attendance_today': ['Any attendance corrections pending?'],
};

const STEP_TONE = { ok: 'ok', error: 'bad', refused: 'bad', unverified: 'warn', confirm: 'accent', ask: 'accent' };

/** "1 Find … · 2 Narrow … · 3 Send …": what Jarvis understood and did. */
function Steps({ items }) {
  const steps = items.filter((it) => it.actionId);
  if (steps.length < 2) return null;
  return (
    <ol className="jv-steps" aria-label="Steps">
      {steps.map((it, i) => (
        <li key={`${it.actionId}-${i}`} className={`jv-step is-${STEP_TONE[it.status] || 'mute'}`} title={it.status}>
          <span className="jv-step-dot" aria-hidden="true" />
          <span className="jv-step-label">{i + 1}. {it.title}</span>
          <span className="sr-only">: {it.status}</span>
        </li>
      ))}
    </ol>
  );
}

function timeOfDay() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export default function JarvisMode() {
  const navigate = useNavigate();
  const [draft, setDraft] = useState('');
  const [sheetHidden, setSheetHidden] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const lastSourceRef = useRef('text');
  const [announce, setAnnounce] = useState('');
  const inputRef = useRef(null);
  const endRef = useRef(null);
  const voiceRef = useRef(null);

  const onReply = useCallback((reply) => {
    setAnnounce(reply.text || '');
    setSheetHidden(false);
    // Conversation mode listens again only after a spoken question, and
    // not when the reply is leaving this page.
    voiceRef.current?.speak(reply.speak || reply.text, { listenAfter: lastSourceRef.current === 'voice' && !reply.navigate?.now });
    const nav = reply.navigate;
    if (nav?.now) {
      const href = hrefFor(nav.page, nav.params);
      if (href) setTimeout(() => navigate(href), 650);
    }
  }, [navigate]);

  const j = useJarvis({ onReply });
  const voice = useVoice({
    serverStt: j.status?.voice?.stt === 'server',
    serverTts: j.status?.voice?.tts === 'server',
    onFinal: (text) => { lastSourceRef.current = 'voice'; j.send(text, 'voice'); },
  });
  voiceRef.current = voice;

  /* titles for the activity log and module for each action, from /status */
  const catalogue = useMemo(() => {
    const byId = {};
    for (const [mod, list] of Object.entries(j.status?.capabilities || {})) for (const a of list) byId[a.id] = { ...a, module: mod };
    return byId;
  }, [j.status]);
  const titleOf = useCallback((id) => catalogue[id]?.title || id, [catalogue]);
  const moduleOf = useCallback((id) => catalogue[id]?.module || (id ? id.split('.')[0] : 'help'), [catalogue]);

  /* keep the newest reply in view */
  const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end', behavior: reduced ? 'auto' : 'smooth' });
  }, [j.turns.length, reduced]);

  /* ⌘/Ctrl+J from the workspace lands here and focuses the box */
  const location = useLocation();
  const arrivedByShortcut = !!location.state?.jarvisFocus;
  useEffect(() => { if (arrivedByShortcut) inputRef.current?.focus(); }, [arrivedByShortcut]);
  useEffect(() => {
    const focus = () => inputRef.current?.focus();
    window.addEventListener('jarvis:focus', focus);
    return () => window.removeEventListener('jarvis:focus', focus);
  }, []);

  /* Esc stops whatever is happening: listening, speaking, waiting */
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (voice.listening) voice.cancel();
      else if (j.busy) j.stop();
      else if (voice.speaking) voice.stopSpeaking();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [voice, j]);

  const orbState = j.disabled ? 'disabled'
    : voice.listening ? 'listening'
      : voice.transcribing ? 'transcribing'
        : j.phase === 'thinking' || j.phase === 'executing' || j.phase === 'error' || j.phase === 'done' ? j.phase
          : j.pending ? 'confirm'
            : voice.speaking ? 'speaking' : 'idle';
  const orbVisual = orbState === 'transcribing' ? 'thinking' : orbState;

  // Tapping while Jarvis talks cuts it off and listens (barge-in).
  const pressOrb = () => {
    if (voice.listening) voice.stop();
    else if (j.busy) j.stop();
    else voice.start();
  };
  const orbLabel = voice.listening ? 'Stop listening and send'
    : j.phase === 'executing' ? 'Stop after the current step'
    : j.busy ? 'Stop waiting for Jarvis'
      : voice.speaking ? 'Interrupt and speak'
        : 'Talk to Jarvis';

  const submit = async (e) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || j.busy) return;
    voice.stopSpeaking();
    lastSourceRef.current = 'text';
    if (await j.send(text, 'text')) setDraft('');
  };

  const lastAssistant = [...j.turns].reverse().find((t) => t.role === 'assistant');
  const ask = lastAssistant?.reply?.ask && !j.pending ? lastAssistant.reply.ask : null;
  const followUps = !j.busy && !j.pending && !ask && lastAssistant
    ? [...new Set((lastAssistant.reply.items || []).filter((i) => i.status === 'ok').flatMap((i) => FOLLOW_UPS[i.actionId] || []))].slice(0, 2)
    : [];
  const brain = j.status?.brain;
  const maxChars = j.status?.limits?.maxTextChars || 600;
  const empty = !j.turns.length && !j.restoring;

  if (j.statusError && !j.status) {
    return (
      <div className="jv jv--plain">
        <h1 className="t-title">Jarvis</h1>
        <p className="t-sub">{j.statusError.status === 403 ? 'Jarvis is available to the gym owner.' : "Jarvis couldn't be reached just now. Everything else in the app works as usual."}</p>
        <Link className="btn-secondary mt-4 inline-flex" to="/app/trainer">Back to Home</Link>
      </div>
    );
  }

  return (
    <div className="jv">
      <div className="jv-stage">
        <header className="jv-head">
          <div className="jv-head-main">
            <h1 className="jv-title">Jarvis</h1>
            {brain && (
              <span className="jv-brain" title={brain.mode === 'model' ? `Plans with ${brain.provider}${brain.model ? ` (${brain.model})` : ''}; falls back to built-in rules` : 'Built-in rules: no AI service, no cost, works offline from any model'}>
                {brain.mode === 'model' ? `Model · ${brain.model || brain.provider}` : 'Built-in rules'}
              </span>
            )}
          </div>
          <div className="jv-head-btns">
            <button type="button" className="jv-icon-btn" onClick={() => setVoiceOpen(true)} aria-label="Voice settings" title="Voice settings">
              <JIcon name="sliders" />
            </button>
            <button type="button" className="jv-icon-btn" onClick={() => voice.setMuted(!voice.muted)} aria-pressed={voice.muted}
              aria-label={voice.muted ? 'Turn voice replies on' : 'Mute voice replies'} title={voice.muted ? 'Voice replies off' : 'Voice replies on'}>
              <JIcon name={voice.muted ? 'volumeOff' : 'volume'} />
            </button>
            <button type="button" className="jv-icon-btn" onClick={() => { setHistoryOpen(true); j.loadConversations().catch(() => {}); }} aria-label="Conversation history">
              <JIcon name="history" />
            </button>
            <button type="button" className="jv-icon-btn jv-only-narrow" onClick={() => { setActivityOpen(true); j.refreshAudit(); }} aria-label="Activity">
              <JIcon name="activity" />
            </button>
            <button type="button" className="jv-icon-btn" onClick={j.newConversation} disabled={j.busy} aria-label="New conversation">
              <JIcon name="plus" />
            </button>
          </div>
        </header>

        {j.disabled && (
          <p className="jv-notice" role="status">Jarvis is turned off for now. Everything else in the app works as usual.</p>
        )}

        <div className="jv-hero">
          <Orb state={orbVisual} level={voice.level} onPress={pressOrb} label={orbLabel} disabled={j.disabled} />
          <p className="jv-state" aria-hidden="true">{STATE_LABEL[orbState] || ''}{voice.conversation && orbState === 'idle' ? ' · conversation on' : ''}</p>
          {voice.interim && <p className="jv-interim">&ldquo;{voice.interim}&rdquo;</p>}
          {voice.error && (
            <p className="jv-voice-error" role="alert">
              <span>{voice.error}</span>
              <button type="button" className="jv-link" onClick={() => { voice.clearError(); inputRef.current?.focus(); }}>Type instead</button>
            </p>
          )}
        </div>

        <div className="jv-convo" aria-label="Conversation">
          {empty && (
            <div className="jv-empty">
              <p className="jv-greet">{timeOfDay()}. Ask about members, money or attendance, or tell me what to do.</p>
              <div className="jv-chips" role="list" aria-label="Suggestions">
                {(j.status?.suggestions || []).map((s) => (
                  <button key={s} type="button" role="listitem" className="jv-chip-btn" onClick={() => j.send(s, 'suggestion')} disabled={j.busy || j.disabled}>{s}</button>
                ))}
              </div>
              {j.status?.capabilities && (
                <details className="jv-caps">
                  <summary>What can Jarvis do?</summary>
                  <div className="jv-caps-grid">
                    {Object.entries(j.status.capabilities).map(([mod, list]) => (
                      <div key={mod} className="jv-caps-group">
                        <div className="jv-k">{mod}</div>
                        <ul>{list.map((a) => <li key={a.id}>{a.title}{a.risk === 'L3' ? ' · needs a tap' : ''}</li>)}</ul>
                      </div>
                    ))}
                  </div>
                </details>
              )}
            </div>
          )}

          {j.turns.map((t) => (t.role === 'user' ? (
            <div key={t.id} className={`jv-you${t.source === 'button' ? ' is-button' : ''}`}><span>{t.text}</span></div>
          ) : (
            <div key={t.id} className="jv-reply">
              <Steps items={t.reply.items || []} />
              {(t.reply.items || []).length > 0
                ? t.reply.items.filter((it) => !(it.status === 'confirm' && t.reply.pending && j.pending?.runId === t.reply.pending.runId)).map((it, i) => (
                  <ResultCard key={`${t.id}-${i}`} item={it} moduleOf={moduleOf} onUndo={j.undo} busy={j.busy} />
                ))
                : <p className="jv-reply-text">{t.reply.text}</p>}
              {t.reply.pending && j.pending?.runId === t.reply.pending.runId && (
                <button type="button" className="jv-pending" onClick={() => setSheetHidden(false)}>
                  <JIcon name="alert" size={16} /> Review and confirm: {t.reply.pending.preview?.title}
                </button>
              )}
            </div>
          )))}

          {(j.phase === 'thinking' || j.phase === 'executing') && (
            <div className="jv-typing" role="status"><span /><span /><span /><span className="sr-only">{STATE_LABEL[j.phase]}</span></div>
          )}

          {ask?.options?.length > 0 && (
            <div className="jv-chips" role="list" aria-label={ask.question || 'Choose one'}>
              {ask.options.map((o) => (
                <button key={`${o.label}-${o.id || o.value}`} type="button" role="listitem" className="jv-chip-btn" onClick={() => j.send(o.label, 'option')} disabled={j.busy}>
                  {o.label}
                </button>
              ))}
            </div>
          )}
          {followUps.length > 0 && (
            <div className="jv-chips" role="list" aria-label="Follow-ups">
              {followUps.map((s) => <button key={s} type="button" role="listitem" className="jv-chip-btn is-quiet" onClick={() => j.send(s, 'suggestion')}>{s}</button>)}
            </div>
          )}
          <div ref={endRef} />
        </div>

        <form className="jv-composer" onSubmit={submit}>
          <label htmlFor="jarvis-input" className="sr-only">Message Jarvis</label>
          <textarea
            id="jarvis-input"
            ref={inputRef}
            className="jv-input"
            rows={1}
            value={draft}
            maxLength={maxChars}
            placeholder={voice.canListen ? 'Ask or tell Jarvis…' : 'Type to Jarvis…'}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) submit(e); }}
            disabled={j.disabled}
            enterKeyHint="send"
          />
          {j.busy ? (
            <button type="button" className="jv-send is-stop" onClick={j.stop} aria-label={j.phase === 'executing' ? 'Stop after the current step' : 'Stop waiting'}><JIcon name="stop" size={16} strokeWidth={2.2} /></button>
          ) : draft.trim() ? (
            <button type="submit" className="jv-send" aria-label="Send" disabled={j.disabled}><JIcon name="send" size={18} strokeWidth={2.2} /></button>
          ) : (
            <button type="button" className={`jv-send is-mic${voice.listening ? ' is-on' : ''}`} onClick={pressOrb} disabled={j.disabled}
              aria-label={voice.listening ? 'Stop listening and send' : 'Speak'} aria-pressed={voice.listening}>
              <JIcon name={voice.canListen ? 'mic' : 'micOff'} size={18} />
            </button>
          )}
        </form>
      </div>

      <aside className="jv-side">
        <Activity audit={j.audit} titleOf={titleOf} onRefresh={j.refreshAudit} />
      </aside>

      <div className="sr-only" aria-live="polite" aria-atomic="true">{announce}</div>

      <ConfirmSheet
        pending={sheetHidden ? null : j.pending}
        busy={j.busy}
        onDecide={(d) => { voice.stopSpeaking(); j.decide(d); }}
        onClose={() => setSheetHidden(true)}
      />

      <Sheet open={historyOpen} onClose={() => setHistoryOpen(false)} title="Conversations" sub="Kept on this gym's server; delete any you don't need.">
        {j.conversations == null ? <p className="t-sub">Loading…</p> : !j.conversations.length ? <p className="t-sub">No saved conversations yet.</p> : (
          <ul className="jv-hist">
            {j.conversations.map((c) => (
              <li key={c.id} className={c.id === j.conversationId ? 'is-current' : undefined}>
                <button type="button" className="jv-hist-open" onClick={async () => { try { await j.openConversation(c.id); setHistoryOpen(false); } catch { /* stays open */ } }}>
                  <span className="jv-hist-title">{c.title || 'Conversation'}</span>
                  <span className="jv-hist-when">{new Date(c.updatedAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span>
                </button>
                <button type="button" className="jv-hist-del" onClick={() => j.deleteConversation(c.id).catch(() => {})} aria-label={`Delete ${c.title || 'conversation'}`}>
                  <JIcon name="trash" size={16} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </Sheet>

      <Sheet open={voiceOpen} onClose={() => setVoiceOpen(false)} title="Voice" sub="Saved on this device only.">
        <div className="jv-voice-set">
          <label className="jv-set-row">
            <span className="jv-set-text">
              <span className="jv-set-title">Conversation mode</span>
              <span className="jv-set-sub">After Jarvis answers something you said, it listens again -- no tap needed. It stops when you tap stop, press Esc, leave the tab, or stay quiet twice. Off by default; there is no wake word.</span>
            </span>
            <input type="checkbox" className="jv-switch" checked={voice.conversation} onChange={(e) => voice.setConversation(e.target.checked)} />
          </label>
          <label className="jv-set-row">
            <span className="jv-set-text"><span className="jv-set-title">Spoken replies</span><span className="jv-set-sub">Jarvis reads its answers aloud.</span></span>
            <input type="checkbox" className="jv-switch" checked={!voice.muted} onChange={(e) => voice.setMuted(!e.target.checked)} />
          </label>
          {voice.voices.length > 0 && !j.status?.voice?.tts?.startsWith('server') && (
            <label className="jv-set-field">
              <span className="jv-set-title">Voice</span>
              <select className="jv-select" value={voice.voiceURI} onChange={(e) => voice.setVoiceURI(e.target.value)}>
                <option value="">Automatic (English, India first)</option>
                {voice.voices.map((v) => <option key={v.uri} value={v.uri}>{v.name} · {v.lang}{v.local ? '' : ' · online'}</option>)}
              </select>
            </label>
          )}
          <label className="jv-set-field">
            <span className="jv-set-title">Speed · {voice.rate.toFixed(2)}×</span>
            <input type="range" className="jv-range" min="0.7" max="1.4" step="0.05" value={voice.rate} onChange={(e) => voice.setRate(e.target.value)} />
          </label>
          <button type="button" className="btn-secondary jv-test-voice" onClick={() => voice.speak("Hi, I'm Jarvis. This is how I sound.")} disabled={voice.muted}>
            <JIcon name="volume" size={15} /> Test voice
          </button>
          <div className="jv-set-note">
            <p><strong>Where your voice goes.</strong> {audioRoute(voice.provider === 'server')} Nothing is heard or recorded before you tap the mic (or, in conversation mode, right after Jarvis answers you).</p>
            <p>Microphone: {voice.permission === 'granted' ? 'allowed' : voice.permission === 'denied' ? 'blocked in this browser -- allow it in the site settings to speak' : 'the browser will ask the first time you tap the mic'}.</p>
          </div>
        </div>
      </Sheet>

      <Sheet open={activityOpen} onClose={() => setActivityOpen(false)} title="Activity">
        <Activity audit={j.audit} titleOf={titleOf} onRefresh={j.refreshAudit} />
      </Sheet>
    </div>
  );
}
