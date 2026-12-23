/**
 * JARVIS MODE PANEL -- the small floating panel on every owner page while
 * Jarvis mode is on (or paused after a reload, waiting for one tap).
 *
 * It shows what Jarvis is doing (listening for its name, hearing a
 * request, working, speaking), what it heard, and its last answer, with
 * the answer's choices as buttons and its confirmation as the app's own
 * confirm sheet. "Open chat" goes to the Jarvis page, where the whole
 * conversation is kept.
 *
 * Mounted by the workspace layout next to the page (never around it, so
 * pages don't remount), lazily: nobody downloads this until they turn
 * Jarvis mode on. Portalled to <body>: a transformed ancestor would
 * otherwise break position: fixed.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import useJarvis from './useJarvis.js';
import { wakeStore, turnOn, turnOff, setNavigator, summon, attachHost } from './wake.js';
import { speechStore, setMuted, stopSpeaking } from './speech.js';
import Orb, { STATE_LABEL } from './Orb.jsx';
import { ResultCard, Sources } from './Results.jsx';
import ConfirmSheet from './ConfirmSheet.jsx';
import JIcon from './icons.jsx';
import { hrefFor } from './navRegistry.js';
import './jarvis.css';

const JARVIS_PAGE = '/app/trainer/jarvis';
const SHOW_REPLY_MS = 16_000;

export default function JarvisHost() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const mode = useSyncExternalStore(wakeStore.subscribe, wakeStore.get);
  const sp = useSyncExternalStore(speechStore.subscribe, speechStore.get);
  const j = useJarvis();
  const [openReply, setOpenReply] = useState(false);
  const [hover, setHover] = useState(false);
  const [sheetHidden, setSheetHidden] = useState(false);

  /* "Jarvis, open payments": go there from whatever page this is. */
  useEffect(() => {
    setNavigator((t) => {
      const href = typeof t === 'string' ? t : hrefFor(t.page, t.params);
      if (href) navigate(href);
    });
  }, [navigate]);
  // Leaving the owner workspace (signing out) ends Jarvis mode.
  useEffect(() => attachHost(), []);

  /* a new answer opens the reply card for a while */
  const last = mode.lastReply;
  useEffect(() => {
    if (!last) return undefined;
    setOpenReply(true);
    setSheetHidden(false);
    const waits = last.reply.ask || last.reply.pending;
    if (waits || hover) return undefined;
    const t = setTimeout(() => setOpenReply(false), SHOW_REPLY_MS);
    return () => clearTimeout(t);
  }, [last, hover]);

  const reply = last?.reply;
  const askOptions = reply?.ask && !j.pending ? reply.ask.options || [] : [];
  const items = useMemo(() => (reply?.items || []).filter((it) => it.display || ['error', 'refused', 'unverified'].includes(it.status)).slice(0, 2), [reply]);
  const onPage = pathname.startsWith(JARVIS_PAGE);
  // The confirmation for a request made in Jarvis mode, on any page.
  const pending = j.pending && reply?.pending && j.pending.runId === reply.pending.runId ? j.pending : null;

  if (!mode.on && !mode.resumable && mode.state !== 'error') return null;
  if (onPage) return null; // the Jarvis page shows all of this itself

  const state = !mode.on ? (mode.state === 'error' ? 'error' : 'paused') : sp.speaking ? 'speaking' : mode.state;
  const label = !mode.on
    ? (mode.state === 'error' ? 'Jarvis mode stopped' : 'Jarvis mode is paused')
    : mode.state === 'standby' ? 'Say “Jarvis…”' : STATE_LABEL[state] || state;
  const sub = !mode.on
    ? (mode.state === 'error' ? mode.error : 'Tap resume to keep listening.')
    : mode.heard ? `“${mode.heard}”`
      : mode.queued ? `Next: “${mode.queued}”`
        : mode.state === 'working' && mode.lastCommand ? `“${mode.lastCommand}”`
          // what it just heard, without "Jarvis" in it: proof it is listening
          : mode.state === 'standby' && mode.overheard ? `Heard “${mode.overheard}” — start with “Jarvis”`
            : mode.state === 'standby' ? 'Then tell me what to do.' : '';

  return createPortal(
    <div className="jv-hud" data-state={state} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      {openReply && reply && mode.on && (
        <section className="jv-hud-card" aria-label="Jarvis's answer">
          <header className="jv-hud-card-head">
            {mode.lastCommand && <span className="jv-hud-q">“{mode.lastCommand}”</span>}
            <button type="button" className="jv-hud-x" onClick={() => setOpenReply(false)} aria-label="Hide the answer"><JIcon name="chevronDown" size={16} /></button>
          </header>
          {/* the summary, unless the cards below already say all of it */}
          {(items.length === 0 || (reply.items || []).length > items.length) && <p className="jv-hud-text">{reply.text}</p>}
          {items.length === 0 && <Sources list={reply.items?.[0]?.sources} />}
          {items.length > 0 && (
            <div className="jv-hud-results">
              {items.map((it, i) => <ResultCard key={`${last.at}-${i}`} item={it} moduleOf={(id) => (id ? id.split('.')[0] : 'help')} onUndo={(id) => j.undo(id, { origin: 'mode' })} busy={j.busy} />)}
            </div>
          )}
          {askOptions.length > 0 && (
            <div className="jv-chips" role="list" aria-label={reply.ask.question || 'Choose one'}>
              {askOptions.map((o) => (
                <button key={`${o.label}-${o.value}`} type="button" role="listitem" className="jv-chip-btn" disabled={j.busy}
                  onClick={() => { stopSpeaking(); j.send(o.label, 'option', { origin: 'mode' }); }}>{o.label}</button>
              ))}
            </div>
          )}
          {pending && sheetHidden && (
            <button type="button" className="jv-pending" onClick={() => setSheetHidden(false)}>
              <JIcon name="alert" size={16} /> Review and confirm: {pending.preview?.title}
            </button>
          )}
        </section>
      )}

      <div className="jv-hud-bar" role="status" aria-live="polite">
        <button type="button" className="jv-hud-orb" onClick={() => (mode.on ? summon() : turnOn({ welcome: false }))}
          aria-label={mode.on ? 'Talk to Jarvis now' : 'Resume Jarvis mode'}>
          <Orb as="span" state={state === 'paused' ? 'idle' : state} size="xs" />
        </button>
        <div className="jv-hud-text-wrap">
          <span className="jv-hud-label">{label}</span>
          {sub && <span className="jv-hud-sub">{sub}</span>}
        </div>
        <div className="jv-hud-btns">
          {!mode.on ? (
            <button type="button" className="jv-hud-resume" onClick={() => turnOn({ welcome: false })}>{mode.state === 'error' ? 'Try again' : 'Resume'}</button>
          ) : (
            <>
              {reply && !openReply && (
                <button type="button" className="jv-hud-btn" onClick={() => setOpenReply(true)} aria-label="Show the last answer"><JIcon name="chat" size={17} /></button>
              )}
              <button type="button" className="jv-hud-btn" onClick={() => setMuted(!sp.muted)} aria-pressed={sp.muted} aria-label={sp.muted ? 'Turn voice replies on' : 'Mute voice replies'}>
                <JIcon name={sp.muted ? 'volumeOff' : 'volume'} size={17} />
              </button>
              <Link to={JARVIS_PAGE} className="jv-hud-btn" aria-label="Open the Jarvis chat"><JIcon name="open" size={17} /></Link>
            </>
          )}
          <button type="button" className="jv-hud-btn is-power" onClick={() => turnOff()} aria-label="Turn Jarvis mode off"><JIcon name="power" size={17} /></button>
        </div>
      </div>

      <ConfirmSheet
        pending={pending && !sheetHidden ? pending : null}
        busy={j.busy}
        onDecide={(d) => { stopSpeaking(); j.decide(d, { origin: 'mode' }); }}
        onClose={() => setSheetHidden(true)}
      />
    </div>,
    document.body,
  );
}
