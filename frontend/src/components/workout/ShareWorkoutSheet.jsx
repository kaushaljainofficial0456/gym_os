/**
 * SHARE A WORKOUT -- two ways, chosen up front:
 *
 *   Send in app   to people in your gym, friends and communities. They get
 *                 a popup and a bell notification, and can do it today,
 *                 save it, or put it on days (POST /app-shares).
 *   Share link    the public link, for WhatsApp or anywhere else
 *                 (POST /me/workout-share), handed to the phone's own share
 *                 sheet where there is one, with a copy fallback.
 *
 * All exercises go by default; "Choose exercises" narrows it.
 *
 * Built on the shared Sheet, so it is portalled to <body>: the old sheet
 * rendered in place and, inside the page's transformed wrapper, a
 * position: fixed overlay is fixed to that wrapper, not the screen.
 */
import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api.js';
import { exerciseLabel } from '../../utils.js';
import { Sheet } from '../UI.jsx';
import Icon from '../Icon.jsx';
import Glyph from './glyphs.jsx';
import PeoplePicker from '../share/PeoplePicker.jsx';
import { shareLink } from '../share/shareLink.js';
import '../share/share.css';

export default function ShareWorkoutSheet({ open, onClose, workoutId, workoutName, exercises = [], onSent }) {
  const [view, setView] = useState('choose'); // choose | exercises | people | link
  const [picked, setPicked] = useState(() => new Set());
  const [people, setPeople] = useState(() => new Map());
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [url, setUrl] = useState('');
  const [copied, setCopied] = useState(false);
  const [sent, setSent] = useState(null);

  useEffect(() => {
    if (!open) return;
    setView('choose'); setPicked(new Set(exercises.map((_, i) => i))); setPeople(new Map());
    setNote(''); setBusy(false); setErr(''); setUrl(''); setCopied(false); setSent(null);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const all = picked.size === exercises.length;
  const exerciseIds = useMemo(() => (all ? [] : [...picked].map((i) => exercises[i]?.id).filter(Boolean)), [all, picked, exercises]);
  const name = workoutName || 'Workout';

  const send = async () => {
    if (busy || !people.size) return;
    setBusy(true); setErr('');
    try {
      const r = await api('/app-shares', { method: 'POST', body: JSON.stringify({
        kind: 'workout', workout_id: workoutId, exercise_ids: exerciseIds.length ? exerciseIds : undefined,
        recipients: [...people.keys()], message: note.trim() || undefined,
      }) });
      setSent([...people.values()].slice(0, r.sent || people.size));
      onSent?.(r);
    } catch (e) { setErr(e.message || 'Could not send it'); }
    setBusy(false);
  };

  const makeLink = async () => {
    if (busy) return;
    setBusy(true); setErr('');
    try {
      const r = await api('/me/workout-share', { method: 'POST', body: JSON.stringify({
        workout_id: workoutId, exercise_ids: exerciseIds.length ? exerciseIds : undefined,
      }) });
      const link = `${window.location.origin}/workout-share/${r.id}`;
      setUrl(link); setView('link');
      const how = await shareLink(link, `${name} on Barbell`, `Try this workout: ${name}`);
      if (how === 'copied') setCopied(true);
    } catch (e) { setErr(e.message || 'Could not make a link'); }
    setBusy(false);
  };

  const copy = async () => {
    try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { /* the link stays visible */ }
  };

  const count = `${picked.size} ${picked.size === 1 ? 'exercise' : 'exercises'}`;
  const problem = err && <p className="sh-err" role="alert">{err}</p>;
  let body;
  let footer = null;
  if (sent) {
    body = (
      <div className="sh-done">
        <span className="sh-done__icon"><Glyph name="tick" size={30} w={2.4} /></span>
        <div className="sh-done__title">Sent</div>
        <p className="sh-done__body">
          {sent.length === 1 ? sent[0].name : `${sent.length} people`} will see {name} in Barbell and can do it today, save it or put it on their days.
        </p>
      </div>
    );
    footer = <button type="button" className="btn-primary btn-lg btn-block" onClick={onClose}>Done</button>;
  } else if (view === 'exercises') {
    body = (
      <div className="card cl-list">
        {exercises.map((ex, i) => {
          const on = picked.has(i);
          return (
            <button key={ex.id || i} type="button" className="sh-pickrow" aria-pressed={on}
              onClick={() => setPicked((s) => { const n = new Set(s); if (n.has(i)) n.delete(i); else n.add(i); return n; })}>
              <span className="sh-box" aria-hidden="true">{on && <Glyph name="tick" size={16} w={3} />}</span>
              <span className="sh-say"><b>{exerciseLabel(ex.name)}</b><small>{ex.sets} × {ex.reps}</small></span>
            </button>
          );
        })}
      </div>
    );
    footer = <button type="button" className="btn-primary btn-lg btn-block" disabled={!picked.size} onClick={() => setView('choose')}>{picked.size ? `Share ${count}` : 'Pick at least one'}</button>;
  } else if (view === 'people') {
    body = (
      <div className="sh-body">
        <PeoplePicker selected={people} onChange={setPeople} />
        <label className="sh-field"><span>Note (optional)</span>
          <input className="input" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="Say something about it" />
        </label>
        {problem}
      </div>
    );
    footer = (
      <button type="button" className="btn-primary btn-lg btn-block" disabled={!people.size || busy} data-loading={busy ? 'true' : undefined} onClick={send}>
        {people.size ? `Send to ${people.size === 1 ? [...people.values()][0].name.split(' ')[0] : `${people.size} people`}` : 'Pick someone'}
      </button>
    );
  } else if (view === 'link') {
    body = (
      <div className="sh-body">
        <p className="sh-hint">Anyone with this link can see {name} and add it in Barbell. It works for 30 days.</p>
        <div className="sh-link">
          <input readOnly value={url} aria-label="Share link" onFocus={(e) => e.target.select()} />
          <button type="button" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
        </div>
      </div>
    );
    footer = <button type="button" className="btn-primary btn-lg btn-block" onClick={() => shareLink(url, `${name} on Barbell`, `Try this workout: ${name}`)}>Share link</button>;
  } else {
    body = (
      <div className="sh-body">
        <div className="card cl-list">
          <button type="button" className="cl-row" onClick={() => setView('people')} disabled={!picked.size}>
            <span className="cl-chip" style={{ '--t': 'var(--m-training)', '--tb': 'var(--m-training-bg)', '--s': '44px' }}><Icon name="users" size={20} /></span>
            <span className="cl-row-body"><b>Send in app</b><small>Your gym, friends and communities</small></span>
            <Glyph name="right" size={17} w={2.2} className="cl-chev" />
          </button>
          <button type="button" className="cl-row" onClick={makeLink} disabled={busy || !picked.size} data-loading={busy ? 'true' : undefined}>
            <span className="cl-chip" style={{ '--t': 'var(--m-body)', '--tb': 'var(--m-body-bg)', '--s': '44px' }}><Glyph name="link" size={20} w={1.9} /></span>
            <span className="cl-row-body"><b>Share a link</b><small>For WhatsApp or anywhere else</small></span>
            <Glyph name="right" size={17} w={2.2} className="cl-chev" />
          </button>
        </div>
        {exercises.length > 1 && (
          <button type="button" className="card sh-what" onClick={() => setView('exercises')} aria-label={`Choose exercises. ${all ? `All ${exercises.length}` : `${picked.size} of ${exercises.length}`} are shared`}>
            <span>Exercises</span><b>{all ? `All ${exercises.length}` : `${picked.size} of ${exercises.length}`}</b><Glyph name="right" size={17} w={2.2} className="cl-chev" />
          </button>
        )}
        {problem}
      </div>
    );
  }

  return (
    <Sheet open={open} onClose={busy ? undefined : onClose} onBack={!sent && view !== 'choose' ? () => { setView('choose'); setErr(''); } : undefined} title="Share workout"
      sub={view === 'people' ? 'Pick who gets it' : view === 'exercises' ? 'Pick the exercises' : name} footer={footer}>
      {body}
    </Sheet>
  );
}
