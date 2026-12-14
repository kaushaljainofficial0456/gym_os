/**
 * ACTIVITY -- what Jarvis did, step by step, from the server's audit log:
 * every attempt, including the refused, cancelled and failed ones. The
 * log is the gym's record; this panel only reads it.
 */
import JIcon from './icons.jsx';

const STATUS_TEXT = {
  ok: 'Done', unverified: 'Not confirmed', error: 'Failed', refused: 'Refused', unsupported: 'Not supported',
  pending: 'Asked to confirm', cancelled: 'Cancelled', skipped: 'Skipped', undone: 'Undone', expired: 'Expired',
};
const TONE = { ok: 'ok', undone: 'mute', error: 'bad', refused: 'bad', unverified: 'warn', pending: 'accent' };

function when(at) {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '';
  const today = new Date();
  const same = d.toDateString() === today.toDateString();
  return same ? d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

export default function Activity({ audit, titleOf, onRefresh }) {
  return (
    <section className="jv-activity" aria-label="Jarvis activity">
      <header className="jv-activity-head">
        <h2 className="jv-h2">Activity</h2>
        <button type="button" className="jv-icon-btn" onClick={onRefresh} aria-label="Refresh activity"><JIcon name="history" size={16} /></button>
      </header>
      {!audit.length ? (
        <p className="jv-muted">Nothing yet. Every request Jarvis runs, refuses or is cancelled shows up here.</p>
      ) : (
        <ol className="jv-activity-list">
          {audit.map((a) => (
            <li key={a.id} className="jv-activity-row">
              <span className={`jv-dot is-${TONE[a.status] || 'mute'}`} aria-hidden="true" />
              <span className="jv-activity-main">
                <span className="jv-activity-title">{a.actionId === 'unknown' ? 'Not understood' : titleOf(a.actionId)}</span>
                <span className="jv-activity-sub">
                  {STATUS_TEXT[a.status] || a.status}
                  {a.confirmation === 'confirmed' ? ' · confirmed' : ''}
                  {a.risk ? ` · ${a.risk}` : ''}
                  {a.error ? ` · ${a.error}` : ''}
                </span>
              </span>
              <time className="jv-activity-time" dateTime={a.at}>{when(a.at)}</time>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
