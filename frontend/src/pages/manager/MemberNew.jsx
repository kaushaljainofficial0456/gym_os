/**
 * REGISTER A MEMBER -- details, then plan and payment, then a review, then
 * one POST /api/manager/members that creates the account, the gym
 * membership, the payment and the receipt together (or none of them).
 *
 * The request carries an id that stays the same across retries of this one
 * submission, so a double-click or a retried request cannot register the
 * same person twice or take the same payment twice.
 *
 * No password is set or shown here. The member gets a one-time link to
 * choose their own; this screen reports truthfully whether that email went.
 */
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, downloadFile } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Card, PageHeader, Button, Spinner, ErrorState, Empty } from '../../components/UI.jsx';
import SaleFields, { emptySale, saleTotals, saleErrors, salePayload } from './SaleFields.jsx';
import { usePortal, Field, Notice, inr, fmtDate, GENDER_LABEL, METHOD_LABEL, previewEndDate, useRequestId, errText, inviteNotice, Forbidden, LEAD_SOURCE_LABEL } from './portal.jsx';
import { DateField, SelectField } from '../../components/pick/index.js';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^[+\d][\d\s-]{6,19}$/;

const emptyDetails = {
  name: '', email: '', phone: '', gender: '', dateOfBirth: '', address: '',
  emergencyContactName: '', emergencyContactPhone: '', referralSource: '', notes: '',
};

function detailErrors(d, today) {
  const e = {};
  if (d.name.trim().length < 2) e.name = 'Enter the full name.';
  if (!EMAIL.test(d.email.trim())) e.email = 'Enter a valid email address.';
  if (!PHONE.test(d.phone.trim())) e.phone = 'Enter a valid phone number.';
  if (!d.gender) e.gender = 'Choose one.';
  if (d.dateOfBirth && d.dateOfBirth >= today) e.dateOfBirth = 'Date of birth must be in the past.';
  if (d.emergencyContactPhone && !PHONE.test(d.emergencyContactPhone.trim())) e.emergencyContactPhone = 'Enter a valid phone number.';
  return e;
}

export default function MemberNew() {
  const portal = usePortal();
  const nav = useNavigate();
  const today = portal.today;
  const canPay = portal.can('payments.record');
  const { data, loading, error, reload } = useFetch(() => api('/manager/plans'), []);
  const plans = data?.plans || [];

  const [step, setStep] = useState(1);
  const [d, setD] = useState(emptyDetails);
  const [sale, setSale] = useState(() => ({ ...emptySale(today), status: canPay ? 'PAID' : 'UNPAID' }));
  const [sendInvite, setSendInvite] = useState(true);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  const [phoneConfirm, setPhoneConfirm] = useState(null);
  const [done, setDone] = useState(null);
  const requestId = useRequestId();

  // Registering an enquiry (/manager/members/new?lead=<id>): fill in what the
  // enquiry already has; the server closes it as joined in the same write.
  const [params] = useSearchParams();
  const leadParam = params.get('lead');
  const [lead, setLead] = useState(null);
  useEffect(() => {
    if (!leadParam || !portal.can('leads.manage')) return undefined;
    let alive = true;
    api('/manager/leads?status=OPEN').then((r) => {
      const l = r.leads.find((x) => x.id === leadParam);
      if (!alive || !l) return;
      setLead(l);
      setD((cur) => ({ ...cur, name: cur.name || l.name, phone: cur.phone || l.phone, email: cur.email || l.email || '',
        referralSource: cur.referralSource || LEAD_SOURCE_LABEL[l.source] || l.source, notes: cur.notes || l.notes || '' }));
    }).catch(() => {});
    return () => { alive = false; };
  }, [leadParam]); // eslint-disable-line react-hooks/exhaustive-deps

  const plan = plans.find((p) => p.id === sale.planId) || null;
  const totals = useMemo(() => saleTotals(sale, plan), [sale, plan]);
  const endDate = plan ? previewEndDate(sale.startDate, plan.durationCount, plan.durationUnit) : null;
  const dErr = touched ? detailErrors(d, today) : {};
  const sErr = touched ? saleErrors(sale, plan, totals, today) : {};

  if (!portal.can('members.create')) return <Forbidden what="member registration" />;
  if (loading) return <Spinner />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!plans.length) {
    return (
      <Empty art="clipboard" title="No membership plans yet"
        hint={portal.can('plans.manage') ? 'Create a plan before registering members.' : 'Ask the gym owner to create a membership plan first.'}
        action={portal.can('plans.manage') && <button className="btn-primary" onClick={() => nav('/manager/plans')}>Create a plan</button>} />
    );
  }

  const on = (k) => (e) => setD({ ...d, [k]: e.target.value });
  // Any edit after a failed submit is a new submission, with a new request id.
  const edit = (fn) => (...a) => { setProblem(null); requestId.reset(); fn(...a); };

  const next = () => {
    setTouched(true);
    if (step === 1 && !Object.keys(detailErrors(d, today)).length) { setTouched(false); setStep(2); }
    else if (step === 2 && !Object.keys(saleErrors(sale, plan, totals, today)).length) { setTouched(false); setStep(3); }
  };

  const submit = async (confirmDuplicatePhone = false) => {
    if (busy) return;
    setBusy(true); setProblem(null);
    try {
      const body = {
        name: d.name.trim(), email: d.email.trim(), phone: d.phone.trim(), gender: d.gender,
        dateOfBirth: d.dateOfBirth || null, address: d.address.trim() || null,
        emergencyContactName: d.emergencyContactName.trim() || null, emergencyContactPhone: d.emergencyContactPhone.trim() || null,
        referralSource: d.referralSource.trim() || null, notes: d.notes.trim() || null,
        ...salePayload(sale, totals),
        sendInvite, confirmDuplicatePhone, idempotencyKey: requestId.get(), leadId: lead?.id || null,
      };
      const res = await api('/manager/members', { method: 'POST', body: JSON.stringify(body) });
      setDone(res);
      requestId.reset();
    } catch (e) {
      const code = e.data?.code;
      if (code === 'phone_duplicate') setPhoneConfirm(e.data);
      else setProblem({ text: errText(e), memberId: code === 'member_exists' ? e.data.memberId : null });
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    const notice = inviteNotice(done.invite, d.email.trim());
    return (
      <div className="grid gap-5 max-w-2xl">
        <PageHeader title={done.replayed ? 'Already registered' : 'Member registered'} sub={d.name} />
        <Card>
          <dl className="mp-dl">
            <dt>Plan</dt><dd>{plan?.name}</dd>
            <dt>Membership</dt><dd>{done.lifecycle === 'PENDING_PAYMENT' ? 'Awaiting payment — not active until paid (gym setting)' : done.lifecycle === 'ACTIVE' ? 'Active' : done.lifecycle || '—'}</dd>
            <dt>Payment</dt><dd>{done.paymentState === 'PAID' ? 'Paid in full' : done.paymentState === 'PARTIAL' ? 'Partially paid' : done.paymentState === 'UNPAID' ? 'Unpaid' : '—'}</dd>
            {done.receiptNumber && (<><dt>Receipt</dt><dd>{done.receiptNumber}</dd></>)}
          </dl>
        </Card>
        {notice && <Notice tone={done.invite?.delivered ? 'good' : 'warn'}>{notice}</Notice>}
        <div className="flex gap-2 flex-wrap">
          <button className="btn-primary" onClick={() => nav(`/manager/members/${done.memberId}`, { replace: true })}>Open profile</button>
          {done.paymentId && portal.can('receipts.generate') && (
            <button className="btn-secondary" onClick={() => downloadFile(`/manager/payments/${done.paymentId}/receipt`, `receipt-${done.receiptNumber || done.paymentId}.pdf`).catch((e) => setProblem({ text: errText(e) }))}>Download receipt</button>
          )}
          <button className="btn-ghost" onClick={() => { setDone(null); setD(emptyDetails); setSale({ ...emptySale(today), status: canPay ? 'PAID' : 'UNPAID' }); setStep(1); }}>Register another</button>
        </div>
        {problem && <Notice tone="bad">{problem.text}</Notice>}
      </div>
    );
  }

  return (
    <div className="grid gap-5 max-w-3xl">
      <PageHeader title="New member" onBack={() => (step > 1 ? setStep(step - 1) : nav('/manager/members'))}
        sub={['Member details', 'Plan and payment', 'Review and confirm'][step - 1] + ` · step ${step} of 3`} />
      {lead && <Notice>Registering the enquiry from {lead.name}. Registering closes it as joined.</Notice>}
      {step === 1 && !lead && portal.can('members.import') && (
        <Notice>Already a member of your gym? <Link className="link" to="/manager/members/import">Import a list</Link> keeps their current plan and expiry date, and many at once.</Notice>
      )}

      {step === 1 && (
        <Card>
          <div className="mp-form">
            <Field label="Full name" error={dErr.name}><input className="input" autoComplete="off" value={d.name} onChange={edit(on('name'))} aria-invalid={!!dErr.name} /></Field>
            <Field label="Email" error={dErr.email} hint="Their account setup link goes here."><input className="input" type="email" autoComplete="off" value={d.email} onChange={edit(on('email'))} aria-invalid={!!dErr.email} /></Field>
            <Field label="Phone" error={dErr.phone}><input className="input" type="tel" value={d.phone} onChange={edit(on('phone'))} aria-invalid={!!dErr.phone} /></Field>
            <Field label="Gender" error={dErr.gender}>
              <SelectField value={d.gender} onChange={edit(on('gender'))} aria-invalid={!!dErr.gender}>
                <option value="">Choose…</option>
                {Object.entries(GENDER_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </SelectField>
            </Field>
            <Field label="Date of birth" optional error={dErr.dateOfBirth}><DateField far max={today} value={d.dateOfBirth} onChange={edit(on('dateOfBirth'))} /></Field>
            <Field label="How did they hear about the gym?" optional><input className="input" maxLength={80} value={d.referralSource} onChange={edit(on('referralSource'))} /></Field>
            <div className="mp-span"><Field label="Address" optional><input className="input" maxLength={300} value={d.address} onChange={edit(on('address'))} /></Field></div>
            <Field label="Emergency contact name" optional><input className="input" maxLength={80} value={d.emergencyContactName} onChange={edit(on('emergencyContactName'))} /></Field>
            <Field label="Emergency contact phone" optional error={dErr.emergencyContactPhone}><input className="input" type="tel" value={d.emergencyContactPhone} onChange={edit(on('emergencyContactPhone'))} /></Field>
            <div className="mp-span"><Field label="Notes" optional><textarea className="input" rows={3} maxLength={1000} value={d.notes} onChange={edit(on('notes'))} /></Field></div>
          </div>
        </Card>
      )}

      {step === 2 && (
        <Card>
          <SaleFields sale={sale} set={edit(setSale)} plans={plans} plan={plan} totals={totals} errors={sErr} canPay={canPay} today={today} endDate={endDate} />
        </Card>
      )}

      {step === 3 && (
        <>
          <Card>
            <div className="mp-section-title">Member</div>
            <dl className="mp-dl">
              <dt>Name</dt><dd>{d.name}</dd>
              <dt>Email</dt><dd>{d.email}</dd>
              <dt>Phone</dt><dd>{d.phone}</dd>
              <dt>Gender</dt><dd>{GENDER_LABEL[d.gender]}</dd>
              {d.dateOfBirth && (<><dt>Date of birth</dt><dd>{fmtDate(d.dateOfBirth)}</dd></>)}
              {d.address && (<><dt>Address</dt><dd>{d.address}</dd></>)}
              {d.emergencyContactName && (<><dt>Emergency contact</dt><dd>{d.emergencyContactName} {d.emergencyContactPhone}</dd></>)}
            </dl>
          </Card>
          <Card>
            <div className="mp-section-title">Membership and payment</div>
            <dl className="mp-dl">
              <dt>Plan</dt><dd>{plan?.name} · {plan?.durationLabel}</dd>
              <dt>Dates</dt><dd>{fmtDate(sale.startDate)} – {fmtDate(endDate)}</dd>
              <dt>Plan price</dt><dd>{inr(totals.list)}</dd>
              {totals.discount > 0 && (<><dt>Discount</dt><dd>− {inr(totals.discount)}</dd></>)}
              <dt>Payable</dt><dd><b>{inr(totals.payable)}</b></dd>
              <dt>Received</dt><dd><b>{inr(totals.received)}</b>{sale.status !== 'UNPAID' && ` · ${METHOD_LABEL[sale.method]} on ${fmtDate(sale.paidOn)}`}</dd>
              <dt>Outstanding</dt><dd>{inr(totals.outstanding)}</dd>
            </dl>
            {sale.status !== 'UNPAID' && <p className="t-sub mt-3" style={{ fontSize: '.78rem' }}>This payment is recorded by staff. The receipt will say it was not verified by a payment gateway.</p>}
          </Card>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-1" checked={sendInvite} onChange={(e) => setSendInvite(e.target.checked)} />
            <span>Email {d.email || 'the member'} a link to set up their Barbell account. Nobody at the gym sees or sets their password.</span>
          </label>
        </>
      )}

      {problem && (
        <Notice tone="bad">
          {problem.text}{' '}
          {problem.memberId && <Link to={`/manager/members/${problem.memberId}`} style={{ color: 'var(--accent)', fontWeight: 600 }}>Open their profile</Link>}
        </Notice>
      )}
      {phoneConfirm && (
        <Notice tone="warn">
          <p className="mb-3">{phoneConfirm.error}</p>
          <div className="flex gap-2 flex-wrap">
            <Button size="sm" loading={busy} onClick={() => { setPhoneConfirm(null); submit(true); }}>Yes, a different person — register</Button>
            <button className="btn-secondary btn-sm" onClick={() => nav(`/manager/members/${phoneConfirm.memberId}`)}>Open {phoneConfirm.memberName}</button>
            <button className="btn-ghost btn-sm" onClick={() => { setPhoneConfirm(null); setStep(1); }}>Edit phone</button>
          </div>
        </Notice>
      )}

      <div className="flex gap-2 justify-end">
        {step > 1 && <button className="btn-secondary" onClick={() => setStep(step - 1)} disabled={busy}>Back</button>}
        {step < 3 ? <button className="btn-primary" onClick={next}>Continue</button>
          : <Button loading={busy} disabled={!!phoneConfirm} onClick={() => submit(false)}>Confirm and register</Button>}
      </div>
    </div>
  );
}
