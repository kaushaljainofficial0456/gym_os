/**
 * PRIVATE CONCERNS -- small pieces every concerns screen shares.
 *
 * Who can see a concern is decided on the server (backend/src/services/
 * concerns/policy.js). Nothing here decides visibility; the privacy line
 * the form shows is sent by GET /api/concerns/options, built from that
 * same table, so the words cannot drift from the rule.
 */

/** @typedef {'open' | 'in_progress' | 'resolved'} ConcernStatus */

/** @type {Record<ConcernStatus, { label: string, cls: string }>} */
export const STATUS_META = {
  open: { label: 'Open', cls: 'badge-warn' },
  in_progress: { label: 'In progress', cls: '' },
  resolved: { label: 'Resolved', cls: 'badge-good' },
};

export const STATUS_OPTIONS = [
  { value: 'open', label: 'Open' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'resolved', label: 'Resolved' },
];

/** @param {{ status: string }} props */
export function ConcernStatusChip({ status }) {
  const meta = STATUS_META[/** @type {ConcernStatus} */ (status)] || { label: status, cls: '' };
  return <span className={`badge ${meta.cls}`.trim()}>{meta.label}</span>;
}

/** @param {string} iso */
export function concernDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}

/** The human part of an API error: the issue text when it is a 422.
 *  @param {unknown} e */
export function concernError(e) {
  const err = /** @type {{ message?: string, issues?: string[], status?: number }} */ (e || {});
  if (Array.isArray(err.issues) && err.issues.length) {
    return err.issues.map((i) => String(i).replace(/^[a-z_]+:\s*/, '')).join(' ');
  }
  return err.message || 'Something went wrong. Please try again.';
}

/** @param {File} file @returns {Promise<string>} */
export function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read that photo'));
    reader.readAsDataURL(file);
  });
}

/** A concern's photo, loaded through the authorized endpoint (the session
 *  cookie goes with it; there is no public URL). @param {{ src: string | null, alt?: string }} props */
export function ConcernPhoto({ src, alt = 'Photo attached to this concern' }) {
  if (!src) return null;
  return (
    <a href={src} target="_blank" rel="noreferrer" className="block mt-3">
      <img src={src} alt={alt} loading="lazy"
        className="w-full rounded-xl object-cover"
        style={{ maxHeight: 280, border: '1px solid var(--line)', background: 'var(--panel)' }} />
    </a>
  );
}
