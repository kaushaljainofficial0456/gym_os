/**
 * PLAN + PAYMENT -- the part of the form that sells a membership, shared by
 * registration and by renew / upgrade / downgrade on a member's profile.
 *
 * Every figure shown is a PREVIEW of the server's own arithmetic (in
 * paise, so no float rounding); the server recomputes all of it and is
 * what is saved. The amount for "Paid in full" is not typed -- it is the
 * payable amount, so it cannot be mistyped.
 */
import { Field, inr, paise, rupees, METHOD_OPTIONS, fmtDate } from './portal.jsx';
import { DateField, SelectField } from '../../components/pick/index.js';

export const emptySale = (today) => ({
  planId: '', startDate: today, discount: '', status: 'PAID', amount: '', method: 'cash', paidOn: today, reference: '', notes: '',
});

/** Totals the form shows and sends. */
export function saleTotals(sale, plan, priceOverride) {
  const listP = paise(priceOverride ?? plan?.price ?? 0);
  const discP = Math.max(0, paise(sale.discount));
  const payableP = Math.max(0, listP - discP);
  const receivedP = sale.status === 'PAID' ? payableP : sale.status === 'PARTIAL' ? paise(sale.amount) : 0;
  return { list: rupees(listP), discount: rupees(discP), payable: rupees(payableP), received: rupees(receivedP), outstanding: rupees(Math.max(0, payableP - receivedP)), payableP, receivedP, discP, listP };
}

/** Problems to fix before submitting -- the same rules the server applies. */
export function saleErrors(sale, plan, totals, today) {
  const e = {};
  if (!plan) e.planId = 'Choose a plan.';
  if (!sale.startDate) e.startDate = 'Choose a start date.';
  if (sale.discount !== '' && (Number.isNaN(Number(sale.discount)) || Number(sale.discount) < 0)) e.discount = 'Enter a valid discount.';
  else if (totals.discP > totals.listP) e.discount = 'The discount cannot be more than the plan price.';
  if (sale.status === 'PARTIAL') {
    if (!(totals.receivedP > 0)) e.amount = 'Enter the amount received.';
    else if (totals.receivedP >= totals.payableP) e.amount = 'That covers the whole amount — choose "Paid in full".';
  }
  if (sale.status !== 'UNPAID') {
    if (!sale.method) e.method = 'Choose how they paid.';
    if (sale.paidOn && sale.paidOn > today) e.paidOn = 'A payment cannot be dated in the future.';
  }
  return e;
}

export function salePayload(sale, totals) {
  return {
    planId: sale.planId,
    startDate: sale.startDate || null,
    discount: totals.discount,
    payment: {
      status: sale.status,
      amount: sale.status === 'UNPAID' ? 0 : totals.received,
      method: sale.status === 'UNPAID' ? null : sale.method,
      paidOn: sale.status === 'UNPAID' ? null : (sale.paidOn || null),
      reference: sale.reference.trim() || null,
      notes: sale.notes.trim() || null,
    },
  };
}

export default function SaleFields({ sale, set, plans, plan, totals, errors = {}, canPay, today, endDate, startLocked, startHint }) {
  const on = (k) => (e) => set({ ...sale, [k]: e.target.value });
  return (
    <div className="mp-form">
      <Field label="Membership plan" error={errors.planId}>
        <SelectField value={sale.planId} onChange={on('planId')} aria-invalid={!!errors.planId}>
          <option value="">Choose a plan…</option>
          {plans.map((p) => <option key={p.id} value={p.id}>{p.name} — {inr(p.price)} · {p.durationLabel}</option>)}
        </SelectField>
      </Field>
      <Field label="Start date" error={errors.startDate} hint={startHint || (endDate ? `Ends ${fmtDate(endDate)}` : null)}>
        <DateField required value={sale.startDate} onChange={on('startDate')} disabled={startLocked} aria-invalid={!!errors.startDate} />
      </Field>
      <Field label="Discount (₹)" optional error={errors.discount} hint={plan ? `Plan price ${inr(totals.list)}` : null}>
        <input className="input" inputMode="decimal" type="number" min="0" step="0.01" value={sale.discount} onChange={on('discount')} placeholder="0" aria-invalid={!!errors.discount} />
      </Field>
      <Field label="Payable">
        <div className="input flex items-center font-semibold tabular-nums" aria-live="polite">{plan ? inr(totals.payable) : '—'}</div>
      </Field>

      <div className="mp-span">
        <div className="field-label">Payment</div>
        <div className="flex gap-2 flex-wrap" role="radiogroup" aria-label="Payment status">
          {[['PAID', 'Paid in full'], ['PARTIAL', 'Partially paid'], ['UNPAID', 'Not paid yet']].map(([v, l]) => {
            const disabled = !canPay && v !== 'UNPAID';
            return (
              <button type="button" key={v} role="radio" aria-checked={sale.status === v} disabled={disabled}
                className={sale.status === v ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'} onClick={() => set({ ...sale, status: v })}>{l}</button>
            );
          })}
        </div>
        {!canPay && <div className="field-hint">Your account can't record payments, so this is saved as not paid. A manager with payment access can record it later.</div>}
      </div>

      {sale.status !== 'UNPAID' && (
        <>
          {sale.status === 'PARTIAL' ? (
            <Field label="Amount received (₹)" error={errors.amount}>
              <input className="input" inputMode="decimal" type="number" min="0" step="0.01" value={sale.amount} onChange={on('amount')} aria-invalid={!!errors.amount} />
            </Field>
          ) : (
            <Field label="Amount received">
              <div className="input flex items-center tabular-nums">{plan ? inr(totals.received) : '—'}</div>
            </Field>
          )}
          <Field label="Method" error={errors.method}>
            <SelectField value={sale.method} onChange={on('method')}>
              {METHOD_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </SelectField>
          </Field>
          <Field label="Paid on" error={errors.paidOn}>
            <DateField required max={today} value={sale.paidOn} onChange={on('paidOn')} />
          </Field>
          <Field label="Reference" optional hint="UPI / transaction id, cheque number…">
            <input className="input" maxLength={80} value={sale.reference} onChange={on('reference')} />
          </Field>
        </>
      )}
      {plan && (
        <div className="mp-span text-sm flex gap-4 flex-wrap rounded-xl px-4 py-3" style={{ background: 'var(--bg2)' }}>
          <span>Payable <b className="tabular-nums">{inr(totals.payable)}</b></span>
          <span>Received <b className="tabular-nums">{inr(totals.received)}</b></span>
          <span>Outstanding <b className="tabular-nums" style={{ color: totals.outstanding > 0 ? 'rgb(var(--warn-rgb))' : undefined }}>{inr(totals.outstanding)}</b></span>
        </div>
      )}
    </div>
  );
}
