/**
 * The dialogs a member's profile opens. Each one posts to one Manager API
 * route and reports the server's answer; none of them changes anything on
 * the screen until the server has said yes.
 */
import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api.js';
import { Modal, Button } from '../../components/UI.jsx';
import SaleFields, { emptySale, saleTotals, saleErrors, salePayload } from './SaleFields.jsx';
import { needsHomeBranch } from './branchBits.jsx';
import { Field, Notice, inr, fmtDate, METHOD_OPTIONS, METHOD_LABEL, GENDER_LABEL, KIND_LABEL, paise, useRequestId, errText, usePortal } from './portal.jsx';

function Footer({ onClose, busy, label, onSubmit, danger, disabled }) {
  return (
    <div className="flex gap-2 justify-end">
      <button className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
      <Button variant={danger ? 'danger' : 'primary'} loading={busy} disabled={disabled} onClick={onSubmit}>{label}</Button>
    </div>
  );
}

/** Runs one request with busy/error state; closes on success. */
function useSubmit(onDone) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (fn) => {
    if (busy) return;
    setBusy(true); setError('');
    try { const out = await fn(); onDone(out); } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  };
  return { busy, error, run, setError };
}

/* ── edit details ── */
export function EditMemberModal({ member, onClose, onDone }) {
  const [f, setF] = useState({
    name: member.name || '', email: member.email || '', phone: member.phone || '', gender: member.gender || 'prefer_not_to_say',
    dateOfBirth: member.dateOfBirth || '', address: member.address || '', emergencyContactName: member.emergencyContactName || '',
    emergencyContactPhone: member.emergencyContactPhone || '', referralSource: member.referralSource || '', registrationNotes: member.registrationNotes || '',
  });
  const s = useSubmit(onDone);
  const on = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = () => s.run(() => {
    const body = {
      name: f.name.trim(), phone: f.phone.trim(), gender: f.gender, dateOfBirth: f.dateOfBirth || null,
      address: f.address.trim() || null, emergencyContactName: f.emergencyContactName.trim() || null,
      emergencyContactPhone: f.emergencyContactPhone.trim() || null, referralSource: f.referralSource.trim() || null,
      registrationNotes: f.registrationNotes.trim() || null,
    };
    if (!member.account.claimed && f.email.trim().toLowerCase() !== String(member.email).toLowerCase()) body.email = f.email.trim();
    return api(`/manager/members/${member.id}`, { method: 'PATCH', body: JSON.stringify(body) });
  });
  return (
    <Modal open wide onClose={onClose} title="Edit member details" footer={<Footer onClose={onClose} busy={s.busy} label="Save changes" onSubmit={save} />}>
      <div className="mp-form">
        <Field label="Full name"><input className="input" value={f.name} onChange={on('name')} /></Field>
        <Field label="Email" hint={member.account.claimed ? 'The member has set up their account, so only they can change their email.' : 'Changing it cancels the old setup link.'}>
          <input className="input" type="email" value={f.email} onChange={on('email')} disabled={member.account.claimed} />
        </Field>
        <Field label="Phone"><input className="input" type="tel" value={f.phone} onChange={on('phone')} /></Field>
        <Field label="Gender">
          <select className="input" value={f.gender} onChange={on('gender')}>{Object.entries(GENDER_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        </Field>
        <Field label="Date of birth" optional><input className="input" type="date" value={f.dateOfBirth || ''} onChange={on('dateOfBirth')} /></Field>
        <Field label="Referral source" optional><input className="input" value={f.referralSource} onChange={on('referralSource')} /></Field>
        <div className="mp-span"><Field label="Address" optional><input className="input" value={f.address} onChange={on('address')} /></Field></div>
        <Field label="Emergency contact name" optional><input className="input" value={f.emergencyContactName} onChange={on('emergencyContactName')} /></Field>
        <Field label="Emergency contact phone" optional><input className="input" type="tel" value={f.emergencyContactPhone} onChange={on('emergencyContactPhone')} /></Field>
        <div className="mp-span"><Field label="Registration notes" optional><textarea className="input" rows={3} value={f.registrationNotes} onChange={on('registrationNotes')} /></Field></div>
      </div>
      {s.error && <div className="mt-3"><Notice tone="bad">{s.error}</Notice></div>}
    </Modal>
  );
}

/* ── a reason, for deactivate / reactivate / freeze / cancel ── */
export function ReasonModal({ title, body, label, danger, path, onClose, onDone, extra }) {
  const [reason, setReason] = useState('');
  const [days, setDays] = useState('');
  const s = useSubmit(onDone);
  const submit = () => {
    if (reason.trim().length < 3) { s.setError('Give a reason (at least 3 characters).'); return; }
    if (extra === 'days' && !(Number(days) >= 1 && Number(days) <= 365 && Number.isInteger(Number(days)))) { s.setError('Enter between 1 and 365 days.'); return; }
    s.run(() => api(path, { method: 'POST', body: JSON.stringify(extra === 'days' ? { days: Number(days), reason: reason.trim() } : { reason: reason.trim() }) }));
  };
  return (
    <Modal open onClose={onClose} title={title} footer={<Footer onClose={onClose} busy={s.busy} label={label} danger={danger} onSubmit={submit} />}>
      {body && <p className="t-sub mb-4 text-sm">{body}</p>}
      {extra === 'days' && (
        <div className="mb-4"><Field label="Days to add"><input className="input" type="number" min="1" max="365" value={days} onChange={(e) => setDays(e.target.value)} /></Field></div>
      )}
      <Field label="Reason" hint="Saved in the member's history."><textarea className="input" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      {s.error && <div className="mt-3"><Notice tone="bad">{s.error}</Notice></div>}
    </Modal>
  );
}

/* ── sell: new / renewal / upgrade / downgrade ── */
export function SellModal({ member, kind, plans, onClose, onDone }) {
  const portal = usePortal();
  const today = portal.today;
  const canPay = portal.can('payments.record');
  const [sale, setSale] = useState(() => ({ ...emptySale(today), startDate: '', status: canPay ? 'PAID' : 'UNPAID' }));
  const [quote, setQuote] = useState(null);
  const [quoteErr, setQuoteErr] = useState('');
  const [touched, setTouched] = useState(false);
  const requestId = useRequestId();
  const s = useSubmit(onDone);
  const plan = plans.find((p) => p.id === sale.planId) || null;

  // The server says what the dates and price would be -- the same function
  // the sale itself runs, so the dialog and the saved membership agree.
  useEffect(() => {
    if (!sale.planId) { setQuote(null); return undefined; }
    let alive = true;
    api(`/manager/members/${member.id}/memberships/quote`, { method: 'POST', body: JSON.stringify({ planId: sale.planId, kind, startDate: sale.startDate || null }) })
      .then((q) => { if (alive) { setQuote(q); setQuoteErr(''); } })
      .catch((e) => { if (alive) { setQuote(null); setQuoteErr(errText(e)); } });
    return () => { alive = false; };
  }, [sale.planId, sale.startDate, kind, member.id]);

  const totals = useMemo(() => saleTotals(sale, plan, quote?.listPrice), [sale, plan, quote]);
  const currentHomeId = member.homeBranchId || null;
  const needsHome = needsHomeBranch(portal, plan, currentHomeId);
  const errors = touched ? saleErrors({ ...sale, startDate: sale.startDate || quote?.startDate || '' }, plan, totals, today, needsHome) : {};
  const set = (v) => { requestId.reset(); s.setError(''); setSale(v); };

  const submit = () => {
    setTouched(true);
    if (quoteErr || !quote) { s.setError(quoteErr || 'Choose a plan.'); return; }
    if (Object.keys(saleErrors({ ...sale, startDate: quote.startDate }, plan, totals, today, needsHome)).length) return;
    s.run(() => api(`/manager/members/${member.id}/memberships`, {
      method: 'POST',
      body: JSON.stringify({ ...salePayload({ ...sale, startDate: sale.startDate || quote.startDate }, totals), kind, idempotencyKey: requestId.get() }),
    }));
  };

  const title = { NEW: 'Sell a membership', RENEWAL: 'Renew membership', UPGRADE: 'Upgrade plan', DOWNGRADE: 'Downgrade plan' }[kind];
  return (
    <Modal open wide onClose={onClose} title={title} sub={member.name}
      footer={<Footer onClose={onClose} busy={s.busy} label={`Confirm ${KIND_LABEL[kind].toLowerCase()}`} onSubmit={submit} />}>
      {(kind === 'UPGRADE' || kind === 'DOWNGRADE') && (
        <p className="t-sub text-sm mb-4">The current membership is cancelled (with history) and the new plan starts on the date you choose.</p>
      )}
      <SaleFields sale={sale} set={set} plans={plans} plan={plan} totals={totals} errors={errors} canPay={canPay} today={today} currentHomeId={currentHomeId}
        startHint={quote ? `${fmtDate(quote.startDate)} – ${fmtDate(quote.endDate)}` : (kind === 'RENEWAL' ? 'Leave empty to start the day after the current one ends.' : null)} />
      {quote?.replaces && <p className="text-sm mt-3">Replaces <b>{quote.replaces.planName}</b> (ends {fmtDate(quote.replaces.endDate)}).</p>}
      {quote?.suggestedCredit > 0 && (
        <div className="mt-3"><Notice tone="info">
          Unused value of the current plan: <b>{inr(quote.suggestedCredit)}</b> (pro rata, from what they paid).{' '}
          <button className="btn-ghost btn-sm" onClick={() => set({ ...sale, discount: String(quote.suggestedCredit) })}>Apply as discount</button>
        </Notice></div>
      )}
      {quoteErr && <div className="mt-3"><Notice tone="bad">{quoteErr}</Notice></div>}
      {s.error && s.error !== quoteErr && <div className="mt-3"><Notice tone="bad">{s.error}</Notice></div>}
    </Modal>
  );
}

/* ── record a further payment on one membership ── */
export function PayModal({ membership, onClose, onDone }) {
  const portal = usePortal();
  const [f, setF] = useState({ amount: String(membership.outstanding || ''), method: 'cash', paidOn: portal.today, reference: '', notes: '' });
  const requestId = useRequestId();
  const s = useSubmit(onDone);
  const on = (k) => (e) => { requestId.reset(); s.setError(''); setF({ ...f, [k]: e.target.value }); };
  const submit = () => {
    const p = paise(f.amount);
    if (!(p > 0)) { s.setError('Enter an amount greater than zero.'); return; }
    if (p > paise(membership.outstanding)) { s.setError(`Only ${inr(membership.outstanding)} is outstanding.`); return; }
    s.run(() => api(`/manager/memberships/${membership.id}/payments`, {
      method: 'POST',
      body: JSON.stringify({ amount: p / 100, method: f.method, paidOn: f.paidOn || null, reference: f.reference.trim() || null, notes: f.notes.trim() || null, idempotencyKey: requestId.get() }),
    }));
  };
  return (
    <Modal open onClose={onClose} title="Record a payment" sub={`${membership.planName} · ${inr(membership.outstanding)} outstanding`}
      footer={<Footer onClose={onClose} busy={s.busy} label="Record payment" onSubmit={submit} />}>
      <div className="grid gap-4">
        <Field label="Amount (₹)"><input className="input" type="number" min="0" step="0.01" inputMode="decimal" value={f.amount} onChange={on('amount')} /></Field>
        <Field label="Method"><select className="input" value={f.method} onChange={on('method')}>{METHOD_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
        <Field label="Paid on"><input className="input" type="date" max={portal.today} value={f.paidOn} onChange={on('paidOn')} /></Field>
        <Field label="Reference" optional><input className="input" maxLength={80} value={f.reference} onChange={on('reference')} /></Field>
        <Field label="Notes" optional><input className="input" maxLength={500} value={f.notes} onChange={on('notes')} /></Field>
        <p className="t-sub" style={{ fontSize: '.78rem' }}>Recorded by you, not verified by a payment gateway. Payments can't be edited or deleted later — mistakes are fixed with an audited correction.</p>
      </div>
      {s.error && <div className="mt-3"><Notice tone="bad">{s.error}</Notice></div>}
    </Modal>
  );
}

/* ── refund / correction against one payment ── */
export function AdjustModal({ payment, onClose, onDone }) {
  const [f, setF] = useState({ kind: 'REFUND', direction: 'decrease', amount: '', method: payment.method || 'cash', reason: '' });
  const requestId = useRequestId();
  const s = useSubmit(onDone);
  const on = (k) => (e) => { requestId.reset(); s.setError(''); setF({ ...f, [k]: e.target.value }); };
  const submit = () => {
    if (!(paise(f.amount) > 0)) { s.setError('Enter an amount greater than zero.'); return; }
    if (f.reason.trim().length < 5) { s.setError('Explain the adjustment (at least 5 characters).'); return; }
    s.run(() => api(`/manager/payments/${payment.id}/adjust`, {
      method: 'POST',
      body: JSON.stringify({ kind: f.kind, direction: f.kind === 'REFUND' ? 'decrease' : f.direction, amount: paise(f.amount) / 100, method: f.method, reason: f.reason.trim(), idempotencyKey: requestId.get() }),
    }));
  };
  return (
    <Modal open onClose={onClose} title="Refund or correct a payment" sub={`${inr(payment.amount)} · ${METHOD_LABEL[payment.method] || payment.method} · ${fmtDate(payment.paidAt)}`}
      footer={<Footer onClose={onClose} busy={s.busy} label="Save adjustment" danger={f.kind === 'REFUND'} onSubmit={submit} />}>
      <div className="grid gap-4">
        <p className="t-sub text-sm">The original payment stays exactly as recorded. This adds a separate, signed adjustment with your name and reason.</p>
        <Field label="Type">
          <select className="input" value={f.kind} onChange={on('kind')}>
            <option value="REFUND">Refund — money given back to the member</option>
            <option value="CORRECTION">Correction — the recorded amount was wrong</option>
          </select>
        </Field>
        {f.kind === 'CORRECTION' && (
          <Field label="Direction">
            <select className="input" value={f.direction} onChange={on('direction')}>
              <option value="decrease">Less was actually received</option>
              <option value="increase">More was actually received</option>
            </select>
          </Field>
        )}
        <Field label="Amount (₹)"><input className="input" type="number" min="0" step="0.01" value={f.amount} onChange={on('amount')} /></Field>
        <Field label="Method"><select className="input" value={f.method} onChange={on('method')}>{METHOD_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
        <Field label="Reason"><textarea className="input" rows={3} maxLength={500} value={f.reason} onChange={on('reason')} /></Field>
      </div>
      {s.error && <div className="mt-3"><Notice tone="bad">{s.error}</Notice></div>}
    </Modal>
  );
}
