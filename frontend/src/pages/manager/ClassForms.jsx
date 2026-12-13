/**
 * CLASSES -- the staff forms: a class type, a timetable entry, and a
 * one-off session (or 1:1 personal training). Used by the Classes page and
 * a session's own page. The server validates everything again (shapes in
 * validation/classes.js, rules in services/classes/*); these checks only
 * save a trip.
 */
import { useState } from 'react';
import { api } from '../../api.js';
import { Modal, Button, Seg } from '../../components/UI.jsx';
import { Field, Notice } from './portal.jsx';
import { WEEKDAYS, errText } from '../../components/classes/classShared.jsx';

const WINDOW_OPTIONS = [[1, '1 day before'], [3, '3 days before'], [7, '1 week before'], [14, '2 weeks before'], [30, '30 days before'], [60, '60 days before']];
const CUTOFF_OPTIONS = [[0, 'Any time before it starts'], [60, '1 hour before'], [120, '2 hours before'], [240, '4 hours before'], [720, '12 hours before'], [1440, '24 hours before'], [2880, '48 hours before']];
/** Keep a stored value selectable even if it is not one of the presets. */
const withValue = (opts, v, label) => (opts.some(([x]) => x === v) ? opts : [...opts, [v, label(v)]].sort((a, b) => a[0] - b[0]));

const int = (v) => (v === '' || v == null ? null : Number(v));
const footer = (busy, onClose, onSave, label) => (
  <div className="flex gap-2 justify-end">
    <button className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
    <Button loading={busy} onClick={onSave}>{label}</Button>
  </div>
);

/* ─────────────── class type ─────────────── */

export function TypeModal({ type, onClose, onDone }) {
  const [f, setF] = useState(() => ({
    name: type?.name || '', category: type?.category || '', description: type?.description || '', color: type?.color || '#2f6fed',
    defaultDurationMin: String(type?.defaultDurationMin ?? 60), defaultCapacity: String(type?.defaultCapacity ?? 20),
  }));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const on = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    if (f.name.trim().length < 2) { setProblem('Give the class a name.'); return; }
    const duration = int(f.defaultDurationMin);
    const cap = int(f.defaultCapacity);
    if (!duration || duration < 5 || duration > 480) { setProblem('Length must be between 5 minutes and 8 hours.'); return; }
    if (!cap || cap < 1 || cap > 500) { setProblem('Places must be between 1 and 500.'); return; }
    setBusy(true); setProblem('');
    const body = { name: f.name.trim(), category: f.category.trim() || null, description: f.description.trim() || null, color: f.color, defaultDurationMin: duration, defaultCapacity: cap };
    try {
      const out = await api(type ? `/classes/types/${type.id}` : '/classes/types', { method: type ? 'PATCH' : 'POST', body: JSON.stringify(body) });
      onDone(out, type ? 'Class saved' : 'Class added');
    } catch (e) { setProblem(errText(e)); setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={type ? 'Edit class type' : 'New class type'} sub="A kind of class you run, like Spin or Yoga" footer={footer(busy, onClose, save, type ? 'Save' : 'Add class type')}>
      <div className="mp-form">
        <Field label="Name"><input className="input" maxLength={80} value={f.name} onChange={on('name')} placeholder="e.g. Spin 45" autoFocus /></Field>
        <Field label="Category" optional><input className="input" maxLength={40} value={f.category} onChange={on('category')} placeholder="e.g. Cardio" /></Field>
        <Field label="Usual length (minutes)"><input className="input" type="number" min={5} max={480} value={f.defaultDurationMin} onChange={on('defaultDurationMin')} /></Field>
        <Field label="Usual places"><input className="input" type="number" min={1} max={500} value={f.defaultCapacity} onChange={on('defaultCapacity')} /></Field>
        <Field label="Colour" hint="Helps tell classes apart on the timetable.">
          <input className="input" type="color" value={f.color} onChange={on('color')} style={{ height: 40, padding: 4 }} />
        </Field>
        <div className="mp-span">
          <Field label="Description" optional hint="Members see this when booking."><input className="input" maxLength={1000} value={f.description} onChange={on('description')} /></Field>
        </div>
        {problem && <div className="mp-span"><Notice tone="bad">{problem}</Notice></div>}
      </div>
    </Modal>
  );
}

/* ─────────────── shared fields ─────────────── */

function CoachBranch({ f, setF, coaches, branches, coachRequired, wholeGym = true }) {
  return (
    <>
      <Field label="Coach" optional={!coachRequired}>
        <select className="input" value={f.trainerId} onChange={(e) => setF({ ...f, trainerId: e.target.value })}>
          <option value="">{coachRequired ? 'Choose a coach' : 'No coach'}</option>
          {coaches.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </Field>
      {branches.length > 0 && (
        <Field label="Branch">
          <select className="input" value={f.branchId} onChange={(e) => setF({ ...f, branchId: e.target.value })}>
            {/* A manager limited to some branches cannot add whole-gym classes (the server refuses). */}
            <option value="" disabled={!wholeGym}>{wholeGym ? 'Main gym' : 'Choose a branch'}</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </Field>
      )}
    </>
  );
}

function Rules({ f, setF }) {
  return (
    <>
      <Field label="Booking opens">
        <select className="input" value={f.bookingWindowDays} onChange={(e) => setF({ ...f, bookingWindowDays: Number(e.target.value) })}>
          {withValue(WINDOW_OPTIONS, f.bookingWindowDays, (v) => `${v} days before`).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </Field>
      <Field label="Free cancellation until" hint="Later cancellations are recorded as late.">
        <select className="input" value={f.cancelCutoffMin} onChange={(e) => setF({ ...f, cancelCutoffMin: Number(e.target.value) })}>
          {withValue(CUTOFF_OPTIONS, f.cancelCutoffMin, (v) => `${v} minutes before`).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </Field>
    </>
  );
}

function Places({ f, setF, label = 'Places' }) {
  return (
    <>
      <Field label={label}><input className="input" type="number" min={1} max={500} value={f.capacity} onChange={(e) => setF({ ...f, capacity: e.target.value })} /></Field>
      <Field label="Waitlist places" hint="0 = no waitlist. When a place frees up, the first in line is booked automatically.">
        <input className="input" type="number" min={0} max={500} value={f.waitlistCapacity} onChange={(e) => setF({ ...f, waitlistCapacity: e.target.value })} />
      </Field>
    </>
  );
}

function placesError(f) {
  const cap = int(f.capacity);
  const wl = int(f.waitlistCapacity);
  if (!cap || cap < 1 || cap > 500) return 'Places must be between 1 and 500.';
  if (wl == null || wl < 0 || wl > 500) return 'Waitlist places must be between 0 and 500.';
  return '';
}

/* ─────────────── timetable entry ─────────────── */

export function ScheduleModal({ schedule, classTypes, coaches, branches, wholeGym, onClose, onDone }) {
  const active = classTypes.filter((t) => t.status === 'ACTIVE');
  const [f, setF] = useState(() => {
    const t = active[0];
    return schedule ? {
      classTypeId: schedule.classTypeId, weekday: schedule.weekday, startTime: schedule.startTime, durationMin: String(schedule.durationMin),
      capacity: String(schedule.capacity), waitlistCapacity: String(schedule.waitlistCapacity), trainerId: schedule.trainerId || '', branchId: schedule.branchId || '',
      bookingWindowDays: schedule.bookingWindowDays, cancelCutoffMin: schedule.cancelCutoffMin, validFrom: schedule.validFrom, validUntil: schedule.validUntil || '',
    } : {
      classTypeId: t?.id || '', weekday: 1, startTime: '07:00', durationMin: String(t?.defaultDurationMin ?? 60), capacity: String(t?.defaultCapacity ?? 20),
      waitlistCapacity: '0', trainerId: '', branchId: '', bookingWindowDays: 14, cancelCutoffMin: 120, validFrom: '', validUntil: '',
    };
  });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const pickType = (id) => {
    const t = active.find((x) => x.id === id);
    setF({ ...f, classTypeId: id, ...(t ? { durationMin: String(t.defaultDurationMin), capacity: String(t.defaultCapacity) } : {}) });
  };
  const save = async () => {
    if (!f.classTypeId) { setProblem('Choose a class.'); return; }
    if (!/^\d{2}:\d{2}$/.test(f.startTime)) { setProblem('Choose a start time.'); return; }
    const d = int(f.durationMin);
    if (!d || d < 5 || d > 480) { setProblem('Length must be between 5 minutes and 8 hours.'); return; }
    const p = placesError(f);
    if (p) { setProblem(p); return; }
    if (f.validFrom && f.validUntil && f.validUntil < f.validFrom) { setProblem('The last date is before the first.'); return; }
    const body = {
      weekday: Number(f.weekday), startTime: f.startTime, durationMin: d, capacity: int(f.capacity), waitlistCapacity: int(f.waitlistCapacity),
      trainerId: f.trainerId || null, branchId: f.branchId || null, bookingWindowDays: f.bookingWindowDays, cancelCutoffMin: f.cancelCutoffMin,
      validUntil: f.validUntil || null,
      ...(schedule ? {} : { classTypeId: f.classTypeId, ...(f.validFrom ? { validFrom: f.validFrom } : {}) }),
    };
    setBusy(true); setProblem('');
    try {
      const out = await api(schedule ? `/classes/schedules/${schedule.id}` : '/classes/schedules', { method: schedule ? 'PATCH' : 'POST', body: JSON.stringify(body) });
      onDone(out);
    } catch (e) { setProblem(errText(e)); setBusy(false); }
  };
  const typeName = classTypes.find((t) => t.id === f.classTypeId)?.name;
  return (
    <Modal open wide onClose={onClose} title={schedule ? 'Edit timetable entry' : 'Add to the timetable'}
      sub={schedule ? `${typeName} · changes apply to future classes` : 'A class that runs every week'} footer={footer(busy, onClose, save, schedule ? 'Save' : 'Add')}>
      <div className="mp-form">
        {schedule ? <Field label="Class"><input className="input" value={typeName || ''} disabled /></Field> : (
          <Field label="Class">
            <select className="input" value={f.classTypeId} onChange={(e) => pickType(e.target.value)}>
              {active.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </Field>
        )}
        <Field label="Every">
          <select className="input" value={f.weekday} onChange={(e) => setF({ ...f, weekday: Number(e.target.value) })}>
            {[1, 2, 3, 4, 5, 6, 0].map((d) => <option key={d} value={d}>{WEEKDAYS[d]}</option>)}
          </select>
        </Field>
        <Field label="Starts at"><input className="input" type="time" value={f.startTime} onChange={(e) => setF({ ...f, startTime: e.target.value })} /></Field>
        <Field label="Length (minutes)"><input className="input" type="number" min={5} max={480} value={f.durationMin} onChange={(e) => setF({ ...f, durationMin: e.target.value })} /></Field>
        <Places f={f} setF={setF} />
        <CoachBranch f={f} setF={setF} coaches={coaches} branches={branches} wholeGym={wholeGym} />
        <Rules f={f} setF={setF} />
        {!schedule && <Field label="First week" optional hint="Leave empty to start this week."><input className="input" type="date" value={f.validFrom} onChange={(e) => setF({ ...f, validFrom: e.target.value })} /></Field>}
        <Field label="Last date" optional hint="Leave empty to run until you end it."><input className="input" type="date" value={f.validUntil} onChange={(e) => setF({ ...f, validUntil: e.target.value })} /></Field>
        {schedule && (
          <div className="mp-span"><p className="t-sub text-sm">Classes members have already booked keep their current time; you will see a list of them after saving.</p></div>
        )}
        {problem && <div className="mp-span"><Notice tone="bad">{problem}</Notice></div>}
      </div>
    </Modal>
  );
}

/* ─────────────── one session ─────────────── */

/** Create a one-off class or PT appointment, or edit one session. */
export function SessionModal({ session, classTypes, coaches, branches, wholeGym, defaultDate, onClose, onDone }) {
  const active = classTypes.filter((t) => t.status === 'ACTIVE');
  const hasPeople = !!session && (session.booked > 0 || session.waitlisted > 0);
  const [f, setF] = useState(() => {
    const t = active[0];
    return session ? {
      kind: session.kind, classTypeId: session.classTypeId, date: session.date, startTime: session.time, durationMin: String(session.durationMin),
      capacity: String(session.capacity), waitlistCapacity: String(session.waitlistCapacity), trainerId: session.trainerId || '', branchId: session.branchId || '',
      bookingWindowDays: session.bookingWindowDays, cancelCutoffMin: session.cancelCutoffMin, notes: session.notes || '',
    } : {
      kind: 'GROUP', classTypeId: t?.id || '', date: defaultDate || '', startTime: '18:00', durationMin: String(t?.defaultDurationMin ?? 60),
      capacity: String(t?.defaultCapacity ?? 20), waitlistCapacity: '0', trainerId: '', branchId: '', bookingWindowDays: 14, cancelCutoffMin: 120, notes: '',
    };
  });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const pt = f.kind === 'PT';
  const pickType = (id) => {
    const t = active.find((x) => x.id === id);
    setF({ ...f, classTypeId: id, ...(t ? { durationMin: String(t.defaultDurationMin), capacity: String(t.defaultCapacity) } : {}) });
  };
  const save = async () => {
    if (!session && !f.classTypeId) { setProblem('Choose a class.'); return; }
    if (!f.date || !/^\d{2}:\d{2}$/.test(f.startTime)) { setProblem('Choose a date and a start time.'); return; }
    const d = int(f.durationMin);
    if (!d || d < 5 || d > 480) { setProblem('Length must be between 5 minutes and 8 hours.'); return; }
    if (!pt) { const p = placesError(f); if (p) { setProblem(p); return; } }
    if (pt && !f.trainerId) { setProblem('A personal training session needs a coach.'); return; }
    let body;
    if (session) {
      body = {};
      const put = (k, v, was) => { if (String(v ?? '') !== String(was ?? '')) body[k] = v; };
      put('trainerId', f.trainerId || null, session.trainerId);
      put('notes', f.notes.trim() || null, session.notes);
      put('bookingWindowDays', f.bookingWindowDays, session.bookingWindowDays);
      put('cancelCutoffMin', f.cancelCutoffMin, session.cancelCutoffMin);
      if (!pt) { put('capacity', int(f.capacity), session.capacity); put('waitlistCapacity', int(f.waitlistCapacity), session.waitlistCapacity); }
      if (!hasPeople) {
        put('date', f.date, session.date); put('startTime', f.startTime, session.time); put('durationMin', d, session.durationMin);
        put('branchId', f.branchId || null, session.branchId);
      }
      if (!Object.keys(body).length) { onClose(); return; }
    } else {
      body = {
        classTypeId: f.classTypeId, kind: f.kind, date: f.date, startTime: f.startTime, durationMin: d,
        trainerId: f.trainerId || null, branchId: f.branchId || null, bookingWindowDays: f.bookingWindowDays, cancelCutoffMin: f.cancelCutoffMin,
        notes: f.notes.trim() || null, ...(pt ? {} : { capacity: int(f.capacity), waitlistCapacity: int(f.waitlistCapacity) }),
      };
    }
    setBusy(true); setProblem('');
    try {
      const out = await api(session ? `/classes/sessions/${session.id}` : '/classes/sessions', { method: session ? 'PATCH' : 'POST', body: JSON.stringify(body) });
      onDone(out);
    } catch (e) { setProblem(errText(e)); setBusy(false); }
  };
  const fixedTime = hasPeople;
  return (
    <Modal open wide onClose={onClose} title={session ? 'Edit this class' : 'Add a class'} sub={session ? `${session.name}` : 'A single class or a personal training session'}
      footer={footer(busy, onClose, save, session ? 'Save' : 'Add')}>
      <div className="mp-form">
        {!session && (
          <div className="mp-span">
            <Seg value={f.kind} onChange={(v) => setF({ ...f, kind: v })} options={[{ value: 'GROUP', label: 'Group class' }, { value: 'PT', label: 'Personal training (1:1)' }]} />
          </div>
        )}
        {session ? <Field label="Class"><input className="input" value={session.name || ''} disabled /></Field> : (
          <Field label="Class">
            <select className="input" value={f.classTypeId} onChange={(e) => pickType(e.target.value)}>
              {active.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </Field>
        )}
        <Field label="Date" hint={session?.scheduleId ? 'A timetable class keeps its date.' : undefined}>
          <input className="input" type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} disabled={fixedTime || !!session?.scheduleId} />
        </Field>
        <Field label="Starts at"><input className="input" type="time" value={f.startTime} onChange={(e) => setF({ ...f, startTime: e.target.value })} disabled={fixedTime} /></Field>
        <Field label="Length (minutes)"><input className="input" type="number" min={5} max={480} value={f.durationMin} onChange={(e) => setF({ ...f, durationMin: e.target.value })} disabled={fixedTime} /></Field>
        {!pt && <Places f={f} setF={setF} />}
        <CoachBranch f={f} setF={setF} coaches={coaches} branches={fixedTime ? [] : branches} coachRequired={pt} wholeGym={wholeGym} />
        <Rules f={f} setF={setF} />
        <div className="mp-span"><Field label="Note for members" optional><input className="input" maxLength={500} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field></div>
        {fixedTime && <div className="mp-span"><p className="t-sub text-sm">Members are booked into this class, so its time and place are fixed. To move it, cancel it and add a new one.</p></div>}
        {problem && <div className="mp-span"><Notice tone="bad">{problem}</Notice></div>}
      </div>
    </Modal>
  );
}
