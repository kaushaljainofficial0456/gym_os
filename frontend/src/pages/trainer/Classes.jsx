/**
 * COACH: MY CLASSES -- the classes I teach this week and next, who is
 * booked, and attendance. Only the coach's own classes: the server
 * (GET /api/classes/trainer/*) scopes every request to them, and refuses
 * a roster or a mark for anyone else's class.
 */
import { useState } from 'react';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { PageHeader, Spinner, ErrorState, Empty, Modal } from '../../components/UI.jsx';
import { ClassDot, addDays, dayLabel, durationLabel, errText, relativeDay, seatsText, timeLabel } from '../../components/classes/classShared.jsx';
import Roster from '../../components/classes/Roster.jsx';

export default function TrainerClasses() {
  const [from, setFrom] = useState(null);
  const { data, loading, error, reload } = useFetch(
    () => api(`/classes/trainer/sessions${from ? `?from=${from}&to=${addDays(from, 13)}` : ''}`),
    [from],
  );
  const [open, setOpen] = useState(null);

  if (error?.status === 404 || error?.data?.code === 'no_gym') {
    return (
      <div className="grid gap-5">
        <PageHeader title="My classes" />
        <Empty icon="calendar" title="Classes are for gyms" hint="When you coach at a gym that runs classes, the ones you teach appear here." />
      </div>
    );
  }
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <div className="py-16 grid place-items-center"><Spinner /></div>;

  const dates = [...new Set(data.sessions.map((s) => s.date))];
  return (
    <div className="grid gap-5">
      <PageHeader title="My classes" sub={`${dayLabel(data.from)} – ${dayLabel(data.to)}`}
        right={(
          <div className="flex gap-2">
            <button className="btn-secondary btn-sm" onClick={() => setFrom(addDays(data.from, -14))} aria-label="Earlier">Earlier</button>
            {from && <button className="btn-ghost btn-sm" onClick={() => setFrom(null)}>Today</button>}
            <button className="btn-secondary btn-sm" onClick={() => setFrom(addDays(data.from, 14))} aria-label="Later">Later</button>
          </div>
        )} />
      {!data.sessions.length ? (
        <Empty icon="calendar" title="No classes to teach" hint="Classes the gym assigns to you appear here, with who has booked." />
      ) : dates.map((d) => (
        <section key={d} className="card p-3" aria-label={dayLabel(d)}>
          <h2 className="t-card mb-2">{relativeDay(d, data.today)}</h2>
          {/* Utility classes, not the portal's mp-* ones: manager.css only
              loads with the Manager Portal, never in the coach's workspace. */}
          <div className="grid gap-1">
            {data.sessions.filter((s) => s.date === d).map((s) => (
              <button key={s.id} className="flex items-center gap-3 text-left w-full rounded-xl px-2 py-2" onClick={() => setOpen(s)} style={s.status === 'CANCELLED' ? { opacity: 0.7 } : undefined}>
                <span className="tabular-nums font-semibold shrink-0" style={{ minWidth: 72, whiteSpace: 'nowrap' }}>{timeLabel(s.time)}</span>
                <span className="flex-1 min-w-0">
                  <span className="flex items-center gap-2 flex-wrap font-semibold">
                    <ClassDot color={s.color} /><span className="truncate">{s.name}</span>
                    {s.kind === 'PT' && <span className="badge badge-plain">1:1</span>}
                    {s.status === 'CANCELLED' && <span className="badge badge-bad">Cancelled</span>}
                  </span>
                  <span className="t-sub text-xs block truncate">{durationLabel(s.durationMin)}{s.branchName ? ` · ${s.branchName}` : ''} · {seatsText(s)}</span>
                </span>
                <span className="font-semibold tabular-nums shrink-0">{s.booked}/{s.capacity}</span>
              </button>
            ))}
          </div>
        </section>
      ))}
      {open && <RosterModal session={open} onClose={() => { setOpen(null); reload({ silent: true }); }} />}
    </div>
  );
}

function RosterModal({ session, onClose }) {
  const { data, loading, error, reload } = useFetch(() => api(`/classes/trainer/sessions/${session.id}`), [session.id]);
  const [busyId, setBusyId] = useState(null);
  const [problem, setProblem] = useState('');
  const mark = async (b, status) => {
    setBusyId(b.id); setProblem('');
    try {
      await api(`/classes/trainer/bookings/${b.id}/attendance`, { method: 'POST', body: JSON.stringify({ status }) });
      await reload({ silent: true });
    } catch (e) { setProblem(errText(e)); }
    setBusyId(null);
  };
  return (
    <Modal open wide onClose={onClose} title={session.name} sub={`${dayLabel(session.date)} · ${timeLabel(session.time)} · ${durationLabel(session.durationMin)}`}
      footer={<div className="flex justify-end"><button className="btn-secondary" onClick={onClose}>Done</button></div>}>
      {error ? <ErrorState error={error} onRetry={reload} /> : loading && !data ? <Spinner /> : (
        <div className="grid gap-3">
          {data.session.status === 'CANCELLED' && <p className="text-sm" role="status" style={{ color: 'var(--bad)' }}>This class was cancelled{data.session.cancelReason ? `: ${data.session.cancelReason}` : '.'}</p>}
          {problem && <p className="text-sm" role="alert" style={{ color: 'var(--bad)' }}>{problem}</p>}
          <Roster roster={data.roster} waitlist={data.waitlist} cancelled={data.cancelled} live={data.session.status === 'SCHEDULED'} busyId={busyId} onMark={mark} />
          <p className="t-sub text-xs">Attendance opens an hour before the class. Mark a no-show once it has started.</p>
        </div>
      )}
    </Modal>
  );
}
