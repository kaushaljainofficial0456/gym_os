/**
 * The Classes card on a member's page in the Manager Portal: what they are
 * booked into or waiting for, and their recent class history (including
 * late cancellations and no-shows).
 *
 * Shown only to staff with bookings.manage or classes.manage; the server
 * checks that again on GET /api/classes/clients/:clientId/bookings.
 */
import { Link } from 'react-router-dom';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Card, Spinner } from '../UI.jsx';
import { BookingBadge, dayLabel, errText, timeLabel } from './classShared.jsx';

function Line({ b }) {
  return (
    <li className="flex items-center gap-2 flex-wrap">
      <Link to={`/manager/classes/sessions/${b.session.id}`} className="font-semibold truncate" style={{ color: 'var(--ink)' }}>{b.session.name}</Link>
      <BookingBadge status={b.status} position={b.position} />
      <span className="t-sub flex-1 min-w-0 truncate">{dayLabel(b.session.date)}, {timeLabel(b.session.time)}{b.session.status === 'CANCELLED' ? ' · class cancelled' : ''}</span>
    </li>
  );
}

export default function MemberClassesCard({ clientId }) {
  const { data, loading, error, reload } = useFetch(() => api(`/classes/clients/${clientId}/bookings`), [clientId]);
  const late = data ? data.history.filter((b) => b.status === 'LATE_CANCELLED').length : 0;
  const noShow = data ? data.history.filter((b) => b.status === 'NO_SHOW').length : 0;
  return (
    <Card>
      <div className="flex items-center gap-2 mb-1">
        <div className="mp-section-title flex-1" style={{ marginBottom: 0 }}>Classes</div>
        {data && (late > 0 || noShow > 0) && <span className="t-sub text-sm">{[late && `${late} late cancel${late === 1 ? '' : 's'}`, noShow && `${noShow} no-show${noShow === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}</span>}
      </div>
      {error ? (
        <p className="text-sm mt-2" role="alert">{errText(error)} <button className="btn-ghost btn-sm" onClick={() => reload()}>Retry</button></p>
      ) : loading && !data ? <div className="py-4 grid place-items-center"><Spinner /></div> : !data.upcoming.length && !data.history.length ? (
        <p className="t-sub text-sm mt-2">No class bookings yet.</p>
      ) : (
        <div className="grid gap-3 mt-2">
          {data.upcoming.length > 0 ? (
            <ul className="grid gap-2 text-sm" aria-label="Upcoming classes">{data.upcoming.map((b) => <Line key={b.id} b={b} />)}</ul>
          ) : <p className="t-sub text-sm">Nothing booked.</p>}
          {data.history.length > 0 && (
            <details>
              <summary className="text-sm cursor-pointer" style={{ color: 'var(--accent)' }}>Class history ({data.history.length})</summary>
              <ul className="grid gap-1.5 mt-3 text-sm">{data.history.map((b) => <Line key={b.id} b={b} />)}</ul>
            </details>
          )}
        </div>
      )}
    </Card>
  );
}
