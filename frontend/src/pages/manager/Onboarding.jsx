/**
 * ON BARBELL -- which of the gym's members have their own Barbell account,
 * and inviting the ones who don't.
 *
 * Five numbers (total, on Barbell, not yet, invitations pending, expired),
 * status tabs, search, and per member: Send, Resend, Copy link, WhatsApp,
 * QR, View member, and the invitation's history. Tick several to invite
 * them in one go. Everything comes from GET /api/manager/onboarding/*; a
 * member who declines stays a normal member of the gym.
 */
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { PageHeader, ErrorState, Spinner, Empty, Button, Modal } from '../../components/UI.jsx';
import { usePortal, Table, Pager, Notice, Forbidden, errText, fmtDate } from './portal.jsx';
import { OnboardingChip, InviteButtons, InviteHistory, sendInvites, resultText, ONBOARDING } from './onboardingKit.jsx';

const TABS = [
  ['', 'All'], ['NOT_ON_BARBELL', 'Not on Barbell'], ['ACTIVE', 'On Barbell'], ['IMPORTED', 'Not invited'],
  ['PENDING', 'Invite pending'], ['INVITATION_EXPIRED', 'Expired'], ['DECLINED', 'Declined'],
];

function Stat({ label, value, onClick, tone }) {
  return (
    <button type="button" className="card p-4 text-left" onClick={onClick} style={{ cursor: onClick ? 'pointer' : 'default' }}>
      <div className="t-sub" style={{ fontSize: '.75rem' }}>{label}</div>
      <div className="font-grotesk" style={{ fontSize: '1.6rem', fontWeight: 800, color: tone || 'var(--ink)' }}>{Number(value || 0).toLocaleString('en-IN')}</div>
    </button>
  );
}

export default function Onboarding() {
  const portal = usePortal();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') || '');
  const [picked, setPicked] = useState(() => new Set());
  const [notice, setNotice] = useState(null);
  const [bulkBusy, setBulkBusy] = useState('');
  const [waList, setWaList] = useState(null);
  const [open, setOpen] = useState(null); // member whose invite details are open
  const qs = params.toString();
  const { data, error, reload, loading } = useFetch(() => api(`/manager/onboarding/members?pageSize=50&${qs}`), [qs]);
  const history = useFetch(() => (open ? api(`/manager/onboarding/members/${open.id}/invites`) : Promise.resolve(null)), [open?.id]);

  useEffect(() => {
    const t = setTimeout(() => { if ((params.get('q') || '') !== q) update({ q, page: '' }); }, 300);
    return () => clearTimeout(t);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setPicked(new Set()); }, [qs]);

  function update(patch) {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) { if (v) next.set(k, v); else next.delete(k); }
    setParams(next, { replace: true });
  }

  if (!portal.can('members.view')) return <Forbidden what="members" />;
  const canInvite = portal.can('members.edit', 'members.create');
  const c = data?.counts;
  const tab = params.get('status') || '';
  const invitable = (data?.members || []).filter((m) => m.canInvite);
  const toggle = (id) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const bulk = async (channel) => {
    if (!picked.size) return;
    setBulkBusy(channel); setNotice(null);
    try {
      const out = await sendInvites([...picked], channel);
      setNotice({ tone: out.notSent || out.skipped ? 'warn' : 'good', text: resultText(out, channel) });
      if (channel === 'whatsapp' || channel === 'link') setWaList({ channel, rows: out.results.filter((r) => r.link) });
      setPicked(new Set());
      reload();
    } catch (e) { setNotice({ tone: 'bad', text: errText(e) }); } finally { setBulkBusy(''); }
  };

  return (
    <div className="grid gap-5">
      <PageHeader title="Members on Barbell" sub="Who has their own account, and inviting the rest"
        right={portal.can('members.import') && <Link className="btn-secondary" to="/manager/members/import">Add Existing Members to Barbell</Link>} />

      {c && (
        <div className="mp-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
          <Stat label="Total members" value={c.total} onClick={() => update({ status: '', page: '' })} />
          <Stat label="Already on Barbell" value={c.onBarbell} tone="rgb(var(--good-rgb))" onClick={() => update({ status: 'ACTIVE', page: '' })} />
          <Stat label="Not yet on Barbell" value={c.notOnBarbell} onClick={() => update({ status: 'NOT_ON_BARBELL', page: '' })} />
          <Stat label="Invitations pending" value={c.invitationsPending} onClick={() => update({ status: 'PENDING', page: '' })} />
          <Stat label="Invitations expired" value={c.invitationsExpired} tone={c.invitationsExpired ? 'rgb(var(--bad-rgb))' : undefined} onClick={() => update({ status: 'INVITATION_EXPIRED', page: '' })} />
        </div>
      )}

      {notice && <Notice tone={notice.tone} onClose={() => setNotice(null)}>{notice.text}</Notice>}

      <div className="card p-4 grid gap-3">
        <div className="mp-tabs" role="tablist" aria-label="Barbell account status">
          {TABS.map(([key, label]) => (
            <button key={key || 'all'} role="tab" aria-selected={tab === key} onClick={() => update({ status: key, page: '' })}>{label}</button>
          ))}
        </div>
        <div className="mp-toolbar">
          <input className="input" type="search" placeholder="Search by name, email or phone" aria-label="Search members" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        {canInvite && picked.size > 0 && (
          <div className="flex flex-wrap items-center gap-2" role="region" aria-label="Invite selected members">
            <b className="text-sm">{picked.size} selected</b>
            <Button size="sm" loading={bulkBusy === 'email'} onClick={() => bulk('email')}>Email invites</Button>
            <Button size="sm" variant="secondary" loading={bulkBusy === 'whatsapp'} onClick={() => bulk('whatsapp')}>WhatsApp invites</Button>
            <Button size="sm" variant="secondary" loading={bulkBusy === 'link'} onClick={() => bulk('link')}>Make links</Button>
            <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>Clear</Button>
          </div>
        )}
      </div>

      {error ? <ErrorState error={error} onRetry={reload} /> : !data ? <Spinner /> : (
        <>
          <Table list head={[canInvite ? {
            label: <input type="checkbox" aria-label="Select all on this page" checked={invitable.length > 0 && invitable.every((m) => picked.has(m.id))}
              onChange={(e) => setPicked(e.target.checked ? new Set(invitable.map((m) => m.id)) : new Set())} />,
          } : '', 'Member', 'Status', 'Last invite', '']}
            empty={!data.members.length && (
              <Empty title={tab || q ? 'No members match' : 'No members yet'}
                hint={tab || q ? 'Try another tab or search.' : 'Import your existing member list to get started.'}
                action={!tab && !q && portal.can('members.import') && <Link className="btn-primary" to="/manager/members/import">Add Existing Members to Barbell</Link>} />
            )}>
            {data.members.map((m) => (
              <tr key={m.id}>
                <td>{canInvite && m.canInvite && <input type="checkbox" aria-label={`Select ${m.name}`} checked={picked.has(m.id)} onChange={() => toggle(m.id)} />}</td>
                <td>
                  <button type="button" className="text-left" onClick={() => nav(`/manager/members/${m.id}`)}>
                    <div className="font-semibold">{m.name}</div>
                    <div className="t-sub" style={{ fontSize: '.75rem' }}>{[m.phone, m.email].filter(Boolean).join(' · ') || 'No contact details'}</div>
                  </button>
                </td>
                <td><OnboardingChip status={m.onboarding} />{m.deactivated && <div className="t-sub text-xs mt-1">Deactivated</div>}</td>
                <td className="whitespace-nowrap t-sub" style={{ fontSize: '.8rem' }}>{m.invite ? `${fmtDate(m.invite.sentAt)}` : '—'}</td>
                <td className="whitespace-nowrap" style={{ textAlign: 'right' }}>
                  <Button size="sm" variant="ghost" onClick={() => setOpen(m)}>{m.canInvite && canInvite ? (m.invite ? 'Resend' : 'Send') : 'Details'}</Button>
                </td>
              </tr>
            ))}
          </Table>
          {loading && <div className="t-sub text-sm">Updating…</div>}
          <Pager page={data.page} pages={data.pages} total={data.total} noun="members" onPage={(p) => update({ page: String(p) })} />
        </>
      )}

      <Modal open={!!open} onClose={() => setOpen(null)} title={open?.name || ''} sub={open ? ONBOARDING[open.onboarding]?.[2] : ''}>
        {open && (
          <div className="grid gap-4">
            <div><OnboardingChip status={open.onboarding} /></div>
            {open.canInvite && canInvite && <InviteButtons member={open} onDone={() => { reload(); history.reload(); }} />}
            <div>
              <div className="mp-section-title">Invitation history</div>
              {history.data ? <InviteHistory invites={history.data.invites} /> : <Spinner />}
            </div>
            <Link className="btn-secondary" to={`/manager/members/${open.id}`}>View member</Link>
          </div>
        )}
      </Modal>

      <Modal open={!!waList} onClose={() => setWaList(null)} wide title={waList?.channel === 'whatsapp' ? 'Send on WhatsApp' : 'Invite links'}
        sub={waList?.channel === 'whatsapp' ? 'Tap each one: WhatsApp opens with the invite typed, you press send.' : 'Each link works once, for 14 days. They cannot be shown again after you close this.'}>
        {waList && (
          <ul className="grid gap-2">
            {waList.rows.map((r) => (
              <li key={r.memberId} className="flex items-center gap-2 flex-wrap">
                <span className="font-semibold flex-1 min-w-0 truncate">{r.name}</span>
                {r.whatsappUrl ? <a className="btn-secondary btn-sm" href={r.whatsappUrl} target="_blank" rel="noopener noreferrer">Open WhatsApp</a>
                  : <input className="input" style={{ maxWidth: 360 }} readOnly value={r.link} onFocus={(e) => e.target.select()} aria-label={`Link for ${r.name}`} />}
              </li>
            ))}
          </ul>
        )}
      </Modal>
    </div>
  );
}
