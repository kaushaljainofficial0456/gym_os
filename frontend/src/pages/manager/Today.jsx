/**
 * TODAY -- the desk's worklist: whose membership is ending or just ended,
 * who owes money, which enquiries are due a call, whose birthday it is.
 * Each row has Call and WhatsApp (a message already typed, sent by a
 * person) and opens the member. Everything comes from GET /api/manager/today.
 */
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { PageSkeleton, ErrorState, Avatar } from '../../components/UI.jsx';
import { usePortal, inr, fmtDate, ContactButtons, messages, LeadStatus, LEAD_SOURCE_LABEL, Forbidden } from './portal.jsx';

function Section({ title, sub, count, children, empty, action }) {
  return (
    <section className="card p-5">
      <div className="mp-card-head">
        <div>
          <h2 className="mp-today-title">{title} {count > 0 && <span className="mp-count">{count}</span>}</h2>
          {sub && <div className="t-sub" style={{ fontSize: '.76rem' }}>{sub}</div>}
        </div>
        {action}
      </div>
      {count ? <div className="mp-list">{children}</div> : <p className="t-sub text-sm">{empty}</p>}
    </section>
  );
}

function Row({ to, name, sub, right, children }) {
  return (
    <div className="mp-row">
      <Link to={to} className="flex items-center gap-3 min-w-0 flex-1">
        <Avatar name={name} size={36} />
        <span className="mp-row-main"><span className="mp-row-title block truncate">{name}</span><span className="mp-row-sub block truncate">{sub}</span></span>
      </Link>
      {right}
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
  const total = (data.renewals?.length || 0) + (data.dues?.length || 0) + (data.leads?.length || 0) + (data.birthdays?.filter((b) => b.today).length || 0);
  const nothingVisible = !data.renewals && !data.dues && !data.leads && !data.birthdays;

  return (
    <div className="grid gap-5">
      <div className="mp-hero">
        <div className="t-sub" style={{ fontSize: '.8rem' }}>{fmtDate(data.today)}</div>
        <h1>{greet}, {String(portal.user?.name || '').split(' ')[0]}</h1>
        <p className="t-sub mt-1">{total ? `${total} ${total === 1 ? 'person needs' : 'people need'} a call or a message today. ${data.checkinsToday} checked in so far.` : `Nothing waiting. ${data.checkinsToday} checked in so far.`}</p>
        <div className="mp-quick">
          {portal.can('checkin.record') && <button className="btn-primary" onClick={() => nav('/manager/checkin')}>Check a member in</button>}
          {portal.can('members.create') && <button className="btn-secondary" onClick={() => nav('/manager/members/new')}>Register member</button>}
          {portal.can('leads.manage') && <button className="btn-secondary" onClick={() => nav('/manager/leads?new=1')}>Add enquiry</button>}
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        {data.renewals && (
        <Section title="Renewals" sub="Ending within 7 days, or ended in the last 30 and not renewed" count={data.renewals.length} empty="No memberships ending this week.">
          {data.renewals.map((m) => (
            <Row key={m.id} to={`/manager/members/${m.id}`} name={m.name}
              sub={`${m.planName} · ${m.daysLeft != null && m.daysLeft >= 0 ? (m.daysLeft === 0 ? 'ends today' : `ends in ${m.daysLeft} day${m.daysLeft === 1 ? '' : 's'}`) : `ended ${fmtDate(m.endDate)}`}`}>
              <ContactButtons phone={m.phone} text={messages.renewal(m, gym)} />
            </Row>
          ))}
        </Section>
        )}

        {data.dues && (
          <Section title="Dues to collect" sub="Money owed on current memberships" count={data.dues.length} empty="Nobody owes anything. 🎉">
            {data.dues.map((m) => (
              <Row key={m.id} to={`/manager/members/${m.id}`} name={m.name} sub={m.planName || 'Membership'}
                right={<b className="tabular-nums shrink-0" style={{ color: 'rgb(var(--warn-rgb))' }}>{inr(m.outstanding)}</b>}>
                <ContactButtons phone={m.phone} text={messages.dues(m, gym)} />
              </Row>
            ))}
          </Section>
        )}

        {data.leads && (
          <Section title="Enquiries to follow up" sub="Due today or overdue" count={data.leads.length} empty="No enquiry is due a call."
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

        {data.birthdays && (
        <Section title="Birthdays" sub="Today and this week" count={data.birthdays.length} empty="No birthdays this week.">
          {data.birthdays.map((m) => (
            <Row key={m.id} to={`/manager/members/${m.id}`} name={m.name} sub={m.today ? 'Today 🎂' : fmtDate(`2000-${m.dateOfBirth.slice(5)}`).replace(' 2000', '')}>
              <ContactButtons phone={m.phone} text={messages.birthday(m, gym)} />
            </Row>
          ))}
        </Section>
        )}
      </div>
      {nothingVisible && (
        <p className="t-sub">Your account can't see member lists. Ask your gym owner for “View members” if you need renewals and birthdays here.</p>
      )}
      <p className="t-sub" style={{ fontSize: '.74rem' }}>WhatsApp opens with the message typed out; it is sent only when you press send.</p>
    </div>
  );
}
