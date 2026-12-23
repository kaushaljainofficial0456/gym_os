// ============================================================
// ENTERPRISE QR — generate + manage single-use client/trainer
// enrollment QR codes. The QR payload itself carries no sensitive
// data (see enrollmentToken.js) -- just an opaque, short-lived,
// signed reference the server resolves everything from.
// ============================================================
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryAction } from '../../components/trainer/useQueryAction.js';
import { QRCodeSVG } from 'qrcode.react';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Card, PageHeader, Seg, Spinner, ErrorState, Toast } from '../../components/UI.jsx';
import Select from '../../components/Select.jsx';

function timeLeft(iso) {
  const ms = Date.parse(iso) - Date.now();
  if (ms <= 0) return 'expired';
  const m = Math.floor(ms / 60_000);
  return m < 60 ? `${m}m left` : `${Math.floor(m / 60)}h ${m % 60}m left`;
}

const STATUS_LABEL = { AVAILABLE: 'Available', CONSUMED: 'Used', EXPIRED: 'Ran out', REVOKED: 'Cancelled' };
// A stored AVAILABLE outlives its expiry; the clock decides (the API does
// the same) so an expired code never offers a Revoke that can only fail.
const effectiveStatus = (t) => (t.status === 'AVAILABLE' && Date.parse(t.expires_at) <= Date.now() ? 'EXPIRED' : t.status);
const shortDate = (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

export default function EnterpriseQR() {
  const [purpose, setPurpose] = useState('CLIENT');
  // ?for=trainer (Home's "Invite trainer", the Trainers page) opens the trainer tab.
  useQueryAction('for', (v) => { if (v === 'trainer') setPurpose('TRAINER'); });
  const plans = useFetch(() => api('/admin/packages'));
  const list = useFetch(() => api(`/enrollment/qr?purpose=${purpose}`), [purpose]);
  const status = useFetch(() => api('/enterprise/status'));
  const [planId, setPlanId] = useState('');
  const [issued, setIssued] = useState(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState('');

  const generate = async () => {
    setBusy(true);
    try {
      const res = purpose === 'CLIENT'
        ? await api('/enrollment/qr/client', { method: 'POST', body: JSON.stringify({ membershipPlanId: planId }) })
        : await api('/enrollment/qr/trainer', { method: 'POST' });
      setIssued(res);
      // silent: true -- this section renders `list.loading ? <Spinner/>
      // : ...` inline (below); a bare reload() would flash it to a
      // spinner and back, same class of bug already fixed for
      // Nutrition.jsx.
      list.reload({ silent: true });
    } catch (e) { setToast(e.message); }
    finally { setBusy(false); }
  };

  const revoke = async (id) => {
    try {
      await api(`/enrollment/qr/${id}/revoke`, { method: 'POST' });
      setToast('Code cancelled'); list.reload({ silent: true });
      if (issued?.id === id) setIssued(null);
    } catch (e) { setToast(e.message); }
  };

  const copy = async (text) => {
    try { await navigator.clipboard.writeText(text); setToast('Copied'); } catch { setToast('Could not copy'); }
  };

  // null (not 0) while /enterprise/status is still loading -- "we don't
  // know yet" and "capacity is confirmed zero" must never collapse into
  // the same value. They used to (both fell back to 0), so on a slower
  // connection/cold start a client with plenty of room would briefly see
  // "No client capacity remaining" and a disabled button before the real
  // fetch resolved -- caught live against the deployed Vercel/Postgres
  // backend, where a serverless cold start makes this window long enough
  // to actually notice and click during.
  const availableCapacity = status.data ? status.data.availableCapacity : null;
  const capacityKnownZero = availableCapacity === 0;
  // Loaded (not just "empty while still fetching") AND actually zero rows --
  // without a plan to attach the QR to, generation is impossible, and the
  // dropdown alone (just "Select a plan…" with no options) gave no hint why
  // the button would never enable. Reported live as "QR generation still
  // not working" -- the previous fix (bigint/capacity bug, see git log) was
  // real but didn't cover this: a gym owner who hasn't created a membership
  // plan yet hits this dead end regardless of capacity.
  const [showOld, setShowOld] = useState(false);
  const tokens = list.data?.tokens || [];
  const shownTokens = showOld ? tokens : tokens.filter((t) => effectiveStatus(t) === 'AVAILABLE');
  const noPackages = purpose === 'CLIENT' && plans.data && !(plans.data.packages || []).length;

  return (
    <div className="space-y-6">
      <Toast message={toast} onDone={() => setToast('')} tone={['Code cancelled', 'Copied'].includes(toast) ? 'success' : 'error'} />
      <PageHeader title="Join codes" sub="They scan it with their phone and they are in." />

      <Seg value={purpose} onChange={(v) => { setPurpose(v); setIssued(null); }} options={[{ value: 'CLIENT', label: 'New member' }, { value: 'TRAINER', label: 'New trainer' }]} />

      <Card className="p-5 space-y-4">
        {purpose === 'CLIENT' && (
          <div>
            <div className="field-label mb-1.5">Membership plan</div>
            {/* Plans that failed to load are not "no plans": the picker sat
                empty and Generate never enabled, with no reason given. */}
            {plans.error ? (
              <ErrorState error={plans.error} onRetry={plans.reload} />
            ) : noPackages ? (
              <div className="text-sm" style={{ color: 'var(--mute)' }}>
                <Link to="/app/trainer/business?tab=plans" className="link">Add a membership plan</Link> first, then make a code for it.
              </div>
            ) : (
              <>
                <Select aria-label="Membership plan" value={planId} onChange={setPlanId} placeholder="Choose a plan"
                  options={(plans.data?.packages || []).map((p) => ({ value: p.id, label: p.name, hint: `₹${Number(p.amount).toLocaleString('en-IN')} · ${p.period_days} days` }))} />
                {capacityKnownZero && <div className="text-xs text-bad mt-2">Your Barbell plan is full. Add more members in Plan & billing.</div>}
              </>
            )}
          </div>
        )}
        {!noPackages && !(purpose === 'CLIENT' && plans.error) && (
          <button className="btn-primary" disabled={busy || status.loading || (purpose === 'CLIENT' && (!planId || capacityKnownZero))} onClick={generate}>
            {busy ? 'Making it…' : status.loading ? 'One moment…' : 'Make a code'}
          </button>
        )}

        {issued && (
          <div className="rounded-xl border p-5 flex flex-col items-center gap-3" style={{ borderColor: 'var(--accent)' }}>
            <QRCodeSVG value={issued.payload} size={200} bgColor="transparent" fgColor="var(--ink)" />
            <div className="text-xs" style={{ color: 'var(--mute)' }}>{timeLeft(issued.expiresAt)}</div>
            <button className="btn" onClick={() => copy(issued.payload)}>Copy code</button>
          </div>
        )}
      </Card>

      {list.loading ? <Spinner /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : tokens.length > 0 && (
        <section className="ws-group-wrap">
          <div className="ws-group-head">
            <h2 className="ws-group-title">{showOld ? 'All codes' : 'Codes you can still use'}</h2>
            {tokens.some((t) => effectiveStatus(t) !== 'AVAILABLE') && <button type="button" className="btn-ghost btn-sm" onClick={() => setShowOld((v) => !v)}>{showOld ? 'Hide old ones' : 'Show old ones'}</button>}
          </div>
          {!shownTokens.length ? <p className="t-sub px-1.5">None right now. Each code works once.</p> : (
            <div className="ws-group">
              {shownTokens.map((t) => { const st = effectiveStatus(t); return (
                <div key={t.id} className="ws-row ws-row--static ws-row--plain">
                  <span className="ws-row-main">
                    <span className="ws-row-title">{t.membership_plan_name || (purpose === 'TRAINER' ? 'Trainer' : 'No plan')}</span>
                    <span className="ws-row-sub">
                      {st === 'CONSUMED' ? `Joined by ${t.consumed_by_name || 'someone'}`
                        : st === 'AVAILABLE' ? timeLeft(t.expires_at)
                        : st === 'EXPIRED' ? `Ran out ${shortDate(t.expires_at)}`
                        : `Cancelled · made ${shortDate(t.created_at)}`}
                    </span>
                  </span>
                  {st === 'AVAILABLE' ? <button type="button" className="btn-ghost btn-sm" onClick={() => revoke(t.id)}>Cancel code</button>
                    : <span className={`ws-tag${st === 'CONSUMED' ? ' is-good' : ''}`}>{STATUS_LABEL[st] || st}</span>}
                </div>
              ); })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
