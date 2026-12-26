/**
 * Everything the Community page opens on top of itself. One lazy file, asked
 * for once the page has settled. Each sheet is mounted fresh every time it is
 * opened (the page gives it a new key), so none has to reset itself.
 */
import { useEffect, useRef, useState } from 'react';
import Icon from '../Icon.jsx';
import { Avatar, Button, Sheet, Skeleton, Spinner } from '../UI.jsx';
import { DateField, TimeField } from '../pick/index.js';
import { Track } from '../../pages/client/progress/parts.jsx';
import { useFetch } from '../../utils.js';
import { useUnits } from '../../unitsContext.jsx';
import { useRoom } from './room.js';
import { Choice, Field, Search, Toggle, Wrong } from './bits.jsx';
import { timeLeft } from './Challenges.jsx';
import { ROLE } from './People.jsx';
import SettingsSheet from './SettingsSheet.jsx';
import { METRICS, ago, clock, dateShort, dayWord, firstName, fmt, fmtVolume, lastTrained, metricValue, plural, shiftDay } from './format.js';

/** Send something once: busy while it is on its way, wrong if it fails. */
export function useSend() {
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState('');
  const send = async (run) => {
    setBusy(true); setWrong('');
    try { return await run(); } catch (e) { setWrong(e.message || 'Could not do that. Try again.'); return undefined; } finally { setBusy(false); }
  };
  return { busy, wrong, send, setWrong };
}

const METRIC_CHOICES = ['workouts', 'active_days', 'volume', 'prs'].map((k) => ({ value: k, label: METRICS[k].label, icon: METRICS[k].icon, color: METRICS[k].color }));

/* ── a session to train together ── */
function PlanSheet({ open, onClose }) {
  const { room, t, say, reloadTogether } = useRoom();
  const late = new Date().getHours() >= 20;
  const [title, setTitle] = useState('');
  const [day, setDay] = useState(late ? shiftDay(t.today, 1) : t.today);
  const [time, setTime] = useState(late ? '07:00' : `${String(Math.max(6, new Date().getHours() + 1)).padStart(2, '0')}:00`);
  const [place, setPlace] = useState('');
  const { busy, wrong, send } = useSend();
  const ready = title.trim().length >= 2 && day && time;
  const save = () => send(async () => {
    await room.plan({ title: title.trim(), day, time, place: place.trim() || null });
    say('Session planned');
    reloadTogether();
    onClose();
  });
  return (
    <Sheet open={open} onClose={onClose} title="Plan a session"
      footer={<Button className="btn-block btn-lg" loading={busy} disabled={!ready} onClick={save}>Plan session</Button>}>
      <form className="cm-form" onSubmit={(e) => { e.preventDefault(); if (ready && !busy) save(); }}>
        <Field label="What are you training?" value={title} onChange={setTitle} max={60} placeholder="Leg day" autoComplete="off" />
        <div className="cm-pair">
          <Field label="Day" title="Which day?" as={DateField} required value={day} min={t.today} max={shiftDay(t.today, 14)} onChange={setDay} />
          <Field label="Time" title="What time?" as={TimeField} required value={time} onChange={setTime} />
        </div>
        <Field label="Place" hint="Optional" value={place} onChange={setPlace} max={60} placeholder="Main floor" autoComplete="off" />
        <p className="pg-hint">{room.kind === 'gym' ? 'Everyone in the gym community can join. Your followers get a notification.' : 'Everyone in the group gets a notification and can join.'}</p>
        <Wrong>{wrong}</Wrong>
        <button type="submit" hidden />
      </form>
    </Sheet>
  );
}

function PlannedSheet({ open, onClose, id }) {
  const { room, o, t, say, ask, open: show, reloadTogether } = useRoom();
  const found = t.plans.find((p) => p.id === id);
  const last = useRef(found);
  if (found) last.current = found;
  const p = last.current;
  const { busy, wrong, send } = useSend();
  if (!p) return null;
  const go = () => send(async () => { await room.going(p.id, !p.youGoing); await reloadTogether(); });
  const cancel = async () => {
    if (!await ask({ title: `Cancel “${p.title}”?`, body: p.goingCount > 1 ? 'Everyone who is going gets a notification.' : undefined, confirmLabel: 'Cancel session', cancelLabel: 'Keep it' })) return;
    send(async () => { await room.cancelPlan(p.id); say('Session cancelled'); reloadTogether(); onClose(); });
  };
  const more = p.goingCount - p.going.length;
  return (
    <Sheet open={open} onClose={onClose} title={p.title} sub={`${dayWord(p.day, t.today)}, ${clock(p.time)}`}
      footer={!p.isYours && <Button variant={p.youGoing ? 'secondary' : 'primary'} className="btn-block btn-lg" loading={busy} onClick={go}>{p.youGoing ? 'I can’t make it' : 'I’m in'}</Button>}>
      <div className="cm-form">
        {p.place && <p className="cm-place"><span className="cm-label">Place</span>{p.place}</p>}
        <div>
          <span className="cm-label">{p.goingCount} going</span>
          <ul className="cm-list">
            {p.going.map((g) => (
              <li key={g.clientId}><button type="button" onClick={() => show('member', { clientId: g.clientId })}><Avatar name={g.name} size={36} /><b>{g.clientId === o.you ? 'You' : g.name}</b>{g.clientId === p.by.clientId && <small>Planned it</small>}</button></li>
            ))}
          </ul>
          {more > 0 && <p className="pg-hint">and {plural(more, 'other')}</p>}
        </div>
        <Wrong>{wrong}</Wrong>
        {p.canCancel && <button type="button" className="btn-danger-quiet" disabled={busy} onClick={cancel}>Cancel session</button>}
      </div>
    </Sheet>
  );
}

/* ── one person against another ── */
function DuelSheet({ open, onClose, clientId }) {
  const { room, members, say, reloadTogether } = useRoom();
  const [who, setWho] = useState(clientId || null);
  const [q, setQ] = useState('');
  const [metric, setMetric] = useState('workouts');
  const [days, setDays] = useState(7);
  const { busy, wrong, send } = useSend();
  const list = (members.data?.list || []).filter((m) => !m.isYou && m.sharesStats);
  const them = list.find((m) => m.clientId === who);
  const term = q.trim().toLowerCase();
  const shown = list.filter((m) => !term || m.name.toLowerCase().includes(term));
  const go = () => send(async () => {
    await room.askDuel({ client_id: who, metric, days });
    say(`${firstName(them.name)} has been asked`);
    reloadTogether();
    onClose();
  });
  if (!them) {
    return (
      <Sheet open={open} onClose={onClose} title="Who do you want to duel?">
        <div className="cm-form">
          {list.length > 7 && <Search value={q} onChange={setQ} />}
          {!members.data ? <Skeleton lines={6} /> : shown.length === 0 ? <p className="pg-hint">{term ? `Nobody called “${q.trim()}”.` : 'Nobody else shares their stats here yet.'}</p> : (
            <ul className="cm-list">{shown.map((m) => <li key={m.clientId}><button type="button" onClick={() => setWho(m.clientId)}><Avatar name={m.name} src={m.avatar} size={36} /><b>{m.name}</b><small>{plural(m.stats?.workoutsThisMonth || 0, 'workout')} this month</small></button></li>)}</ul>
          )}
        </div>
      </Sheet>
    );
  }
  return (
    <Sheet open={open} onClose={onClose} onBack={clientId ? undefined : () => setWho(null)} title={`Duel ${firstName(them.name)}`}
      footer={<Button className="btn-block btn-lg" loading={busy} onClick={go}>Ask for a duel</Button>}>
      <div className="cm-form">
        <Choice label="Who has more" options={METRIC_CHOICES} value={metric} onChange={setMetric} cards />
        <Choice label="For" options={[{ value: 3, label: '3 days' }, { value: 7, label: '1 week' }, { value: 14, label: '2 weeks' }, { value: 30, label: '1 month' }]} value={days} onChange={setDays} />
        <p className="pg-hint">It starts the day {firstName(them.name)} accepts. Only finished workouts count.</p>
        <Wrong>{wrong}</Wrong>
      </div>
    </Sheet>
  );
}

/* ── a target for the group ── */
const GOALS = { workouts: [10, 20, 40], active_days: [5, 10, 20], volume: [10000, 25000, 50000], prs: [3, 5, 10] };
function ChallengeSheet({ open, onClose }) {
  const { room, t, say, reloadOverview } = useRoom();
  const u = useUnits();
  const [name, setName] = useState('');
  const [metric, setMetric] = useState('workouts');
  const [scope, setScope] = useState('member');
  const [goal, setGoal] = useState('20');
  const [days, setDays] = useState(30);
  const { busy, wrong, send } = useSend();
  const unit = metric === 'volume' ? u.weightUnit : METRICS[metric].unit[1];
  // The field holds the number as it is read: pounds become kilograms once,
  // on the way out.
  const shown = (g) => String(metric === 'volume' ? Math.round(u.weightNum(g, { decimals: 0 })) : g);
  const ready = name.trim().length >= 2 && Number(goal) > 0;
  const save = () => send(async () => {
    await room.addChallenge({
      name: name.trim(), metric, scope, goal: metric === 'volume' ? u.toKg(goal) : Number(goal), start_date: t.today, end_date: shiftDay(t.today, days - 1),
    });
    say('Challenge created');
    reloadOverview();
    onClose();
  });
  return (
    <Sheet open={open} onClose={onClose} title="New challenge" sub={`Starts today, ends ${dateShort(shiftDay(t.today, days - 1))}`}
      footer={<Button className="btn-block btn-lg" loading={busy} disabled={!ready} onClick={save}>Create challenge</Button>}>
      <div className="cm-form">
        <Field label="Name" value={name} onChange={setName} max={60} placeholder="Twenty workouts" autoComplete="off" />
        <Choice label="Count" options={METRIC_CHOICES} value={metric} onChange={(m) => { setMetric(m); setGoal(String(m === 'volume' ? Math.round(u.weightNum(GOALS[m][1], { decimals: 0 })) : GOALS[m][1])); }} cards />
        <Choice label="Who" options={[{ value: 'member', label: 'Each member' }, { value: 'community', label: 'Everyone together' }]} value={scope} onChange={setScope} />
        <Field label="Target" hint={unit} value={goal} inputMode="decimal" onChange={(v) => setGoal(v.replace(/[^\d.]/g, ''))} />
        <Choice label="Common targets" hideLabel options={GOALS[metric].map((g) => ({ value: shown(g), label: metric === 'volume' ? fmtVolume(g, u) : fmt(g) }))} value={goal} onChange={setGoal} />
        <Choice label="Length" options={[{ value: 7, label: '1 week' }, { value: 14, label: '2 weeks' }, { value: 30, label: '1 month' }]} value={days} onChange={setDays} />
        <Wrong>{wrong}</Wrong>
      </div>
    </Sheet>
  );
}

function GoalSheet({ open, onClose, c: first }) {
  const { room, o, t, say, ask, open: show, reloadOverview } = useRoom();
  const u = useUnits();
  const got = useFetch(() => room.challenge(first.id), [room, first.id]);
  const { busy, wrong, send } = useSend();
  const c = { ...first, ...(got.data?.challenge || {}) };
  const m = METRICS[c.metric] || METRICS.workouts;
  const together = c.scope === 'community';
  const value = together ? c.value : c.yourValue;
  const percent = together ? c.percent : c.yourPercent;
  const rows = [...(got.data?.standings || []), ...(got.data?.you ? [got.data.you] : [])];
  const remove = async () => {
    if (await ask({ title: `Remove “${c.name}”?`, body: 'Everyone’s workouts stay as they are. Only the challenge goes.', confirmLabel: 'Remove' })) {
      send(async () => { await room.removeChallenge(c.id); say('Challenge removed'); reloadOverview(); onClose(); });
    }
  };
  return (
    <Sheet open={open} onClose={onClose} title={c.name} sub={`${together ? 'Everyone together' : 'Each member'} · ${timeLeft(c, t.today)}`}>
      <div className="cm-form" style={{ '--t': m.color }}>
        {c.description && <p className="cm-text">{c.description}</p>}
        <div>
          <p className="cm-big"><b>{metricValue(c.metric, value, u)}</b><span>of {metricValue(c.metric, c.goal, u)}</span></p>
          <Track percent={percent} color={m.color} label={`${percent}% done`} />
        </div>
        <div>
          <span className="cm-label">{together ? 'Added by' : 'Where everyone is'}</span>
          {got.error ? <Wrong>{got.error.message}</Wrong> : !got.data ? <Skeleton lines={5} /> : rows.length === 0 ? <p className="pg-hint">Nothing logged towards this yet.</p> : (
            <ul className="cm-list">
              {rows.map((s) => <li key={s.clientId} data-you={s.clientId === o.you || undefined}><button type="button" onClick={() => show('member', { clientId: s.clientId })}><Avatar name={s.name} size={36} /><b>{s.clientId === o.you ? 'You' : s.name}</b><small>{s.complete && <Icon name="check" size={14} strokeWidth={2.6} />}{metricValue(c.metric, s.value, u)}</small></button></li>)}
            </ul>
          )}
        </div>
        <Wrong>{wrong}</Wrong>
        {o.can?.manageChallenges && <button type="button" className="btn-danger-quiet" disabled={busy} onClick={remove}>Remove challenge</button>}
      </div>
    </Sheet>
  );
}

/* ── one person ── */
function Versus({ label, you, them, color }) {
  const top = Math.max(you, them, 1);
  return (
    <li>
      <span>{label}</span>
      <b>{fmt(you)}</b>
      <i aria-hidden="true" style={{ '--t': color }}><u style={{ width: `${(you / top) * 50}%` }} /><u style={{ width: `${(them / top) * 50}%` }} /></i>
      <b>{fmt(them)}</b>
    </li>
  );
}

function MemberSheet({ open, onClose, clientId }) {
  const { room, o, t, members, say, ask, open: show, putTogether, reloadOverview } = useRoom();
  const friend = !!room.member;
  const more = useFetch(() => (friend ? room.member(clientId) : Promise.resolve(null)), [room, clientId]);
  const { busy, wrong, send } = useSend();
  const list = members.data?.list || [];
  const m = list.find((x) => x.clientId === clientId);
  const you = list.find((x) => x.isYou);
  const today = t.trained.people.find((x) => x.clientId === clientId);
  if (!m) {
    return <Sheet open={open} onClose={onClose} title="Member">{members.loading || !members.data ? <Spinner /> : <p className="cm-text">This person is no longer in the community.</p>}</Sheet>;
  }
  const follows = members.data.following?.includes(clientId);
  const s = m.stats; const mine = you?.stats;
  const p = more.data; const can = p?.actions || {};
  const act = (run, done, close = true) => send(async () => { await run(); say(done); members.reload({ silent: true }); reloadOverview(); if (close) onClose(); });
  const cheer = () => send(async () => {
    await room.cheer([clientId], !today.cheered);
    putTogether({ ...t, trained: { ...t.trained, people: t.trained.people.map((x) => (x.clientId === clientId ? { ...x, cheered: !x.cheered, cheers: Math.max(0, x.cheers + (x.cheered ? -1 : 1)) } : x)) } });
  });
  const follow = () => send(async () => {
    await room.follow(clientId, !follows);
    members.put({ ...members.data, following: follows ? members.data.following.filter((x) => x !== clientId) : [...members.data.following, clientId] });
  });
  const remove = async () => {
    if (await ask({ title: `Remove ${m.name}?`, body: 'They lose access and their posts here are removed. You can invite them back.', confirmLabel: 'Remove' })) act(() => room.removeMember(clientId), `${m.name} was removed`);
  };
  const handOver = async () => {
    if (await ask({ title: `Make ${m.name} the owner?`, body: 'You stay in the group as an admin. Only they can give it back.', confirmLabel: 'Make owner', danger: false })) act(() => room.transfer(clientId), `${m.name} owns this group now`);
  };
  const name = firstName(m.name);
  return (
    <Sheet open={open} onClose={onClose} title={m.isYou ? 'You' : m.name}
      footer={!m.isYou && s && you?.sharesStats ? (
        <div className="cm-two">
          {today
            ? <Button variant="secondary" className="btn-lg" loading={busy} onClick={cheer}><Icon name={today.cheered ? 'check' : 'clap'} size={17} strokeWidth={2} />{today.cheered ? 'Cheered' : 'Cheer'}</Button>
            : members.data.following && <Button variant="secondary" className="btn-lg" loading={busy} onClick={follow}>{follows ? 'Unfollow' : 'Follow'}</Button>}
          <Button className="btn-lg" onClick={() => show('duel', { clientId })}>Start a duel</Button>
        </div>
      ) : null}>
      <div className="cm-form">
        <div className="cm-person">
          <Avatar name={m.name} src={m.avatar} size={60} />
          <p><b>{ROLE[m.role] || 'Member'}{m.gym && <> · {m.gym}</>}</b><small>{s ? lastTrained(s.lastActive, t.today) : m.isYou ? 'Your stats are hidden here' : 'Stats not shared here'}</small></p>
          {members.data.following && today && !m.isYou && <button type="button" className="cm-in" aria-pressed={!!follows} disabled={busy} onClick={follow}>{follows ? 'Following' : 'Follow'}</button>}
        </div>
        {s && (m.isYou || !mine ? (
          <dl className="cm-own">
            <div><dt>Workouts this month</dt><dd>{fmt(s.workoutsThisMonth)}</dd></div>
            <div><dt>Records this month</dt><dd>{fmt(s.prsThisMonth)}</dd></div>
            {s.streak != null && <div><dt>Streak, days</dt><dd>{fmt(s.streak)}</dd></div>}
          </dl>
        ) : (
          <div className="cm-vs">
            <p aria-hidden="true"><span>You</span><span>{name}</span></p>
            <ul>
              <Versus label="Workouts this month" you={mine.workoutsThisMonth} them={s.workoutsThisMonth} color="var(--m-training)" />
              <Versus label="Records this month" you={mine.prsThisMonth} them={s.prsThisMonth} color="var(--m-strength)" />
              {s.streak != null && <Versus label="Streak, days" you={mine.streak} them={s.streak} color="var(--m-energy)" />}
            </ul>
          </div>
        ))}
        {p?.stats?.totalWorkouts > 0 && <p className="cm-text">{plural(p.stats.totalWorkouts, 'workout')} logged in all. In this group since {dateShort(String(p.joinedAt).slice(0, 10))}.</p>}
        {p?.recentShares?.length > 0 && (
          <div>
            <span className="cm-label">Shared here</span>
            <ul className="cm-shares">{p.recentShares.map((x) => <li key={x.id}><b>{x.type === 'pr' ? plural(x.payload.recordCount || 1, 'record') : x.payload.name || 'Workout'}</b><small>{ago(x.createdAt)}</small></li>)}</ul>
          </div>
        )}
        <Wrong>{wrong}</Wrong>
        {(can.makeAdmin || can.makeMember || can.transfer || can.remove) && (
          <div className="cm-acts">
            {can.makeAdmin && <button type="button" disabled={busy} onClick={() => act(() => room.setRole(clientId, 'admin'), `${m.name} is now an admin`)}>Make admin</button>}
            {can.makeMember && <button type="button" disabled={busy} onClick={() => act(() => room.setRole(clientId, 'member'), `${m.name} is now a member`)}>Remove as admin</button>}
            {can.transfer && <button type="button" disabled={busy} onClick={handOver}>Make owner</button>}
            {can.remove && <button type="button" disabled={busy} data-tone="bad" onClick={remove}>Remove from group</button>}
          </div>
        )}
        {m.isYou && <button type="button" className="btn-secondary" onClick={() => show('settings')}>What you share here</button>}
      </div>
    </Sheet>
  );
}

/* ── comments ── */
function CommentsSheet({ open, onClose, item, onCount }) {
  const { room, o } = useRoom();
  const [list, setList] = useState(null);
  const [draft, setDraft] = useState('');
  const { busy, wrong, send, setWrong } = useSend();
  const end = useRef(null);
  const load = async () => {
    const got = (await room.comments(item)).comments || [];
    setList(got);
    onCount?.(got.length);
    return got;
  };
  useEffect(() => { load().catch((e) => { setWrong(e.message || 'Could not load the comments'); setList([]); }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const post = () => {
    const body = draft.trim();
    if (!body || busy) return;
    send(async () => { await room.addComment(item, body); setDraft(''); await load(); end.current?.scrollIntoView({ block: 'end' }); });
  };
  return (
    <Sheet open={open} onClose={onClose} title="Comments" sub={`${item.clientId === o.you ? 'Your' : `${firstName(item.name)}’s`} ${item.kind === 'pr' ? 'record' : 'workout'}`}
      footer={(
        <form className="cm-write" onSubmit={(e) => { e.preventDefault(); post(); }}>
          <input className="input cm-input" value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={500} placeholder="Write a comment" aria-label="Write a comment" autoComplete="off" />
          <Button type="submit" loading={busy} disabled={!draft.trim()}>Post</Button>
        </form>
      )}>
      <div className="cm-form">
        {list === null ? <Skeleton lines={4} /> : list.length === 0 && !wrong ? <p className="pg-hint">No comments yet.</p> : (
          <ul className="cm-comments">
            {list.map((c) => (
              <li key={c.id}>
                <Avatar name={c.authorName} size={34} />
                <div><p><b>{c.clientId === o.you ? 'You' : c.authorName}</b><small>{ago(c.createdAt)}</small></p><p>{c.body}</p></div>
                {(c.clientId === o.you || o.can?.moderate) && <button type="button" className="cm-x" aria-label="Delete this comment" disabled={busy} onClick={() => send(async () => { await room.removeComment(c.id); await load(); })}><Icon name="plus" size={16} strokeWidth={2} /></button>}
              </li>
            ))}
          </ul>
        )}
        <Wrong>{wrong}</Wrong>
        <i ref={end} />
      </div>
    </Sheet>
  );
}

/* ── share one of your workouts ── */
function ShareSheet({ open, onClose, onDone }) {
  const { room, o, say } = useRoom();
  const mine = useFetch(room.shareable, [room]);
  const [audience, setAudience] = useState('everyone');
  const [records, setRecords] = useState(true);
  const [going, setGoing] = useState(null);
  const { wrong, send } = useSend();
  const list = mine.data?.workouts || [];
  const share = async (w) => {
    setGoing(w.id);
    const r = await send(async () => { await room.share(w.id, { audience, records }); return true; });
    setGoing(null);
    if (!r) return;
    say(`Shared with ${o.name}`);
    onDone?.();
    onClose();
  };
  return (
    <Sheet open={open} onClose={onClose} title="Share a workout" sub={o.name}>
      <div className="cm-form">
        {room.kind === 'gym'
          ? <Choice label="Who sees it" options={[{ value: 'everyone', label: 'Everyone in the gym' }, { value: 'followers', label: 'My followers' }]} value={audience} onChange={setAudience} />
          : <Toggle on={records} label="Include records" hint="Records set in the workout get their own post." onChange={setRecords} />}
        <Wrong>{wrong}</Wrong>
        {mine.loading && !mine.data ? <Skeleton lines={6} /> : mine.error ? <Wrong>{mine.error.message}</Wrong> : list.length === 0 ? (
          <p className="pg-hint">You have no finished workouts to share yet.</p>
        ) : (
          <ul className="cm-mine">
            {list.map((w) => {
              const done = w.sharedHere;
              return (
                <li key={w.id}>
                  <span><b>{w.name}</b><small>{[dateShort(w.date), w.exerciseCount && plural(w.exerciseCount, 'exercise'), w.durationMin && plural(w.durationMin, 'min', 'min')].filter(Boolean).join(' · ')}</small></span>
                  <button type="button" className="cm-in" disabled={done || !!going} aria-label={`${done ? 'Shared' : 'Share'} ${w.name}, ${dateShort(w.date)}`} onClick={() => share(w)}>{done ? 'Shared' : going === w.id ? 'Sharing…' : 'Share'}</button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Sheet>
  );
}

const ALL = {
  plan: PlanSheet, planned: PlannedSheet, duel: DuelSheet, challenge: ChallengeSheet, goal: GoalSheet, member: MemberSheet, comments: CommentsSheet, share: ShareSheet, settings: SettingsSheet,
};
export default function Sheets({ sheet, open, onClose }) {
  const One = ALL[sheet.kind];
  return One ? <One {...sheet.props} open={open} onClose={onClose} /> : null;
}
