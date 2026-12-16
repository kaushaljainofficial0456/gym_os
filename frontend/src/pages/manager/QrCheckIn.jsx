/**
 * QR CHECK-IN -- the desk's two QR jobs (docs/GYM_OPERATIONS.md §5.6):
 *
 *   Scan a member   staff scan the personal code on the member's phone,
 *                   see who it is and whether they may come in here today,
 *                   then tap Admit (or Deny). Nothing is recorded by the
 *                   scan alone. Override & admit needs checkin.override and
 *                   a reason.
 *   Entrance code   a code for a screen at the entrance, which members scan
 *                   with the app to check themselves in. Changes every 15 s.
 *                   Only once the owner has turned self check-in on. The
 *                   screen at the door runs WITHOUT a staff login: staff set
 *                   up an entrance screen here and open its link there
 *                   (/entrance, a display key that can only fetch the code).
 *
 * Every decision is made by /api/checkins on the server (signature, expiry,
 * one use per code, membership, branch, required documents, the staff
 * member's permissions and branches); this screen shows the answer. Neither
 * flow opens a door: they record the visit (attendance and the access log).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { QRCodeSVG } from 'qrcode.react';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Card, PageHeader, Spinner, ErrorState, Empty, Seg, Button, Avatar, useConfirm } from '../../components/UI.jsx';
import QrScanner from '../../components/QrScanner.jsx';
import { usePortal, Notice, Chip, errText, fmtDate, Forbidden } from './portal.jsx';
import SelfCheckinSetting from './SelfCheckinSetting.jsx';

const OUTCOME = { CHECKED_IN: ['Checked in', 'good'], DUPLICATE: ['Already in', 'mute'], REFUSED: ['Refused', 'bad'] };
const METHOD = { qr_staff: 'Scanned at the desk', qr_staff_override: 'Admitted by override', qr_self: 'Self check-in' };
const time = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
};

export default function QrCheckIn() {
  const portal = usePortal();
  const allowed = portal.can('checkin.record');
  const [params, setParams] = useSearchParams();
  const { data, loading, error, reload } = useFetch(() => (allowed ? api('/checkins') : Promise.resolve(null)), [allowed]);
  const [branchId, setBranchId] = useState('');

  // The branches this staff member works at, open ones only.
  const branches = (data?.branches || []).filter((b) => b.status === 'ACTIVE' && (data.branchScope == null || data.branchScope.includes(b.id)));
  useEffect(() => {
    if (branches.length && !branches.some((b) => b.id === branchId)) setBranchId(branches[0].id);
  }, [branches, branchId]);

  if (!allowed) return <Forbidden what="QR check-in" />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <Spinner />;

  const hasBranches = (data.branches || []).length > 0;
  if (hasBranches && !branches.length) {
    return <Empty icon="qr" title="No open branch to check members in at" hint="Your account works at branches that are closed. Ask the gym owner." />;
  }
  const tab = params.get('tab') === 'entrance' ? 'entrance' : 'scan';
  const setTab = (v) => setParams(v === 'scan' ? {} : { tab: v }, { replace: true });
  const branch = branches.find((b) => b.id === branchId) || null;
  const refresh = () => reload({ silent: true });

  return (
    <div className="grid gap-5">
      <PageHeader title="QR check-in" sub={`${fmtDate(data.today)} · members show their code, or scan yours at the entrance`}
        right={<Link className="btn-secondary btn-sm" to="/manager/checkin">Check in by name</Link>} />
      <div className="flex flex-wrap gap-3 items-end">
        <Seg options={[{ value: 'scan', label: 'Scan a member' }, { value: 'entrance', label: 'Entrance code' }]} value={tab} onChange={setTab} />
        {hasBranches && (
          <label className="field" style={{ minWidth: 200 }}>
            <span className="field-label">Branch</span>
            <select className="input" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
        )}
      </div>
      {tab === 'scan'
        ? <ScanMember branch={branch} hasBranches={hasBranches} canOverride={data.canOverride} recent={data.recent} onDone={refresh} />
        : <Entrance branch={branch} hasBranches={hasBranches} enabled={data.selfCheckinEnabled} isOwner={data.canChangeSettings} onChanged={refresh} />}
    </div>
  );
}

/* ─────────────── method A: scan the member's code ─────────────── */

function ScanMember({ branch, hasBranches, canOverride, recent, onDone }) {
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');
  const [found, setFound] = useState(null); // { token, view }
  const [done, setDone] = useState(null);
  const [overriding, setOverriding] = useState(false);
  const [reason, setReason] = useState('');
  const body = (extra) => JSON.stringify({ token: found.token, branchId: branch?.id || null, ...extra });

  const reset = () => { setFound(null); setOverriding(false); setReason(''); };
  // A result is for one branch: switching branch clears it (scan again).
  useEffect(() => { setFound(null); setOverriding(false); setReason(''); setDone(null); }, [branch?.id]);
  const inspect = async (token) => {
    setScanning(false); setProblem(''); setDone(null); reset(); setBusy('inspect');
    try { setFound({ token, view: await api('/checkins/inspect', { method: 'POST', body: JSON.stringify({ token, branchId: branch?.id || null }) }) }); } catch (e) { setProblem(errText(e)); } finally { setBusy(''); }
  };
  const decide = async (kind) => {
    if (busy) return;
    setBusy(kind); setProblem('');
    try {
      const out = kind === 'deny'
        ? await api('/checkins/deny', { method: 'POST', body: body() })
        : await api('/checkins/admit', { method: 'POST', body: body(kind === 'override' ? { override: { reason: reason.trim() } } : {}) });
      setDone({ ...out, name: found.view.member.name });
      reset(); onDone();
    } catch (e) {
      setProblem(errText(e));
      // A used or expired code cannot be decided again: scan a fresh one.
      if (['qr_replayed', 'qr_expired'].includes(e?.data?.code)) reset();
    } finally { setBusy(''); }
  };
  const v = found?.view;

  return (
    <div className="grid gap-5 lg:grid-cols-5">
      <div className="lg:col-span-3 grid gap-4 content-start">
        <Card>
          <p className="t-sub text-sm mb-3">
            Ask the member to open <b>Check in</b> in the app and scan the code on their screen. You&rsquo;ll see whether they can come in{branch ? ` at ${branch.name}` : ''} before anything is recorded.
          </p>
          <Button loading={busy === 'inspect'} disabled={hasBranches && !branch} onClick={() => setScanning(true)}>Scan member&rsquo;s code</Button>
        </Card>
        {problem && <Notice tone="bad" onClose={() => setProblem('')}>{problem}</Notice>}
        {done && <Done out={done} />}
        {v && (
          <div className={`mp-checkin-result ${v.eligible ? 'is-ok' : 'is-warn'}`} role="region" aria-label="Scan result">
            <div className="flex items-center gap-3">
              <Avatar name={v.member.name} size={48} />
              <div className="flex-1 min-w-0">
                <div className="font-bold text-lg truncate">{v.member.name}</div>
                <div className="t-sub text-sm">
                  {[v.member.phone, v.membership?.planName, v.membership?.endDate && `ends ${fmtDate(v.membership.endDate)}`, v.branch?.name].filter(Boolean).join(' · ')}
                </div>
              </div>
              <Chip tone={v.eligible ? 'good' : 'bad'}>{v.eligible ? 'Can come in' : 'Cannot come in'}</Chip>
            </div>
            {!v.eligible && <ul className="mt-3 grid gap-1 text-sm">{v.reasons.map((r) => <li key={r.code}>⚠ {r.message}</li>)}</ul>}
            {v.alreadyInside && <p className="t-sub text-sm mt-3">Already checked in here at {time(v.alreadyInside.since)}. Admitting again won&rsquo;t count a second visit.</p>}
            {overriding && (
              <label className="field mt-3">
                <span className="field-label">Why are you letting them in?</span>
                <input className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Paying at the desk now" autoFocus />
              </label>
            )}
            <div className="flex gap-2 flex-wrap mt-4">
              {v.eligible && <Button loading={busy === 'admit'} disabled={!!busy} onClick={() => decide('admit')}>Admit</Button>}
              {!v.eligible && canOverride && !overriding && <button className="btn-secondary" disabled={!!busy} onClick={() => setOverriding(true)}>Override &amp; admit…</button>}
              {overriding && <Button loading={busy === 'override'} disabled={!!busy || reason.trim().length < 3} onClick={() => decide('override')}>Override &amp; admit</Button>}
              <Button variant={v.eligible ? 'ghost' : 'danger'} loading={busy === 'deny'} disabled={!!busy} onClick={() => decide('deny')}>Deny</Button>
              <button className="btn-ghost" disabled={!!busy} onClick={reset}>Cancel</button>
            </div>
            {!v.eligible && !canOverride && <p className="t-sub mt-3" style={{ fontSize: '.78rem' }}>Only a manager allowed to override can let them in.</p>}
          </div>
        )}
      </div>
      <Recent recent={recent} />
      <QrScanner open={scanning} onClose={() => setScanning(false)} onScanned={inspect}
        title="Scan the member’s code" placeholder="SKQ1…" actionLabel="Look up"
        hint="Point the camera at the code on the member's phone. Codes change every 30 seconds and work once." />
    </div>
  );
}

function Done({ out }) {
  const msg = out.result === 'DENIED' ? `${out.name} was not let in. The refusal is recorded.`
    : out.result === 'DUPLICATE' ? `${out.name} is already checked in. Nothing was counted twice.`
      : out.result === 'OVERRIDDEN' ? `${out.name} admitted by override${out.branch ? ` at ${out.branch.name}` : ''}. Attendance recorded.`
        : `${out.name} admitted${out.branch ? ` at ${out.branch.name}` : ''}. Attendance recorded.`;
  return <Notice tone={out.result === 'DENIED' ? 'warn' : out.result === 'DUPLICATE' ? 'info' : 'good'}>{msg}</Notice>;
}

function Recent({ recent }) {
  return (
    <Card className="lg:col-span-2">
      <div className="mp-card-head"><div className="mp-section-title mb-0">QR check-ins today <span className="mp-count">{recent.filter((r) => r.outcome === 'CHECKED_IN').length}</span></div></div>
      {!recent.length ? <Empty title="None yet" hint="QR check-ins and refusals appear here." /> : (
        <ul className="mp-list">
          {recent.map((r) => (
            // min-w-0: a grid item (.mp-list) is otherwise as wide as its
            // no-wrap subtitle, which pushed the chip past the card.
            <li key={r.id} className="mp-row min-w-0">
              <Avatar name={r.member?.name} size={32} />
              <span className="mp-row-main min-w-0">
                <span className="mp-row-title block truncate">{r.member?.name || 'Unknown member'}</span>
                <span className="mp-row-sub block truncate">{[time(r.at), METHOD[r.method], r.branch?.name].filter(Boolean).join(' · ')}</span>
              </span>
              <span className="shrink-0"><Chip tone={OUTCOME[r.outcome][1]}>{OUTCOME[r.outcome][0]}</Chip></span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/* ─────────────── method B: the entrance code ─────────────── */

function Entrance({ branch, hasBranches, enabled, isOwner, onChanged }) {
  if (!enabled) {
    return isOwner
      ? <div className="max-w-2xl"><SelfCheckinSetting enabled={false} onChanged={onChanged} /></div>
      : <Empty icon="qr" title="Member self check-in is off" hint="The gym owner can turn it on in Settings. Until then, scan members' codes at the desk." />;
  }
  if (hasBranches && !branch) return null;
  return (
    <div className="grid gap-4">
      <EntranceScreens branch={branch} />
      <PreviewHere branch={branch} />
      {isOwner && <div className="max-w-2xl"><SelfCheckinSetting enabled onChanged={onChanged} /></div>}
    </div>
  );
}

const linkFor = (key) => `${window.location.origin}/entrance#key=${encodeURIComponent(key)}`;
const seen = (iso) => {
  if (!iso) return 'Not opened yet';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `Last on ${d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`;
};

/* Entrance screens: a link per screen at the door, with a key that can only
   fetch the entrance code (the server enforces it). The link is shown once. */
function EntranceScreens({ branch }) {
  const { data, error, reload } = useFetch(() => api('/checkins/displays'), []);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [made, setMade] = useState(null);
  const [copied, setCopied] = useState(false);
  const [confirm, confirmDialog] = useConfirm();

  const create = async () => {
    setBusy(true); setProblem(''); setCopied(false);
    try {
      const out = await api('/checkins/displays', { method: 'POST', body: JSON.stringify({ branchId: branch?.id || null, ...(label.trim() ? { label: label.trim() } : {}) }) });
      setMade({ ...out.display, link: linkFor(out.key) });
      setLabel('');
      reload({ silent: true });
    } catch (e) { setProblem(errText(e)); } finally { setBusy(false); }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(made.link); setCopied(true); } catch { setCopied(false); }
  };
  const off = async (d) => {
    if (!(await confirm({ title: `Switch off ${d.label}?`, body: 'The screen stops showing the code within 15 seconds. You can set up a new one at any time.', confirmLabel: 'Switch off' }))) return;
    try { await api(`/checkins/displays/${encodeURIComponent(d.id)}`, { method: 'DELETE' }); if (made?.id === d.id) setMade(null); reload({ silent: true }); } catch (e) { setProblem(errText(e)); }
  };

  const list = data?.displays || [];
  return (
    <Card>
      {confirmDialog}
      <div className="mp-card-head"><div className="mp-section-title mb-0">Entrance screens <span className="mp-count">{list.length}</span></div></div>
      <p className="t-sub text-sm">
        Put the code on a screen at the door without signing anyone in on it. The screen&rsquo;s link can only show the entrance code: no member names, no lists, nothing else in the portal.
      </p>
      <div className="flex flex-wrap gap-3 items-end mt-3">
        <label className="field" style={{ minWidth: 220, flex: '1 1 220px' }}>
          <span className="field-label">Screen name</span>
          <input className="input" value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} placeholder={branch ? `${branch.name} entrance` : 'Entrance'} />
        </label>
        <Button onClick={create} loading={busy}>Set up a screen{branch ? ` at ${branch.name}` : ''}</Button>
      </div>
      {problem && <div className="mt-3"><Notice tone="bad">{problem}</Notice></div>}
      {made && (
        <div className="mt-3 grid gap-2" data-testid="display-link">
          <Notice tone="good">Open this link on the screen at the entrance. It is shown only once: copy it now.</Notice>
          <div className="flex flex-wrap gap-2 items-center">
            <input className="input flex-1 min-w-0" style={{ minWidth: 0 }} readOnly value={made.link} aria-label={`Link for ${made.label}`} onFocus={(e) => e.target.select()} />
            <button type="button" className="btn-secondary btn-sm" onClick={copy}>{copied ? 'Copied' : 'Copy link'}</button>
          </div>
          <p className="t-sub" style={{ fontSize: '.78rem' }}>Anyone with this link can show the entrance code, and nothing more. If it is lost, switch the screen off below.</p>
        </div>
      )}
      {error ? <div className="mt-3"><Notice tone="bad">{errText(error)}</Notice></div> : list.length > 0 && (
        <ul className="mp-list mt-3">
          {list.map((d) => (
            <li key={d.id} className="mp-row min-w-0">
              <span className="mp-row-main min-w-0">
                <span className="mp-row-title block truncate">{d.label}</span>
                <span className="mp-row-sub block truncate">{[d.branch?.name, seen(d.lastSeenAt)].filter(Boolean).join(' · ')}</span>
              </span>
              <button type="button" className="btn-secondary btn-sm shrink-0" onClick={() => off(d)}>Switch off</button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/* The code on THIS device, for a staffed desk. Not for an unattended screen:
   this device stays signed in to the portal. */
function PreviewHere({ branch }) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn-secondary btn-sm" onClick={() => setOpen(true)}>Show the code on this device</button>
        <span className="t-sub" style={{ fontSize: '.8rem' }}>For a staffed desk only: this device stays signed in. Use an entrance screen for the door.</span>
      </div>
    );
  }
  return (
    <div className="grid gap-2">
      <EntranceCode branch={branch} />
      <div><button type="button" className="btn-secondary btn-sm" onClick={() => setOpen(false)}>Hide the code</button></div>
    </div>
  );
}

/* Asks for a new code every refreshInSec while the page is visible. A code
   stays valid a little longer than that, so a member mid-scan is not cut off. */
function EntranceCode({ branch }) {
  const box = useRef(null);
  const [code, setCode] = useState(null);
  const [problem, setProblem] = useState('');
  const branchId = branch?.id || '';

  const load = useCallback(async () => {
    try {
      setCode(await api(`/checkins/display-code${branchId ? `?branchId=${encodeURIComponent(branchId)}` : ''}`));
      setProblem('');
    } catch (e) { setProblem(errText(e)); setCode(null); }
  }, [branchId]);

  useEffect(() => {
    let timer = null;
    let alive = true;
    const tick = async () => {
      if (document.hidden) { timer = setTimeout(tick, 2000); return; }
      await load();
      if (alive) timer = setTimeout(tick, 15_000);
    };
    tick();
    return () => { alive = false; clearTimeout(timer); };
  }, [load]);

  const full = () => {
    const el = box.current;
    if (document.fullscreenElement) document.exitFullscreen?.();
    else el?.requestFullscreen?.().catch(() => {});
  };

  return (
    <Card>
      <div ref={box} className="grid place-items-center gap-4 text-center p-4" style={{ background: 'var(--card, var(--bg))' }}>
        <div>
          <div className="t-title">Check in with the app</div>
          <p className="t-sub text-sm mt-1">Open the app, tap <b>Check in</b>, then <b>Scan the gym&rsquo;s code</b>{branch ? ` · ${branch.name}` : ''}</p>
        </div>
        {problem && <Notice tone="bad">{problem}</Notice>}
        {code ? (
          <div className="rounded-xl p-4" style={{ background: '#FFFFFF' }} role="img" aria-label="Entrance check-in code">
            <QRCodeSVG value={code.token} size={280} level="M" bgColor="#FFFFFF" fgColor="#000000" aria-hidden="true" />
          </div>
        ) : !problem && <Spinner label="Getting a code…" />}
        <p className="t-sub" style={{ fontSize: '.78rem' }}>This code changes every 15 seconds and records your visit. It does not open the door.</p>
      </div>
      <div className="flex justify-center mt-2">
        <button className="btn-secondary btn-sm" onClick={full}>Full screen</button>
      </div>
    </Card>
  );
}
