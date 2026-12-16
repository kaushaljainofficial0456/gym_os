/**
 * MEMBER: CLASSES -- browse the next two weeks of classes at my gym, book a
 * place or join the waitlist, cancel, and see my bookings.
 *
 * Whether I can book (membership, documents to sign, the booking window,
 * places left) is decided by the server, which also says why not; this
 * page shows it. Members of no gym get a plain explanation.
 */
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Card, PageHeader, ErrorState, Empty, Spinner, Seg, Toast, Modal, Button } from '../../components/UI.jsx';
import {
  BookingBadge, ClassDot, addDays, cutoffLabel, dayLabel, durationLabel, errText, relativeDay, seatsText, timeLabel,
} from '../../components/classes/classShared.jsx';

export default function Classes() {
  const [tab, setTab] = useState('book');
  const [toast, setToast] = useState('');
  const browse = useFetch(() => api('/classes/mine/sessions'), []);
  const mine = useFetch(() => (browse.data?.enabled ? api('/classes/mine/bookings') : Promise.resolve(null)), [!!browse.data?.enabled]);
  const refresh = () => { browse.reload({ silent: true }); mine.reload({ silent: true }); };

  if (browse.error) return <ErrorState error={browse.error} onRetry={browse.reload} />;
  if (browse.loading && !browse.data) return <div className="py-16 grid place-items-center"><Spinner /></div>;
  const data = browse.data;
  if (!data.enabled) {
    return (
      <div className="space-y-6 max-w-2xl">
        <PageHeader title="Classes" sub="Book classes at your gym" />
        <Empty icon="calendar" title={data.reason === 'no_gym' ? 'No gym classes' : 'Classes are not available yet'}
          hint={data.reason === 'no_gym' ? 'Classes appear here when you train with a gym that runs them.' : 'Your gym has not added you as a member yet. Ask the front desk if you think this is wrong.'} />
      </div>
    );
  }
  const upcoming = mine.data?.upcoming || [];
  return (
    <div className="space-y-5 max-w-2xl">
      <Toast message={toast} onDone={() => setToast('')} />
      <PageHeader title="Classes" sub={upcoming.length ? `${upcoming.length} coming up` : 'Book classes at your gym'} />
      <Seg value={tab} onChange={setTab} options={[{ value: 'book', label: 'Book a class' }, { value: 'mine', label: `My bookings${upcoming.length ? ` (${upcoming.length})` : ''}` }]} />
      {tab === 'book'
        ? <Browse data={data} onChanged={(msg) => { setToast(msg); refresh(); }} />
        : <MyBookings fetch={mine} onChanged={(msg) => { setToast(msg); refresh(); }} />}
    </div>
  );
}

/* ─────────────── browse and book ─────────────── */

function Browse({ data, onChanged }) {
  const days = useMemo(() => Array.from({ length: 14 }, (_, i) => addDays(data.from, i)), [data.from]);
  const firstWithClasses = days.find((d) => data.sessions.some((s) => s.date === d)) || days[0];
  const [day, setDay] = useState(firstWithClasses);
  const [type, setType] = useState('');
  const [branch, setBranch] = useState('');
  const [busy, setBusy] = useState(null);
  const [problem, setProblem] = useState(null);
  const [cancelling, setCancelling] = useState(null);
  const shown = (s) => (!type || s.classTypeId === type) && (!branch || s.branchId === branch);
  const list = data.sessions.filter((s) => s.date === day && shown(s));
  const counts = Object.fromEntries(days.map((d) => [d, data.sessions.filter((s) => s.date === d && shown(s)).length]));

  const book = async (s) => {
    setBusy(s.id); setProblem(null);
    try {
      const out = await api(`/classes/mine/sessions/${s.id}/book`, { method: 'POST' });
      onChanged(out.booking.status === 'WAITLISTED' ? `You're on the waitlist (#${out.position})` : `Booked: ${s.name}, ${relativeDay(s.date, data.today)} at ${timeLabel(s.time)}`);
    } catch (e) { setProblem({ id: s.id, text: errText(e), reasons: e?.data?.reasons || [] }); }
    setBusy(null);
  };

  if (!data.sessions.length) {
    return <Empty icon="calendar" title="No classes in the next two weeks" hint="When your gym adds classes, you can book them here." />;
  }
  return (
    <div className="space-y-4">
      <div className="flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Choose a day">
        {days.map((d) => (
          <button key={d} onClick={() => setDay(d)} aria-pressed={d === day}
            className={d === day ? 'btn-primary btn-sm shrink-0' : 'btn-secondary btn-sm shrink-0'} style={{ minWidth: 72 }}>
            <span className="block">{d === data.today ? 'Today' : dayLabel(d).split(' ').slice(0, 2).join(' ')}</span>
            <span className="block text-xs" style={{ opacity: 0.8 }}>{counts[d] ? `${counts[d]} class${counts[d] === 1 ? '' : 'es'}` : '—'}</span>
          </button>
        ))}
      </div>
      {data.branches?.length > 1 && (
        <select className="input" value={branch} onChange={(e) => setBranch(e.target.value)} aria-label="Filter by branch">
          <option value="">All branches</option>
          {data.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
      )}
      {data.classTypes.length > 1 && (
        <select className="input" value={type} onChange={(e) => setType(e.target.value)} aria-label="Filter by class">
          <option value="">All classes</option>
          {data.classTypes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      )}
      <h2 className="t-micro">{relativeDay(day, data.today)}{day === data.today || day === addDays(data.today, 1) ? ` · ${dayLabel(day)}` : ''}</h2>
      {!list.length ? <p className="t-sub text-sm">No classes on this day.</p> : list.map((s) => (
        <Card key={s.id}>
          <div className="flex items-start gap-3">
            <div className="tabular-nums font-semibold shrink-0" style={{ minWidth: 64, whiteSpace: 'nowrap' }}>{timeLabel(s.time)}</div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <ClassDot color={s.color} /><span className="font-semibold">{s.name}</span>
                {s.kind === 'PT' && <span className="badge badge-plain">1:1</span>}
                {s.myBooking && <BookingBadge status={s.myBooking.status} position={s.myBooking.position} />}
              </div>
              <div className="t-sub text-sm mt-0.5">
                {durationLabel(s.durationMin)}{s.trainerName ? ` · ${s.trainerName}` : ''}{s.branchName ? ` · ${s.branchName}` : ''} · {seatsText(s)}
              </div>
              {s.description && <div className="t-sub text-sm mt-1">{s.description}</div>}
              {s.notes && <div className="text-sm mt-1">{s.notes}</div>}
              {!s.myBooking && s.blocked && <Blocked blocked={s.blocked} />}
              {problem?.id === s.id && <p className="text-sm mt-2" role="alert" style={{ color: 'var(--bad)' }}>{problem.text}</p>}
            </div>
            <div className="shrink-0">
              {s.myBooking ? (s.myBooking.canCancel && (
                <button className="btn-ghost btn-sm" onClick={() => setCancelling({ booking: s.myBooking, session: s })}>
                  {s.myBooking.status === 'WAITLISTED' ? 'Leave waitlist' : 'Cancel'}
                </button>
              )) : s.canBook ? (
                <Button size="sm" variant={s.action === 'WAITLIST' ? 'secondary' : 'primary'} loading={busy === s.id} disabled={!!busy} onClick={() => book(s)}
                  aria-label={`${s.action === 'WAITLIST' ? 'Join the waitlist for' : 'Book'} ${s.name} at ${timeLabel(s.time)}`}>
                  {s.action === 'WAITLIST' ? 'Join waitlist' : 'Book'}
                </Button>
              ) : null}
            </div>
          </div>
        </Card>
      ))}
      {cancelling && <CancelModal booking={cancelling.booking} session={cancelling.session} today={data.today} onClose={() => setCancelling(null)} onDone={(msg) => { setCancelling(null); onChanged(msg); }} />}
    </div>
  );
}

/** Why I can't book this one, and what to do about it. */
function Blocked({ blocked }) {
  const docs = blocked.reasons?.find((r) => r.code === 'DOCUMENTS_PENDING')?.documents || [];
  const code = blocked.code || '';
  const membershipIssue = code === 'NO_MEMBERSHIP' || code === 'PAYMENT_PENDING' || code.startsWith('MEMBERSHIP_');
  // Multi-location: the class is at a branch the membership does not cover.
  const branchIssue = code === 'BRANCH_NOT_INCLUDED';
  return (
    <div className="text-sm mt-2 t-sub">
      {blocked.message}
      {docs.length > 0 && (
        <span> {docs.map((d, i) => (
          <span key={d.documentId}>{i ? ', ' : ''}<Link to={`/app/client/documents/${d.documentId}`} style={{ color: 'var(--accent)' }}>Sign {d.title}</Link></span>
        ))}</span>
      )}
      {membershipIssue && <span> <Link to="/app/client/membership" style={{ color: 'var(--accent)' }}>See membership</Link></span>}
      {branchIssue && <span> <Link to="/app/client/membership" style={{ color: 'var(--accent)' }}>See where you can train</Link></span>}
    </div>
  );
}

/* ─────────────── my bookings ─────────────── */

function MyBookings({ fetch, onChanged }) {
  const { data, loading, error, reload } = fetch;
  const [cancelling, setCancelling] = useState(null);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <Spinner />;
  if (!data.upcoming.length && !data.history.length) {
    return <Empty icon="calendar" title="No bookings yet" hint="Classes you book appear here." />;
  }
  return (
    <div className="space-y-4">
      {data.upcoming.length ? (
        <section className="space-y-3" aria-label="Coming up">
          <h2 className="t-micro">Coming up</h2>
          {data.upcoming.map((b) => (
            <Card key={b.id}>
              <div className="flex items-center gap-3">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap"><ClassDot color={b.session.color} /><span className="font-semibold">{b.session.name}</span><BookingBadge status={b.status} position={b.position} /></div>
                  <div className="t-sub text-sm mt-0.5">{dayLabel(b.session.date)}, {timeLabel(b.session.time)}{b.session.trainerName ? ` · ${b.session.trainerName}` : ''}{b.session.branchName ? ` · ${b.session.branchName}` : ''}</div>
                </div>
                {b.canCancel && <button className="btn-ghost btn-sm" onClick={() => setCancelling(b)}>{b.status === 'WAITLISTED' ? 'Leave waitlist' : 'Cancel'}</button>}
              </div>
            </Card>
          ))}
        </section>
      ) : <p className="t-sub text-sm">Nothing booked right now.</p>}
      {data.history.length > 0 && (
        <Card>
          <details>
            <summary className="text-sm cursor-pointer" style={{ color: 'var(--accent)' }}>Past and cancelled ({data.history.length})</summary>
            <ul className="grid gap-2 mt-3 text-sm">
              {data.history.map((b) => (
                <li key={b.id} className="flex items-center gap-2 flex-wrap">
                  <span className="min-w-0 truncate">{b.session.name}</span>
                  <BookingBadge status={b.status} />
                  <span className="t-sub flex-1">{dayLabel(b.session.date)}, {timeLabel(b.session.time)}{b.session.status === 'CANCELLED' ? ' · class cancelled by the gym' : ''}</span>
                </li>
              ))}
            </ul>
          </details>
        </Card>
      )}
      {cancelling && <CancelModal booking={cancelling} session={{ ...cancelling.session, cancelCutoffAt: cancelling.cancelCutoffAt }} onClose={() => setCancelling(null)} onDone={(msg) => { setCancelling(null); onChanged(msg); }} />}
    </div>
  );
}

function CancelModal({ booking, session, onClose, onDone }) {
  const waitlisted = booking.status === 'WAITLISTED';
  const cutoffAt = session.cancelCutoffAt ? Date.parse(session.cancelCutoffAt) : Date.parse(session.startsAt) - (session.cancelCutoffMin || 0) * 60_000;
  const late = !waitlisted && Date.now() >= cutoffAt;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const go = async () => {
    setBusy(true); setProblem('');
    try {
      const out = await api(`/classes/mine/bookings/${booking.id}/cancel`, { method: 'POST' });
      onDone(waitlisted ? 'You left the waitlist' : out.late ? 'Booking cancelled (late cancellation)' : 'Booking cancelled');
    } catch (e) { setProblem(errText(e)); setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={waitlisted ? 'Leave the waitlist?' : 'Cancel this booking?'} sub={`${session.name} · ${dayLabel(session.date)}, ${timeLabel(session.time)}`}
      footer={<div className="flex gap-2 justify-end"><button className="btn-secondary" onClick={onClose} disabled={busy}>Keep it</button><Button variant="danger" loading={busy} onClick={go}>{waitlisted ? 'Leave waitlist' : 'Cancel booking'}</Button></div>}>
      <div className="grid gap-2">
        {late
          ? <p className="text-sm">It is less than {cutoffLabel(session.cancelCutoffMin ?? Math.round((Date.parse(session.startsAt) - cutoffAt) / 60_000))} before the class, so this counts as a <strong>late cancellation</strong>.</p>
          : <p className="t-sub text-sm">{waitlisted ? 'You lose your place in the queue.' : 'Your place goes to the next person waiting.'}</p>}
        {problem && <p className="text-sm" role="alert" style={{ color: 'var(--bad)' }}>{problem}</p>}
      </div>
    </Modal>
  );
}
