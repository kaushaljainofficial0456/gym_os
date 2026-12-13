/**
 * ONE CLASS -- who is booked, who is waiting, attendance; book a member in,
 * cancel a booking, edit or cancel the class. bookings.manage covers the
 * front-desk actions, classes.manage editing and cancelling the class; the
 * server (routes/classes.js) checks both again.
 */
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Card, PageHeader, Spinner, ErrorState, Modal, Button, Toast } from '../../components/UI.jsx';
import { usePortal, Forbidden, Notice } from './portal.jsx';
import { ClassDot, cutoffLabel, dayLabel, durationLabel, errText, seatsText, timeLabel } from '../../components/classes/classShared.jsx';
import { useDebounced } from '../../components/documents/docShared.jsx';
import Roster from '../../components/classes/Roster.jsx';
import { SessionModal } from './ClassForms.jsx';
import { classBranches } from './branchBits.jsx';

export default function ClassSession() {
  const { id } = useParams();
  const nav = useNavigate();
  const portal = usePortal();
  const allowed = portal.can('bookings.manage', 'classes.manage');
  const { data, loading, error, reload } = useFetch(() => (allowed ? api(`/classes/sessions/${id}`) : Promise.resolve(null)), [id, allowed]);
  const [dialog, setDialog] = useState(null); // 'book' | 'edit' | 'cancel' | { cancelBooking }
  const [toast, setToast] = useState('');
  const [problem, setProblem] = useState('');
  const [busyId, setBusyId] = useState(null);
  // Coaches and branches for the edit form (only for those who can edit).
  const opts = useFetch(() => (allowed && data?.canManage ? api('/classes/schedules') : Promise.resolve(null)), [allowed, !!data?.canManage]);

  if (!allowed) return <Forbidden what="classes" />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <Spinner />;
  const { session: s, roster, waitlist, cancelled, canBook, canManage } = data;
  const live = s.status === 'SCHEDULED';
  const upcoming = live && Date.parse(s.startsAt) > Date.now();
  const done = (msg) => { setDialog(null); setToast(msg); reload({ silent: true }); };

  const mark = async (b, status) => {
    setBusyId(b.id); setProblem('');
    try {
      await api(`/classes/bookings/${b.id}/attendance`, { method: 'POST', body: JSON.stringify({ status }) });
      await reload({ silent: true });
    } catch (e) { setProblem(errText(e)); }
    setBusyId(null);
  };

  return (
    <div className="grid gap-5">
      <Toast message={toast} onDone={() => setToast('')} />
      <PageHeader eyebrow="Classes" onBack={() => nav('/manager/classes')} title={s.name}
        sub={`${dayLabel(s.date)} · ${timeLabel(s.time)} · ${durationLabel(s.durationMin)}`}
        right={(
          <div className="flex gap-2 flex-wrap">
            {canBook && upcoming && <button className="btn-primary" onClick={() => setDialog('book')}>Book a member</button>}
            {canManage && upcoming && <button className="btn-secondary" onClick={() => setDialog('edit')}>Edit</button>}
            {canManage && upcoming && <Button variant="danger-quiet" onClick={() => setDialog('cancel')}>Cancel class</Button>}
          </div>
        )} />
      {s.status === 'CANCELLED' && <Notice tone="bad">This class was cancelled{s.cancelReason ? `: ${s.cancelReason}` : '.'} Everyone booked was told.</Notice>}
      {problem && <Notice tone="bad" onClose={() => setProblem('')}>{problem}</Notice>}

      <Card>
        <div className="flex items-center gap-2 mb-2"><ClassDot color={s.color} /><span className="mp-section-title" style={{ marginBottom: 0 }}>{s.kind === 'PT' ? 'Personal training' : 'Group class'}</span></div>
        <dl className="grid gap-2 text-sm" style={{ gridTemplateColumns: 'max-content 1fr', columnGap: 16 }}>
          <dt className="t-sub">Places</dt><dd className="font-semibold">{s.booked} booked of {s.capacity}{s.waitlistCapacity ? ` · waitlist ${s.waitlisted} of ${s.waitlistCapacity}` : ''} <span className="t-sub font-normal">({seatsText(s)})</span></dd>
          <dt className="t-sub">Coach</dt><dd>{s.trainerName || 'No coach'}</dd>
          {s.branchName && <><dt className="t-sub">Branch</dt><dd>{s.branchName}</dd></>}
          <dt className="t-sub">Booking</dt><dd>Opens {s.bookingWindowDays} day{s.bookingWindowDays === 1 ? '' : 's'} before · free cancellation until {cutoffLabel(s.cancelCutoffMin)}{s.cancelCutoffMin ? ' before' : ''}</dd>
          {s.scheduleId && <><dt className="t-sub">Repeats</dt><dd>Weekly, from the timetable</dd></>}
          {s.notes && <><dt className="t-sub">Note</dt><dd>{s.notes}</dd></>}
        </dl>
      </Card>

      <Card>
        <Roster roster={roster} waitlist={waitlist} cancelled={cancelled} live={live} busyId={busyId}
          onMark={canBook ? mark : null}
          onCancel={canBook && upcoming ? (b) => setDialog({ cancelBooking: b }) : null}
          memberHref={portal.can('members.view') ? (b) => `/manager/members/${b.clientId}` : null} />
      </Card>

      {dialog === 'book' && <BookMemberModal session={s} onClose={() => setDialog(null)} onDone={done} />}
      {dialog === 'cancel' && <CancelSessionModal session={s} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.cancelBooking && <CancelBookingModal session={s} booking={dialog.cancelBooking} onClose={() => setDialog(null)} onDone={done} />}
      {dialog === 'edit' && (opts.data ? (
        <SessionModal session={s} classTypes={opts.data.classTypes} coaches={opts.data.coaches} {...classBranches(opts.data)}
          onClose={() => setDialog(null)} onDone={() => done('Class updated')} />
      ) : (
        <Modal open onClose={() => setDialog(null)} title="Edit this class">{opts.error ? <p className="field-error">{errText(opts.error)}</p> : <Spinner />}</Modal>
      ))}
    </div>
  );
}

function BookMemberModal({ session, onClose, onDone }) {
  const [q, setQ] = useState('');
  const search = useDebounced(q.trim());
  const { data, loading, error } = useFetch(() => api(`/manager/members?pageSize=20&sort=name${search ? `&q=${encodeURIComponent(search)}` : ''}`), [search]);
  const [busy, setBusy] = useState(null);
  const [problem, setProblem] = useState(null);
  const book = async (m) => {
    setBusy(m.id); setProblem(null);
    try {
      const out = await api(`/classes/sessions/${session.id}/bookings`, { method: 'POST', body: JSON.stringify({ clientId: m.id }) });
      onDone(out.alreadyBooked ? `${m.name} was already booked` : out.booking.status === 'WAITLISTED' ? `${m.name} is on the waitlist (#${out.position})` : `${m.name} is booked`);
    } catch (e) { setProblem({ name: m.name, text: errText(e), reasons: e?.data?.reasons || [] }); setBusy(null); }
  };
  return (
    <Modal open wide onClose={onClose} title="Book a member" sub={`${session.name} · ${dayLabel(session.date)}, ${timeLabel(session.time)}`}
      footer={<div className="flex justify-end"><button className="btn-secondary" onClick={onClose}>Close</button></div>}>
      <div className="grid gap-3">
        <input className="input" type="search" placeholder="Search members" aria-label="Search members" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        {problem && (
          <Notice tone="bad">
            <strong>{problem.name}</strong> can't be booked: {problem.text}
            {problem.reasons.length > 1 && <ul className="mt-1">{problem.reasons.slice(1).map((r) => <li key={r.code}>{r.message}</li>)}</ul>}
          </Notice>
        )}
        {error ? <p className="field-error">{errText(error)}</p> : loading && !data ? <Spinner /> : !data.members.length ? <p className="t-sub text-sm">No members match.</p> : (
          <div className="grid gap-1" style={{ maxHeight: 340, overflowY: 'auto' }} tabIndex={0} aria-label="Members">
            {data.members.map((m) => (
              <div key={m.id} className="mp-row">
                <span className="mp-row-main"><span className="mp-row-title block truncate">{m.name}</span><span className="mp-row-sub block truncate">{m.phone || m.email}</span></span>
                <Button size="sm" variant="secondary" loading={busy === m.id} disabled={!!busy} onClick={() => book(m)} aria-label={`Book ${m.name}`}>Book</Button>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}

function CancelBookingModal({ session, booking, onClose, onDone }) {
  const waitlisted = booking.status === 'WAITLISTED';
  const late = !waitlisted && Date.now() >= Date.parse(session.startsAt) - session.cancelCutoffMin * 60_000;
  const [waive, setWaive] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const save = async () => {
    setBusy(true); setProblem('');
    try {
      const out = await api(`/classes/bookings/${booking.id}/cancel`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() || undefined, waiveLate: waive }) });
      onDone(out.late ? `${booking.memberName}'s booking cancelled (late)` : waitlisted ? `${booking.memberName} removed from the waitlist` : `${booking.memberName}'s booking cancelled`);
    } catch (e) { setProblem(errText(e)); setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={waitlisted ? `Remove ${booking.memberName} from the waitlist?` : `Cancel ${booking.memberName}'s booking?`}
      sub={`${session.name} · ${dayLabel(session.date)}, ${timeLabel(session.time)}`}
      footer={<div className="flex gap-2 justify-end"><button className="btn-secondary" onClick={onClose} disabled={busy}>Keep</button><Button variant="danger" loading={busy} onClick={save}>{waitlisted ? 'Remove' : 'Cancel booking'}</Button></div>}>
      <div className="grid gap-3">
        <p className="t-sub text-sm">The member is told in their app.{!waitlisted && ' Their place goes to the first person on the waitlist.'}</p>
        {late && (
          <label className="flex items-start gap-2 text-sm" style={{ cursor: 'pointer' }}>
            <input type="checkbox" checked={waive} onChange={(e) => setWaive(e.target.checked)} style={{ marginTop: 3 }} />
            <span>Don't count this as a late cancellation<span className="field-hint block">It is inside the {cutoffLabel(session.cancelCutoffMin)} cancellation window.</span></span>
          </label>
        )}
        <label className="field"><span className="field-label">Reason<span style={{ color: 'var(--faint)', fontWeight: 500 }}> · optional</span></span>
          <input className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        {problem && <Notice tone="bad">{problem}</Notice>}
      </div>
    </Modal>
  );
}

function CancelSessionModal({ session, onClose, onDone }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const people = session.booked + session.waitlisted;
  const save = async () => {
    setBusy(true); setProblem('');
    try {
      const out = await api(`/classes/sessions/${session.id}/cancel`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() || undefined }) });
      onDone(out.cancelledBookings ? `Class cancelled. ${out.cancelledBookings} member${out.cancelledBookings === 1 ? ' was' : 's were'} told.` : 'Class cancelled');
    } catch (e) { setProblem(errText(e)); setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title="Cancel this class?" sub={`${session.name} · ${dayLabel(session.date)}, ${timeLabel(session.time)}`}
      footer={<div className="flex gap-2 justify-end"><button className="btn-secondary" onClick={onClose} disabled={busy}>Keep the class</button><Button variant="danger" loading={busy} onClick={save}>Cancel class</Button></div>}>
      <div className="grid gap-3">
        <p className="t-sub text-sm">{people ? `${session.booked} booked and ${session.waitlisted} waiting will have their bookings cancelled and be told in their app.` : 'Nobody has booked yet.'} This cannot be undone.</p>
        <label className="field"><span className="field-label">Reason members will see<span style={{ color: 'var(--faint)', fontWeight: 500 }}> · optional</span></span>
          <input className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Coach unwell" /></label>
        {problem && <Notice tone="bad">{problem}</Notice>}
      </div>
    </Modal>
  );
}
