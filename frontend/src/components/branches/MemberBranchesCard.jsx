/**
 * The Branches card on a member's page in the Manager Portal: their home
 * branch, where their memberships let them train today, each current
 * membership's branch rule, and a change request waiting for a decision.
 *
 * GET /api/branches/members/:clientId (members.view). Changing the home
 * branch and deciding a request need branches.transfers and, for a manager
 * limited to some branches, those branches; the server checks both.
 */
import { useState } from 'react';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Card, Spinner, Button } from '../UI.jsx';
import { usePortal, Notice, Chip, errText, fmtDate } from '../../pages/manager/portal.jsx';
import { myOpenBranches, ruleText } from '../../pages/manager/branchBits.jsx';

export default function MemberBranchesCard({ clientId, memberships = [], onChanged }) {
  const portal = usePortal();
  const { data, loading, error, reload } = useFetch(() => api(`/branches/members/${clientId}`), [clientId]);
  const [editing, setEditing] = useState(false);
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  const run = async (fn, msg) => {
    setBusy(true); setProblem('');
    try { await fn(); setEditing(false); reload({ silent: true }); onChanged?.(msg); } catch (e) { setProblem(errText(e)); } finally { setBusy(false); }
  };
  const save = () => run(() => api(`/branches/members/${clientId}/home`, { method: 'PUT', body: JSON.stringify({ branchId: pick }) }), 'Home branch saved');
  const decide = (r, d) => run(() => api(`/branches/transfers/${r.id}/${d}`, { method: 'POST', body: JSON.stringify({}) }), d === 'approve' ? `Moved to ${r.toBranch.name}` : 'Request rejected');

  const planOf = (id) => memberships.find((x) => x.id === id);
  const live = (data?.memberships || []).filter((x) => planOf(x.membershipId) && !['EXPIRED', 'CANCELLED', 'REFUNDED', 'TRANSFERRED'].includes(planOf(x.membershipId).status));
  const p = data?.permitted;
  const today = !p ? null : !p.valid ? 'No valid membership today'
    : p.all && p.homeMissing ? 'Every branch until a home branch is set (their plan covers the home branch)'
      : p.all ? 'Every branch' : p.branches.length ? p.branches.map((b) => b.name).join(', ') : 'No branch';

  return (
    <Card>
      <div className="mp-section-title">Branches</div>
      {error ? (
        <p className="text-sm" role="alert">{errText(error)} <button className="btn-ghost btn-sm" onClick={() => reload()}>Retry</button></p>
      ) : loading && !data ? <div className="py-4 grid place-items-center"><Spinner /></div> : (
        <div className="grid gap-3 text-sm">
          <dl className="mp-dl">
            <dt>Home branch</dt>
            <dd>
              {editing ? (
                <span className="flex gap-2 flex-wrap items-center">
                  <select className="input" style={{ width: 'auto' }} value={pick} onChange={(e) => setPick(e.target.value)} aria-label="New home branch">
                    <option value="">Choose a branch…</option>
                    {myOpenBranches(portal).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                  <Button size="sm" loading={busy} disabled={!pick} onClick={save}>Save</Button>
                  <button className="btn-ghost btn-sm" onClick={() => setEditing(false)} disabled={busy}>Cancel</button>
                </span>
              ) : (
                <>
                  {data.homeBranch?.name || <span className="t-sub">Not set</span>}
                  {data.canChangeHome && <button className="btn-ghost btn-sm" onClick={() => { setPick(data.homeBranch?.id || ''); setEditing(true); }}>Change</button>}
                </>
              )}
            </dd>
            <dt>Can train today at</dt><dd>{today}</dd>
            {live.map((x) => (
              // A <div> is the one wrapper a <dl> allows around a dt/dd pair.
              <div key={x.membershipId} style={{ display: 'contents' }}>
                <dt>{planOf(x.membershipId).planName}</dt>
                <dd>{x.legacy ? 'Every branch (sold before branch rules)' : ruleText(portal, x)}{x.rule === 'HOME' && data.homeBranch ? ` · ${data.homeBranch.name}` : ''}</dd>
              </div>
            ))}
          </dl>
          {data.pendingRequest && (
            <Notice tone="warn">
              Asked on {fmtDate(data.pendingRequest.createdAt)} {data.pendingRequest.fromBranch ? 'to move to' : 'for'} <b>{data.pendingRequest.toBranch.name}</b>{data.pendingRequest.fromBranch ? '' : ' as their home branch'}
              {data.pendingRequest.reason ? ` · “${data.pendingRequest.reason}”` : ''}.
              {data.canChangeHome && (
                <span className="flex gap-2 mt-2">
                  <Button size="sm" loading={busy} onClick={() => decide(data.pendingRequest, 'approve')}>Approve</Button>
                  <button className="btn-secondary btn-sm" disabled={busy} onClick={() => decide(data.pendingRequest, 'reject')}>Reject</button>
                </span>
              )}
            </Notice>
          )}
          {!data.pendingRequest && data.recentRequests[0] && (
            <p className="t-sub">Last request: {data.recentRequests[0].toBranch.name} · <Chip>{data.recentRequests[0].status.toLowerCase()}</Chip></p>
          )}
          {problem && <Notice tone="bad" onClose={() => setProblem('')}>{problem}</Notice>}
        </div>
      )}
    </Card>
  );
}
