/**
 * A class's roster, waitlist and cancellations, with attendance buttons.
 * Shared by the Manager Portal's session page and the coach's "My classes".
 * The server decides whether a mark is allowed (an hour before the class
 * onwards; no-show once it has started) and says so if not.
 */
import { Link } from 'react-router-dom';
import { BookingBadge, dayLabel } from './classShared.jsx';

function Name({ b, memberHref }) {
  return memberHref
    ? <Link to={memberHref(b)} className="font-semibold truncate" style={{ color: 'var(--ink)' }}>{b.memberName}</Link>
    : <span className="font-semibold truncate">{b.memberName}</span>;
}

export default function Roster({ roster, waitlist, cancelled, live, busyId, onMark, onCancel, memberHref }) {
  return (
    <div className="grid gap-4">
      <section aria-label="Booked">
        <h2 className="t-card mb-2">Booked ({roster.length})</h2>
        {!roster.length ? <p className="t-sub text-sm">Nobody has booked yet.</p> : (
          <ul className="grid gap-2">
            {roster.map((b) => (
              <li key={b.id} className="flex items-center gap-2 flex-wrap">
                <span className="flex-1 min-w-0 flex items-center gap-2 flex-wrap">
                  <Name b={b} memberHref={memberHref} />
                  <BookingBadge status={b.status} />
                  {b.source === 'STAFF' && <span className="t-sub text-xs">booked by the gym</span>}
                  {b.promotedAt && <span className="t-sub text-xs">from the waitlist</span>}
                </span>
                {live && onMark && (
                  <span className="flex gap-1">
                    {b.status === 'BOOKED' ? (
                      <>
                        <button className="btn-secondary btn-sm" disabled={busyId === b.id} onClick={() => onMark(b, 'ATTENDED')} aria-label={`Mark ${b.memberName} attended`}>Attended</button>
                        <button className="btn-ghost btn-sm" disabled={busyId === b.id} onClick={() => onMark(b, 'NO_SHOW')} aria-label={`Mark ${b.memberName} no-show`}>No-show</button>
                      </>
                    ) : (
                      <button className="btn-ghost btn-sm" disabled={busyId === b.id} onClick={() => onMark(b, 'BOOKED')} aria-label={`Undo mark for ${b.memberName}`}>Undo</button>
                    )}
                  </span>
                )}
                {live && onCancel && b.status === 'BOOKED' && (
                  <button className="btn-ghost btn-sm" disabled={busyId === b.id} onClick={() => onCancel(b)} aria-label={`Cancel ${b.memberName}'s booking`}>Cancel</button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      {(waitlist.length > 0 || live) && (
        <section aria-label="Waitlist">
          <h2 className="t-card mb-2">Waitlist ({waitlist.length})</h2>
          {!waitlist.length ? <p className="t-sub text-sm">Nobody is waiting.</p> : (
            <ol className="grid gap-2">
              {waitlist.map((b) => (
                <li key={b.id} className="flex items-center gap-2 flex-wrap">
                  <span className="tabular-nums t-sub" style={{ width: 24 }}>#{b.position}</span>
                  <span className="flex-1 min-w-0 flex items-center gap-2"><Name b={b} memberHref={memberHref} /></span>
                  {live && onCancel && (
                    <button className="btn-ghost btn-sm" disabled={busyId === b.id} onClick={() => onCancel(b)} aria-label={`Remove ${b.memberName} from the waitlist`}>Remove</button>
                  )}
                </li>
              ))}
            </ol>
          )}
        </section>
      )}
      {cancelled.length > 0 && (
        <details>
          <summary className="text-sm cursor-pointer" style={{ color: 'var(--accent)' }}>Cancelled ({cancelled.length})</summary>
          <ul className="grid gap-1.5 mt-3 text-sm">
            {cancelled.map((b) => (
              <li key={b.id} className="flex items-center gap-2 flex-wrap">
                <span className="truncate">{b.memberName}</span>
                <BookingBadge status={b.status} />
                <span className="t-sub">{b.cancelReason === 'session_cancelled' ? 'class cancelled' : b.cancelReason === 'member' ? 'by the member' : b.cancelReason === 'staff' ? 'by the gym' : b.cancelReason}{b.cancelledAt ? ` · ${dayLabel(b.cancelledAt.slice(0, 10))}` : ''}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
