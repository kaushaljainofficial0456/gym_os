/**
 * MEMBER: CHECK IN -- my personal check-in code, and scanning my gym's
 * entrance code (docs/GYM_OPERATIONS.md §5.6).
 *
 *   My code         shown to the front desk, who scan it and let me in. It
 *                   holds no personal details, changes every 30 seconds and
 *                   works once, so a screenshot is no use to anyone else.
 *   Scan the gym    only when my gym has turned self check-in on: scanning
 *                   the code on the entrance screen checks me in myself.
 *
 * Whether I may come in (membership, branch, documents to sign) is decided
 * by the server every time; this page shows its answer. Checking in records
 * my visit. It does not open a door.
 */
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { QRCodeSVG } from 'qrcode.react';
import { api } from '../../api.js';
import { Card, PageHeader, ErrorState, Empty, Spinner, Button } from '../../components/UI.jsx';
import QrScanner from '../../components/QrScanner.jsx';

const errText = (e) => e?.data?.error || e?.message || 'Something went wrong. Please try again.';
const when = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};
const OUTCOME = { CHECKED_IN: 'Checked in', DUPLICATE: 'Already in', REFUSED: 'Not let in' };
const TONE = { good: 'rgb(var(--good-rgb))', warn: 'rgb(var(--warn-rgb))', bad: 'rgb(var(--bad-rgb))', info: 'var(--accent)' };

/* The pass is fetched again every refreshInSec while the page is visible,
   and not at all while the phone is locked or the tab is hidden. */
/* A refresh can fail (no signal, too many requests). The last code is then
   kept only until it expires: after that it is taken off the screen, so an
   expired code is never shown as if it still worked. A failed refresh is
   retried sooner (5 s) than the normal 30 s. */
function usePass() {
  const [state, setState] = useState({ data: null, error: null });
  const [now, setNow] = useState(() => Date.now());
  const load = useCallback(async () => {
    try { setState({ data: await api('/checkins/mine/pass'), error: null }); return true; } catch (e) { setState((s) => ({ data: s.data, error: e })); return false; }
  }, []);
  useEffect(() => {
    let timer = null;
    let alive = true;
    const tick = async () => {
      if (document.hidden) { timer = setTimeout(tick, 2000); return; }
      const ok = await load();
      if (alive) timer = setTimeout(tick, ok ? 30_000 : 5_000);
    };
    tick();
    return () => { alive = false; clearTimeout(timer); };
  }, [load]);
  // Wake exactly when the code on screen expires: take it down and ask for
  // a new one at once (e.g. after the phone slept past the 30 s refresh).
  const expiresAt = state.data?.expiresAt ? Date.parse(state.data.expiresAt) : null;
  useEffect(() => {
    if (!expiresAt) return undefined;
    const t = setTimeout(() => { setNow(Date.now()); if (!document.hidden) load(); }, Math.max(0, expiresAt - Date.now()) + 50);
    return () => clearTimeout(t);
  }, [expiresAt, load]);
  const expired = expiresAt != null && expiresAt <= Math.max(now, Date.now());
  return { ...state, expired, reload: load };
}

export default function CheckIn() {
  const { data, error, expired, reload } = usePass();
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  if (error && !data) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <div className="py-16 grid place-items-center"><Spinner /></div>;
  if (!data.enabled) {
    return (
      <div className="space-y-6 max-w-lg">
        <PageHeader title="Check in" sub="Your gym check-in code" />
        <Empty icon="qr" title={data.reason === 'no_gym' ? 'No gym to check in to' : 'Check-in is not available yet'}
          hint={data.reason === 'no_gym' ? 'Your check-in code appears here when you train with a gym.' : 'Your gym has not added you as a member yet. Ask the front desk if you think this is wrong.'} />
      </div>
    );
  }

  const selfCheckIn = async (code) => {
    setScanning(false); setBusy(true); setResult(null);
    try {
      const out = await api('/checkins/mine/self', { method: 'POST', body: JSON.stringify({ code }) });
      const at = out.branch ? ` at ${out.branch.name}` : '';
      setResult(out.result === 'DUPLICATE'
        ? { tone: 'info', title: `You're already checked in${at}`, text: 'Nothing changed. Enjoy your session.' }
        : { tone: 'good', title: `You're checked in${at}`, text: 'Have a good session.' });
    } catch (e) {
      const reasons = e?.data?.code === 'not_eligible' ? (e.data.reasons || []).map((r) => r.message) : [];
      setResult({ tone: 'bad', title: reasons.length ? "You can't check in here" : "That didn't work", text: reasons.length ? '' : errText(e), reasons });
    } finally { setBusy(false); reload(); }
  };

  const p = data.permitted;
  const where = !p.valid ? null : p.all ? 'Every branch' : p.branches.map((b) => b.name).join(', ') || null;

  return (
    <div className="space-y-5 max-w-lg">
      <PageHeader title="Check in" sub="Show this code at the front desk" />

      <Card className="p-5 grid place-items-center text-center gap-3">
        {expired ? (
          <div className="rounded-xl p-3 grid place-items-center gap-2" style={{ width: 246, height: 246, border: '1px dashed var(--line)' }} role="status" data-testid="pass-expired">
            <div className="t-card">Code expired</div>
            <p className="t-sub text-sm">{error ? 'We couldn’t get a new code. Check your connection.' : 'Getting a new code…'}</p>
            <button type="button" className="btn-secondary btn-sm" onClick={reload}>Try again</button>
          </div>
        ) : (
          <div className="rounded-xl p-3" style={{ background: '#FFFFFF' }} role="img" aria-label={`Check-in code for ${data.member.name}`}>
            <QRCodeSVG value={data.token} size={220} level="M" bgColor="#FFFFFF" fgColor="#000000" aria-hidden="true" />
          </div>
        )}
        <div className="t-card">{data.member.name}</div>
        <p className="t-sub text-sm">
          Staff scan this to let you in. It changes every 30 seconds and works once, so a screenshot won&rsquo;t work. Keep this screen open at the desk.
        </p>
      </Card>

      {data.selfCheckinEnabled && (
        <Card className="p-5">
          <div className="t-card">Checking yourself in?</div>
          <p className="t-sub text-sm mt-1">Scan the code on the screen at your gym&rsquo;s entrance.</p>
          <div className="mt-3"><Button loading={busy} onClick={() => setScanning(true)}>Scan the gym&rsquo;s code</Button></div>
        </Card>
      )}

      {result && (
        <div className="card p-4" role={result.tone === 'bad' ? 'alert' : 'status'} style={{ borderColor: TONE[result.tone] }}>
          <div className="font-semibold" style={{ color: TONE[result.tone] }}>{result.title}</div>
          {result.text && <p className="t-sub text-sm mt-1">{result.text}</p>}
          {result.reasons?.length > 0 && <ul className="t-sub text-sm mt-2 grid gap-1">{result.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
          {result.reasons?.length > 0 && <p className="t-sub text-sm mt-2">See <Link to="/app/client/membership" className="underline">your membership</Link> or <Link to="/app/client/documents" className="underline">documents</Link>, or ask at the desk.</p>}
        </div>
      )}

      <Card className="p-5">
        <div className="t-micro">Where you can check in today</div>
        <div className="text-sm font-semibold mt-1" style={{ color: 'var(--ink)' }}>{where || 'Nowhere yet: you have no valid membership today'}</div>
        {p.valid && p.homeMissing && <p className="t-sub text-sm mt-2">You can use every branch until your gym sets your home branch.</p>}
      </Card>

      {data.recent?.length > 0 && (
        <Card className="p-5">
          <div className="t-card">Recent check-ins</div>
          <ul className="mt-3 grid gap-2">
            {data.recent.map((r) => (
              <li key={r.id} className="flex justify-between gap-3 text-sm">
                <span style={{ color: 'var(--ink)' }}>{when(r.at)}{r.branch ? ` · ${r.branch.name}` : ''}</span>
                <span className="t-sub">{OUTCOME[r.outcome]}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <QrScanner open={scanning} onClose={() => setScanning(false)} onScanned={selfCheckIn}
        title="Scan the gym’s code" placeholder="SKQ1…" actionLabel="Check in"
        hint="Point your camera at the code on the screen at the entrance." />
    </div>
  );
}
