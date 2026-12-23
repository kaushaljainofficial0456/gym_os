/**
 * EVERYTHING BEHIND "MORE" -- what you can ask, the voice, the morning
 * briefing, what Jarvis has learned, and what it did. One sheet; a row
 * opens its page inside it and Back returns, so the Jarvis screen itself
 * holds only the conversation. Loaded the first time it is opened.
 */
import { lazy, Suspense, useEffect, useRef } from 'react';
import { Sheet, Button } from '../../components/UI.jsx';
import Select from '../../components/Select.jsx';
import Switch from '../../components/trainer/Switch.jsx';
import Activity from './Activity.jsx';
import JIcon from './icons.jsx';
import { audioRoute } from './useVoice.js';
import { setKeepListening, toggle as toggleMode } from './wake.js';
import { noSpeechMessage } from './hearing.js';

const Memory = lazy(() => import('./Memory.jsx'));
const BriefingSettings = lazy(() => import('./Briefing.jsx').then((m) => ({ default: m.BriefingSettings })));

const TITLE = {
  more: ['Jarvis'],
  ask: ['What you can ask', 'Say it your own way, in English or Hinglish.'],
  voice: ['Voice', 'Saved on this device only.'],
  brief: ['Morning briefing', 'What needs you today, every morning.'],
  memory: ['What Jarvis has learned', "Kept on this gym's server, for you only."],
  activity: ['Activity', 'Everything Jarvis did, or was stopped from doing.'],
  history: ['Conversations', "Kept on this gym's server. Delete any you don't need."],
};

/* the server's module names, in the words the app uses */
const MODULE = {
  members: 'Members', memberships: 'Memberships', payments: 'Payments', finance: 'Money and reports', trainers: 'Trainers',
  attendance: 'Attendance', messages: 'Messages', ai_communication: 'AI reminders', insights: 'Insights', plans: 'Plans and prices',
  settings: 'Gym settings', staff: 'Staff', leads: 'Enquiries', navigation: 'Getting around', help: 'Help', analytics: 'Patterns',
  notifications: 'Needs attention', lists: 'Working with a list', workflows: 'Whole reports', workouts: 'Workouts', concerns: 'Gym concerns',
};
const nameOf = (mod) => MODULE[mod] || mod.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

const when = (at) => new Date(at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

function History({ j, onOpened }) {
  if (j.conversations == null) return <p className="jv-note">Loading…</p>;
  if (!j.conversations.length) return <p className="jv-text">Nothing saved yet. What you say to Jarvis, here or in Jarvis mode, is kept here.</p>;
  return (
    <ul className="jv-rows">
      {j.conversations.map((c) => (
        <li key={c.id} className="jv-hist">
          <button type="button" className="jv-row" aria-current={c.id === j.conversationId ? 'true' : undefined}
            onClick={async () => { try { await j.openConversation(c.id); onOpened(); } catch { /* stays open */ } }}>
            <span className="jv-row-main">
              <span className="jv-row-title is-one-line">{c.title || 'Conversation'}</span>
              <span className="jv-row-sub">{when(c.updatedAt)}{c.id === j.conversationId ? ', open now' : ''}</span>
            </span>
          </button>
          <button type="button" className="jv-icon-btn" onClick={() => j.deleteConversation(c.id).catch(() => {})} aria-label={`Delete ${c.title || 'conversation'}`}>
            <JIcon name="trash" size={17} />
          </button>
        </li>
      ))}
    </ul>
  );
}

function Ask({ j, groups, onAsk }) {
  return (
    <div className="jv-stack">
      {groups.map((g) => (
        <section key={g.id} className="jv-sec" aria-label={g.title}>
          <h3 className="jv-label">{g.title}</h3>
          <ul className="jv-rows">
            {g.items.map((s) => (
              <li key={s}>
                <button type="button" className="jv-row" onClick={() => onAsk(s)} disabled={j.busy || j.disabled}>
                  <span className="jv-row-main"><span className="jv-row-title">{s}</span></span><JIcon name="next" size={16} className="jv-row-go" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {j.status?.capabilities && (
        <details className="jv-details">
          <summary>Everything Jarvis can do</summary>
          <dl className="jv-can">
            {Object.entries(j.status.capabilities).map(([mod, list]) => (
              <div key={mod}><dt>{nameOf(mod)}</dt><dd>{list.map((a) => a.title).join(', ')}.</dd></div>
            ))}
          </dl>
          <p className="jv-note">Anything about money, access or several members at once always waits for your tap.</p>
        </details>
      )}
    </div>
  );
}

function Voice({ j, voice, mode, brain }) {
  return (
    <div className="jv-stack">
      <div className="jv-set">
        <div className="jv-set-row">
          <span className="jv-row-main">
            <span className="jv-row-title" id="jv-set-mode">Jarvis mode</span>
            <span className="jv-row-sub">Listens on every page and acts only when you say “Jarvis”. It pauses when you leave the tab.{mode.supported ? '' : ` ${noSpeechMessage()}`}</span>
          </span>
          <Switch labelledBy="jv-set-mode" on={mode.on} disabled={!mode.supported || j.disabled} onChange={() => toggleMode()} />
        </div>
        <div className="jv-set-row">
          <span className="jv-row-main">
            <span className="jv-row-title" id="jv-set-open">Keep listening after I answer</span>
            <span className="jv-row-sub">For about eight seconds you can just carry on, without “Jarvis”. A change you ask for then waits for your OK.</span>
          </span>
          <Switch labelledBy="jv-set-open" on={mode.keepOpen !== false} onChange={setKeepListening} />
        </div>
        <div className="jv-set-row">
          <span className="jv-row-main"><span className="jv-row-title" id="jv-set-speak">Spoken replies</span><span className="jv-row-sub">Jarvis says its answers aloud.</span></span>
          <Switch labelledBy="jv-set-speak" on={!voice.muted} onChange={(on) => voice.setMuted(!on)} />
        </div>
      </div>

      {voice.engine === 'elevenlabs' && voice.serverVoices.length > 0 && (
        <div className="jv-field">
          <h3 className="jv-label">Voice</h3>
          <Select aria-label="Voice" value={voice.serverVoice} onChange={voice.setServerVoice}
            options={[{ value: '', label: "This gym's default" }, ...voice.serverVoices.filter((v) => v.id !== 'default').map((v) => ({ value: v.id, label: v.label }))]} />
        </div>
      )}
      {voice.voices.length > 0 && (
        <div className="jv-field">
          <h3 className="jv-label">{voice.engine === 'browser' ? 'Voice' : 'Backup voice, from this browser'}</h3>
          <Select aria-label={voice.engine === 'browser' ? 'Voice' : 'Backup voice'} value={voice.voiceURI} onChange={voice.setVoiceURI}
            options={[{ value: '', label: 'Automatic', hint: 'The most natural one here' }, ...voice.voices.map((v) => ({ value: v.uri, label: v.name, hint: v.natural ? 'Sounds natural' : undefined }))]} />
          {voice.engine === 'browser' && !voice.voices.some((v) => v.natural) && (
            <p className="jv-note" role="note">This browser only has robotic voices. Microsoft Edge and Chrome have natural ones, free. For the most lifelike voice, your gym can add a premium one.</p>
          )}
        </div>
      )}
      <div className="jv-field">
        <label className="jv-label" htmlFor="jv-rate">Speed <span>{voice.rate.toFixed(2)}×</span></label>
        <input id="jv-rate" type="range" className="jv-range" min="0.7" max="1.4" step="0.05" value={voice.rate} onChange={(e) => voice.setRate(e.target.value)} />
      </div>
      <Button variant="secondary" className="jv-self-start" onClick={() => voice.speak("Hello. I'm Jarvis. This is how I sound.")} disabled={voice.muted}>
        <JIcon name="volume" size={17} /> Hear it
      </Button>

      <details className="jv-details">
        <summary>Where your voice and words go</summary>
        <p>{audioRoute(voice.provider === 'server')} Tap to talk hears nothing before you tap. Jarvis mode hears the room while it&rsquo;s on, and acts only on what follows “Jarvis”.{mode.ear === 'server' ? ' This browser has no speech service of its own, so while Jarvis mode is on, each sentence spoken near this device goes to your gym’s speech service to be turned into text. Silence is never sent, and it stops by itself after 15 minutes without “Jarvis”.' : ''}</p>
        {brain?.providers && <p>Clear requests are worked out on this gym&rsquo;s server. For anything else, your words go to {brain.providers.join(' or ')}, with every name, phone number and email of your gym&rsquo;s people replaced first. Your members&rsquo; records are never sent{brain.data === 'totals' ? ', only a few totals' : ''}.</p>}
        {voice.engine === 'elevenlabs' && <p>Jarvis&rsquo;s replies are spoken by ElevenLabs, so the words of a reply go to them through this gym&rsquo;s server. Your microphone never does.</p>}
        <p>Microphone: {voice.permission === 'granted' ? 'allowed' : voice.permission === 'denied' ? 'blocked in this browser. Allow it in the site settings to speak' : 'the browser will ask the first time you tap to talk'}.</p>
      </details>
    </div>
  );
}

// "Own model server" is the server's name for it; mid-sentence it reads as below
const named = (p) => (p === 'Own model server' ? 'your own model server' : p);
const howItAnswers = (brain) => (!brain ? ''
  : brain.providers ? `Jarvis works most things out by itself, for free. What it can’t goes to ${brain.providers.map(named).join(', then ')}.`
    : brain.mode === 'model' ? `Jarvis works most things out by itself. For the rest it uses ${brain.model || brain.provider}, on this gym's own server.`
      : 'Jarvis works everything out by itself. No AI service is used and nothing is paid for.');

export default function Panels({ panel, open, setPanel, onClose, j, voice, mode, brain, voiceName, groups, titleOf, onAsk }) {
  const body = useRef(null);
  const before = useRef(panel.name);
  // A page opened inside the sheet takes the focus its row had.
  useEffect(() => {
    if (before.current !== panel.name) body.current?.focus({ preventScroll: true });
    before.current = panel.name;
  }, [panel.name]);
  const go = (name) => { if (name === 'activity') j.refreshAudit(); setPanel({ name, from: 'more' }); };
  const [title, sub] = TITLE[panel.name];
  const row = (name, label, value) => (
    <li><button type="button" className="jv-row" onClick={() => go(name)}>
      <span className="jv-row-main"><span className="jv-row-title">{label}</span></span>
      {value && <span className="jv-row-value">{value}</span>}<JIcon name="next" size={16} className="jv-row-go" />
    </button></li>
  );
  return (
    <Sheet open={open} onClose={onClose} title={title} sub={sub}>
      <div ref={body} tabIndex={-1} className="jv-panel" key={panel.name}>
        {panel.from === 'more' && <button type="button" className="jv-text-btn jv-back" onClick={() => setPanel({ name: 'more' })}><JIcon name="back" size={16} strokeWidth={2.2} /> Jarvis</button>}
        {panel.name === 'more' && (
          <div className="jv-stack">
            <ul className="jv-rows">
              {row('ask', 'What you can ask')}
              {row('voice', 'Voice', voiceName)}
              {row('brief', 'Morning briefing')}
              {row('memory', 'What Jarvis has learned')}
              {row('activity', 'Activity')}
            </ul>
            <p className="jv-note">{howItAnswers(brain)}</p>
          </div>
        )}
        {panel.name === 'history' && <History j={j} onOpened={onClose} />}
        {panel.name === 'ask' && <Ask j={j} groups={groups} onAsk={onAsk} />}
        {panel.name === 'voice' && <Voice j={j} voice={voice} mode={mode} brain={brain} />}
        {panel.name === 'activity' && <Activity audit={j.audit} titleOf={titleOf} />}
        <Suspense fallback={<p className="jv-note">Loading…</p>}>
          {panel.name === 'memory' && <Memory />}
          {panel.name === 'brief' && <BriefingSettings />}
        </Suspense>
      </div>
    </Sheet>
  );
}
