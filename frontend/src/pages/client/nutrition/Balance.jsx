/**
 * EVEN IT OUT. After a day over target the member may spread the extra over
 * the next few days. The choice is between real numbers ("80 kcal less for 5
 * days"), protein is never cut, and saying no is as easy as saying yes.
 */
import { memo, useEffect, useState } from 'react';
import { api } from '../../../api.js';
import { ahead, n0, onDay } from './day.js';
import { shiftDay } from '../progress/model.js';

const post = (what, body = {}) => api(`/me/nutrition/balance/${what}`, { method: 'POST', body: JSON.stringify(body) });

export default memo(function Balance({ balance, base, today, say }) {
  const data = balance.data;
  const plan = data?.activePlan;
  const over = data?.promptEligible;
  const [days, setDays] = useState(null);
  const [asked, setAsked] = useState(false); // changed their mind after "no"
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (data?.justSettled) say('Evened out. Your normal target is back.'); }, [data?.justSettled]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (data?.justExpired) say('Your normal target is back.'); }, [data?.justExpired]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (work, done) => {
    setBusy(true);
    try { await work(); if (done) say(done); setAsked(false); balance.reload({ silent: true }); } catch (e) { say(e.message || 'That did not work. Try again.'); }
    setBusy(false);
  };

  if (plan) {
    const until = shiftDay(today, plan.remainingDays);
    return (
      <section className="card nt-even" aria-label="Evening out">
        <h2>{plan.targetChanged ? 'Your target changed' : 'Evening it out'}</h2>
        <p>{plan.targetChanged ? 'Work this out again for the new one?' : <>{n0(plan.dailyAdjustmentCalories)} kcal less a day. Back to {n0(base?.calories)} {until === today ? 'today' : `on ${ahead(until, today)}`}.</>}</p>
        <div className="nt-even-do">
          {plan.targetChanged && <button type="button" className="btn-primary" disabled={busy} onClick={() => act(() => post('recalculate'))}>Work it out again</button>}
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => act(() => post('cancel'), 'Your normal target is back.')}>Stop</button>
        </div>
      </section>
    );
  }
  if (!over || !over.options?.length || data.baseTargetTooLow) return null;
  if (over.declined && !asked) {
    return <button type="button" className="nt-even-again" onClick={() => setAsked(true)}>{n0(over.surplusCalories)} kcal over {onDay(over.sourceDate, today)}. <b>Even it out?</b></button>;
  }
  const at = over.options.find((o) => o.days === days) || over.options[Math.min(1, over.options.length - 1)];
  return (
    <section className="card nt-even" aria-label="Evening out">
      <h2>{n0(over.surplusCalories)} kcal over {onDay(over.sourceDate, today)}</h2>
      <p>Even it out by eating a little less for a few days. Protein stays the same.</p>
      <div className="nl-chips" role="radiogroup" aria-label="Over how many days">
        {over.options.map((o) => <button key={o.days} type="button" role="radio" aria-checked={o === at} className="nl-chip" onClick={() => setDays(o.days)}>{o.days} days</button>)}
      </div>
      <p className="nt-even-sum"><b>{n0(at.less)} kcal less a day</b>{n0(at.target)} until {ahead(shiftDay(at.back, -1), today)}, then back to {n0(base?.calories)}</p>
      <div className="nt-even-do">
        <button type="button" className="btn-primary" disabled={busy} onClick={() => act(() => post('apply', { strategy: 'CUSTOM', customDays: at.days, customProteinTarget: base.protein }), 'Done. Your target is adjusted.')}>Do this</button>
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => act(() => (over.declined ? Promise.resolve() : post('decline')))}>No thanks</button>
      </div>
    </section>
  );
});
