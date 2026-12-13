/**
 * CLASSES -- the gym's week of classes, its weekly timetable and the kinds
 * of class it runs. Anyone with bookings.manage or classes.manage sees the
 * week and opens a class to book members; classes.manage (and the owner)
 * changes the timetable. GET/POST /api/classes/* decide every permission.
 */
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { PageHeader, Spinner, ErrorState, Empty, Toast, Seg, useConfirm } from '../../components/UI.jsx';
import { usePortal, Forbidden, Notice } from './portal.jsx';
import {
  WEEKDAYS, ClassDot, addDays, dayLabel, durationLabel, errText, relativeDay, seatsText, timeLabel,
} from '../../components/classes/classShared.jsx';
import { ScheduleModal, SessionModal, TypeModal } from './ClassForms.jsx';
import { classBranches } from './branchBits.jsx';

const TABS = [{ value: 'week', label: 'Week' }, { value: 'timetable', label: 'Timetable' }, { value: 'types', label: 'Class types' }];

export default function Classes() {
  const portal = usePortal();
  const allowed = portal.can('bookings.manage', 'classes.manage');
  const [params, setParams] = useSearchParams();
  const tab = TABS.some((t) => t.value === params.get('tab')) ? params.get('tab') : 'week';
  const [toast, setToast] = useState('');
  if (!allowed) return <Forbidden what="classes" />;
  const setTab = (v) => setParams(v === 'week' ? {} : { tab: v }, { replace: true });
  return (
    <div className="grid gap-5">
      <Toast message={toast} onDone={() => setToast('')} />
      <PageHeader title="Classes" sub="Group classes and personal training members can book" />
      <Seg options={TABS} value={tab} onChange={setTab} />
      {tab === 'week' && <WeekView onToast={setToast} onSetUp={() => setTab('types')} />}
      {tab === 'timetable' && <TimetableView onToast={setToast} onSetUp={() => setTab('types')} />}
      {tab === 'types' && <TypesView onToast={setToast} />}
    </div>
  );
}

/* ─────────────── week ─────────────── */

function WeekView({ onToast, onSetUp }) {
  const nav = useNavigate();
  const [from, setFrom] = useState(null);
  const [coach, setCoach] = useState('');
  const [branch, setBranch] = useState('');
  const [adding, setAdding] = useState(false);
  const { data, loading, error, reload } = useFetch(() => {
    const qs = new URLSearchParams({ ...(from ? { from, to: addDays(from, 6) } : {}), ...(branch ? { branchId: branch } : {}) }).toString();
    return api(`/classes/overview${qs ? `?${qs}` : ''}`);
  }, [from, branch]);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <Spinner />;
  const days = Array.from({ length: 7 }, (_, i) => addDays(data.from, i));
  const sessions = data.sessions.filter((s) => !coach || s.trainerId === coach);
  const activeTypes = data.classTypes.filter((t) => t.status === 'ACTIVE');

  if (!data.classTypes.length) {
    return (
      <Empty icon="calendar" title="No classes yet"
        hint={data.canManage ? 'Start by adding the kinds of class you run, like Spin or Yoga. Then put them on the timetable.' : 'The gym owner has not set up any classes yet.'}
        action={data.canManage && <button className="btn-primary" onClick={onSetUp}>Add a class type</button>} />
    );
  }

  return (
    <div className="grid gap-4">
      <div className="flex items-center gap-2 flex-wrap">
        <button className="btn-secondary btn-sm" onClick={() => setFrom(addDays(data.from, -7))} aria-label="Previous week">Previous</button>
        <span className="font-semibold">{dayLabel(data.from)} – {dayLabel(data.to)}</span>
        <button className="btn-secondary btn-sm" onClick={() => setFrom(addDays(data.from, 7))} aria-label="Next week">Next</button>
        {from && <button className="btn-ghost btn-sm" onClick={() => setFrom(null)}>Back to today</button>}
        <span className="flex-1" />
        {data.branches.length > 1 && (
          <select className="input" style={{ width: 'auto' }} value={branch} onChange={(e) => setBranch(e.target.value)} aria-label="Filter by branch">
            <option value="">All branches</option>
            {data.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        )}
        {data.coaches.length > 1 && (
          <select className="input" style={{ width: 'auto' }} value={coach} onChange={(e) => setCoach(e.target.value)} aria-label="Filter by coach">
            <option value="">All coaches</option>
            {data.coaches.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        )}
        {data.canManage && activeTypes.length > 0 && <button className="btn-primary btn-sm" onClick={() => setAdding(true)}>Add a class</button>}
      </div>
      {loading && <p className="t-sub text-sm" role="status">Loading…</p>}
      <div className="grid gap-3">
        {days.map((d) => {
          const list = sessions.filter((s) => s.date === d);
          return (
            <section key={d} className="card p-3" aria-label={dayLabel(d)}>
              <h2 className="t-card mb-2">{relativeDay(d, data.today)}{d === data.today || d === addDays(data.today, 1) ? <span className="t-sub font-normal"> · {dayLabel(d)}</span> : null}</h2>
              {!list.length ? <p className="t-sub text-sm">No classes.</p> : (
                <div className="mp-list">
                  {list.map((s) => <SessionRow key={s.id} s={s} onOpen={() => nav(`/manager/classes/sessions/${s.id}`)} />)}
                </div>
              )}
            </section>
          );
        })}
      </div>
      {adding && (
        <SessionModal classTypes={data.classTypes} coaches={data.coaches} {...classBranches(data)} defaultDate={data.from < data.today ? data.today : data.from}
          onClose={() => setAdding(false)} onDone={(s) => { setAdding(false); onToast('Class added'); nav(`/manager/classes/sessions/${s.id}`); }} />
      )}
    </div>
  );
}

export function SessionRow({ s, onOpen }) {
  const cancelled = s.status === 'CANCELLED';
  return (
    <button className="mp-row text-left w-full" onClick={onOpen} style={cancelled ? { opacity: 0.7 } : undefined}>
      <span className="tabular-nums font-semibold shrink-0" style={{ minWidth: 72, whiteSpace: 'nowrap' }}>{timeLabel(s.time)}</span>
      <span className="mp-row-main">
        <span className="mp-row-title flex items-center gap-2 flex-wrap">
          <ClassDot color={s.color} />
          <span className="truncate" style={cancelled ? { textDecoration: 'line-through' } : undefined}>{s.name}</span>
          {s.kind === 'PT' && <span className="badge badge-plain">1:1</span>}
          {cancelled && <span className="badge badge-bad">Cancelled</span>}
        </span>
        <span className="mp-row-sub block truncate">
          {durationLabel(s.durationMin)}{s.trainerName ? ` · ${s.trainerName}` : ''}{s.branchName ? ` · ${s.branchName}` : ''}
        </span>
      </span>
      {!cancelled && (
        <span className="text-right shrink-0">
          <span className="block font-semibold tabular-nums">{s.booked}/{s.capacity}</span>
          <span className="mp-row-sub">{s.waitlisted ? `${s.waitlisted} waiting` : seatsText(s).startsWith('Full') ? 'full' : 'booked'}</span>
        </span>
      )}
    </button>
  );
}

/* ─────────────── timetable ─────────────── */

function TimetableView({ onToast, onSetUp }) {
  const { data, loading, error, reload } = useFetch(() => api('/classes/schedules'), []);
  const [editing, setEditing] = useState(null); // 'new' | schedule
  const [kept, setKept] = useState(null);
  const [problem, setProblem] = useState('');
  const [confirm, dialog] = useConfirm();
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <Spinner />;
  const canManage = data.canManage;

  const end = async (s) => {
    const ok = await confirm({
      title: `End ${s.className} on ${WEEKDAYS[s.weekday]}s?`,
      body: 'No more of these classes are added. Future classes nobody has booked are removed; classes members already booked stay, and you will see them listed.',
      confirmLabel: 'End it',
    });
    if (!ok) return;
    try {
      const out = await api(`/classes/schedules/${s.id}/end`, { method: 'POST', body: JSON.stringify({}) });
      setKept(out.kept.length ? { what: `${s.className} has ended.`, list: out.kept } : null);
      onToast('Timetable entry ended');
      reload({ silent: true });
    } catch (e) { setProblem(errText(e)); }
  };

  const byDay = [1, 2, 3, 4, 5, 6, 0].map((d) => ({ d, items: data.schedules.filter((s) => s.weekday === d) })).filter((g) => g.items.length);
  return (
    <div className="grid gap-4">
      {dialog}
      <div className="flex items-center gap-2 flex-wrap">
        <p className="t-sub text-sm flex-1">Classes that repeat every week. Members can book them as soon as booking opens.</p>
        {canManage && data.classTypes.length > 0 && <button className="btn-primary btn-sm" onClick={() => setEditing('new')}>Add to timetable</button>}
      </div>
      {problem && <Notice tone="bad" onClose={() => setProblem('')}>{problem}</Notice>}
      {kept && (
        <Notice tone="warn" onClose={() => setKept(null)}>
          {kept.what} {kept.list.length} class{kept.list.length === 1 ? ' that members have' : 'es that members have'} already booked kept {kept.list.length === 1 ? 'its' : 'their'} original time:
          <ul className="mt-1">{kept.list.map((k) => <li key={k.id}>{dayLabel(k.date)}, {timeLabel(k.time)} · {k.booked} booked</li>)}</ul>
          Edit or cancel {kept.list.length === 1 ? 'it' : 'them'} on the Week tab if needed.
        </Notice>
      )}
      {!data.schedules.length ? (
        !data.classTypes.length ? (
          <Empty icon="calendar" title="No classes yet" hint={canManage ? 'Add a class type first, then put it on the timetable.' : 'The gym owner has not set up any classes yet.'}
            action={canManage && <button className="btn-primary" onClick={onSetUp}>Add a class type</button>} />
        ) : (
          <Empty icon="calendar" title="Nothing on the timetable" hint={canManage ? 'Add your weekly classes. Each week\'s classes are created automatically.' : 'No weekly classes yet.'}
            action={canManage && <button className="btn-primary" onClick={() => setEditing('new')}>Add to timetable</button>} />
        )
      ) : byDay.map((g) => (
        <section key={g.d} className="card p-3" aria-label={WEEKDAYS[g.d]}>
          <h2 className="t-card mb-2">{WEEKDAYS[g.d]}</h2>
          <div className="mp-list">
            {g.items.map((s) => (
              <div key={s.id} className="mp-row">
                <span className="tabular-nums font-semibold shrink-0" style={{ minWidth: 72, whiteSpace: 'nowrap' }}>{timeLabel(s.startTime)}</span>
                <span className="mp-row-main">
                  <span className="mp-row-title flex items-center gap-2"><ClassDot color={s.color} /><span className="truncate">{s.className}</span></span>
                  <span className="mp-row-sub block truncate">
                    {durationLabel(s.durationMin)} · {s.capacity} places{s.waitlistCapacity ? ` + ${s.waitlistCapacity} waitlist` : ''}
                    {s.trainerName ? ` · ${s.trainerName}` : ''}{s.branchName ? ` · ${s.branchName}` : ''}
                    {s.validUntil ? ` · until ${dayLabel(s.validUntil)}` : ''}
                  </span>
                </span>
                {canManage && (
                  <span className="flex gap-1 shrink-0">
                    <button className="btn-ghost btn-sm" onClick={() => setEditing(s)} aria-label={`Edit ${s.className} on ${WEEKDAYS[s.weekday]}`}>Edit</button>
                    <button className="btn-ghost btn-sm" onClick={() => end(s)} aria-label={`End ${s.className} on ${WEEKDAYS[s.weekday]}`}>End</button>
                  </span>
                )}
              </div>
            ))}
          </div>
        </section>
      ))}
      {editing && (
        <ScheduleModal schedule={editing === 'new' ? null : editing} classTypes={data.classTypes} coaches={data.coaches} {...classBranches(data)}
          onClose={() => setEditing(null)}
          onDone={(out) => {
            const wasNew = editing === 'new';
            setEditing(null);
            setKept(out.kept?.length ? { what: 'Saved.', list: out.kept } : null);
            onToast(wasNew ? 'Added to the timetable' : 'Timetable updated');
            reload({ silent: true });
          }} />
      )}
    </div>
  );
}

/* ─────────────── class types ─────────────── */

function TypesView({ onToast }) {
  const { data, loading, error, reload } = useFetch(() => api('/classes/types'), []);
  const [editing, setEditing] = useState(null); // 'new' | type
  const [problem, setProblem] = useState('');
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <Spinner />;
  const canManage = data.canManage;
  const active = data.classTypes.filter((t) => t.status === 'ACTIVE');
  const archived = data.classTypes.filter((t) => t.status === 'ARCHIVED');
  const setStatus = async (t, status) => {
    setProblem('');
    try {
      await api(`/classes/types/${t.id}/status`, { method: 'POST', body: JSON.stringify({ status }) });
      onToast(status === 'ARCHIVED' ? 'Class archived' : 'Class restored');
      reload({ silent: true });
    } catch (e) { setProblem(errText(e)); }
  };
  const list = (items) => (
    <div className="card p-3 mp-list">
      {items.map((t) => (
        <div key={t.id} className="mp-row">
          <span className="mp-row-main">
            <span className="mp-row-title flex items-center gap-2 flex-wrap">
              <ClassDot color={t.color} /><span className="truncate">{t.name}</span>
              {t.category && <span className="badge badge-plain">{t.category}</span>}
            </span>
            <span className="mp-row-sub block truncate">{durationLabel(t.defaultDurationMin)} · {t.defaultCapacity} places{t.description ? ` · ${t.description}` : ''}</span>
          </span>
          {canManage && (
            <span className="flex gap-1 shrink-0">
              {t.status === 'ACTIVE' && <button className="btn-ghost btn-sm" onClick={() => setEditing(t)} aria-label={`Edit ${t.name}`}>Edit</button>}
              <button className="btn-ghost btn-sm" onClick={() => setStatus(t, t.status === 'ACTIVE' ? 'ARCHIVED' : 'ACTIVE')} aria-label={`${t.status === 'ACTIVE' ? 'Archive' : 'Restore'} ${t.name}`}>
                {t.status === 'ACTIVE' ? 'Archive' : 'Restore'}
              </button>
            </span>
          )}
        </div>
      ))}
    </div>
  );
  return (
    <div className="grid gap-4">
      <div className="flex items-center gap-2 flex-wrap">
        <p className="t-sub text-sm flex-1">The kinds of class you run. Each has a usual length and number of places, which you can change per timetable entry.</p>
        {canManage && <button className="btn-primary btn-sm" onClick={() => setEditing('new')}>New class type</button>}
      </div>
      {problem && <Notice tone="bad" onClose={() => setProblem('')}>{problem}</Notice>}
      {!active.length && !archived.length ? (
        <Empty icon="calendar" title="No class types yet" hint={canManage ? 'Add Spin, Yoga, HIIT or anything else you run.' : 'The gym owner has not added any classes yet.'}
          action={canManage && <button className="btn-primary" onClick={() => setEditing('new')}>New class type</button>} />
      ) : (
        <>
          {active.length > 0 && list(active)}
          {archived.length > 0 && <div className="grid gap-2"><h2 className="t-card">Archived</h2>{list(archived)}</div>}
        </>
      )}
      {editing && (
        <TypeModal type={editing === 'new' ? null : editing} onClose={() => setEditing(null)}
          onDone={(_, msg) => { setEditing(null); onToast(msg); reload({ silent: true }); }} />
      )}
    </div>
  );
}
