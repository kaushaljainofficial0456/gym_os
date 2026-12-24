/**
 * MEMBERSHIPS -- every member, their plan, when it ends, and one word on how
 * it stands. The two questions an owner opens this for are "who owes money"
 * and "whose plan is ending", so those are the two filters. Goal, weight,
 * two separate status columns and two buttons per row are gone: tapping a
 * member opens what you can do with their membership.
 *
 * ON DATES. Renewal dates are money, so they are spelled out, and the urgent
 * ones say how long is left rather than making the reader subtract.
 */
import { useMemo, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { Avatar, Empty } from '../UI.jsx';
import Chips from './Chips.jsx';

const PAGE = 25;

/** Money still owed, as the server's ledger works it out (price less what was
 *  paid): never from payment_status, which can say pending after the last
 *  part payment. The same people as Home's "to collect". */
export const owesMoney = (m) => !!m.owes;

/** Days from today to an ISO date. Negative means it already passed. */
export function daysUntil(iso) {
  if (!iso) return null;
  const then = Date.parse(`${String(iso).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(then)) return null;
  const now = new Date();
  return Math.round((then - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
}
const endingSoon = (m) => { const n = daysUntil(m.end_date); return n != null && n >= 0 && n <= 30 && !['CANCELLED', 'REFUNDED'].includes(m.lifecycle_status); };

export function endsLabel(m) {
  const n = daysUntil(m.end_date);
  if (n == null) return '';
  // The year only when it is not this one: "21 Mar" is this March.
  const year = String(m.end_date).slice(0, 4) === String(new Date().getFullYear()) ? undefined : 'numeric';
  const day = new Date(`${String(m.end_date).slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year, timeZone: 'UTC' });
  if (n < 0) return `ended ${day}`;
  if (n === 0) return 'ends today';
  if (n <= 14) return `ends in ${n} day${n === 1 ? '' : 's'}`;
  return `ends ${day}`;
}

/* One word per member. Every lifecycle state is listed: a missing one would
   quietly disguise SUSPENDED and REFUND_PENDING, which need somebody to act. */
const STATE = {
  ACTIVE: ['Active', 'good'], PAUSED: ['Paused', 'warn'], SUSPENDED: ['Paused', 'warn'], REFUND_PENDING: ['Refund due', 'warn'],
  EXPIRED: ['Ended', 'bad'], CANCELLED: ['Cancelled', ''], REFUNDED: ['Refunded', ''],
};
export function membershipState(m) {
  if (!m.subscription_id) return ['No plan', ''];
  if (owesMoney(m)) return ['Not paid', 'bad'];
  return STATE[m.lifecycle_status] || [String(m.lifecycle_status || 'Active').toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()), ''];
}

export default function MembersTable({ members = [], onPick, filter, onFilter }) {
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const counts = useMemo(() => ({ owes: members.filter(owesMoney).length, ending: members.filter(endingSoon).length }), [members]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    let rows = members;
    if (q) rows = rows.filter((m) => `${m.name || ''} ${m.plan_name || ''}`.toLowerCase().includes(q));
    if (filter === 'owes') rows = rows.filter(owesMoney);
    if (filter === 'ending') rows = rows.filter(endingSoon);
    return [...rows].sort((a, b) => (filter === 'ending' ? daysUntil(a.end_date) - daysUntil(b.end_date) : 0)
      || String(a.name || '').localeCompare(String(b.name || '')));
  }, [members, query, filter]);

  if (!members.length) return <Empty art="people" title="No members yet" hint="Members appear here once they are added to the gym." />;

  return (
    <div className="grid gap-3">
      <Chips label="Which members" value={filter} onChange={(v) => { onFilter(v); setLimit(PAGE); }}
        options={[['', 'All', members.length], ['owes', 'Not paid', counts.owes], ['ending', 'Ending soon', counts.ending]]} />
      {members.length > 8 && <input type="search" value={query} onChange={(e) => { setQuery(e.target.value); setLimit(PAGE); }} placeholder="Search a name or plan" aria-label="Search members" className="input" />}
      {shown.length ? (
        <div className="ws-group ws-people">
          {shown.slice(0, limit).map((m) => {
            const [text, tone] = membershipState(m);
            return (
              <button key={m.id} type="button" className="ws-row" onClick={() => onPick(m)}>
                <Avatar name={m.name} size={38} />
                <span className="ws-row-main">
                  <span className="ws-row-title truncate">{m.name}</span>
                  <span className="ws-row-sub">{m.subscription_id ? [m.plan_name, endsLabel(m)].filter(Boolean).join(' · ') : 'Tap to add a membership'}</span>
                </span>
                <span className={`ws-tag${tone ? ` is-${tone}` : ''}`}>{text}</span>
                <ChevronRight className="ws-row-chev" size={18} strokeWidth={2} aria-hidden="true" />
              </button>
            );
          })}
        </div>
      ) : (
        <Empty art={query ? 'search' : filter === 'owes' ? 'coins' : filter === 'ending' ? 'calendar' : 'search'} title={filter === 'owes' && !query ? 'Everyone has paid' : filter === 'ending' && !query ? 'No plans end soon' : 'Nobody matches'} hint={query ? 'Check the spelling, or pick All.' : 'Nothing to do here.'} />
      )}
      {shown.length > limit && <button type="button" className="btn-secondary w-full sm:w-auto" onClick={() => setLimit((n) => n + PAGE)}>Show more</button>}
    </div>
  );
}
