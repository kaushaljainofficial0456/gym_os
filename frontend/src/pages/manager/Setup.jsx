/**
 * SET UP YOUR GYM -- the installation checklist (owner).
 *
 * Every step points at the screen that already does the job (plans,
 * staff, import, check-in...). A step shows as done because the data is
 * there, read live by GET /api/manager/onboarding/setup, so nothing is
 * asked twice and coming back later is the "resume". Optional steps can
 * be skipped; the gym launches once its details and a plan exist.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { PageHeader, Button, Spinner, ErrorState } from '../../components/UI.jsx';
import { usePortal, Notice, Chip, Forbidden, errText, fmtDate } from './portal.jsx';

// Where each step is done. `to` is an existing screen; `inline` renders here.
const WHERE = {
  gym: { to: '/app/trainer/settings/gym', cta: 'Edit gym details' },
  branch: { inline: 'branch', cta: 'Add a location' },
  plans: { to: '/manager/plans', cta: 'Set up plans' },
  trainers: { to: '/app/trainer/trainers', cta: 'Invite trainers' },
  staff: { to: '/manager/staff', cta: 'Add staff' },
  members: { to: '/manager/members/import', cta: 'Import members' },
  attendance: { to: '/manager/checkin', cta: 'Open check-in' },
  payments: { to: '/app/trainer/settings/payouts', cta: 'Connect online payments' },
  notifications: { to: '/manager/members/onboarding', cta: 'Invite members' },
};
// Shown when the owner, not the data, decided the step: only these can be undone.
const MANUAL = new Set(['Marked as done.', 'Skipped for now. You can come back any time.']);
const TONE = { DONE: ['Done', 'good'], SKIPPED: ['Skipped', 'mute'], TODO: ['To do', 'warn'] };

export default function Setup() {
  const portal = usePortal();
  const { data, error, reload } = useFetch(() => api('/manager/onboarding/setup'), []);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [open, setOpen] = useState('');
  const owner = portal.isOwner;

  if (!owner) return <Forbidden what="gym set-up" />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Spinner />;

  const mark = async (step, state) => {
    setBusy(`${step}:${state}`); setErr('');
    try { await api(`/manager/onboarding/setup/${step}`, { method: 'PUT', body: JSON.stringify({ state }) }); reload(); }
    catch (ex) { setErr(errText(ex)); } finally { setBusy(''); }
  };
  const { progress } = data;
  const pct = Math.round((progress.done / Math.max(1, progress.total)) * 100);
  const steps = data.steps.filter((s) => s.key !== 'launch');
  const nextKey = steps.find((s) => s.state === 'TODO')?.key;

  return (
    <div className="grid gap-5 max-w-3xl">
      <PageHeader title="Set up your gym" sub={data.launched ? `Launched ${fmtDate(data.launchedAt)}. Anything left can be finished any time.` : 'Do these in any order. Your progress is saved as you go.'} />
      <div className="card p-4" role="status">
        <div className="flex items-center justify-between text-sm font-semibold"><span>{progress.done} of {progress.total} done</span><span>{pct}%</span></div>
        <div style={{ height: 8, borderRadius: 4, background: 'rgba(0,0,0,.08)', overflow: 'hidden', marginTop: 6 }}>
          <div style={{ width: `${pct}%`, height: '100%', background: 'var(--accent)' }} />
        </div>
      </div>
      {err && <Notice tone="bad" onClose={() => setErr('')}>{err}</Notice>}

      <ol className="grid gap-3">
        {steps.map((s, i) => {
          const where = WHERE[s.key] || {};
          const [label, tone] = TONE[s.state];
          const expanded = open === s.key || (!open && s.key === nextKey);
          return (
            <li key={s.key} className="card p-4" style={{ outline: s.key === nextKey ? '2px solid var(--accent)' : undefined }}>
              <button type="button" className="w-full flex items-center gap-3 text-left" aria-expanded={expanded} onClick={() => setOpen(expanded ? '-' : s.key)}>
                <span className="font-grotesk t-sub" style={{ width: 22 }}>{i + 1}</span>
                <span className="flex-1 min-w-0">
                  <span className="font-semibold">{s.title}</span>{!s.required && <span className="t-sub text-xs"> · optional</span>}
                  <span className="block t-sub text-sm">{s.detail || s.why}</span>
                </span>
                <Chip tone={tone}>{label}</Chip>
              </button>
              {expanded && (
                <div className="mt-3 pl-8 grid gap-3">
                  {s.detail && <p className="t-sub text-sm">{s.why}</p>}
                  {where.inline === 'branch' ? <BranchForm onDone={reload} /> : null}
                  <div className="flex flex-wrap gap-2">
                    {where.to && <Link className={s.state === 'DONE' ? 'btn-secondary' : 'btn-primary'} to={where.to}>{s.state === 'DONE' ? 'Review' : where.cta}</Link>}
                    {s.state === 'TODO' && ['attendance', 'notifications'].includes(s.key) && (
                      <Button variant="secondary" loading={busy === `${s.key}:DONE`} onClick={() => mark(s.key, 'DONE')}>Mark as done</Button>
                    )}
                    {s.state === 'TODO' && !s.required && <Button variant="ghost" loading={busy === `${s.key}:SKIPPED`} onClick={() => mark(s.key, 'SKIPPED')}>Skip for now</Button>}
                    {s.state !== 'TODO' && MANUAL.has(s.detail) && (
                      <Button variant="ghost" loading={busy === `${s.key}:TODO`} onClick={() => mark(s.key, 'TODO')}>Undo</Button>
                    )}
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ol>

      <div className="card p-5 grid gap-3">
        <div className="font-semibold">Review and launch</div>
        {data.launched ? (
          <p className="t-sub text-sm">Your gym is live on Barbell.</p>
        ) : (
          <>
            <p className="t-sub text-sm">
              {data.canLaunch
                ? progress.remaining.length ? `Ready. ${progress.remaining.length} optional step${progress.remaining.length === 1 ? '' : 's'} left, which you can finish after launch.` : 'Everything is set up.'
                : `Finish ${data.blocking.map((k) => data.steps.find((s) => s.key === k)?.title).join(' and ')} first.`}
            </p>
            <Button style={{ width: 'fit-content' }} disabled={!data.canLaunch} loading={busy === 'launch:DONE'} onClick={() => mark('launch', 'DONE')}>Launch my gym</Button>
          </>
        )}
      </div>
    </div>
  );
}

function BranchForm({ onDone }) {
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const save = async (e) => {
    e.preventDefault(); setBusy(true); setErr('');
    try {
      await api('/business/branches', { method: 'POST', body: JSON.stringify({ name: name.trim(), ...(address.trim() ? { address: address.trim() } : {}) }) });
      setName(''); setAddress(''); onDone();
    } catch (ex) { setErr(errText(ex)); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={save} className="grid gap-2" style={{ maxWidth: 420 }}>
      <input className="input" aria-label="Location name" placeholder="Location name, e.g. Andheri West" value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} />
      <input className="input" aria-label="Address" placeholder="Address (optional)" value={address} onChange={(e) => setAddress(e.target.value)} maxLength={300} />
      {err && <div className="text-sm" style={{ color: 'rgb(var(--bad-rgb))' }}>{err}</div>}
      <Button type="submit" variant="secondary" loading={busy} style={{ width: 'fit-content' }}>Add location</Button>
    </form>
  );
}
