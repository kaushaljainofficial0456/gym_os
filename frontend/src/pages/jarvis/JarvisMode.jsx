/**
 * THE JARVIS PAGE -- the owner's assistant: speak or type, see what it
 * found or did, confirm changes, undo the last one, and every
 * conversation -- typed here or said in Jarvis mode on any page.
 *
 * Lazy: nobody downloads any of this until they open it. Everything that
 * changes the gym runs on the server through the same routes as the rest
 * of the app; if Jarvis is switched off or unreachable, this page says so
 * and the rest of the app carries on.
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Sheet } from '../../components/UI.jsx';
import Icon from '../../components/Icon.jsx';
import useJarvis, { onReply } from './useJarvis.js';
import useVoice, { audioRoute } from './useVoice.js';
import { wakeStore, toggle as toggleMode, turnOn, setNavigator, setKeepListening } from './wake.js';
import { speechStore } from './speech.js';
import Orb, { STATE_LABEL } from './Orb.jsx';
import { ResultCard } from './Results.jsx';
import ConfirmSheet from './ConfirmSheet.jsx';
import Activity from './Activity.jsx';
import JIcon from './icons.jsx';
import { hrefFor } from './navRegistry.js';
import './jarvis.css';

const Memory = lazy(() => import('./Memory.jsx'));
// The older read-only assistant: only where Jarvis is switched off (JARVIS_ENABLED=false).
const AskBarbell = lazy(() => import('../../components/trainer/OwnerAssistant.jsx'));
const BriefingCard = lazy(() => import('./Briefing.jsx').then((m) => ({ default: m.BriefingCard })));
const BriefingSettings = lazy(() => import('./Briefing.jsx').then((m) => ({ default: m.BriefingSettings })));

/** One-tap follow-ups after a list of members. */
const FOLLOW_UPS = {
  'members.expiring': ['Send them a renewal reminder', 'Only the ones who owe money'],
  'payments.pending': ['Send them a payment reminder'],
  'insights.inactive_members': ['Send them a come-back message', 'Send them a reminder'],
  'finance.revenue': ['Compare this month with last month'],
  'workflows.renewal_desk': ['Send the ready ones a renewal reminder', 'Send the ones who owe a payment reminder'],
  'insights.at_risk': ['Exclude those who owe money', 'Send them a reminder'],
  'insights.attendance_drop': ['Which members are at risk of leaving?'],
  'workflows.briefing': ['Who expires this week? Separate the ones who owe money'],
  'leads.due': ['Show open enquiries'],
  'staff.attendance_today': ['Any attendance corrections pending?'],
};
const GROUP_ICON = { today: 'bolt', members: 'users', money: 'rupee', team: 'whistle' };
const GROUP_HUE = { today: '#86BFC2', members: '#8DB7D6', money: '#8FC4A4', team: '#D9B48A' };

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
  return h < 5 ? 'Working late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

const when = (at) => new Date(at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** Saved conversations: a rail on wide screens, a sheet on narrow ones. */
function History({ j, onOpened }) {
  if (j.conversations == null) return <p className="jv-muted">Loading…</p>;
  if (!j.conversations.length) return <p className="jv-muted">No saved conversations yet. Everything you say to Jarvis — here or in Jarvis mode — is kept here.</p>;
  return (
    <ul className="jv-hist">
      {j.conversations.map((c) => (
        <li key={c.id} className={c.id === j.conversationId ? 'is-current' : undefined}>
          <button type="button" className="jv-hist-open" onClick={async () => { try { await j.openConversation(c.id); onOpened?.(); } catch { /* stays open */ } }}>
            <span className="jv-hist-title">{c.title || 'Conversation'}</span>
            <span className="jv-hist-when">{when(c.updatedAt)}</span>
          </button>
          <button type="button" className="jv-hist-del" onClick={() => j.deleteConversation(c.id).catch(() => {})} aria-label={`Delete ${c.title || 'conversation'}`}>
            <JIcon name="trash" size={16} />
          </button>
        </li>
      ))}
    </ul>
  );
}

export default function JarvisMode() {
  const navigate = useNavigate();
  const [draft, setDraft] = useState('');
  const [sheetHidden, setSheetHidden] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [briefOpen, setBriefOpen] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  const [announce, setAnnounce] = useState('');
  const inputRef = useRef(null);
  const endRef = useRef(null);

  const j = useJarvis();
  const mode = useSyncExternalStore(wakeStore.subscribe, wakeStore.get);
  const sp = useSyncExternalStore(speechStore.subscribe, speechStore.get);
  const voice = useVoice({
    serverStt: j.status?.voice?.stt === 'server',
    onFinal: (text, _src, alts) => { j.send(text, 'voice', { alts }); },
  });
  const voiceRef = useRef(voice);
  voiceRef.current = voice;

  /* Replies to what was asked on this page: say them, follow "open …".
     Jarvis mode speaks its own (wake.js). */
  useEffect(() => onReply((reply, meta) => {
    setAnnounce(reply.text || '');
    setSheetHidden(false);
    if (meta.origin !== 'page') return;
    voiceRef.current.speak(reply.speak || reply.text);
    const nav = reply.navigate;
    if (nav?.now) {
      const href = hrefFor(nav.page, nav.params);
      if (href) setTimeout(() => navigate(href), 650);
    }
  }), [navigate]);

  /* Jarvis mode's "open payments" while this page is open (the panel that
     usually does this isn't shown here). */
  useEffect(() => {
    if (!mode.on) return undefined;
    setNavigator((t) => {
      const href = typeof t === 'string' ? t : hrefFor(t.page, t.params);
      if (href) navigate(href);
    });
    return undefined;
  }, [mode.on, navigate]);

  /* titles for the activity log and module for each action, from /status */
  const catalogue = useMemo(() => {
    const byId = {};
    for (const [mod, list] of Object.entries(j.status?.capabilities || {})) for (const a of list) byId[a.id] = { ...a, module: mod };
    return byId;
  }, [j.status]);
  const titleOf = useCallback((id) => catalogue[id]?.title || id, [catalogue]);
  const moduleOf = useCallback((id) => catalogue[id]?.module || (id ? id.split('.')[0] : 'help'), [catalogue]);

  /* the conversation list: a rail on wide screens */
  const { loadConversations } = j;
  useEffect(() => { loadConversations().catch(() => {}); }, [j.conversationId, loadConversations]);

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
      const v = voiceRef.current;
      if (v.listening) v.cancel();
      else if (j.busy) j.stop();
      else if (v.speaking) v.stopSpeaking();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [j]);

  const modeState = mode.on ? mode.state : null;
  const orbState = j.disabled ? 'disabled'
    : voice.listening ? 'listening'
      : voice.transcribing ? 'transcribing'
        : modeState && ['awake', 'followup'].includes(modeState) ? modeState
          : j.phase === 'thinking' || j.phase === 'executing' || j.phase === 'error' || j.phase === 'done' ? j.phase
            : j.pending ? 'confirm'
              : sp.speaking ? 'speaking'
                : modeState === 'standby' ? 'standby' : 'idle';
  const orbVisual = orbState === 'transcribing' ? 'thinking' : orbState;
  const heard = voice.interim || (mode.on ? mode.heard : '');

  // Tapping while Jarvis talks cuts it off and listens (barge-in).
  const pressOrb = () => {
    if (voice.listening) voice.stop();
    else if (j.busy) j.stop();
    else voice.start();
  };
  const orbLabel = voice.listening ? 'Stop listening and send'
    : j.phase === 'executing' ? 'Stop after the current step'
      : j.busy ? 'Stop waiting for Jarvis'
        : sp.speaking ? 'Interrupt and speak'
          : 'Talk to Jarvis';

  const editHeard = (text) => {
    setDraft(text);
    requestAnimationFrame(() => { const el = inputRef.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
  };
  // ↑ in an empty box brings back the last thing said, to change and resend
  const lastSaid = [...j.turns].reverse().find((t) => t.role === 'user' && t.source !== 'button')?.text || '';

  const submit = async (e) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || j.busy) return;
    voice.stopSpeaking();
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
  const groups = j.status?.suggestionGroups || (j.status?.suggestions ? [{ id: 'today', title: 'Try', items: j.status.suggestions }] : []);
  const voiceName = sp.engine === 'elevenlabs' ? 'Premium voice' : sp.engine === 'server' ? "Gym's voice" : (sp.voices.find((v) => v.uri === sp.voiceURI) || sp.voices[0])?.natural ? 'Natural voice' : 'Browser voice';

  if (j.statusError && !j.status) {
    return (
      <div className="jv jv--plain">
        <h1 className="t-title">Jarvis</h1>
        <p className="t-sub">{j.statusError.status === 403 ? 'Jarvis is available to the gym owner.' : "Jarvis couldn't be reached just now. Everything else in the app works as usual."}</p>
        <Link className="btn-secondary mt-4 inline-flex" to="/app/trainer">Back to Home</Link>
      </div>
    );
  }

  const modeSwitch = (
    <button type="button" className={`jv-mode${mode.on ? ' is-on' : ''}`} onClick={() => toggleMode()} disabled={j.disabled || !mode.supported}
      aria-pressed={mode.on} title={mode.supported ? 'Always listening; acts only when you say “Jarvis”' : 'Needs Chrome, Edge or Safari'}>
      <span className="jv-mode-dot" aria-hidden="true" />
      <span>Jarvis mode</span>
      <span className="jv-mode-state" aria-hidden="true">{mode.on ? 'On' : 'Off'}</span>
    </button>
  );

  return (
    <div className="jv">
      <aside className="jv-rail" aria-label="Conversations">
        <div className="jv-rail-head">
          <h2 className="jv-h2">Conversations</h2>
          <button type="button" className="jv-icon-btn is-light" onClick={j.newConversation} disabled={j.busy} aria-label="Start a new conversation"><JIcon name="plus" size={16} /></button>
        </div>
        <History j={j} />
      </aside>

      <div className={`jv-stage${empty ? ' is-empty' : ''}`}>
        <header className="jv-head">
          <div className="jv-head-main">
            <h1 className="jv-title">Jarvis</h1>
            {brain && (
              <span className="jv-brain" title={brain.providers ? `Answers anything with ${brain.providers.join(', then ')}. Names, phone numbers and emails are hidden from it. Your requests still run on the built-in rules.` : brain.mode === 'model' ? `Plans with ${brain.provider}${brain.model ? ` (${brain.model})` : ''}; falls back to built-in rules` : 'Built-in rules: no AI service, no cost, works offline from any model'}>
                {brain.providers ? 'AI brain on' : brain.mode === 'model' ? `Model · ${brain.model || brain.provider}` : 'Built-in rules'}
              </span>
            )}
            <span className="jv-brain is-voice" title={sp.engine === 'elevenlabs' ? 'Spoken with an ElevenLabs stock voice' : 'Spoken by your browser'}>{voiceName}</span>
          </div>
          <div className="jv-head-btns">
            {modeSwitch}
            <button type="button" className="jv-icon-btn" onClick={() => setVoiceOpen(true)} aria-label="Voice settings" title="Voice settings">
              <JIcon name="sliders" />
            </button>
            <button type="button" className="jv-icon-btn jv-hide-phone" onClick={() => voice.setMuted(!voice.muted)} aria-pressed={voice.muted}
              aria-label={voice.muted ? 'Turn voice replies on' : 'Mute voice replies'} title={voice.muted ? 'Voice replies off' : 'Voice replies on'}>
              <JIcon name={voice.muted ? 'volumeOff' : 'volume'} />
            </button>
            <button type="button" className="jv-icon-btn jv-no-rail" onClick={() => { setHistoryOpen(true); j.loadConversations().catch(() => {}); }} aria-label="Conversation history">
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
          <p className="jv-notice" role="status">
            Jarvis is turned off for now. Everything else in the app works as usual.{' '}
            <button type="button" className="jv-link" onClick={() => setAskOpen(true)}>Ask Barbell instead</button>
          </p>
        )}

        <div className={`jv-hero${empty ? '' : ' is-compact'}`}>
          <Orb state={orbVisual} level={voice.level} onPress={pressOrb} label={orbLabel} disabled={j.disabled} size={empty ? 'lg' : 'sm'} />
          <div className="jv-hero-text">
            <p className="jv-state" aria-hidden="true">
              {STATE_LABEL[orbState] || ''}
              {mode.on && orbState !== 'standby' && !['awake', 'followup'].includes(orbState) ? ' · Jarvis mode on' : ''}
            </p>
            {heard && <p className="jv-interim">&ldquo;{heard}&rdquo;</p>}
            {!heard && mode.on && mode.queued && <p className="jv-overheard">Next: &ldquo;{mode.queued}&rdquo;</p>}
            {!heard && mode.on && mode.state === 'standby' && mode.overheard && (
              <p className="jv-overheard">Heard &ldquo;{mode.overheard}&rdquo; — start with &ldquo;Jarvis&rdquo;</p>
            )}
            {!mode.on && mode.state === 'error' && mode.error && (
              <p className="jv-voice-error" role="alert">
                <span>{mode.error}</span>
                <button type="button" className="jv-link" onClick={() => turnOn({ welcome: false })}>Try again</button>
              </p>
            )}
            {voice.error && (
              <p className="jv-voice-error" role="alert">
                <span>{voice.error}</span>
                <button type="button" className="jv-link" onClick={() => { voice.clearError(); inputRef.current?.focus(); }}>Type instead</button>
              </p>
            )}
          </div>
        </div>

        <div className="jv-convo" aria-label="Conversation">
          {empty && (
            <div className="jv-empty">
              <p className="jv-greet">{timeOfDay()}. Ask about members, money or attendance — or tell me what to do.</p>
              {!j.disabled && (
                <Suspense fallback={null}>
                  <BriefingCard onAsk={(s) => j.send(s, 'suggestion')} onSettings={() => setBriefOpen(true)} disabled={j.busy} />
                </Suspense>
              )}
              {mode.supported && !mode.on && !j.disabled && (
                <button type="button" className="jv-mode-cta" onClick={() => turnOn()}>
                  <span className="jv-mode-cta-icon" aria-hidden="true"><JIcon name="mic" size={18} /></span>
                  <span className="jv-mode-cta-text">
                    <strong>Turn on Jarvis mode</strong>
                    <span>Hands-free on every page: say “Jarvis”, then what you need.</span>
                  </span>
                </button>
              )}
              <div className="jv-groups">
                {groups.map((g) => (
                  <section key={g.id} className="jv-group" style={{ '--hue': GROUP_HUE[g.id] || 'var(--jv-accent)' }}>
                    <h3 className="jv-group-title"><span className="jv-chip" aria-hidden="true"><Icon name={GROUP_ICON[g.id] || 'sparkle'} size={15} strokeWidth={1.8} /></span>{g.title}</h3>
                    <div className="jv-group-list" role="list" aria-label={g.title}>
                      {g.items.map((s) => (
                        <button key={s} type="button" role="listitem" className="jv-sugg" onClick={() => j.send(s, 'suggestion')} disabled={j.busy || j.disabled}>
                          <span>{s}</span><JIcon name="open" size={14} />
                        </button>
                      ))}
                    </div>
                  </section>
                ))}
              </div>
              {j.status?.capabilities && (
                <details className="jv-caps">
                  <summary>Everything Jarvis can do</summary>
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
            <div key={t.id} className={`jv-you${t.source === 'button' ? ' is-button' : ''}`}>
              {/* Heard wrong? The words go back in the box to fix and send again. */}
              {(t.source === 'voice' || t.source === 'wake') && !j.disabled && (
                <button type="button" className="jv-you-edit" onClick={() => editHeard(t.text)} aria-label={`Edit what Jarvis heard: ${t.text}`}>Edit</button>
              )}
              <span>{t.source === 'wake' && <span className="jv-you-tag">Jarvis mode</span>}{t.text}</span>
            </div>
          ) : (
            <div key={t.id} className="jv-reply">
              <span className="jv-reply-mark" aria-hidden="true" />
              <div className="jv-reply-body">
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
            placeholder={mode.on ? 'Say “Jarvis…” or type' : voice.canListen ? 'Ask or tell Jarvis…' : 'Type to Jarvis…'}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) submit(e);
              else if (e.key === 'ArrowUp' && !draft && lastSaid) { e.preventDefault(); editHeard(lastSaid); }
            }}
            aria-describedby="jarvis-keys"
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
        <p id="jarvis-keys" className="jv-keys">Enter sends · ↑ brings back your last request · Esc stops · Ctrl+J (⌘J on a Mac) opens Jarvis from any page</p>
      </div>

      <aside className="jv-side">
        <section className={`jv-live${mode.on ? ' is-on' : ''}`} aria-label="Jarvis mode">
          <div className="jv-live-head">
            <span className="jv-live-dot" aria-hidden="true" />
            <h2 className="jv-h2">Jarvis mode</h2>
            <span className="jv-live-state">{mode.on ? (STATE_LABEL[mode.state] || mode.state) : 'Off'}</span>
          </div>
          <p className="jv-muted">
            {mode.on
              ? 'Listening on every page. Say “Jarvis”, then what you need; “Jarvis, stop” cuts me off; “Jarvis, go to sleep” turns this off.'
              : 'Turn it on and talk to Jarvis from anywhere in the app — it acts only when you say its name.'}
          </p>
          {mode.lastCommand && mode.on && <p className="jv-live-last">Last: “{mode.lastCommand}”</p>}
        </section>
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
        <History j={j} onOpened={() => setHistoryOpen(false)} />
      </Sheet>

      <Sheet open={voiceOpen} onClose={() => setVoiceOpen(false)} title="Voice" sub="Saved on this device only.">
        <div className="jv-voice-set">
          <label className="jv-set-row">
            <span className="jv-set-text">
              <span className="jv-set-title">Jarvis mode</span>
              <span className="jv-set-sub">Always listening on every page while it's on, but it only acts when you say “Jarvis”, and in the few seconds after it answers. It pauses when you leave the tab and stays off after a reload until you tap. {mode.supported ? '' : 'Needs Chrome, Edge or Safari.'}</span>
            </span>
            <input type="checkbox" className="jv-switch" checked={mode.on} disabled={!mode.supported || j.disabled} onChange={() => toggleMode()} />
          </label>
          <label className="jv-set-row">
            <span className="jv-set-text">
              <span className="jv-set-title">Keep listening after I answer</span>
              <span className="jv-set-sub">For about eight seconds after a reply, just keep talking: no need to say “Jarvis” again. Anything said then that would change something waits for your Confirm.</span>
            </span>
            <input type="checkbox" className="jv-switch" checked={mode.keepOpen !== false} onChange={(e) => setKeepListening(e.target.checked)} />
          </label>
          <label className="jv-set-row">
            <span className="jv-set-text"><span className="jv-set-title">Spoken replies</span><span className="jv-set-sub">Jarvis reads its answers aloud.</span></span>
            <input type="checkbox" className="jv-switch" checked={!voice.muted} onChange={(e) => voice.setMuted(!e.target.checked)} />
          </label>
          {voice.engine === 'elevenlabs' && voice.serverVoices.length > 0 && (
            <label className="jv-set-field">
              <span className="jv-set-title">Premium voice</span>
              <select className="jv-select" value={voice.serverVoice} onChange={(e) => voice.setServerVoice(e.target.value)}>
                <option value="">This gym's default</option>
                {voice.serverVoices.filter((v) => v.id !== 'default').map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
              </select>
              <span className="jv-set-sub">ElevenLabs stock voices, set up by your gym. If they can't be reached, your browser's voice takes over.</span>
            </label>
          )}
          {voice.voices.length > 0 && (
            <label className="jv-set-field">
              <span className="jv-set-title">{voice.engine === 'browser' ? 'Voice' : 'Backup voice (this browser)'}</span>
              <select className="jv-select" value={voice.voiceURI} onChange={(e) => voice.setVoiceURI(e.target.value)}>
                <option value="">Automatic (the most natural one)</option>
                {voice.voices.map((v) => <option key={v.uri} value={v.uri}>{v.natural ? '★ ' : ''}{v.name} · {v.lang}</option>)}
              </select>
              <span className="jv-set-sub">★ marks natural-sounding voices. Microsoft Edge has the most natural free ones.</span>
            </label>
          )}
          {voice.engine === 'browser' && voice.voices.length > 0 && !voice.voices.some((v) => v.natural) && (
            <p className="jv-set-hint" role="note">
              <strong>This browser only has robotic voices.</strong> For a natural voice at no cost, open Jarvis in Microsoft Edge (its “Natural” voices) or Chrome (its Google voices). For the most lifelike voice, your gym can add a premium voice.
            </p>
          )}
          <label className="jv-set-field">
            <span className="jv-set-title">Speed · {voice.rate.toFixed(2)}×</span>
            <input type="range" className="jv-range" min="0.7" max="1.4" step="0.05" value={voice.rate} onChange={(e) => voice.setRate(e.target.value)} />
          </label>
          <button type="button" className="btn-secondary jv-test-voice" onClick={() => voice.speak("Hello. I'm Jarvis. This is how I sound.")} disabled={voice.muted}>
            <JIcon name="volume" size={15} /> Test voice
          </button>
          <button type="button" className="btn-secondary jv-test-voice" onClick={() => { setVoiceOpen(false); setMemoryOpen(true); }}>
            What Jarvis has learned
          </button>
          <button type="button" className="btn-secondary jv-test-voice" onClick={() => { setVoiceOpen(false); setBriefOpen(true); }}>
            Morning briefing
          </button>
          <div className="jv-set-note">
            <p><strong>Where your voice goes.</strong> {audioRoute(voice.provider === 'server')} Tap to talk hears nothing before you tap. Jarvis mode hears the room while it's on (your browser's speech service turns it into text), and acts only on what follows “Jarvis”.</p>
            {brain?.providers && <p><strong>What the AI is told.</strong> Clear requests are worked out on this gym's server. For anything else, your words go to {brain.providers.join(' or ')} with every name, phone number and email of your gym's people replaced first. Your members' records are never sent{brain.data === 'totals' ? ', only a few totals' : ''}.</p>}
            {voice.engine === 'elevenlabs' && <p>Jarvis's replies are spoken by ElevenLabs: the reply text goes to them through this gym's server. Your microphone audio never does.</p>}
            <p>Microphone: {voice.permission === 'granted' ? 'allowed' : voice.permission === 'denied' ? 'blocked in this browser -- allow it in the site settings to speak' : 'the browser will ask the first time you tap the mic'}.</p>
          </div>
        </div>
      </Sheet>

      {askOpen && <Suspense fallback={null}><AskBarbell open onClose={() => setAskOpen(false)} /></Suspense>}

      <Sheet open={memoryOpen} onClose={() => setMemoryOpen(false)} title="What Jarvis has learned" sub="Kept on this gym's server, for you only.">
        {memoryOpen && <Suspense fallback={<p className="jv-set-sub">Loading…</p>}><Memory /></Suspense>}
      </Sheet>

      <Sheet open={briefOpen} onClose={() => setBriefOpen(false)} title="Morning briefing" sub="What needs you today, every morning.">
        {briefOpen && <Suspense fallback={<p className="jv-set-sub">Loading…</p>}><BriefingSettings /></Suspense>}
      </Sheet>

      <Sheet open={activityOpen} onClose={() => setActivityOpen(false)} title="Activity">
        <Activity audit={j.audit} titleOf={titleOf} onRefresh={j.refreshAudit} />
      </Sheet>
    </div>
  );
}
