/**
 * MY CONCERNS -- the author's own concerns, on their Profile.
 *
 * Shows every concern they raised, in every category, with its status.
 * "Updated" marks one whose status the owner changed since the author last
 * opened it; opening it clears the mark (POST /concerns/:id/seen).
 *
 * Renders nothing for someone the feature is not for (an independent
 * client, no gym): the server answers 404 and this stays out of the way.
 */
import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Empty, Skeleton } from '../UI.jsx';
import RaiseConcernSheet from './RaiseConcernSheet.jsx';
import { ConcernStatusChip, ConcernPhoto, concernDate } from './concernsShared.jsx';

/** @param {{ canRaise?: boolean }} props */
export default function MyConcerns({ canRaise = true }) {
  const mine = useFetch(() => api('/concerns/mine'));
  const [openId, setOpenId] = useState(/** @type {string | null} */ (null));
  const [raising, setRaising] = useState(false);
  const [seen, setSeen] = useState(/** @type {Set<string>} */ (new Set()));

  // A notification deep link lands on #my-concerns: bring it into view.
  useEffect(() => {
    if (mine.data && typeof location !== 'undefined' && location.hash === '#my-concerns') {
      document.getElementById('my-concerns')?.scrollIntoView({ block: 'start' });
    }
  }, [mine.data]);

  if (mine.error && mine.error.status === 404) return null;
  if (mine.error && !mine.data) return null; // a side section: never break Profile over it

  const concerns = mine.data?.concerns || [];

  const toggle = (/** @type {{ id: string, has_unseen_update: boolean }} */ c) => {
    const next = openId === c.id ? null : c.id;
    setOpenId(next);
    if (next && c.has_unseen_update && !seen.has(c.id)) {
      setSeen((s) => new Set(s).add(c.id));
      api(`/concerns/${encodeURIComponent(c.id)}/seen`, { method: 'POST' }).catch(() => {});
    }
  };

  return (
    <section id="my-concerns" className="space-y-2 anim-fadeUp" aria-labelledby="my-concerns-title">
      <div className="flex items-center justify-between px-1 pt-2">
        <h2 id="my-concerns-title" className="text-[11px] font-bold uppercase tracking-[.14em]" style={{ color: 'var(--mute)' }}>My concerns</h2>
        {canRaise && concerns.length > 0 && (
          <button type="button" className="btn-ghost btn-sm" onClick={() => setRaising(true)}>Raise a concern</button>
        )}
      </div>

      {mine.loading && !mine.data ? (
        <div className="card p-4"><Skeleton lines={2} /></div>
      ) : concerns.length === 0 ? (
        <div className="card">
          <Empty icon="lock" title="No concerns raised"
            hint="If something at the gym isn't right, tell the owner privately. Only the people it's meant for can see it."
            action={canRaise ? <button type="button" className="btn-primary" onClick={() => setRaising(true)}>Raise a concern</button> : null} />
        </div>
      ) : concerns.map((c) => {
        const updated = c.has_unseen_update && !seen.has(c.id);
        const open = openId === c.id;
        return (
          <div key={c.id} className="card overflow-hidden">
            <button type="button" onClick={() => toggle(c)} aria-expanded={open}
              className="w-full p-4 flex items-center gap-3 text-left">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-grotesk font-bold text-sm" style={{ color: 'var(--ink)' }}>{c.category_label}</span>
                  {updated && <span className="badge badge-good">Updated</span>}
                </div>
                <div className="text-[11px] mt-0.5" style={{ color: 'var(--mute)' }}>
                  {concernDate(c.created_at)}{c.is_anonymous ? ' · Sent anonymously' : ''}
                </div>
              </div>
              <ConcernStatusChip status={c.status} />
            </button>
            {open && (
              <div className="px-4 pb-4 -mt-1">
                <p className="text-[13px] leading-relaxed whitespace-pre-wrap break-words" style={{ color: 'var(--ink)' }}>{c.message}</p>
                <ConcernPhoto src={c.photo_url} />
                {c.status_updated_at && c.status_updated_at !== c.created_at && (
                  <p className="text-[11px] mt-3" style={{ color: 'var(--faint)' }}>Status changed {concernDate(c.status_updated_at)}</p>
                )}
              </div>
            )}
          </div>
        );
      })}

      {raising && <RaiseConcernSheet onClose={() => setRaising(false)} onSent={() => mine.reload({ silent: true })} />}
    </section>
  );
}
