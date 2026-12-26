/**
 * PAYMENTS -- three short pages instead of one long one: the money
 * (Payments), who is on what plan (Memberships), and the price list (Plans).
 * Whoever still has to pay comes first, because that is the reason to open it.
 */
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ChevronRight, Download } from 'lucide-react';
import { useQueryAction } from '../../components/trainer/useQueryAction.js';
import { api, downloadFile } from '../../api.js';
import { useFetch, fmtK, localDateKey } from '../../utils.js';
import { Avatar, Card, Empty, Kpi, ErrorState, Modal, PageSkeleton, Seg, Toast, useConfirm } from '../../components/UI.jsx';
import { MiniBars, monthAxis, money, moneyShort } from '../../components/trainer/GymPulse.jsx';
import MembersTable, { endsLabel, membershipState, owesMoney } from '../../components/trainer/MembersTable.jsx';
import Select from '../../components/Select.jsx';
import { DateField } from '../../components/pick/index.js';

const TABS = [['payments', 'Payments'], ['memberships', 'Memberships'], ['plans', 'Plans']];

// How a payment was made, in words: an online payment's method is the
// gateway's name ("razorpay"), which means nothing to the person reading it.
const METHOD_LABEL = { razorpay: 'Online', mock: 'Online', cash: 'Cash', upi: 'UPI', card: 'Card', bank_transfer: 'Bank transfer', cheque: 'Cheque' };

/**
 * One member's membership: what they have, and the two or three things that
 * can be done with it. The allowed moves are the server's state graph
 * (membershipLifecycle.js); a jump it refuses says why here.
 */
function MembershipSheet({ member, onClose, onPay, onSell, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [confirm, confirmDialog] = useConfirm();
  const act = async (action, done, question) => {
    if (question && !(await confirm(question))) return;
    setBusy(true); setProblem('');
    try {
      await api(`/admin/members/${member.id}/membership/${action}`, { method: 'POST', body: JSON.stringify({}) });
      onChanged(done);
    } catch (e) { setProblem(e.message); setBusy(false); }
  };
  const s = member.subscription_id ? member.lifecycle_status : null;
  const paused = s === 'SUSPENDED' || s === 'PAUSED';
  const [text, tone] = membershipState(member);
  return (
    <Modal open onClose={onClose} title={member.name}>
      {confirmDialog}
      <div className="grid gap-4">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="font-semibold" style={{ fontSize: 17, color: 'var(--ink)' }}>{member.plan_name || 'No membership yet'}</div>
            {member.subscription_id && <div className="t-sub" style={{ fontSize: 14 }}>{endsLabel(member).replace(/^./, (c) => c.toUpperCase())}</div>}
          </div>
          <span className={`ws-tag${tone ? ` is-${tone}` : ''}`}>{text}</span>
        </div>
        {problem && <p className="field-error" role="alert">{problem}</p>}
        <div className="grid gap-2">
          {member.subscription_id && <button type="button" className={owesMoney(member) ? 'btn-primary' : 'btn-secondary'} onClick={onPay}>Record a payment</button>}
          {(!s || ['EXPIRED', 'CANCELLED', 'REFUNDED'].includes(s)) && <button type="button" className={owesMoney(member) ? 'btn-secondary' : 'btn-primary'} onClick={onSell}>{s ? 'Start a new membership' : 'Add a membership'}</button>}
          {s === 'ACTIVE' && <button type="button" className="btn-secondary" disabled={busy} onClick={() => act('suspend', 'Membership paused', { title: `Pause ${member.name}'s membership?`, body: 'You can start it again any time.', confirmLabel: 'Pause' })}>Pause membership</button>}
          {paused && <button type="button" className="btn-primary" disabled={busy} onClick={() => act('resume', 'Membership started again')}>Start again</button>}
          <Link className="btn-secondary" to={`/app/trainer/clients/${member.id}`}>Open profile</Link>
          {(s === 'ACTIVE' || paused) && (
            <button type="button" className="btn-ghost" style={{ color: 'rgb(var(--bad-rgb))' }} disabled={busy} onClick={() => act('cancel', 'Membership cancelled', {
              title: `Cancel ${member.name}'s membership?`,
              body: 'This cannot be undone.',
              confirmLabel: 'Cancel membership',
              // Not "Cancel": beside "Cancel membership" that reads as the same action.
              cancelLabel: 'Keep membership',
            })}>Cancel membership</button>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** Downloads one of the owner spreadsheets (members, payments). */
function ExportButton({ path, filename, label }) {
  const [state, setState] = useState('');
  const go = async () => {
    setState('busy');
    try { await downloadFile(path, filename); setState(''); }
    catch { setState('failed'); setTimeout(() => setState(''), 4000); }
  };
  return (
    <button type="button" className="btn-ghost btn-sm" onClick={go} disabled={state === 'busy'} aria-label={label} title={label}>
      <Download size={16} strokeWidth={2} aria-hidden="true" />{state === 'busy' ? 'Preparing…' : state === 'failed' ? 'Failed, try again' : 'Excel'}
    </button>
  );
}

export default function Business() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.some(([k]) => k === params.get('tab')) ? params.get('tab') : 'payments';
  const go = (k) => setParams(k === 'payments' ? {} : { tab: k }, { replace: true });
  const [filter, setFilter] = useState('');
  const [managing, setManaging] = useState(null);
  const [formError, setFormError] = useState('');
  const ov = useFetch(() => api('/admin/overview'), [], { keep: '/admin/overview' });
  const members = useFetch(() => api('/admin/members'), [], { keep: '/admin/members' });
  const [toast, setToast] = useState('');
  const [pkgOpen, setPkgOpen] = useState(false);
  const [subOpen, setSubOpen] = useState(false);
  const [pkgForm, setPkgForm] = useState({ name: '', amount: '', period_days: 30, features: '' });
  const [subForm, setSubForm] = useState({ client_id: '', package_id: '', start_date: '' });
  const [payOpen, setPayOpen] = useState(false);
  useQueryAction('record', () => setPayOpen(true));
  const blankPayment = () => ({ client_id: '', amount: '', method: 'cash', paid_on: localDateKey(), reference: '' });
  const [payForm, setPayForm] = useState(blankPayment);
  // Members pay the gym directly once its payout account is live; until
  // then this page is where their desk payments are recorded.
  const payout = useFetch(() => api('/enterprise/payment-account').catch(() => null));
  // The payment just recorded, so its receipt can be downloaded straight away.
  const [justPaid, setJustPaid] = useState(null);
  const [receiptBusy, setReceiptBusy] = useState(null);
  const downloadReceipt = async (paymentId, number) => {
    setReceiptBusy(paymentId);
    try {
      await downloadFile(`/receipts/payments/${paymentId}/pdf`, `${number || 'receipt'}.pdf`);
    } catch (e) {
      setToast(e.message || 'Could not download the receipt');
    } finally {
      setReceiptBusy(null);
    }
  };

  // A form's error stays in the form, and does not follow you to the next one.
  useEffect(() => { setFormError(''); }, [pkgOpen, subOpen, payOpen]);

  if (ov.loading || members.loading) return <PageSkeleton variant="dashboard" label="Loading business overview" />;
  if (ov.error) return <ErrorState error={ov.error} onRetry={ov.reload} />;

  const d = ov.data;

  const addPackage = async () => {
    try {
      await api('/admin/packages', { method: 'POST', body: JSON.stringify({
        name: pkgForm.name, amount: Number(pkgForm.amount), period_days: Number(pkgForm.period_days), features: pkgForm.features
      }) });
      setPkgOpen(false); setPkgForm({ name: '', amount: '', period_days: 30, features: '' });
      // silent: true -- this page gates its ENTIRE render on
      // `ov.loading || members.loading` (above); a bare reload() would
      // unmount the whole dashboard (including whatever modal/toast is
      // currently open) for the duration of the background refetch, same
      // class of bug already fixed for Nutrition.jsx (see useFetch's own
      // comment on why).
      setToast('Plan added'); ov.reload({ silent: true });
    } catch (e) { setFormError(e.message); }
  };

  const addSub = async () => {
    try {
      const r = await api('/admin/subscriptions', { method: 'POST', body: JSON.stringify({ ...subForm, start_date: subForm.start_date || undefined }) });
      setSubOpen(false); setSubForm({ client_id: '', package_id: '', start_date: '' });
      ov.reload({ silent: true }); members.reload({ silent: true });
      // Selling a membership at the desk records its payment, which has a receipt.
      if (r?.paymentId) setJustPaid({ paymentId: r.paymentId, number: null });
      else setToast('Membership added');
    } catch (e) { setFormError(e.message); }
  };

  const addPayment = async () => {
    try {
      const r = await api('/admin/payments', {
        method: 'POST',
        body: JSON.stringify({
          client_id: payForm.client_id, amount: Number(payForm.amount), method: payForm.method,
          paid_on: payForm.paid_on || undefined, reference: payForm.reference.trim() || undefined,
        }),
      });
      setPayOpen(false); setPayForm(blankPayment());
      setJustPaid({ paymentId: r.paymentId, number: r.receipt?.number || null });
      ov.reload({ silent: true }); members.reload({ silent: true });
    } catch (e) { setFormError(e.message); }
  };

  const roster = members.data?.members || [];
  const owing = roster.filter(owesMoney);
  const payFrom = (m) => { setManaging(null); setPayForm({ ...blankPayment(), client_id: m?.id || '' }); setPayOpen(true); };
  const sellTo = (m) => { setManaging(null); setSubForm({ client_id: m?.id || '', package_id: '', start_date: '' }); setSubOpen(true); };
  const payingFor = roster.find((m) => m.id === payForm.client_id);
  const price = Math.round(payingFor?.plan_amount || 0);
  const offer = payingFor?.outstanding > 0 ? Math.min(payingFor.outstanding, price || payingFor.outstanding) : price;
  const payments = d.recentPayments || [];

  return (
    <div className="space-y-5" data-tour="trainer-business">
      <Toast message={toast} onDone={() => setToast('')} />
      <div className="flex items-end justify-between flex-wrap gap-3">
        <h1 className="t-title">Payments</h1>
        {tab === 'payments' && <button type="button" className="btn-primary" onClick={() => payFrom(null)}>Record payment</button>}
        {tab === 'memberships' && <button type="button" className="btn-primary" onClick={() => sellTo(null)}>New membership</button>}
        {tab === 'plans' && <button type="button" className="btn-primary" onClick={() => setPkgOpen(true)}>New plan</button>}
      </div>
      <Seg value={tab} onChange={go} options={TABS.map(([value, label]) => ({ value, label }))} />

      {tab === 'payments' && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
            <Kpi label="Received this month" value={d.monthlyRevenue} prefix="₹" dec={0} />
            <Kpi label="Plans ending in 30 days" value={d.renewalsThisMonth} />
            <div className="hidden lg:block"><Kpi label="Still to pay" value={owing.length} /></div>
          </div>

          {/* The list of members failing to load is not "everyone has paid". */}
          {members.error ? <ErrorState error={members.error} onRetry={members.reload} /> : owing.length > 0 && (
            <section className="ws-group-wrap">
              <div className="ws-group-head">
                <h2 className="ws-group-title">Still to pay · {owing.length}</h2>
                {owing.length > 5 && <button type="button" className="btn-ghost btn-sm" onClick={() => { setFilter('owes'); go('memberships'); }}>See all</button>}
              </div>
              <div className="ws-group ws-people">
                {owing.slice(0, 5).map((m) => (
                  <div key={m.id} className="ws-row ws-row--static">
                    <Avatar name={m.name} size={38} />
                    <span className="ws-row-main"><span className="ws-row-title truncate">{m.name}</span><span className="ws-row-sub">{[m.plan_name, endsLabel(m)].filter(Boolean).join(' · ')}</span></span>
                    <button type="button" className="btn-secondary btn-sm" aria-label={`Record a payment from ${m.name}`} onClick={() => payFrom(m)}>Paid</button>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="ws-group-wrap">
            <div className="ws-group-head">
              <h2 className="ws-group-title">Latest payments</h2>
              <span className="flex items-center gap-1">
                <ExportButton path="/admin/export/payments.csv" filename="payments.csv" label="Download all payments for Excel" />
                <Link className="btn-ghost btn-sm" to="/manager/payments">See all</Link>
              </span>
            </div>
            {payments.length ? (
              <div className="ws-group ws-people">
                {/* A failed or unfinished payment says so; a normal one needs no label. */}
                {payments.map((p) => {
                  const status = String(p.status || 'paid').toLowerCase();
                  return (
                    <div key={p.id || `${p.paid_at}-${p.amount}`} className="ws-row ws-row--static">
                      <Avatar name={p.client_name || '?'} size={38} />
                      <span className="ws-row-main">
                        <span className="ws-row-title truncate">{p.client_name || 'Unknown member'}</span>
                        <span className="ws-row-sub">{[p.paid_at && new Date(p.paid_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }), METHOD_LABEL[String(p.method || '').toLowerCase()] || p.method].filter(Boolean).join(' · ')}</span>
                      </span>
                      {status !== 'paid' && <span className={`ws-tag is-${status === 'failed' ? 'bad' : 'warn'}`}>{status.charAt(0).toUpperCase() + status.slice(1)}</span>}
                      <b className="tabular-nums" style={{ fontSize: 16 }}>{money(p.amount)}</b>
                      {p.id && status !== 'failed' && (
                        <button type="button" className="btn-ghost btn-sm !px-2" disabled={receiptBusy === p.id} title="Download receipt"
                          aria-label={`Download receipt for ${p.client_name || 'this payment'}`} onClick={() => downloadReceipt(p.id)}><Download size={18} strokeWidth={1.9} aria-hidden="true" /></button>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : <Empty art="coins" title="No payments yet" hint="When a member pays, record it here and they get a receipt." />}
          </section>

          {/* Bars, one per month with its amount: a line drew equal months as
              a flat line along the top and read as an empty chart. */}
          <Card className="p-5">
            <h2 className="ws-section-title mb-4">Money by month</h2>
            <MiniBars
              points={monthAxis((d.revenueTrend || []).map((t) => ({ month: t.month, value: t.total })), localDateKey())}
              label="Money by month" color="var(--m-body)"
              format={(v) => money(v)} short={moneyShort}
              empty="No payments recorded yet."
            />
          </Card>

          {payout.data?.account && payout.data.account.status !== 'ACTIVE' && (
            <div className="ws-group">
              <Link to="/app/trainer/settings/payouts" className="ws-row">
                <span className="ws-row-main"><span className="ws-row-title">Let members pay online</span><span className="ws-row-sub">Add your bank account once, then members can pay in the app.</span></span>
                <ChevronRight className="ws-row-chev" size={18} strokeWidth={2} aria-hidden="true" />
              </Link>
            </div>
          )}
        </div>
      )}

      {tab === 'memberships' && (
        // A roster that failed to load is not "No members yet".
        members.error ? <ErrorState error={members.error} onRetry={members.reload} /> : (
          <div className="grid gap-3">
            <MembersTable members={roster} onPick={setManaging} filter={filter} onFilter={setFilter} />
            <div className="justify-self-start"><ExportButton path="/admin/export/members.csv" filename="members.csv" label="Download the member list for Excel" /></div>
          </div>
        )
      )}

      {tab === 'plans' && (
        (d.packages || []).length ? (
          <div className="ws-group">
            {d.packages.map((p) => (
              <div key={p.id} className="ws-row ws-row--static ws-row--plain">
                <span className="ws-row-main"><span className="ws-row-title">{p.name}</span><span className="ws-row-sub">{[`${p.period_days} days`, p.features].filter(Boolean).join(' · ')}</span></span>
                <b className="tabular-nums" style={{ fontSize: 17 }}>{money(p.amount)}</b>
              </div>
            ))}
          </div>
        ) : <Empty art="clipboard" title="No plans yet" hint="Add what you sell, like Monthly for ₹1,500." action={<button type="button" className="btn-primary" onClick={() => setPkgOpen(true)}>New plan</button>} />
      )}
      {tab === 'plans' && (d.packages || []).length > 0 && <Link className="btn-ghost btn-sm inline-flex" to="/manager/plans">Change or hide a plan</Link>}

      {managing && (
        <MembershipSheet member={managing} onClose={() => setManaging(null)} onPay={() => payFrom(managing)} onSell={() => sellTo(managing)}
          onChanged={(text) => { setManaging(null); setToast(text); members.reload({ silent: true }); ov.reload({ silent: true }); }} />
      )}

      <Modal open={pkgOpen} onClose={() => setPkgOpen(false)} title="New plan">
        <div className="space-y-4">
          <label className="block"><span className="field-label block mb-1.5">Name</span>
            <input className="input" placeholder="e.g. Transformation" value={pkgForm.name} onChange={(e) => setPkgForm((f) => ({ ...f, name: e.target.value }))} />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block"><span className="field-label block mb-1.5">Price (₹)</span>
              <input className="input" type="number" inputMode="numeric" placeholder="1999" value={pkgForm.amount} onChange={(e) => setPkgForm((f) => ({ ...f, amount: e.target.value }))} />
            </label>
            <label className="block"><span className="field-label block mb-1.5">Length (days)</span>
              <input className="input" type="number" inputMode="numeric" placeholder="30" value={pkgForm.period_days} onChange={(e) => setPkgForm((f) => ({ ...f, period_days: e.target.value }))} />
            </label>
          </div>
          <label className="block"><span className="field-label block mb-1.5">What's included (optional)</span>
            <input className="input" placeholder="Gym floor, 2 PT sessions, diet plan" value={pkgForm.features} onChange={(e) => setPkgForm((f) => ({ ...f, features: e.target.value }))} />
          </label>
          {formError && <p className="field-error" role="alert">{formError}</p>}
          <button className="btn-primary w-full" disabled={!pkgForm.name.trim() || !(Number(pkgForm.amount) >= 0) || pkgForm.amount === ''} onClick={addPackage}>Save plan</button>
        </div>
      </Modal>

      <Modal open={subOpen} onClose={() => setSubOpen(false)} title="New membership">
        <div className="space-y-4">
          <div><span className="field-label block mb-1.5">Member</span>
          <Select aria-label="Member" value={subForm.client_id} onChange={(v) => setSubForm((f) => ({ ...f, client_id: v }))}
            placeholder="Choose a member" options={(members.data?.members || []).map((m) => ({ value: m.id, label: m.name }))} />
          </div>
          <div><span className="field-label block mb-1.5">Plan</span>
          <Select aria-label="Package" value={subForm.package_id} onChange={(v) => setSubForm((f) => ({ ...f, package_id: v }))}
            placeholder="Choose a plan" options={(d.packages || []).map((p) => ({ value: p.id, label: p.name, hint: `₹${fmtK(p.amount)} · ${p.period_days} days` }))} />
          </div>
          {/* A bare date field gave no hint what the date was for. */}
          <div className="field">
            <label htmlFor="sub-start-date" className="field-label">Start date</label>
            <DateField required id="sub-start-date" className="mt-1.5" value={subForm.start_date} onChange={(e) => setSubForm((f) => ({ ...f, start_date: e.target.value }))} />
          </div>
          {formError && <p className="field-error" role="alert">{formError}</p>}
          <button className="btn-primary w-full" disabled={!subForm.client_id || !subForm.package_id} onClick={addSub}>Save membership</button>
        </div>
      </Modal>

      <Modal open={payOpen} onClose={() => setPayOpen(false)} title="Record payment">
        <div className="space-y-4">
          <div><span className="field-label block mb-1.5">Member</span>
            <Select aria-label="Member" value={payForm.client_id} onChange={(v) => setPayForm((f) => ({ ...f, client_id: v }))}
              placeholder="Choose a member" options={(members.data?.members || []).map((m) => ({ value: m.id, label: m.name }))} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block"><span className="field-label block mb-1.5">Amount (₹)</span>
              <input className="input" type="number" inputMode="numeric" aria-label="Amount in rupees" placeholder="1999" value={payForm.amount} onChange={(e) => setPayForm((f) => ({ ...f, amount: e.target.value }))} />
            </label>
            <div><span className="field-label block mb-1.5">Paid by</span>
              <Select aria-label="Payment method" value={payForm.method} onChange={(v) => setPayForm((f) => ({ ...f, method: v }))}
                options={[['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card'], ['bank_transfer', 'Bank transfer'], ['cheque', 'Cheque']].map(([value, label]) => ({ value, label }))} />
            </div>
          </div>
          {/* What is left to pay, offered rather than filled in; more than that
              is refused. The price when nothing is owed, or when they owe on
              more than one membership: each is paid on its own. */}
          {offer > 0 && !payForm.amount && (
            <button type="button" className="btn-secondary btn-sm" onClick={() => setPayForm((f) => ({ ...f, amount: String(offer) }))}>{offer === payingFor.outstanding ? 'Still to pay' : payingFor.plan_name}: {money(offer)}</button>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block">
              <span className="field-label block mb-1.5">Paid on</span>
              <DateField required aria-label="Date paid" max={localDateKey()} value={payForm.paid_on} onChange={(e) => setPayForm((f) => ({ ...f, paid_on: e.target.value }))} />
            </label>
            <label className="block">
              <span className="field-label block mb-1.5">Reference (optional)</span>
              <input className="input" aria-label="Payment reference" maxLength={60} placeholder="UPI ref, cheque no." value={payForm.reference} onChange={(e) => setPayForm((f) => ({ ...f, reference: e.target.value }))} />
            </label>
          </div>
          <p className="t-sub" style={{ fontSize: 14 }}>The member gets a receipt.</p>
          {formError && <p className="field-error" role="alert">{formError}</p>}
          <button className="btn-primary w-full" disabled={!payForm.client_id || !(Number(payForm.amount) > 0)} onClick={addPayment}>Record payment</button>
        </div>
      </Modal>

      <Modal open={!!justPaid} onClose={() => setJustPaid(null)} title="Payment recorded">
        <div className="space-y-3">
          <p className="text-sm text-mute">
            {justPaid?.number ? `Receipt ${justPaid.number} is ready. The member can also download it from their Membership page.` : 'The member can download the receipt from their Membership page.'}
          </p>
          <button className="btn-primary w-full" disabled={receiptBusy === justPaid?.paymentId} onClick={() => downloadReceipt(justPaid.paymentId, justPaid.number)}>
            {receiptBusy === justPaid?.paymentId ? 'Preparing…' : 'Download receipt (PDF)'}
          </button>
          <button className="btn w-full" onClick={() => setJustPaid(null)}>Done</button>
        </div>
      </Modal>

    </div>
  );
}
