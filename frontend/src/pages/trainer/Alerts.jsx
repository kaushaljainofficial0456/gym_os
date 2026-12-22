import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api.js';
import { useAuth } from '../../auth.jsx';
import { useFetch, daysAgoLabel } from '../../utils.js';
import { Card, Kicker, ErrorState, Empty, PageSkeleton } from '../../components/UI.jsx';
import Icon from '../../components/Icon.jsx';

const SEV = {
  high: ['High', 'text-bad border-bad/40 bg-bad/10'],
  medium: ['Medium', 'text-warn border-warn/40 bg-warn/10'],
  low: ['Low', 'text-mute border-line bg-tint/5']
};

// Rule codes (LOW_WORKOUT) read as a label: "Low workout".
const sentence = (code) => { const t = String(code || '').replace(/_/g, ' ').toLowerCase(); return t.charAt(0).toUpperCase() + t.slice(1); };

const FILTERS = [
  ['all', 'All'], ['open', 'Open'], ['read', 'Read'], ['followed_up', 'Followed up'], ['dismissed', 'Dismissed']
];

/* Alerts store their sentence when raised, so ones from before dates were
   written for people still say "2026-08-23". Shown as "23 Aug 2026". */
const humanDates = (text) => String(text).replace(/\b(20\d\d)-(\d\d)-(\d\d)\b/g, (m) => {
  const d = new Date(`${m}T12:00:00`);
  return Number.isNaN(d.getTime()) ? m : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
});

export default function Alerts() {
  const { user, isOwner } = useAuth();
  // Owners open anyone; a trainer opens their own clients.
  const canOpen = (a) => isOwner || a.client_trainer_id === user?.id;
  const [filter, setFilter] = useState('all');
  const alerts = useFetch(() => api(`/alerts${filter === 'all' ? '' : `?status=${filter}`}`), [filter], { keep: `/alerts:${filter}` });

  if (alerts.loading) return <PageSkeleton variant="list" label="Loading alerts" />;
  if (alerts.error) return <ErrorState error={alerts.error} onRetry={alerts.reload} />;

  const action = async (id, act) => {
    try {
      await api(`/alerts/${id}/action`, { method: 'POST', body: JSON.stringify({ action: act }) });
      // silent: true -- this page gates its whole render on
      // `alerts.loading` (above); a bare reload() would unmount
      // everything for the duration of the refetch, same class of bug
      // already fixed for Nutrition.jsx.
      alerts.reload({ silent: true });
    } catch (e) { /* surface via reload */ }
  };

  const rows = alerts.data?.alerts || [];
  // From the server's gym-wide totals, not the rows of the current tab.
  const openCount = alerts.data?.counts?.open ?? rows.filter((a) => a.status === 'open').length;

  return (
    <div className="space-y-6">
      <div className="flex items-end justify-between flex-wrap gap-3">
        <div>
          <h1 className="t-title">Needs attention</h1>
          <p className="t-sub mt-1.5">Clients whose data says they are slipping.</p>
        </div>
        <div className="chip border-bad/40 bg-bad/10 text-bad">{openCount} open</div>
      </div>

      <div className="flex gap-1.5 bg-tint/5 border border-line rounded-full p-1 overflow-x-auto">
        {FILTERS.map(([v, l]) => (
          <button key={v} className={`tab ${filter === v ? 'active' : ''}`} onClick={() => setFilter(v)}>{l}</button>
        ))}
      </div>

      <Card>
        <Kicker>Attention queue</Kicker>
        <div className="space-y-2">
          {rows.map((a) => {
            const sev = SEV[a.severity] || SEV.medium;
            return (
              <div key={a.id} className={`rounded-2xl border p-3.5 flex flex-wrap items-center gap-3 transition-colors ${a.status === 'open' ? 'border-line bg-tint/[.03]' : 'border-line bg-tint/[.01] opacity-70'}`}>
                <div className={`w-9 h-9 rounded-full grid place-items-center shrink-0 ${a.status === 'open' ? 'bg-gradient-to-br from-ember/30 to-gold/20 border border-line' : 'bg-tint/5 border border-line'}`}>
                  {a.status === 'open' ? <Icon name="alert" size={14} /> : '✓'}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    {/* A 20px hit area on the one link that takes you to the
                        person the alert is ABOUT. tap-target grows the
                        reachable box without changing the inline layout --
                        the neighbours here are spans, so there is nothing
                        for the expanded area to overlap and steal. */}
                    {canOpen(a) ? (
                      <Link to={`/app/trainer/clients/${a.client_id}`}
                            className="font-grotesk text-sm font-semibold hover:text-gold transition-colors tap-target">{a.client_name}</Link>
                    ) : (
                      /* Alerts are gym-wide, profiles are not: this was a
                         link to a page that could only answer "not found". */
                      <span className="font-grotesk text-sm font-semibold">
                        {a.client_name}
                        <span className="text-[11px] font-normal text-mute"> · {a.client_trainer_name ? `${a.client_trainer_name}'s client` : 'no trainer assigned'}</span>
                      </span>
                    )}
                    <span className={`chip border ${sev[1]}`}>{sev[0]}</span>
                    <span className="text-[10px] text-faint font-grotesk uppercase tracking-wider">{sentence(a.type)}</span>
                    <span className="text-[10px] text-faint font-grotesk">{daysAgoLabel(a.created_at)}</span>
                  </div>
                  <div className="text-sm mt-1">{a.title}</div>
                  {a.detail && <div className="text-xs text-mute mt-0.5">{humanDates(a.detail)}</div>}
                </div>
                {a.status === 'open' ? (
                  <div className="flex gap-1.5">
                    <button className="btn btn-sm" onClick={() => action(a.id, 'read')}>Mark read</button>
                    <button className="btn btn-sm" onClick={() => action(a.id, 'follow_up')}>Follow up</button>
                    <button className="btn btn-sm !text-mute" onClick={() => action(a.id, 'dismiss')}>Dismiss</button>
                  </div>
                ) : (
                  <span className="text-[10px] text-faint uppercase tracking-wider font-grotesk">{a.status === 'followed_up' ? 'Followed up' : a.status === 'dismissed' ? 'Dismissed' : 'Read'}</span>
                )}
              </div>
            );
          })}
          {!rows.length && <Empty title={filter === 'all' ? 'All clear' : 'Nothing here'} hint={filter === 'all' ? 'No risk signals right now — every client is accounted for.' : 'No alerts in this state.'} />}
        </div>
      </Card>
    </div>
  );
}
