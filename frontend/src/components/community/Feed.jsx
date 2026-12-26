/** What people shared, newest first, by day. */
import { useMemo, useState } from 'react';
import Icon from '../Icon.jsx';
import { Avatar, ErrorState, Seg, Skeleton } from '../UI.jsx';
import { Nothing, useTwoUp } from '../../pages/client/progress/parts.jsx';
import { useUnits } from '../../unitsContext.jsx';
import { exerciseLabel, useFetch } from '../../utils.js';
import { NO_SOCIAL, useFeed, useRoom } from './room.js';
import { ago, dateShort, dayWord, daysBetween, fmt, fmtVolume, localDay, plural } from './format.js';

export const REACTIONS = [
  ['like', 'heart', 'Like'], ['fire', 'flame', 'Fire'], ['clap', 'clap', 'Celebrate'], ['strong', 'bicep', 'Strong'],
];

/** The one figure that best states a record. A weight somebody lifted beats
 *  a number worked out from it. */
export function recordText(r, u) {
  const w = (kg) => u.fmtWeight(kg);
  if (r.type === 'est_1rm') return `${w(r.value)} 1RM`;
  if (r.type === 'best_volume') return `${fmtVolume(r.value, u)} ${u.weightUnit} total`;
  if (r.weight != null && r.reps != null) return `${w(r.weight)} × ${fmt(r.reps)}`;
  return fmt(r.value);
}
function gainText(r, u) {
  const gain = r.previousValue == null ? 0 : Math.round((Number(r.value) - Number(r.previousValue)) * 100) / 100;
  if (!(gain > 0)) return null;
  if (r.type === 'best_reps') return `+${fmt(gain)} reps`;
  if (r.type === 'best_volume') return `+${fmtVolume(gain, u)} ${u.weightUnit}`;
  return u.fmtWeightDelta(gain);
}

/** Four kinds of record on one lift are still one lift. */
export function byExercise(records) {
  const map = new Map();
  for (const r of records || []) {
    const had = map.get(r.exercise);
    if (!had || (r.type === 'heaviest_weight' && had.type !== 'heaviest_weight')) map.set(r.exercise, r);
  }
  return [...map.values()];
}

const doneText = (e, u) => {
  const n = Number(e.weight);
  return [e.sets ? `${e.sets}${e.reps ? ` × ${e.reps}` : ` ${Number(e.sets) === 1 ? 'set' : 'sets'}`}` : null, n > 0 ? u.fmtWeight(n) : null].filter(Boolean).join(', ');
};

function Lines({ rows, limit = 3 }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, limit);
  return (
    <>
      <ul className="cm-lines">{shown.map((r, i) => <li key={i}><span>{r.name}</span><b>{r.value}{r.gain && <small>{r.gain}</small>}</b></li>)}</ul>
      {rows.length > limit && !all && <button type="button" className="pg-link cm-more" onClick={() => setAll(true)}>{rows.length - limit} more</button>}
    </>
  );
}

function Body({ item }) {
  const u = useUnits();
  if (item.kind === 'pr') {
    const list = byExercise(item.records);
    return <Lines rows={list.map((r) => ({ name: exerciseLabel(r.exercise), value: recordText(r, u), gain: gainText(r, u) }))} />;
  }
  const w = item.workout;
  const sets = w.sets || w.exercises.reduce((n, e) => n + (Number(e.sets) || 0), 0);
  const facts = [
    w.durationMin > 0 && plural(w.durationMin, 'min', 'min'),
    w.volume > 0 && `${fmtVolume(w.volume, u)} ${u.weightUnit}`,
    sets > 0 && plural(sets, 'set'),
    w.records > 0 && plural(w.records, 'record'),
  ].filter(Boolean);
  return (
    <>
      <h3>{w.name || 'Workout'}</h3>
      {facts.length > 0 && <p className="cm-facts">{facts.map((f) => <span key={f}>{f}</span>)}</p>}
      {w.exercises.length > 0 && <Lines rows={w.exercises.map((e) => ({ name: exerciseLabel(e.name), value: doneText(e, u) }))} />}
    </>
  );
}

function Card({ item, social, feed }) {
  const { room, o, say, open, ask } = useRoom();
  const [pick, setPick] = useState(false);
  const [saving, setSaving] = useState('');
  const mine = item.clientId === o.you;
  const s = social || NO_SOCIAL;
  const shown = REACTIONS.filter(([k]) => s.counts[k] > 0 || s.mine.includes(k));

  const save = async () => {
    setSaving('busy');
    try {
      const r = await room.copy(item);
      const n = r?.exerciseCount || 0;
      say(`Saved to My Workout${n ? ` · ${plural(n, 'exercise')}` : ''}`);
      setSaving('done');
    } catch (e) { say(e.message || 'Could not save that workout', 'error'); setSaving(''); }
  };
  const remove = async () => {
    if (await ask({ title: 'Remove this from the feed?', body: 'Your workout stays in your own history.', confirmLabel: 'Remove' })) feed.remove(item);
  };
  const records = item.kind === 'pr' ? byExercise(item.records).length : 0;

  return (
    <article className="card cm-post">
      <header>
        <button type="button" className="cm-who" onClick={() => open('member', { clientId: item.clientId })}>
          <Avatar name={item.name} size={40} />
          <span><b>{mine ? 'You' : item.name}</b>
            <small>{item.kind === 'pr' ? (records === 1 ? 'New record' : `Records on ${plural(records, 'exercise')}`) : 'Shared a workout'} · {ago(item.at)}{item.gym && <> · {item.gym}</>}</small></span>
        </button>
        {item.kind === 'pr' && <span className="cl-chip cm-medal" style={{ '--t': 'var(--m-strength)', '--s': '32px' }}><Icon name="medal" size={16} /></span>}
        {mine && room.removable(item) && <button type="button" className="cm-x" aria-label="Remove from the feed" onClick={remove}><Icon name="plus" size={18} strokeWidth={2} /></button>}
      </header>
      <Body item={item} />
      {mine && item.followersOnly && <p className="cm-lock"><Icon name="lock" size={13} strokeWidth={2} />Only your followers see this</p>}
      <footer>
        {(pick ? REACTIONS : shown).map(([k, icon, label]) => (
          <button key={k} type="button" className="cm-react" aria-pressed={s.mine.includes(k)} aria-label={`${label}${s.counts[k] ? `, ${s.counts[k]}` : ''}`} onClick={() => { feed.react(item, k); setPick(false); }}>
            <Icon name={icon} size={16} strokeWidth={2} />{s.counts[k] > 0 && <span>{s.counts[k]}</span>}
          </button>
        ))}
        {!pick && shown.length < REACTIONS.length && (
          <button type="button" className="cm-react is-add" aria-label="Add a reaction" aria-expanded="false" onClick={() => setPick(true)}><Icon name="heart" size={16} strokeWidth={2} /><i aria-hidden="true">+</i></button>
        )}
        <button type="button" className="cm-react" aria-label={s.comments ? `Comments, ${s.comments}` : 'Add a comment'} onClick={() => open('comments', { item, onCount: (n) => feed.commented(item, n) })}>
          <Icon name="chat" size={16} strokeWidth={2} />{s.comments > 0 && <span>{s.comments}</span>}
        </button>
        {item.kind === 'workout' && !mine && item.workout.exercises.length > 0 && (
          <button type="button" className="cm-save" disabled={!!saving} onClick={save}>{saving === 'done' ? <><Icon name="check" size={15} strokeWidth={2.4} />Saved</> : saving ? 'Saving…' : 'Save workout'}</button>
        )}
      </footer>
    </article>
  );
}

const Joined = ({ item, you }) => <p className="cm-joined"><Avatar name={item.name} size={26} /><span><b>{item.clientId === you ? 'You' : item.name}</b> {item.kind === 'created' ? 'started this community' : 'joined'} · {ago(item.at)}</span></p>;

/** Your last finished workouts, one tap from the feed. */
function ShareSide({ feed }) {
  const { room, say } = useRoom();
  const mine = useFetch(room.shareable, [room]);
  const [busy, setBusy] = useState(null);
  const [sent, setSent] = useState(() => new Set());
  const list = (mine.data?.workouts || []).filter((w) => !w.sharedHere || sent.has(w.id)).slice(0, 5);
  const share = async (w) => {
    setBusy(w.id);
    try {
      await room.share(w.id, { audience: 'everyone', records: true });
      setSent((s) => new Set(s).add(w.id));
      feed.reload();
    } catch (e) { say(e.message || 'Could not share that', 'error'); }
    setBusy(null);
  };
  return (
    <aside className="card cm-pad cm-side-card">
      <h3>Your workouts</h3>
      {mine.loading && !mine.data ? <Skeleton lines={4} />
        : list.length === 0 ? <p className="pg-hint">{mine.data?.workouts?.length ? 'All your recent workouts are shared.' : 'Finished workouts you can share show up here.'}</p>
          : (
            <ul className="cm-mine">
              {list.map((w) => (
                <li key={w.id}>
                  <span><b>{w.name}</b><small>{dateShort(w.date)}{w.exerciseCount ? ` · ${plural(w.exerciseCount, 'exercise')}` : ''}</small></span>
                  <button type="button" className="cm-in" disabled={busy === w.id || sent.has(w.id)} aria-label={`Share ${w.name}, ${dateShort(w.date)}`} onClick={() => share(w)}>{sent.has(w.id) ? 'Shared' : 'Share'}</button>
                </li>
              ))}
            </ul>
          )}
    </aside>
  );
}

export default function Feed() {
  const { room, o, t, say, open, reloadOverview } = useRoom();
  const wide = useTwoUp();
  const [filter, setFilter] = useState('all');
  const [scope, setScope] = useState(o.preferences?.feedScope || 'all');
  const feed = useFeed(room, { filter, scope, toast: (m) => say(m, /Could not/.test(m) ? 'error' : undefined) });
  const days = useMemo(() => {
    const out = [];
    for (const item of feed.items || []) {
      const day = localDay(item.at);
      if (out[out.length - 1]?.day !== day) out.push({ day, items: [] });
      out[out.length - 1].items.push(item);
    }
    return out;
  }, [feed.items]);

  const changeScope = async (next) => {
    setScope(next);
    try { await room.preferences({ feed_scope: next }); reloadOverview(); } catch { /* it still applies here; only remembering it failed */ }
  };
  const share = () => open('share', { onDone: feed.reload });

  return (
    <div className="cm-cols is-feed">
      <div>
        <div className="cm-tools">
          <Seg label="What to show" value={filter} onChange={setFilter} options={[{ value: 'all', label: 'All' }, { value: 'workout', label: 'Workouts' }, { value: 'pr', label: 'Records' }]} />
          {!wide && <button type="button" className="btn-primary" onClick={share}><Icon name="plus" size={16} strokeWidth={2.4} />Share</button>}
        </div>
        {room.preferences && (
          <div className="cm-scope" role="radiogroup" aria-label="Whose posts">
            {[['all', 'Everyone'], ['following', 'People I follow']].map(([k, label]) => <button key={k} type="button" role="radio" aria-checked={scope === k} onClick={() => changeScope(k)}>{label}</button>)}
          </div>
        )}
        {feed.items === null ? <div className="card cm-pad"><Skeleton lines={6} /></div>
          : feed.error && !feed.items.length ? <ErrorState error={feed.error} onRetry={feed.reload} />
            : !feed.items.length ? (
              <div className="card cm-pad">
                <Nothing icon="users" action={<button type="button" className="btn-secondary" onClick={scope === 'following' ? () => changeScope('all') : share}>{scope === 'following' ? 'Show everyone' : 'Share a workout'}</button>}>
                  {scope === 'following' ? 'Nothing from the people you follow.' : filter === 'pr' ? 'No records here yet.' : 'Nothing shared yet.'}
                </Nothing>
              </div>
            ) : days.map((d) => (
              <section key={d.day} className="cm-day">
                <h2>{daysBetween(d.day, t.today) < 0 ? 'Today' : dayWord(d.day, t.today)}</h2>
                {d.items.map((item) => (item.kind === 'workout' || item.kind === 'pr'
                  ? <Card key={item.key} item={item} social={feed.social[item.key]} feed={feed} />
                  : <Joined key={item.key} item={item} you={o.you} />))}
              </section>
            ))}
        {feed.hasMore && <button type="button" className="btn-secondary cm-load" data-loading={feed.more || undefined} disabled={feed.more} onClick={feed.loadMore}>Show older</button>}
      </div>
      {wide && <ShareSide feed={feed} />}
    </div>
  );
}
