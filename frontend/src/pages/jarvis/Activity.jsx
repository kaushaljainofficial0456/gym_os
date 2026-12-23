/**
 * ACTIVITY -- what Jarvis did, newest first, from the server's audit log:
 * every attempt, including the refused, cancelled and failed ones. The
 * log is the gym's record; this list only reads it.
 */
const STATUS_TEXT = {
  ok: 'Done', unverified: 'Not confirmed', error: 'Failed', refused: 'Not allowed', unsupported: "Can't do this yet",
  pending: 'Asked for your OK', cancelled: 'You cancelled it', skipped: 'Skipped', undone: 'Undone', expired: 'Expired',
};
const TONE = { error: 'bad', refused: 'bad', unverified: 'warn' };

function when(at) {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '';
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

export default function Activity({ audit, titleOf }) {
  if (!audit.length) return <p className="jv-note">Nothing yet. Everything Jarvis does, or is stopped from doing, is listed here.</p>;
  return (
    <ol className="jv-rows" aria-label="Jarvis activity">
      {audit.map((row) => {
        // the owner saying no is their choice, not a refusal
        const a = row.confirmation === 'cancelled' ? { ...row, status: 'cancelled', error: null } : row;
        return (
        <li key={a.id}>
          <div className="jv-row">
            <span className="jv-row-main">
              <span className="jv-row-title">{a.actionId === 'unknown' ? 'Not understood' : titleOf(a.actionId)}</span>
              <span className={`jv-row-sub${TONE[a.status] ? ` is-${TONE[a.status]}` : ''}`}>
                {STATUS_TEXT[a.status] || a.status}
                {a.confirmation === 'confirmed' ? ', with your OK' : ''}
                {a.error ? `. ${a.error.replace(/^./, (c) => c.toUpperCase())}` : ''}
              </span>
            </span>
            <time className="jv-row-value" dateTime={a.at}>{when(a.at)}</time>
          </div>
        </li>
        );
      })}
    </ol>
  );
}
