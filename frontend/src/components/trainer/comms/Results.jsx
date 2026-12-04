/**
 * RESULTS -- per campaign: how many members were contacted, how many calls
 * connected and messages were delivered, the replies, and what members did
 * afterwards (a visit within 7 days, a renewal within 14). Those last two are
 * shown as association only: the server says so, and so does this screen.
 */
import { useState } from 'react';
import { Card, ErrorState, PageSkeleton } from '../../UI.jsx';
import { Pill, SectionHead, Tag, inr, num, useApi } from './shared.jsx';

const PERIODS = [[7, '7 days'], [30, '30 days'], [90, '90 days'], [180, '6 months']];

const pct = (part, whole) => (whole ? `${Math.round((part / whole) * 100)}%` : '–');

export default function Results({ go }) {
  const [days, setDays] = useState(30);
  const a = useApi(`/followups/analytics?days=${days}`);

  return (
    <div className="space-y-5">
      <div className="flex gap-1.5 overflow-x-auto no-scrollbar" role="group" aria-label="Period">
        {PERIODS.map(([d, label]) => <Pill key={d} on={days === d} onClick={() => setDays(d)} aria-pressed={days === d}>{label}</Pill>)}
      </div>
      {a.loading ? <PageSkeleton label="Adding up results" /> : a.error ? <ErrorState error={a.error} onRetry={a.reload} /> : (
        <Body data={a.data} go={go} />
      )}
    </div>
  );
}

function Body({ data, go }) {
  const list = [...(data.campaigns || [])].sort((x, y) => y.members - x.members);
  if (list.length === 0) {
    return (
      <Card className="p-5 text-[15px]" style={{ color: 'var(--mute)' }}>
        No campaign has contacted anyone in the last {data.days} days. Results appear here once a running campaign calls or messages members.
        {go && <div className="mt-3"><button type="button" className="btn btn-sm" onClick={() => go('campaigns')}>Open campaigns</button></div>}
      </Card>
    );
  }

  const total = list.reduce((t, c) => ({
    members: t.members + c.members, visited: t.visited + c.visited_within_7d, renewed: t.renewed + c.renewed_within_14d, spend: t.spend + c.spend,
  }), { members: 0, visited: 0, renewed: 0, spend: 0 });

  return (
    <>
      <section>
        <SectionHead title={`Last ${data.days} days`} />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <Stat label="Members contacted" value={num(total.members)} />
          <Stat label="Came in within 7 days" value={num(total.visited)} sub={pct(total.visited, total.members)} />
          <Stat label="Renewed within 14 days" value={num(total.renewed)} sub={pct(total.renewed, total.members)} />
          <Stat label="Spent" value={inr(total.spend)} sub={total.visited ? `${inr(total.spend / total.visited)} per member back` : 'Calls and messages used'} />
        </div>
      </section>

      <section>
        <SectionHead title="By campaign" />
        <div className="space-y-3">
          {list.map((c) => (
            <Card key={c.id} className="p-4">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="min-w-0">
                  <div className="font-semibold truncate" style={{ color: 'var(--ink)' }}>{c.name}</div>
                  <div className="text-[13px]" style={{ color: 'var(--mute)' }}>{num(c.members)} member{c.members === 1 ? '' : 's'} contacted · {inr(c.spend)} spent</div>
                </div>
                <div className="flex gap-1.5 flex-wrap">
                  {c.callbacks > 0 && <Tag tone="good">{num(c.callbacks)} asked for a call back</Tag>}
                  {c.opt_outs > 0 && <Tag tone="warn">{num(c.opt_outs)} asked to stop</Tag>}
                </div>
              </div>
              <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-3 text-[14px]">
                {c.calls > 0 && <Fig label="Calls connected" value={`${num(c.connected)} of ${num(c.calls)}`} sub={pct(c.connected, c.calls)} />}
                {c.messages > 0 && <Fig label="Messages delivered" value={`${num(c.delivered)} of ${num(c.messages)}`} sub={pct(c.delivered, c.messages)} />}
                <Fig label="Replies" value={num(c.responses)} sub="Key presses, answers and replies" />
                <Fig label="Came in within 7 days" value={num(c.visited_within_7d)} sub={pct(c.visited_within_7d, c.members)} />
                <Fig label="Renewed within 14 days" value={num(c.renewed_within_14d)} sub={pct(c.renewed_within_14d, c.members)} />
                {c.cost_per_return != null && <Fig label="Cost per member back" value={inr(c.cost_per_return)} />}
              </dl>
            </Card>
          ))}
        </div>
      </section>

      <p className="text-[13px]" style={{ color: 'var(--faint)' }}>
        Visits and renewals are counted from a member’s first contact in this period. They show what happened after the contact, not proof that the contact caused it.
      </p>
    </>
  );
}

function Stat({ label, value, sub }) {
  return (
    <Card className="p-4 h-full">
      <div className="text-[13px] leading-tight" style={{ color: 'var(--mute)' }}>{label}</div>
      <div className="text-[26px] font-bold tabular-nums mt-1" style={{ color: 'var(--ink)' }}>{value}</div>
      {sub && <div className="text-[13px]" style={{ color: 'var(--mute)' }}>{sub}</div>}
    </Card>
  );
}

function Fig({ label, value, sub }) {
  return (
    <div>
      <dt className="text-[13px]" style={{ color: 'var(--mute)' }}>{label}</dt>
      <dd className="font-semibold tabular-nums" style={{ color: 'var(--ink)' }}>{value}{sub && <span className="font-normal text-[13px]" style={{ color: 'var(--faint)' }}> · {sub}</span>}</dd>
    </div>
  );
}
