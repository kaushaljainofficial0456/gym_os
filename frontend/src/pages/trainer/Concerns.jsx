/**
 * CONCERNS -- the owner's inbox of private concerns from members and
 * trainers. Every category, newest first, filterable by status and
 * category. The detail shows the message, photo, who sent it (or
 * "Anonymous member") and the one control only the owner has: status.
 *
 * Author identity for an anonymous concern never reaches this page -- the
 * server strips it before responding.
 */
import { useState } from 'react';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Card, Empty, ErrorState, Modal, PageSkeleton, Seg, Toast, Avatar } from '../../components/UI.jsx';
import { ConcernStatusChip, ConcernPhoto, concernDate, concernError, STATUS_OPTIONS } from '../../components/concerns/concernsShared.jsx';

const STATUS_FILTERS = [{ value: '', label: 'All' }, ...STATUS_OPTIONS];
const CATEGORY_FILTERS = [
  ['', 'Every category'],
  ['equipment_issue', 'Equipment issue'],
  ['hygiene', 'Hygiene'],
  ['trainer_feedback', 'Trainer feedback'],
  ['other', 'Something else'],
];
const PAGE = 20;

export default function Concerns() {
  const [status, setStatus] = useState('');
  const [category, setCategory] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [selected, setSelected] = useState(null);
  const [toast, setToast] = useState('');

  const qs = new URLSearchParams({ limit: String(limit), offset: '0' });
  if (status) qs.set('status', status);
  if (category) qs.set('category', category);
  const list = useFetch(() => api(`/concerns/gym?${qs}`), [status, category, limit]);

  if (list.loading && !list.data) return <PageSkeleton variant="list" label="Loading concerns" />;
  if (list.error && !list.data) return <ErrorState error={list.error} onRetry={list.reload} />;

  const concerns = list.data?.concerns || [];
  const openCount = list.data?.open_count || 0;
  const filtered = !!(status || category);

  const onChanged = (updated) => {
    setSelected(updated);
    setToast(`Marked ${STATUS_OPTIONS.find((o) => o.value === updated.status)?.label.toLowerCase()}`);
    list.reload({ silent: true });
    window.dispatchEvent(new Event('sk-os:concerns-changed'));
  };

  return (
    <div className="space-y-5">
      <div className="flex items-end justify-between flex-wrap gap-3">
        <div>
          <h1 className="t-title">Concerns</h1>
          <p className="t-sub mt-1.5">Raised privately by your members and trainers. Only you see all of them.</p>
        </div>
        <div className="chip">{openCount} open</div>
      </div>

      <div className="space-y-2">
        <div className="overflow-x-auto no-scrollbar">
          <Seg options={STATUS_FILTERS} value={status} onChange={(v) => { setStatus(v); setLimit(PAGE); }} />
        </div>
        <label className="block">
          <span className="sr-only">Category</span>
          <select value={category} onChange={(e) => { setCategory(e.target.value); setLimit(PAGE); }}
            className="input w-full sm:w-auto rounded-xl px-3 text-[13px]"
            style={{ minHeight: 42, background: 'var(--panel)', border: '1px solid var(--line)', color: 'var(--ink)' }}>
            {CATEGORY_FILTERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
      </div>

      {concerns.length === 0 ? (
        <Card>
          <Empty icon="inbox"
            title={filtered ? 'Nothing matches these filters' : 'No concerns yet'}
            hint={filtered ? 'Try another status or category.' : 'When a member or trainer raises something privately, it lands here.'} />
        </Card>
      ) : (
        <div className="space-y-2">
          {concerns.map((c) => (
            <button key={c.id} type="button" onClick={() => setSelected(c)}
              className="w-full card p-4 text-left flex items-start gap-3 transition-transform active:scale-[.99]">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-semibold text-[14px]" style={{ color: 'var(--ink)' }}>{c.category_label}</span>
                  {c.has_photo && <span className="t-sub" style={{ fontSize: 11 }}>· photo</span>}
                </div>
                <p className="text-[13px] mt-1 line-clamp-2 break-words" style={{ color: 'var(--mute)' }}>{c.message}</p>
                <p className="text-[11px] mt-1.5" style={{ color: 'var(--faint)' }}>{c.author_label} · {concernDate(c.created_at)}</p>
              </div>
              <ConcernStatusChip status={c.status} />
            </button>
          ))}
          {list.data?.has_more && (
            <button type="button" className="btn-secondary w-full" onClick={() => setLimit((l) => Math.min(l + PAGE, 50))} disabled={limit >= 50}>
              {limit >= 50 ? 'Showing the latest 50 — narrow with a filter' : 'Show more'}
            </button>
          )}
        </div>
      )}

      {selected && <ConcernDetail concern={selected} onClose={() => setSelected(null)} onChanged={onChanged} />}
      {toast && <Toast message={toast} onDone={() => setToast('')} />}
    </div>
  );
}

function ConcernDetail({ concern, onClose, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const setStatus = async (next) => {
    if (next === concern.status || busy) return;
    setBusy(true); setErr('');
    try {
      const res = await api(`/concerns/${encodeURIComponent(concern.id)}/status`, { method: 'PATCH', body: JSON.stringify({ status: next }) });
      onChanged(res.concern);
    } catch (e) {
      setErr(concernError(e));
    } finally {
      setBusy(false);
    }
  };

  const a = concern.author;
  return (
    <Modal open onClose={onClose} title={concern.category_label} sub={concernDate(concern.created_at)}>
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Avatar name={a?.name || '?'} src={a?.avatar || undefined} size={36} />
          <div className="min-w-0">
            <div className="font-semibold text-[13.5px] truncate" style={{ color: 'var(--ink)' }}>{a ? a.name : concern.author_label}</div>
            {a && (a.phone || a.email) && <div className="text-[11.5px] truncate" style={{ color: 'var(--mute)' }}>{[a.phone, a.email].filter(Boolean).join(' · ')}</div>}
            {!a && concern.is_anonymous && <div className="text-[11.5px]" style={{ color: 'var(--mute)' }}>Sent anonymously</div>}
          </div>
        </div>

        <p className="text-[14px] leading-relaxed whitespace-pre-wrap break-words" style={{ color: 'var(--ink)' }}>{concern.message}</p>
        <ConcernPhoto src={concern.photo_url} />

        <div>
          <div className="text-[11px] font-bold uppercase tracking-[.14em] mb-2" style={{ color: 'var(--mute)' }}>Status</div>
          <div aria-busy={busy || undefined} style={{ opacity: busy ? 0.6 : 1 }}>
            <Seg options={STATUS_OPTIONS} value={concern.status} onChange={setStatus} />
          </div>
          {err && <p role="alert" className="text-[12.5px] mt-2" style={{ color: 'var(--bad)' }}>{err}</p>}
          <p className="text-[11px] mt-2" style={{ color: 'var(--faint)' }}>The person who raised it sees the new status in their app.</p>
        </div>
      </div>
    </Modal>
  );
}
