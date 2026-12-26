/**
 * TRAINING HISTORY — every session, not the last five.
 *
 * The Workout page's "Recent sessions" card showed five rows and stopped.
 * There was no route to anything older, so a member six months in could
 * see 2% of their own training. This is the rest of it.
 *
 * WHAT MAKES A HISTORY ROW WORTH TAPPING. The old rows carried a name, a
 * raw ISO date and a status chip -- nothing that distinguishes one "Leg
 * Day" from the four other "Leg Day"s above it. Each row here states what
 * the session actually WAS: how long, how many working sets, how much was
 * moved. That is also what makes the list scannable: you find the session
 * you are looking for by its size, not by re-reading the same name.
 *
 * Dates are grouped into months and written for humans. Nothing here
 * re-derives a number -- duration, sets and volume all come from the
 * tracking endpoint, which computes them from the set logs.
 */
import { useState, useCallback, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api.js';
import { ErrorState, PageSkeleton, useConfirm } from '../../components/UI.jsx';
import { useUnits } from '../../unitsContext.jsx';
import Choice from '../../components/workout/Choice.jsx';
import Glyph from '../../components/workout/glyphs.jsx';
import './history.css';

const PAGE = 25;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "Tue 10 Sep" — a date a person reads, rather than 2026-09-10. Parsed at
 *  noon UTC so a timezone offset can never shift the calendar day. */
function dayLabel(iso) {
  const d = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()].slice(0, 3)}`;
}

function monthLabel(iso) {
  const d = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return 'Earlier';
  const now = new Date();
  const sameYear = d.getUTCFullYear() === now.getFullYear();
  return sameYear ? MONTHS[d.getUTCMonth()] : `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/* Volume is a weight, so it follows the unit preference. `u` is passed in
   rather than read here because this is a module-level helper, not a
   component -- a hook call would be illegal. */
const fmtVolume = (kg, u) => {
  const n = u.weightNum(kg, { decimals: 0 }) ?? 0;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k ${u.weightUnit}`;
  return `${Math.round(n)} ${u.weightUnit}`;
};

const FILTERS = [['all', 'All'], ['completed', 'Completed'], ['missed', 'Not done']];

export default function SessionHistory() {
  const nav = useNavigate();
  const [rows, setRows] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [offset, setOffset] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [err, setErr] = useState('');
  const [filter, setFilter] = useState('all');

  const fetchPage = useCallback(async (off) => {
    const res = await api(`/tracking/me/workouts?limit=${PAGE}&offset=${off}`);
    return res;
  }, []);

  useEffect(() => {
    let alive = true;
    fetchPage(0)
      .then((res) => {
        if (!alive) return;
        setRows(res.workouts || []);
        setHasMore(!!res.hasMore);
        setOffset((res.workouts || []).length);
      })
      .catch((e) => { if (alive) { setErr(e.message || 'Could not load your history'); setRows([]); } });
    return () => { alive = false; };
  }, [fetchPage]);

  const loadMore = async () => {
    setLoadingMore(true);
    try {
      const res = await fetchPage(offset);
      // Offset pagination can repeat a row if something was inserted
      // between pages; ids are the guard.
      setRows((prev) => {
        const seen = new Set(prev.map((r) => r.id));
        return [...prev, ...(res.workouts || []).filter((r) => !seen.has(r.id))];
      });
      setHasMore(!!res.hasMore);
      setOffset((o) => o + (res.workouts || []).length);
    } catch (e) {
      setErr(e.message || 'Could not load more');
    }
    setLoadingMore(false);
  };

  const shown = useMemo(() => {
    const list = rows || [];
    if (filter === 'completed') return list.filter((w) => w.status === 'completed');
    if (filter === 'missed') return list.filter((w) => w.status !== 'completed');
    return list;
  }, [rows, filter]);

  // Month headers, in the order the rows already arrive (newest first).
  const grouped = useMemo(() => {
    const out = [];
    let current = null;
    for (const w of shown) {
      const m = monthLabel(w.scheduled_date);
      if (m !== current) { out.push({ month: m, items: [] }); current = m; }
      out[out.length - 1].items.push(w);
    }
    return out;
  }, [shown]);

  const completedCount = (rows || []).filter((w) => w.status === 'completed').length;

  if (rows === null) return <PageSkeleton />;
  if (err && !rows.length) return <ErrorState error={{ message: err }} onRetry={() => window.location.reload()} />;

  return (
    <div className="hs">
      <header>
        <button type="button" onClick={() => nav('/app/client/workout')} className="ws-back">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
          Workout
        </button>
        <h1>Training history</h1>
        <p>
          {completedCount} completed{hasMore ? ' so far' : ''}
          {rows.length !== completedCount && `, ${rows.length - completedCount} not done`}
        </p>
      </header>

      <Choice label="Which sessions" options={FILTERS} value={filter} onChange={setFilter} />

      {shown.length === 0 ? (
        <p className="card hs-none">{filter === 'all' ? 'No sessions yet. The first one you finish shows here.' : filter === 'missed' ? 'Nothing missed.' : 'No completed sessions yet.'}</p>
      ) : grouped.map((g) => (
        <section key={g.month}>
          <h2>{g.month}<small>{g.items.filter((w) => w.status === 'completed').length} done</small></h2>
          <div className="card cl-list">
            {g.items.map((w) => (
              <SessionRow key={w.id} w={w} onOpen={() => nav(`/app/client/day/${w.scheduled_date}`)}
                onDeleted={(id) => setRows((rs) => (rs || []).filter((x) => x.id !== id))} />
            ))}
          </div>
        </section>
      ))}

      {hasMore && <button type="button" onClick={loadMore} disabled={loadingMore} data-loading={loadingMore ? 'true' : undefined} className="btn btn-lg btn-block">Show older sessions</button>}
      {err && rows.length > 0 && <p role="alert" className="hs-err">{err}</p>}
    </div>
  );
}

/** One session. The metrics row is the point: it is what tells two
 *  identically-named sessions apart. Only figures the session actually
 *  has are rendered -- a "0 kg" on a bodyweight day would be a false
 *  statement about the session rather than a missing value. */
export function SessionRow({ w, onOpen, onDeleted }) {
  const u = useUnits();
  const [busy, setBusy] = useState(false);
  const [confirm, confirmDialog] = useConfirm();
  const done = w.status === 'completed';

  /* Only sessions the CLIENT logged can be removed here. A workout their
     trainer assigned is the trainer's row; offering a delete on it would
     be a button that 404s. `source` comes straight off the row. */
  const mine = w.source === 'client_custom' || w.source === 'manual_retroactive';

  const remove = async () => {
    const when = dayLabel(w.scheduled_date);
    if (!(await confirm({
      title: 'Delete this workout?',
      body: `"${w.name}" from ${when}. Its logged sets go too, and any personal record it set is `
        + 'recalculated from your remaining history. This cannot be undone.',
      confirmLabel: 'Delete workout',
    }))) return;
    setBusy(true);
    try {
      await api(`/me/workouts/${w.id}`, { method: 'DELETE' });
      onDeleted?.(w.id);
    } catch (err) {
      setBusy(false);
      confirm({ title: 'Could not delete that workout', body: err.message || 'Please try again.', confirmLabel: 'OK', cancelLabel: null, danger: false });
    }
  };
  const metrics = [
    // A rounded 0 min reads as a bug; below a minute the duration is
    // not a fact worth stating.
    w.duration_min && Math.round(w.duration_min) >= 1 ? `${Math.round(w.duration_min)} min` : null,
    w.completed_sets ? `${w.completed_sets} ${w.completed_sets === 1 ? 'set' : 'sets'}` : null,
    w.volume_kg ? fmtVolume(w.volume_kg, u) : null,
    !w.completed_sets && w.exercises?.length
      ? `${w.exercises.length} ${w.exercises.length === 1 ? 'exercise' : 'exercises'}` : null,
  ].filter(Boolean);

  const d = new Date(`${w.scheduled_date}T12:00:00Z`);
  const known = !Number.isNaN(d.getTime());
  return (
    <div className="hs-row" data-done={done || undefined}>
      <button type="button" className="hs-row__main" onClick={onOpen}>
        <span className="hs-row__date"><small>{known ? DAYS[d.getUTCDay()] : ''}</small><b>{known ? d.getUTCDate() : '–'}</b></span>
        <span className="hs-row__say">
          <b>{w.name}</b>
          <small>{metrics.length ? `${done ? '' : 'Not done, '}${metrics.join(', ')}` : (done ? 'Completed' : 'Not done')}</small>
        </span>
        {!(mine && onDeleted) && <svg className="cl-chev" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>}
      </button>
      {/* Logged the wrong session, or logged one twice: the way back. */}
      {mine && onDeleted && (
        <button type="button" className="hs-row__del" disabled={busy} onClick={remove} aria-label={`Delete ${w.name} from ${dayLabel(w.scheduled_date)}`}><Glyph name="bin" size={18} w={1.8} /></button>
      )}
      {confirmDialog}
    </div>
  );
}
