/**
 * ENQUIRIES -- everyone who asked about the gym and has not joined yet.
 * The pipeline is New → Contacted → Trial → Joined (or Lost, with a
 * reason). Each enquiry carries its next follow-up date; the ones due
 * today show on Today. "Register" opens member registration with their
 * details filled in, and registering closes the enquiry as joined.
 */
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { PageHeader, Spinner, ErrorState, Empty, Modal, Button, Toast, Avatar } from '../../components/UI.jsx';
import { usePortal, Field, Notice, fmtDate, fmtDateTime, errText, Forbidden, ContactButtons, messages, LeadStatus, LEAD_SOURCE_LABEL, addDays } from './portal.jsx';
import { DateField, SelectField } from '../../components/pick/index.js';

const TABS = [['DUE', 'Call today'], ['OPEN', 'All open'], ['NEW', 'New'], ['CONTACTED', 'Contacted'], ['TRIAL', 'Trial'], ['CONVERTED', 'Joined'], ['LOST', 'Lost']];

export default function Leads() {
  const portal = usePortal();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState('DUE');
  const [q, setQ] = useState('');
  const { data, loading, error, reload } = useFetch(() => api(`/manager/leads?status=${tab}&q=${encodeURIComponent(q)}`), [tab, q], { keep: `/manager/leads:${tab}:${q}` });
  const [dialog, setDialog] = useState(null);
  const [toast, setToast] = useState('');

  // ?new=1 opens "Add enquiry"; ?open=<id> opens one (from search or Today).
  useEffect(() => {
    if (params.get('new')) { setDialog({ t: 'edit' }); setParams({}, { replace: true }); }
  }, [params, setParams]);
  useEffect(() => {
    const openId = params.get('open');
    if (!openId || !data) return;
    const found = data.leads.find((l) => l.id === openId);
    if (found) { setDialog({ t: 'edit', lead: found }); setParams({}, { replace: true }); }
    else if (tab !== 'OPEN' && tab !== 'CONVERTED') setTab('OPEN');
  }, [params, data, tab, setParams]);

  if (!portal.can('leads.manage')) return <Forbidden what="enquiries" />;
  const gym = portal.gym?.name || 'the gym';
  const c = data?.counts || {};
  const done = (msg) => { setDialog(null); setToast(msg); reload({ silent: true }); };

  return (
    <div className="grid gap-5">
      <Toast message={toast} onDone={() => setToast('')} />
      <PageHeader title="Enquiries" sub={data ? `${(c.NEW || 0) + (c.CONTACTED || 0) + (c.TRIAL || 0)} open · ${data.conversionRate != null ? `${data.conversionRate}% join rate` : 'no closed enquiries yet'}` : ' '}
        right={<button className="btn-primary" onClick={() => setDialog({ t: 'edit' })}>Add enquiry</button>} />
      <div className="grid gap-3">
        <div className="mp-tabs" role="tablist">
          {TABS.filter(([k]) => ['DUE', 'OPEN'].includes(k) || k === tab || c[k] > 0).map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{l}{data && <b>{k === 'OPEN' ? (c.NEW || 0) + (c.CONTACTED || 0) + (c.TRIAL || 0) : c[k] || 0}</b>}</button>)}
        </div>
        <input className="input" type="search" placeholder="Search by name, phone or email" aria-label="Search enquiries" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {error ? <ErrorState error={error} onRetry={reload} /> : loading && !data ? <Spinner /> : !data.leads.length ? (
        <Empty art="chat" title={tab === 'DUE' ? 'Nobody to call today' : 'No enquiries here'} hint="Add walk-ins, calls and Instagram messages so nobody slips through." action={<button className="btn-primary" onClick={() => setDialog({ t: 'edit' })}>Add enquiry</button>} />
      ) : (
        <div className="card px-5 py-2 mp-list">
          {data.leads.map((l) => (
            <div key={l.id} className="mp-row mp-row--wrap">
              <button className="flex items-center gap-3 min-w-0 flex-1 text-left" onClick={() => setDialog({ t: 'edit', lead: l })}>
                <Avatar name={l.name} size={38} />
                <span className="mp-row-main">
                  <span className="mp-row-title block truncate">{l.name} <LeadStatus status={l.status} /></span>
                  <span className="mp-row-sub block truncate">
                    {[l.phone, LEAD_SOURCE_LABEL[l.source] || l.source, l.interest].filter(Boolean).join(' · ')}
                    {l.status === 'LOST' && l.lostReason ? ` · ${l.lostReason}` : ''}
                    {['NEW', 'CONTACTED', 'TRIAL'].includes(l.status) && l.nextFollowUp ? ` · follow up ${l.nextFollowUp <= data.today ? (l.nextFollowUp < data.today ? `overdue (${fmtDate(l.nextFollowUp)})` : 'today') : fmtDate(l.nextFollowUp)}` : ''}
                  </span>
                </span>
              </button>
              {l.status === 'CONVERTED' ? (
                l.convertedMemberId && <Link className="btn-secondary btn-sm" to={`/manager/members/${l.convertedMemberId}`}>Open member</Link>
              ) : (
                <span className="flex gap-1.5 flex-wrap">
                  <ContactButtons phone={l.phone} text={messages.lead(l, gym)} />
                  {l.status !== 'LOST' && portal.can('members.create') && <button className="btn-primary btn-sm" onClick={() => nav(`/manager/members/new?lead=${l.id}`)}>Register</button>}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
      {dialog?.t === 'edit' && <LeadModal lead={dialog.lead} sources={data?.sources || Object.keys(LEAD_SOURCE_LABEL)} today={portal.today}
        onClose={() => setDialog(null)} onDone={done} onRegister={(l) => nav(`/manager/members/new?lead=${l.id}`)} canRegister={portal.can('members.create')} />}
    </div>
  );
}

function LeadModal({ lead, sources, today, onClose, onDone, onRegister, canRegister }) {
  const [f, setF] = useState({
    name: lead?.name || '', phone: lead?.phone || '', email: lead?.email || '', source: lead?.source || 'walk_in',
    interest: lead?.interest || '', nextFollowUp: lead?.nextFollowUp || today, notes: lead?.notes || '',
    status: lead?.status || 'NEW', lostReason: lead?.lostReason || '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [memberHit, setMemberHit] = useState(null);
  const on = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const closed = lead?.status === 'CONVERTED';

  const save = async (patch = {}) => {
    const v = { ...f, ...patch };
    if (v.name.trim().length < 2) { setError('Enter their name.'); return; }
    if (!/^[+\d][\d\s-]{6,19}$/.test(v.phone.trim())) { setError('Enter a valid phone number.'); return; }
    if (v.status === 'LOST' && !v.lostReason.trim()) { setError('Say why the enquiry was lost.'); return; }
    setBusy(true); setError(''); setMemberHit(null);
    const body = {
      name: v.name.trim(), phone: v.phone.trim(), email: v.email.trim() || null, source: v.source, interest: v.interest.trim() || null,
      nextFollowUp: v.nextFollowUp || null, notes: v.notes.trim() || null,
    };
    try {
      if (lead) await api(`/manager/leads/${lead.id}`, { method: 'PATCH', body: JSON.stringify({ ...body, status: v.status, lostReason: v.status === 'LOST' ? v.lostReason.trim() : null }) });
      else await api('/manager/leads', { method: 'POST', body: JSON.stringify(body) });
      onDone(lead ? 'Enquiry saved' : 'Enquiry added');
    } catch (e) {
      if (e.data?.code === 'is_member') setMemberHit(e.data);
      setError(errText(e)); setBusy(false);
    }
  };
  const quick = [['Tomorrow', 1], ['In 3 days', 3], ['Next week', 7]];

  return (
    <Modal open wide onClose={onClose} title={lead ? lead.name : 'New enquiry'} sub={lead ? `Added ${fmtDateTime(lead.createdAt)}${lead.createdBy ? ` by ${lead.createdBy}` : ''}` : null}
      footer={closed ? <div className="flex justify-end"><button className="btn-secondary" onClick={onClose}>Close</button></div> : (
        <div className="flex gap-2 justify-end flex-wrap">
          {lead && canRegister && f.status !== 'LOST' && <button className="btn-secondary mr-auto" onClick={() => onRegister(lead)}>Register as member</button>}
          <button className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <Button loading={busy} onClick={() => save()}>{lead ? 'Save' : 'Add enquiry'}</Button>
        </div>
      )}>
      {closed ? <p className="text-sm">This enquiry joined as a member.</p> : (
        <div className="mp-form">
          <Field label="Name"><input className="input" value={f.name} onChange={on('name')} /></Field>
          <Field label="Phone"><input className="input" type="tel" value={f.phone} onChange={on('phone')} /></Field>
          <Field label="Email" optional><input className="input" type="email" value={f.email} onChange={on('email')} /></Field>
          <Field label="Source">
            <SelectField value={f.source} onChange={on('source')}>{sources.map((s) => <option key={s} value={s}>{LEAD_SOURCE_LABEL[s] || s}</option>)}</SelectField>
          </Field>
          <Field label="Interested in" optional hint="e.g. weight loss, personal training, quarterly plan"><input className="input" maxLength={120} value={f.interest} onChange={on('interest')} /></Field>
          {lead && (
            <Field label="Stage">
              <SelectField value={f.status} onChange={on('status')}>
                <option value="NEW">New</option><option value="CONTACTED">Contacted</option><option value="TRIAL">Trial booked / done</option><option value="LOST">Lost</option>
              </SelectField>
            </Field>
          )}
          {f.status === 'LOST' ? (
            <div className="mp-span"><Field label="Why was it lost?"><input className="input" maxLength={200} value={f.lostReason} onChange={on('lostReason')} placeholder="Too far, price, joined elsewhere…" /></Field></div>
          ) : (
            <div className="mp-span">
              <Field label="Next follow-up">
                <div className="flex gap-2 flex-wrap items-center">
                  <DateField style={{ maxWidth: 200 }} value={f.nextFollowUp || ''} onChange={on('nextFollowUp')} />
                  {quick.map(([l, d]) => <button type="button" key={l} className="btn-ghost btn-sm" onClick={() => setF({ ...f, nextFollowUp: addDays(today, d) })}>{l}</button>)}
                </div>
              </Field>
            </div>
          )}
          <div className="mp-span"><Field label="Notes" optional><textarea className="input" rows={3} maxLength={1000} value={f.notes} onChange={on('notes')} /></Field></div>
        </div>
      )}
      {error && <div className="mt-3"><Notice tone="bad">{error} {memberHit && <Link to={`/manager/members/${memberHit.memberId}`} style={{ color: 'var(--accent)', fontWeight: 600 }}>Open member</Link>}</Notice></div>}
    </Modal>
  );
}
