/**
 * MEMBER: where I can train -- my home branch, the branches my memberships
 * let me use today (the same answer class booking and check-in get), and
 * asking the gym to change my home branch (D4: a member asks; staff
 * approve or reject; a member never changes it directly).
 *
 * GET /api/branches/mine. A gym with no branches shows nothing here: it
 * is one location, and nothing about it changes.
 */
import { useState } from 'react';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Card, Button } from '../UI.jsx';

const errText = (e) => e?.data?.error || e?.message || 'Something went wrong. Please try again.';
const day = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
};
const DECIDED = { APPROVED: 'approved', REJECTED: 'not approved', CANCELLED: 'withdrawn' };

export default function WhereYouTrain() {
  const { data, error, reload } = useFetch(() => api('/branches/mine'), []);
  const [asking, setAsking] = useState(false);
  const [to, setTo] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  // Nothing to show for a single-location gym, or while it loads; a failure
  // here must not take the membership page with it.
  if (error || !data?.enabled || !data.hasBranches) return null;

  const p = data.permitted;
  const today = !p.valid ? null : p.all ? 'Every branch' : p.branches.map((b) => b.name).join(', ');
  const choices = data.branches.filter((b) => b.id !== data.homeBranch?.id);
  const last = !data.pendingRequest && data.recentRequests[0];

  const run = async (fn) => {
    setBusy(true); setProblem('');
    try { await fn(); setAsking(false); setTo(''); setReason(''); reload({ silent: true }); } catch (e) { setProblem(errText(e)); } finally { setBusy(false); }
  };
  const ask = () => run(() => api('/branches/mine/transfer-requests', { method: 'POST', body: JSON.stringify({ toBranchId: to, reason: reason.trim() || null }) }));
  const withdraw = () => run(() => api(`/branches/mine/transfer-requests/${data.pendingRequest.id}/cancel`, { method: 'POST' }));

  return (
    <Card className="p-5">
      <div className="t-card">Where you can train</div>
      <div className="grid grid-cols-2 gap-4 mt-4">
        <div>
          <div className="t-micro">Home branch</div>
          <div className="text-sm font-semibold mt-1" style={{ color: 'var(--ink)' }}>{data.homeBranch?.name || 'Not set'}</div>
        </div>
        <div>
          <div className="t-micro">Today</div>
          <div className="text-sm font-semibold mt-1" style={{ color: 'var(--ink)' }}>{today || 'No valid membership'}</div>
        </div>
      </div>
      {p.valid && p.homeMissing && (
        <p className="t-sub text-sm mt-3">Your plan is for your home branch, and you don&rsquo;t have one yet, so you can use every branch until one is set. Ask for one below, or at the front desk.</p>
      )}

      {data.pendingRequest ? (
        <div className="row mt-4" style={{ background: 'rgb(var(--warn-rgb) / .10)', borderColor: 'rgb(var(--warn-rgb) / .3)' }}>
          <span className="t-sub flex-1" style={{ color: 'var(--ink)' }}>
            You asked on {day(data.pendingRequest.createdAt)} {data.pendingRequest.fromBranch ? 'to move to' : 'for'} <b>{data.pendingRequest.toBranch.name}</b>{data.pendingRequest.fromBranch ? '' : ' as your home branch'}. Waiting for the gym.
          </span>
          <Button size="sm" variant="secondary" loading={busy} onClick={withdraw}>Withdraw</Button>
        </div>
      ) : asking ? (
        <div className="grid gap-3 mt-4">
          <label className="field">
            <span className="field-label">New home branch</span>
            <select className="input" value={to} onChange={(e) => setTo(e.target.value)}>
              <option value="">Choose a branch…</option>
              {choices.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
          <label className="field">
            <span className="field-label">Reason <span style={{ color: 'var(--faint)', fontWeight: 500 }}>· optional</span></span>
            <input className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <p className="t-sub text-sm">The gym approves or rejects it. Your home branch stays the same until then.</p>
          <div className="flex gap-2">
            <Button loading={busy} disabled={!to} onClick={ask}>Send request</Button>
            <button className="btn-ghost" onClick={() => setAsking(false)} disabled={busy}>Cancel</button>
          </div>
        </div>
      ) : choices.length > 0 && (
        <button className="btn-secondary btn-sm mt-4" onClick={() => setAsking(true)}>{data.homeBranch ? 'Ask to change home branch' : 'Ask for a home branch'}</button>
      )}
      {last && DECIDED[last.status] && (
        <p className="t-sub text-sm mt-3">
          Your request {last.fromBranch ? 'to move to' : 'for'} {last.toBranch.name}{last.fromBranch ? '' : ' as your home branch'} was {DECIDED[last.status]}{last.decisionNote ? `: “${last.decisionNote}”` : '.'}
        </p>
      )}
      {problem && <div className="field-error mt-3" role="alert">{problem}</div>}
    </Card>
  );
}
