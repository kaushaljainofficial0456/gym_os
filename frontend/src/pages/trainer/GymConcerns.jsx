/**
 * GYM CONCERNS -- a trainer's read-only view.
 *
 * Only equipment and hygiene concerns of their own gym (the server filters
 * by its allowlist; trainer feedback and everything else never reach a
 * trainer). No names -- the server sends none -- and no controls: the
 * owner is the one who changes a status.
 *
 * A trainer can raise their own concern from here too, and follow theirs
 * under "Yours".
 */
import { useState } from 'react';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Card, Empty, ErrorState, PageSkeleton } from '../../components/UI.jsx';
import RaiseConcernSheet from '../../components/concerns/RaiseConcernSheet.jsx';
import MyConcerns from '../../components/concerns/MyConcerns.jsx';
import { ConcernStatusChip, ConcernPhoto, concernDate } from '../../components/concerns/concernsShared.jsx';

export default function GymConcerns() {
  const list = useFetch(() => api('/concerns/trainer?limit=50'));
  const [raising, setRaising] = useState(false);
  const [mineKey, setMineKey] = useState(0);

  if (list.loading && !list.data) return <PageSkeleton variant="list" label="Loading concerns" />;
  if (list.error && !list.data) return <ErrorState error={list.error} onRetry={list.reload} />;
  const concerns = list.data?.concerns || [];

  return (
    <div className="space-y-5">
      <div className="flex items-end justify-between flex-wrap gap-3">
        <div>
          <h1 className="t-title">Gym concerns</h1>
          <p className="t-sub mt-1.5">Equipment and hygiene issues members have raised. Read-only; the owner handles them.</p>
        </div>
        <button type="button" className="btn-primary" onClick={() => setRaising(true)}>Raise a concern</button>
      </div>

      {concerns.length === 0 ? (
        <Card>
          <Empty icon="inbox" title="Nothing reported" hint="Equipment and hygiene issues raised at your gym will show here." />
        </Card>
      ) : (
        <div className="space-y-2">
          {concerns.map((c) => (
            <div key={c.id} className="card p-4">
              <div className="flex items-start gap-3">
                <div className="flex-1 min-w-0">
                  <div className="font-semibold text-[14px]" style={{ color: 'var(--ink)' }}>{c.category_label}</div>
                  <div className="text-[11px] mt-0.5" style={{ color: 'var(--faint)' }}>{c.author_label} · {concernDate(c.created_at)}</div>
                </div>
                <ConcernStatusChip status={c.status} />
              </div>
              <p className="text-[13px] mt-2 leading-relaxed whitespace-pre-wrap break-words" style={{ color: 'var(--ink)' }}>{c.message}</p>
              <ConcernPhoto src={c.photo_url} />
            </div>
          ))}
        </div>
      )}

      <MyConcerns key={mineKey} canRaise={false} />

      {raising && (
        <RaiseConcernSheet onClose={() => setRaising(false)}
          onSent={() => { list.reload({ silent: true }); setMineKey((k) => k + 1); }} />
      )}
    </div>
  );
}
