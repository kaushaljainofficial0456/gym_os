/**
 * TODAY -- the desk's worklist: whose membership is ending or just ended,
 * who owes money, which enquiries are due a call, whose birthday it is.
 * Each row has Call and WhatsApp (a message already typed, sent by a
 * person) and opens the member. Everything comes from GET /api/manager/today.
 */
import Icon from '../../components/Icon.jsx';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { PageSkeleton, ErrorState, Avatar } from '../../components/UI.jsx';
import { usePortal, inr, fmtDate, ContactButtons, messages, LeadStatus, LEAD_SOURCE_LABEL, Forbidden } from './portal.jsx';

function Section({ title, sub, count, children, action }) {
  return (
    <section className="card p-5">
      <div className="mp-card-head">
        <div>
          <h2 className="mp-section-title flex items-center gap-2">{title} <span className="mp-count">{count}</span></h2>
          <p className="t-sub" style={{ fontSize: 14 }}>{sub}</p>
        </div>
        {action}
      </div>
      <div className="mp-list">{children}</div>
    </section>
  );
}

function Row({ to, name, sub, right, children }) {
  return (
    <div className="mp-row mp-row--wrap">
      <Link to={to} className="flex items-center gap-3 min-w-0 flex-1">
        <Avatar name={name} size={36} />
        <span className="mp-row-main"><span className="mp-row-title block truncate">{name}</span><span className="mp-row-sub block truncate">{sub}</span></span>
        {right}
      </Link>
      {children}
    </div>
  );
}

export default function Today() {
  const portal = usePortal();
  const nav = useNavigate();
  const { data, loading, error, reload } = useFetch(() => api('/manager/today'), [], { keep: '/manager/today' });
  if (!portal.can('dashboard.view')) return <Forbidden what="today's list" />;
  if (loading && !data) return <PageSkeleton variant="list" />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const gym = portal.gym?.name || 'the gym';
  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  // A list the server left out (null) is one this account may not see.
  const waiting = (data.renewals?.length || 0) + (data.dues?.length || 0) + (data.leads?.length || 0) + (data.birthdays?.length || 0);
  const lists = [data.renewals, data.dues, data.leads, data.birthdays].filter((l) => l?.length).length;
  const nothingVisible = !data.renewals && !data.dues && !data.leads && !data.birthdays;

  return (
    <div className="grid gap-5">
      <div className="flex items-end justify-between gap-4 flex-wrap">
        <div className="min-w-0">
          <h1 className="t-title">{greet}, {String(portal.user?.name || '').split(' ')[0]}</h1>
          <p className="t-sub mt-1.5">{fmtDate(data.today)} · {data.checkinsToday} checked in today</p>
        </div>
        <div className="flex gap-2 flex-wrap">
          {portal.can('checkin.record') && <button className="btn-primary" onClick={() => nav('/manager/checkin')}>Check in</button>}
          {portal.can('members.create') && <button className="btn-secondary" onClick={() => nav('/manager/members/new')}>New member</button>}
          {portal.can('leads.manage') && <button className="btn-secondary" onClick={() => nav('/manager/leads?new=1')}>New enquiry</button>}
        </div>
      </div>

      {/* Only what needs somebody today. Four cards saying "nothing here"
          made an empty day look like work. */}
      {!waiting && !nothingVisible && (
        <div className="card p-5"><div className="mp-allclear"><span aria-hidden="true"><Icon name="check" size={17} strokeWidth={2.4} /></span>
          <div><b>All done for today</b><div className="t-sub">No renewals, dues or calls are waiting.</div></div></div></div>
      )}

      <div className={`grid gap-4${lists > 1 ? ' xl:grid-cols-2' : ''}`}>
        {data.renewals?.length > 0 && (
        <Section title="Remind to renew" sub="Ending this week, or ended in the last month" count={data.renewals.length}>
          {data.renewals.map((m) => (
            <Row key={m.id} to={`/manager/members/${m.id}`} name={m.name}
              sub={`${m.planName} · ${m.daysLeft != null && m.daysLeft >= 0 ? (m.daysLeft === 0 ? 'ends today' : `ends in ${m.daysLeft} day${m.daysLeft === 1 ? '' : 's'}`) : `ended ${fmtDate(m.endDate)}`}`}>
              <ContactButtons phone={m.phone} text={messages.renewal(m, gym)} />
            </Row>
          ))}
        </Section>
        )}

        {data.dues?.length > 0 && (
          <Section title="Collect money" sub="They still owe this for their membership" count={data.dues.length}>
            {data.dues.map((m) => (
              <Row key={m.id} to={`/manager/members/${m.id}`} name={m.name} sub={m.planName || 'Membership'}
                right={<b className="tabular-nums shrink-0" style={{ color: 'rgb(var(--warn-rgb))' }}>{inr(m.outstanding)}</b>}>
                <ContactButtons phone={m.phone} text={messages.dues(m, gym)} />
              </Row>
            ))}
          </Section>
        )}

        {data.leads?.length > 0 && (
          <Section title="Call back" sub="People who asked about joining" count={data.leads.length}
            action={<Link to="/manager/leads" className="btn-ghost btn-sm">All enquiries</Link>}>
            {data.leads.map((l) => (
              <Row key={l.id} to={`/manager/leads?open=${l.id}`} name={l.name}
                sub={`${LEAD_SOURCE_LABEL[l.source] || l.source}${l.interest ? ` · ${l.interest}` : ''}${l.nextFollowUp ? ` · due ${fmtDate(l.nextFollowUp)}` : ''}`}
                right={<LeadStatus status={l.status} />}>
                <ContactButtons phone={l.phone} text={messages.lead(l, gym)} />
              </Row>
            ))}
          </Section>
        )}

        {data.birthdays?.length > 0 && (
        <Section title="Birthdays" sub="This week" count={data.birthdays.length}>
          {data.birthdays.map((m) => (
            <Row key={m.id} to={`/manager/members/${m.id}`} name={m.name} sub={m.today ? 'Today' : fmtDate(`2000-${m.dateOfBirth.slice(5)}`).replace(' 2000', '')}>
              <ContactButtons phone={m.phone} text={messages.birthday(m, gym)} />
            </Row>
          ))}
        </Section>
        )}
      </div>
      {nothingVisible && (
        <p className="t-sub">Your account can't see member lists. Ask your gym owner for “View members” if you need renewals and birthdays here.</p>
      )}
      {waiting > 0 && <p className="t-sub" style={{ fontSize: 14 }}>WhatsApp opens with the message already written. You press send.</p>}
    </div>
  );
}
