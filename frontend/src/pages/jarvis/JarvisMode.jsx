/**
 * THE JARVIS PAGE -- the owner's assistant: speak or type, see what it
 * found or did, confirm changes, undo the last one, and every
 * conversation -- typed here or said in Jarvis mode on any page.
 *
 * One column, in the app's own colours. Before anything is said: a
 * greeting, the bar to tap and talk to (VoiceBar.jsx), and what needs the
 * owner today. After that: only the conversation. Everything rare is one
 * tap away behind More (Panels.jsx).
 *
 * Lazy: nobody downloads any of this until they open it. Everything that
 * changes the gym runs on the server through the same routes as the rest
 * of the app; if Jarvis is switched off or unreachable, this page says so
 * and the rest of the app carries on.
 */
import { lazy, Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { getStoredUser } from '../../api.js';
import useJarvis, { onReply } from './useJarvis.js';
import useVoice from './useVoice.js';
import { wakeStore, turnOn, setNavigator } from './wake.js';
import { noSpeechMessage } from './hearing.js';
import { speechStore } from './speech.js';
import VoiceBar, { STATE_LABEL } from './VoiceBar.jsx';
import { ResultCard, dashes } from './Results.jsx';
import ConfirmSheet from './ConfirmSheet.jsx';
import JIcon from './icons.jsx';
import { hrefFor } from './navRegistry.js';
import './jarvis.css';

const Panels = lazy(() => import('./Panels.jsx'));
// The older read-only assistant: only where Jarvis is switched off (JARVIS_ENABLED=false).
const AskBarbell = lazy(() => import('../../components/trainer/OwnerAssistant.jsx'));
const BriefingCard = lazy(() => import('./Briefing.jsx').then((m) => ({ default: m.BriefingCard })));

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

/** An empty list: nobody to send a reminder to. */
const nothingFound = (item) => Array.isArray(item.display?.items) && !item.display.items.filter(Boolean).length;

const STEP_TONE = { ok: 'good', error: 'bad', refused: 'bad', unverified: 'warn' };
const STEP_SAYS = { ok: 'done', error: 'failed', refused: 'not allowed', unverified: 'not confirmed', confirm: 'waits for your OK', ask: 'a question' };

/** A request with several steps: what Jarvis understood, and how each went. */
function Steps({ items }) {
  const steps = items.filter((it) => it.actionId);
  if (steps.length < 2) return null;
  return (
    <ol className="jv-steps" aria-label="Steps">
      {steps.map((it, i) => (
        <li key={`${it.actionId}-${i}`} className={STEP_TONE[it.status] ? `is-${STEP_TONE[it.status]}` : undefined}>
          {it.status === 'ok' ? <JIcon name="check" size={14} strokeWidth={2.6} /> : <span className="jv-steps-n" aria-hidden="true">{i + 1}</span>}
          {it.title}<span className="sr-only">: {STEP_SAYS[it.status] || it.status}</span>
        </li>
      ))}
    </ol>
  );
}

function timeOfDay() {
  const h = new Date().getHours();
  return h < 5 ? 'Working late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

/** A few short ones to start with: two about today, then one of each other kind. */
const starters = (groups) => groups.flatMap((g, i) => g.items.filter((s) => s.length <= 38).slice(0, i ? 1 : 2)).slice(0, 4);

export default function JarvisMode() {
  const navigate = useNavigate();
  const [draft, setDraft] = useState('');
  const [sheetHidden, setSheetHidden] = useState(false);
  // the sheet: which page of it, and whether it is open (it keeps its page while it slides away)
  const [panel, setPanel] = useState({ name: 'more' });
  const [panelOpen, setPanelOpen] = useState(null); // null: never opened, nothing loaded
  const [askOpen, setAskOpen] = useState(false);
  const [announce, setAnnounce] = useState('');
  const inputRef = useRef(null);
  const endRef = useRef(null);
  const turnsRef = useRef(null);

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

  /* titles for the activity log, from /status */
  const titleOf = useMemo(() => {
    const byId = {};
    for (const list of Object.values(j.status?.capabilities || {})) for (const a of list) byId[a.id] = a.title;
    return (id) => byId[id] || id;
  }, [j.status]);

  /* keep the newest turn in view: all of it, or its first line when it is taller than the screen */
  const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  useEffect(() => {
    const turn = turnsRef.current?.lastElementChild;
    if (!turn) return;
    const tall = turn.getBoundingClientRect().height > window.innerHeight * 0.6;
    (tall ? turn : endRef.current)?.scrollIntoView({ block: tall ? 'start' : 'end', behavior: reduced ? 'auto' : 'smooth' });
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
    setDraft('');
    // not sent: the words come back, unless something new was typed meanwhile
    if (!(await j.send(text, 'text'))) setDraft((d) => d || text);
  };

  const lastAssistant = [...j.turns].reverse().find((t) => t.role === 'assistant');
  const ask = lastAssistant?.reply?.ask && !j.pending ? lastAssistant.reply.ask : null;
  const followUps = !j.busy && !j.pending && !ask && lastAssistant
    ? [...new Set((lastAssistant.reply.items || []).filter((i) => i.status === 'ok' && !nothingFound(i)).flatMap((i) => FOLLOW_UPS[i.actionId] || []))].slice(0, 2)
    : [];
  const brain = j.status?.brain;
  const maxChars = j.status?.limits?.maxTextChars || 600;
  const empty = !j.turns.length && !j.restoring;
  const groups = j.status?.suggestionGroups || (j.status?.suggestions ? [{ id: 'today', title: 'Try', items: j.status.suggestions }] : []);
  const voiceName = sp.engine === 'elevenlabs' ? 'Premium' : sp.engine === 'server' ? "Gym's own" : (sp.voices.find((v) => v.uri === sp.voiceURI) || sp.voices[0])?.natural ? 'Natural' : 'This browser';
  const first = (getStoredUser()?.name || '').trim().split(/\s+/)[0];
  const show = (name) => { setPanel({ name }); setPanelOpen(true); };
  const hearing = voice.listening || voice.transcribing;

  if (j.statusError && !j.status) {
    return (
      <div className="jv jv--plain">
        <h1 className="t-title">Jarvis</h1>
        <p className="t-sub mt-2">{j.statusError.status === 403 ? 'Jarvis is available to the gym owner.' : "Jarvis couldn't be reached just now. Everything else in the app works as usual."}</p>
        <Link className="btn-secondary mt-4 inline-flex" to="/app/trainer">Back to Home</Link>
      </div>
    );
  }

  /* What Jarvis just heard, what is next, or what went wrong: one quiet
     line under the bar, or above the box once there is a conversation. */
  const trouble = !mode.on && mode.state === 'error' && mode.error
    ? <p className="jv-say is-warn" role="alert">{mode.error} <button type="button" className="jv-link" onClick={() => turnOn({ welcome: false })}>Try again</button></p>
    : voice.error
      ? <p className="jv-say is-warn" role="alert">{voice.error} <button type="button" className="jv-link" onClick={() => { voice.clearError(); inputRef.current?.focus(); }}>Type instead</button></p>
      : null;
  const aside = trouble
    || (!heard && mode.on && mode.queued && <p className="jv-say">Next: “{mode.queued}”</p>)
    || (!heard && mode.on && mode.state === 'standby' && mode.overheard && <p className="jv-say">Heard “{mode.overheard}”. Start with “Jarvis”.</p>)
    || null;
  const dock = !empty && !hearing && ['speaking', 'standby', 'awake', 'followup'].includes(orbState);

  return (
    <div className={`jv${empty ? ' is-new' : ''}`}>
      <header className="jv-head">
        <h1 className="jv-title">Jarvis</h1>
        <button type="button" className="jv-icon-btn" onClick={j.newConversation} disabled={j.busy} aria-label="New conversation" title="New conversation"><JIcon name="compose" size={20} /></button>
        <button type="button" className="jv-icon-btn" onClick={() => { show('history'); j.loadConversations().catch(() => {}); }} aria-label="Conversations" title="Conversations"><JIcon name="history" size={20} /></button>
        <button type="button" className="jv-icon-btn" onClick={() => show('more')} aria-label="More" title="More"><JIcon name="more" size={20} /></button>
      </header>

      {j.disabled && (
        <p className="jv-off" role="status">
          Jarvis is turned off for now. Everything else in the app works as usual.{' '}
          <button type="button" className="jv-link" onClick={() => setAskOpen(true)}>Ask Barbell instead</button>
        </p>
      )}

      {empty && (
        <div className="jv-hello">
          <p className={`jv-greet${heard ? ' is-heard' : ''}`}>{heard ? `“${heard}”` : `${timeOfDay()}${first ? `, ${first}` : ''}`}</p>
          <button type="button" className="jv-talk" onClick={pressOrb} disabled={j.disabled} aria-label={orbLabel} aria-pressed={['listening', 'awake'].includes(orbState)}>
            <VoiceBar state={orbState} level={voice.level} size="lg" />
            <span className="jv-talk-label" aria-hidden="true">{STATE_LABEL[orbState] || ''}</span>
          </button>
          <div className="jv-aside">
            {aside || (mode.supported && !mode.on && !j.disabled && !hearing && (
              <p className="jv-say">Or <button type="button" className="jv-link" onClick={() => turnOn()}>turn on Jarvis mode</button> and just say “Jarvis”.</p>
            )) || (!mode.supported && !voice.canListen && !j.disabled && <p className="jv-say">{noSpeechMessage()}</p>)}
          </div>
          {!j.disabled && (
            <Suspense fallback={null}>
              <BriefingCard onAsk={(s) => j.send(s, 'suggestion')} onSettings={() => show('brief')} disabled={j.busy} />
            </Suspense>
          )}
          {!j.disabled && groups.length > 0 && (
            <div className="jv-chips" role="group" aria-label="Try asking">
              {starters(groups).map((s) => <button key={s} type="button" className="jv-chip" onClick={() => j.send(s, 'suggestion')} disabled={j.busy}>{s}</button>)}
              <button type="button" className="jv-chip is-more" onClick={() => show('ask')}>More ideas</button>
            </div>
          )}
        </div>
      )}

      <div className="jv-convo" role="group" aria-label="Conversation" ref={turnsRef}>
        {j.turns.map((t) => {
          if (t.role === 'user') {
            const spoken = (t.source === 'voice' || t.source === 'wake') && !j.disabled;
            return (
              <div key={t.id} className={`jv-you${t.source === 'button' ? ' is-button' : ''}`}>
                <p>{t.text}</p>
                {/* Heard wrong? The words go back in the box to fix and send again. */}
                {spoken && (
                  <span className="jv-you-foot">
                    {t.source === 'wake' ? 'Said in Jarvis mode' : 'Said aloud'}
                    <button type="button" className="jv-text-btn" onClick={() => editHeard(t.text)} aria-label={`Edit what Jarvis heard: ${t.text}`}>Edit</button>
                  </span>
                )}
              </div>
            );
          }
          const waiting = t.reply.pending && j.pending?.runId === t.reply.pending.runId;
          const items = (t.reply.items || []).filter((it) => !(it.status === 'confirm' && waiting));
          return (
            <div key={t.id} className="jv-reply">
              <Steps items={t.reply.items || []} />
              {(t.reply.items || []).length > 0
                ? items.map((it, i) => <ResultCard key={`${t.id}-${i}`} item={it} onUndo={j.undo} busy={j.busy} titled={items.length > 1} />)
                : <p className="jv-text">{dashes(t.reply.text)}</p>}
              {waiting && (
                <button type="button" className="jv-pending" onClick={() => setSheetHidden(false)}>
                  <span className="jv-row-main"><span className="jv-row-title">{t.reply.pending.preview?.title}</span><span className="jv-row-sub">Nothing has changed yet</span></span>
                  <span className="jv-pending-go">Review</span>
                </button>
              )}
            </div>
          );
        })}
      </div>

      {(j.phase === 'thinking' || j.phase === 'executing') && !empty && (
        <p className="jv-busy" role="status"><VoiceBar state={j.phase} size="sm" /> {STATE_LABEL[j.phase]}</p>
      )}
      {ask?.options?.length > 0 && (
        <div className="jv-chips" role="group" aria-label={ask.question || 'Choose one'}>
          {ask.options.map((o) => (
            <button key={`${o.label}-${o.id || o.value}`} type="button" className="jv-chip" onClick={() => j.send(o.label, 'option')} disabled={j.busy}>{o.label}</button>
          ))}
        </div>
      )}
      {followUps.length > 0 && (
        <div className="jv-chips" role="group" aria-label="Follow-ups">
          {followUps.map((s) => <button key={s} type="button" className="jv-chip" onClick={() => j.send(s, 'suggestion')}>{s}</button>)}
        </div>
      )}
      <div ref={endRef} className="jv-end" />

      <div className="jv-foot">
        {!empty && aside}
        {dock && (
          <button type="button" className="jv-dock" onClick={pressOrb} aria-label={orbLabel}>
            <VoiceBar state={orbState} size="sm" />
            <span>{heard ? `“${heard}”` : orbState === 'speaking' ? 'Speaking. Tap to cut in' : STATE_LABEL[orbState]}</span>
          </button>
        )}
        <form className="jv-composer" onSubmit={submit}>
          <label htmlFor="jarvis-input" className="sr-only">Message Jarvis</label>
          {hearing && (
            <p className="jv-hearing">
              {/* on an empty page the greeting and the big bar show the words and the voice */}
              {empty ? <span className="jv-hearing-tip">{voice.listening ? 'Tap the arrow to send' : STATE_LABEL[orbState]}</span>
                : <><VoiceBar state={orbState} level={voice.level} size="sm" /> <span>{heard || STATE_LABEL[orbState]}</span></>}
            </p>
          )}
          <textarea
            id="jarvis-input"
            ref={inputRef}
            className="jv-input"
            hidden={hearing}
            rows={1}
            value={draft}
            maxLength={maxChars}
            placeholder={mode.on ? 'Say “Jarvis”, or type' : 'Ask or tell Jarvis'}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) submit(e);
              else if (e.key === 'ArrowUp' && !draft && lastSaid) { e.preventDefault(); editHeard(lastSaid); }
            }}
            aria-describedby="jarvis-keys"
            disabled={j.disabled}
            enterKeyHint="send"
          />
          {voice.listening && <button type="button" className="jv-send is-quiet" onClick={() => voice.cancel()} aria-label="Cancel"><JIcon name="close" size={18} strokeWidth={2.2} /></button>}
          {j.busy ? (
            <button type="button" className="jv-send" onClick={j.stop} aria-label={j.phase === 'executing' ? 'Stop after the current step' : 'Stop waiting'}><JIcon name="stop" size={18} strokeWidth={2.2} /></button>
          ) : voice.listening ? (
            <button type="button" className="jv-send" onClick={pressOrb} aria-label="Stop listening and send"><JIcon name="send" size={19} strokeWidth={2.2} /></button>
          ) : draft.trim() ? (
            <button type="submit" className="jv-send" aria-label="Send" disabled={j.disabled}><JIcon name="send" size={19} strokeWidth={2.2} /></button>
          ) : (
            <button type="button" className="jv-send is-quiet" onClick={pressOrb} disabled={j.disabled || voice.transcribing} aria-label="Speak"><JIcon name={voice.canListen ? 'mic' : 'micOff'} size={20} /></button>
          )}
        </form>
        <p id="jarvis-keys" className="sr-only">Enter sends. Up arrow brings back your last request. Escape stops. Control J, or Command J on a Mac, opens Jarvis from any page.</p>
      </div>

      <div className="sr-only" aria-live="polite" aria-atomic="true">{announce}</div>

      <ConfirmSheet
        pending={sheetHidden ? null : j.pending}
        busy={j.busy}
        onDecide={(d) => { voice.stopSpeaking(); j.decide(d); }}
        onClose={() => setSheetHidden(true)}
      />
      {panelOpen !== null && (
        <Suspense fallback={null}>
          <Panels panel={panel} open={panelOpen} setPanel={setPanel} onClose={() => setPanelOpen(false)} j={j} voice={voice} mode={mode} brain={brain}
            voiceName={voiceName} groups={groups} titleOf={titleOf} onAsk={(s) => { setPanelOpen(false); j.send(s, 'suggestion'); }} />
        </Suspense>
      )}
      {askOpen && <Suspense fallback={null}><AskBarbell open onClose={() => setAskOpen(false)} /></Suspense>}
    </div>
  );
}
