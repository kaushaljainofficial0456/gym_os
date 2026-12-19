/**
 * eSSL — the gym's eSSL biometric system, end to end.
 *
 * One place for what an owner needs once eSSL is connected: is it
 * actually talking to us, who in eSSL is which Barbell member, which
 * membership dates eSSL wants changed, and what Barbell has asked the
 * terminals to do.
 *
 * WHAT THESE SCREENS REFUSE TO DO:
 *   * show green for anything that was only configured. "Connected" is a
 *     terminal or eBioServer that talked to us in the last day;
 *   * call a member "blocked" because Barbell SENT a block. eBioServer has
 *     no documented way to confirm a terminal applied it, so a sent
 *     command is amber, worded as sent, and stays that way;
 *   * confirm a match on its own. A suggestion is a suggestion until a
 *     person confirms it;
 *   * show a phone number, card number, fingerprint or face. The server
 *     never sends one.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../../api.js';
import { Modal, Empty, useConfirm } from '../UI.jsx';
import { Pill, Label, Field, ErrorLine, Loading, When } from './shared.jsx';

export const MATCH_STATUS = {
  MATCHED: { tone: 'good', label: 'Mapped' },
  SUGGESTED: { tone: 'warn', label: 'Suggested' },
  UNMATCHED: { tone: 'mute', label: 'Not mapped' },
  CONFLICT: { tone: 'bad', label: 'Conflict' },
  IGNORED: { tone: 'mute', label: 'Ignored' },
};

export const COMMAND_STATUS = {
  REQUESTED: { tone: 'mute', label: 'Waiting to send' },
  // Deliberately not green: sent is not applied.
  SENT: { tone: 'warn', label: 'Sent — not confirmed' },
  ACKNOWLEDGED: { tone: 'good', label: 'Confirmed by terminal' },
  FAILED: { tone: 'bad', label: 'Failed' },
  EXPIRED: { tone: 'mute', label: 'Expired' },
  SUPERSEDED: { tone: 'mute', label: 'Replaced' },
  CANCELLED: { tone: 'mute', label: 'Cancelled' },
};

const CHANGE_STATUS = {
  PROPOSED: { tone: 'warn', label: 'Needs your decision' },
  APPLIED: { tone: 'good', label: 'Applied' },
  REJECTED: { tone: 'mute', label: 'Rejected' },
  SUPERSEDED: { tone: 'mute', label: 'Out of date' },
  INFO: { tone: 'info', label: 'Recorded only' },
};

const CHANGE_KIND = {
  EXTENSION: 'Later expiry in eSSL',
  REDUCTION: 'Earlier expiry in eSSL',
  NO_MEMBERSHIP: 'No Barbell membership',
  DRIFT: 'eSSL differs (Barbell owns dates)',
};

const CONNECTION = {
  connected: { tone: 'good', label: 'Connected' },
  quiet: { tone: 'warn', label: 'Quiet for a day' },
  waiting: { tone: 'warn', label: 'Waiting for first data' },
  error: { tone: 'bad', label: 'Not working' },
};

const OPERATION = { BLOCK: 'Block', UNBLOCK: 'Unblock', SET_VALIDITY: 'Set expiry' };
const DATE_FORMATS = ['yyyy-MM-dd', 'dd/MM/yyyy', 'MM/dd/yyyy', 'dd-MM-yyyy'];
const fmtDay = (d) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }) : '—');

function Stat({ label, value, tone }) {
  return (
    <div className="rounded-xl p-3" style={{ background: 'var(--bg2)', border: '1px solid var(--line)' }}>
      <div className="text-[10px] uppercase tracking-[.12em] font-grotesk" style={{ color: 'var(--faint)' }}>{label}</div>
      <div className="font-grotesk font-bold text-[20px] mt-0.5" style={{ color: tone ? `var(--${tone})` : 'var(--ink)' }}>{value}</div>
    </div>
  );
}

/* ── overview ─────────────────────────────────────────────────────── */

function Overview({ data, onRegister, busy }) {
  const t = data.totals;
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <Stat label="Terminals online" value={`${t.connectedDevices} / ${t.devices}`} />
        <Stat label="Punches received, 24 h" value={t.attendanceEvents24h} />
        <Stat label="People on devices" value={t.importedMembers} />
        <Stat label="Need mapping" value={t.pendingMappings} tone={t.pendingMappings ? 'warn' : null} />
        <Stat label="Expiry decisions" value={t.pendingMembershipChanges} tone={t.pendingMembershipChanges ? 'warn' : null} />
        <Stat label="Failed syncs, 24 h" value={t.failedImports24h} tone={t.failedImports24h ? 'bad' : null} />
        <Stat label="Commands sent" value={data.commands.SENT} />
        <Stat label="Commands failed" value={data.commands.FAILED} tone={data.commands.FAILED ? 'bad' : null} />
      </div>

      {data.connections.map((c) => {
        const s = CONNECTION[c.connection] || CONNECTION.waiting;
        return (
          <div key={c.id} className="card p-4">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-grotesk font-bold text-[14px] truncate" style={{ color: 'var(--ink)' }}>{c.name}</div>
                <div className="text-[11px]" style={{ color: 'var(--mute)' }}>
                  {c.method}{c.providerKey === 'essl_ebioserver' ? ` · expiry dates owned by ${c.membershipSource === 'essl' ? 'eSSL' : c.membershipSource === 'off' ? 'nobody (not compared)' : 'Barbell'}` : ''}
                </div>
              </div>
              <div className="flex flex-col items-end gap-1">
                <Pill tone={s.tone}>{s.label}</Pill>
                {!c.pilotEnabled && <Pill tone="mute" title="This gym is outside the eBioServer pilot; traffic is paused.">Paused</Pill>}
              </div>
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 mt-3 text-[11.5px]" style={{ color: 'var(--mute)' }}>
              <dt>Terminals</dt><dd style={{ color: 'var(--ink)' }}>{c.devices.online} online of {c.devices.total}</dd>
              <dt>Last punch</dt><dd style={{ color: 'var(--ink)' }}><When at={c.lastEventAt} fallback="none yet" /></dd>
              <dt>Last successful sync</dt><dd style={{ color: 'var(--ink)' }}><When at={c.lastSuccessfulSyncAt} fallback="never" /></dd>
              <dt>Punches, 24 h</dt><dd style={{ color: 'var(--ink)' }}>{c.events.last24h}{c.events.rejected24h ? ` (${c.events.rejected24h} refused)` : ''}</dd>
              <dt>Unrecognised PINs</dt><dd style={{ color: c.events.unmatched ? 'var(--warn)' : 'var(--ink)' }}>{c.events.unmatched}</dd>
            </dl>
            {c.lastError && (
              <div role="alert" className="mt-2 text-[11.5px] leading-snug" style={{ color: 'var(--bad)' }}>
                Last error <When at={c.lastErrorAt} />: {c.lastError}
              </div>
            )}
          </div>
        );
      })}

      {data.unregisteredTerminals.length > 0 && (
        <div className="card p-4">
          <Label>Terminals sending punches that are not registered</Label>
          <p className="text-[11.5px] mb-2" style={{ color: 'var(--mute)' }}>
            Their punches are kept, not counted. Register the terminal and they are replayed.
          </p>
          <ul className="space-y-1.5">
            {data.unregisteredTerminals.map((x) => (
              <li key={`${x.providerId}:${x.serial}`} className="flex items-center justify-between gap-2">
                <span className="text-[12px]" style={{ color: 'var(--ink)' }}>
                  <span className="font-mono">{x.serial}</span> · {x.punches} punch{x.punches === 1 ? '' : 'es'} · last <When at={x.lastSeenAt} />
                </span>
                <button className="btn btn-sm" disabled={busy} onClick={() => onRegister(x)}>Register</button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/* ── member mapping ───────────────────────────────────────────────── */

function MapSheet({ row, members, onClose, onDone }) {
  const [userId, setUserId] = useState(row.suggestedUserId || '');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const shown = useMemo(() => members.filter((m) => !q || `${m.name} ${m.email || ''}`.toLowerCase().includes(q.toLowerCase())).slice(0, 100), [members, q]);
  const save = async () => {
    setBusy(true); setError('');
    try {
      const r = await api(`/admin/access/essl/directory/${row.id}/map`, { method: 'POST', body: JSON.stringify({ userId }) });
      onDone(r);
    } catch (e) { setError(e.message || 'Could not map.'); }
    setBusy(false);
  };
  return (
    <Modal open onClose={onClose} title={`Map device user ${row.externalUserId}`}>
      <div className="space-y-3">
        <p className="text-[12px]" style={{ color: 'var(--mute)' }}>
          The device calls this person <b>{row.name || 'nothing (no name sent)'}</b>. Choose the Barbell member they are.
          {row.suggestedName ? <> The name matches <b>{row.suggestedName}</b> — check it is the same person before confirming.</> : null}
        </p>
        <Field label="Find a member">
          <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or email" />
        </Field>
        <Field label="Barbell member">
          <select className="input" value={userId} onChange={(e) => setUserId(e.target.value)} aria-label="Barbell member">
            <option value="">Choose…</option>
            {row.suggestedUserId && !shown.some((m) => m.id === row.suggestedUserId) && (
              <option value={row.suggestedUserId}>{row.suggestedName} (suggested)</option>
            )}
            {shown.map((m) => <option key={m.id} value={m.id}>{m.name}{m.email ? ` — ${m.email}` : ''}{m.id === row.suggestedUserId ? ' (suggested)' : ''}</option>)}
          </select>
        </Field>
        <ErrorLine>{error}</ErrorLine>
        <div className="flex gap-2">
          <button className="btn flex-1" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary flex-1" disabled={!userId || busy} onClick={save}>{busy ? 'Mapping…' : 'Confirm mapping'}</button>
        </div>
      </div>
    </Modal>
  );
}

function Directory({ onToast, onChanged }) {
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [rows, setRows] = useState(null);
  const [members, setMembers] = useState([]);
  const [error, setError] = useState('');
  const [mapping, setMapping] = useState(null);
  const [busyId, setBusyId] = useState('');
  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ ...(status ? { status } : {}), ...(q ? { q } : {}) });
      const [d, m] = await Promise.all([
        api(`/admin/access/essl/directory?${qs}`),
        api('/admin/access/mappings').catch(() => ({ unmapped: [] })),
      ]);
      setRows(d.members || []);
      setMembers((m.unmapped || []).filter((u) => u.role === 'CLIENT' || u.role === 'TRAINER'));
      setError('');
    } catch (e) { setError(e.message || 'Could not load the directory.'); }
  }, [status, q]);
  useEffect(() => { load(); }, [load]);

  const ignore = async (row, ignored) => {
    if (busyId) return;
    setBusyId(row.id);
    try {
      await api(`/admin/access/essl/directory/${row.id}/ignore`, { method: 'POST', body: JSON.stringify({ ignored }) });
      onToast(ignored ? 'Ignored.' : 'Back in the list.');
      load(); onChanged?.();
    } catch (e) { onToast(e.message || 'That did not work.'); }
    setBusyId('');
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <select className="input w-auto" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter by status">
          <option value="">Everyone</option>
          {Object.entries(MATCH_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
        <input className="input flex-1 min-w-[160px]" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or device code" aria-label="Search" />
      </div>
      <p className="text-[11px] leading-relaxed" style={{ color: 'var(--faint)' }}>
        People your biometric devices know, from member imports and from punches. A match is automatic only when the
        device code is already mapped, or the device's software gave a phone number that belongs to exactly one member
        here. A matching name is only ever a suggestion.
      </p>
      <ErrorLine>{error}</ErrorLine>
      {!rows ? <Loading /> : rows.length === 0 ? (
        <Empty title="No one here yet" hint="Import members from eBioServer, upload a member list, or wait for the first punches." />
      ) : (
        <ul className="space-y-2">
          {rows.map((r) => {
            const s = MATCH_STATUS[r.status] || MATCH_STATUS.UNMATCHED;
            return (
              <li key={r.id} className="card p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold truncate" style={{ color: 'var(--ink)' }}>
                      <span className="font-mono">{r.externalUserId}</span>{r.name ? ` · ${r.name}` : ''}
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--mute)' }}>
                      {r.status === 'MATCHED' ? <>Barbell: <b>{r.matchedName || 'member'}</b> ({r.method === 'phone' ? 'phone match' : r.method === 'manual' ? 'confirmed by staff' : 'existing mapping'})</> : null}
                      {r.status === 'SUGGESTED' ? <>Suggested: <b>{r.suggestedName}</b></> : null}
                      {r.validTo ? <> · eSSL expiry {fmtDay(r.validTo)}</> : null}
                    </div>
                    {r.note && <div className="text-[11px] mt-0.5" style={{ color: r.status === 'CONFLICT' ? 'var(--bad)' : 'var(--faint)' }}>{r.note}</div>}
                  </div>
                  <Pill tone={s.tone}>{s.label}</Pill>
                </div>
                {r.status !== 'MATCHED' && (
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {r.status !== 'IGNORED' && <button className="btn btn-sm btn-primary" onClick={() => setMapping(r)}>{r.status === 'SUGGESTED' ? 'Review suggestion' : 'Map to a member'}</button>}
                    <button className="btn btn-sm" disabled={busyId === r.id} onClick={() => ignore(r, r.status !== 'IGNORED')}>{r.status === 'IGNORED' ? 'Stop ignoring' : 'Ignore'}</button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {mapping && (
        <MapSheet row={mapping} members={members} onClose={() => setMapping(null)}
          onDone={(r) => {
            setMapping(null);
            const replayed = r.reprocessed?.matched || 0;
            onToast(`Mapped.${replayed ? ` ${replayed} earlier punch${replayed === 1 ? '' : 'es'} now counted.` : ''}`);
            load(); onChanged?.();
          }} />
      )}
    </div>
  );
}

/* ── membership changes ───────────────────────────────────────────── */

function Changes({ onToast, onChanged }) {
  const [filter, setFilter] = useState('PROPOSED');
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [confirm, confirmDialog] = useConfirm();
  const load = useCallback(async () => {
    try {
      const r = await api(`/admin/access/essl/membership-changes${filter ? `?status=${filter}` : ''}`);
      setRows(r.changes || []); setError('');
    } catch (e) { setError(e.message || 'Could not load.'); }
  }, [filter]);
  useEffect(() => { load(); }, [load]);

  const decide = async (c, decision) => {
    if (decision === 'apply' && !(await confirm({
      title: 'Change this membership?',
      body: `${c.member || 'This member'}'s membership will end on ${fmtDay(c.after.end)} instead of ${fmtDay(c.before.end)}. Door access and renewal reminders follow the new date.`,
      confirmLabel: 'Apply',
      danger: c.kind === 'REDUCTION',
    }))) return;
    setBusy(c.id);
    try {
      await api(`/admin/access/essl/membership-changes/${c.id}/decide`, { method: 'POST', body: JSON.stringify({ decision }) });
      onToast(decision === 'apply' ? 'Membership updated.' : 'Rejected. Barbell keeps its date.');
      load(); onChanged?.();
    } catch (e) { onToast(e.message || 'That did not work.'); }
    setBusy('');
  };

  return (
    <div className="space-y-3">
      <div className="flex gap-1.5 overflow-x-auto" role="tablist" aria-label="Filter changes">
        {[['PROPOSED', 'Needs a decision'], ['APPLIED', 'Applied'], ['INFO', 'Differences recorded'], ['', 'All']].map(([k, l]) => (
          <button key={k || 'all'} role="tab" aria-selected={filter === k} className={`tab ${filter === k ? 'tab-active' : ''}`} onClick={() => setFilter(k)}>{l}</button>
        ))}
      </div>
      <p className="text-[11px] leading-relaxed" style={{ color: 'var(--faint)' }}>
        When eSSL owns expiry dates, a later date is applied automatically. An earlier date, a paused membership, or a
        member with no Barbell membership waits here for you — an import never cuts a membership short on its own.
      </p>
      <ErrorLine>{error}</ErrorLine>
      {!rows ? <Loading /> : rows.length === 0 ? <Empty title="Nothing here" hint="Membership dates from eSSL appear here when they differ from Barbell." /> : (
        <ul className="space-y-2">
          {rows.map((c) => {
            const s = CHANGE_STATUS[c.status] || CHANGE_STATUS.INFO;
            return (
              <li key={c.id} className="card p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold" style={{ color: 'var(--ink)' }}>
                      {c.member || c.esslName || `eSSL ${c.externalUserId}`} · {CHANGE_KIND[c.kind] || c.kind}
                    </div>
                    <div className="text-[11.5px]" style={{ color: 'var(--mute)' }}>
                      Barbell ends {fmtDay(c.before.end)} → eSSL says {fmtDay(c.after.end)}
                    </div>
                    {c.reason && <div className="text-[11px] mt-0.5" style={{ color: 'var(--faint)' }}>{c.reason}</div>}
                  </div>
                  <Pill tone={s.tone}>{s.label}</Pill>
                </div>
                {c.status === 'PROPOSED' && (
                  <div className="flex gap-1.5 mt-2">
                    {c.kind !== 'NO_MEMBERSHIP' && <button className="btn btn-sm btn-primary" disabled={busy === c.id} onClick={() => decide(c, 'apply')}>Apply eSSL date</button>}
                    <button className="btn btn-sm" disabled={busy === c.id} onClick={() => decide(c, 'reject')}>{c.kind === 'NO_MEMBERSHIP' ? 'Dismiss' : 'Keep Barbell date'}</button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {confirmDialog}
    </div>
  );
}

/* ── device commands (sync history) ───────────────────────────────── */

function Commands({ onToast }) {
  const [filter, setFilter] = useState('');
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');
  const load = useCallback(async () => {
    try {
      const r = await api(`/admin/access/essl/commands${filter ? `?status=${filter}` : ''}`);
      setRows(r.commands || []); setError('');
    } catch (e) { setError(e.message || 'Could not load.'); }
  }, [filter]);
  useEffect(() => { load(); }, [load]);
  const act = async (c, what) => {
    if (busyId) return;
    setBusyId(c.id);
    try {
      const r = await api(`/admin/access/essl/commands/${c.id}/${what}`, { method: 'POST' });
      onToast(what === 'retry' ? `Retried: ${(COMMAND_STATUS[r.command.status] || {}).label || r.command.status}.` : 'Cancelled.');
      load();
    } catch (e) { onToast(e.message || 'That did not work.'); }
    setBusyId('');
  };
  return (
    <div className="space-y-3">
      <select className="input w-auto" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter commands">
        <option value="">All commands</option>
        {Object.entries(COMMAND_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
      </select>
      <p className="text-[11px] leading-relaxed" style={{ color: 'var(--faint)' }}>
        What Barbell asked eBioServer to do. <b>Sent</b> means eBioServer accepted it; eSSL offers no way to confirm the
        terminal applied it, so check at the device before relying on a block.
      </p>
      <ErrorLine>{error}</ErrorLine>
      {!rows ? <Loading /> : rows.length === 0 ? <Empty title="No commands yet" hint="Turn on access control or expiry push in eBioServer setup." /> : (
        <ul className="space-y-2">
          {rows.map((c) => {
            const s = COMMAND_STATUS[c.status] || COMMAND_STATUS.REQUESTED;
            return (
              <li key={c.id} className="card p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold" style={{ color: 'var(--ink)' }}>
                      {OPERATION[c.operation] || c.operation} · {c.member || `eSSL ${c.externalUserId}`}{c.device ? ` · ${c.device}` : ''}
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--mute)' }}>
                      Asked <When at={c.createdAt} />{c.sentAt ? <> · sent <When at={c.sentAt} /></> : null}
                      {c.status === 'REQUESTED' && c.attempts > 0 ? <> · try {c.attempts} of {c.maxAttempts}, next <When at={c.nextAttemptAt} /></> : null}
                    </div>
                    {c.lastError && <div className="text-[11px] mt-0.5" style={{ color: 'var(--bad)' }}>{c.lastError}</div>}
                  </div>
                  <Pill tone={s.tone}>{s.label}</Pill>
                </div>
                {['FAILED', 'EXPIRED'].includes(c.status) && <button className="btn btn-sm mt-2" disabled={busyId === c.id} onClick={() => act(c, 'retry')}>{busyId === c.id ? 'Retrying…' : 'Retry'}</button>}
                {c.status === 'REQUESTED' && <button className="btn btn-sm mt-2" disabled={busyId === c.id} onClick={() => act(c, 'cancel')}>Cancel</button>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/* ── the panel ────────────────────────────────────────────────────── */

const SECTIONS = [['overview', 'Overview'], ['members', 'Member mapping'], ['changes', 'Expiry dates'], ['commands', 'Device commands']];

export default function EsslPanel({ onToast }) {
  const [section, setSection] = useState('overview');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setData(await api('/admin/access/essl/overview')); setError(''); } catch (e) { setError(e.message || 'Could not load.'); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const register = async (x) => {
    setBusy(true);
    try {
      const r = await api('/admin/access/devices', {
        method: 'POST',
        body: JSON.stringify({ name: `Terminal ${x.serial}`, deviceIdentifier: x.serial, deviceType: 'fingerprint', providerId: x.providerId }),
      });
      onToast(`Registered. ${r.replayed?.replayed || 0} earlier punch${r.replayed?.replayed === 1 ? '' : 'es'} replayed.`);
      load();
    } catch (e) { onToast(e.message || 'Could not register it.'); }
    setBusy(false);
  };

  if (error) return <ErrorLine>{error}</ErrorLine>;
  if (!data) return <Loading />;
  if (!data.connections.length) {
    return (
      <Empty
        title="No biometric system connected"
        hint="Under Connections, connect an eSSL terminal (Cloud Server / ADMS), eSSL eBioServerNew, or a Hikvision terminal through the LAN connector. Fingerprints and faces never leave the device."
      />
    );
  }
  return (
    <div className="space-y-3">
      <div className="flex gap-1.5 overflow-x-auto pb-1" role="tablist" aria-label="eSSL sections">
        {SECTIONS.map(([k, l]) => (
          <button key={k} role="tab" aria-selected={section === k} className={`tab ${section === k ? 'tab-active' : ''}`} onClick={() => { setSection(k); if (k === 'overview') load(); }}>
            {l}
            {k === 'members' && data.totals.pendingMappings ? ` (${data.totals.pendingMappings})` : ''}
            {k === 'changes' && data.totals.pendingMembershipChanges ? ` (${data.totals.pendingMembershipChanges})` : ''}
          </button>
        ))}
      </div>
      {section === 'overview' && <Overview data={data} onRegister={register} busy={busy} />}
      {section === 'members' && <Directory onToast={onToast} onChanged={load} />}
      {section === 'changes' && <Changes onToast={onToast} onChanged={load} />}
      {section === 'commands' && <Commands onToast={onToast} />}
    </div>
  );
}

/* ══ sheets used from Connections ═════════════════════════════════════ */

/** The eBioServerNew web hook address and key: shown once, at connect and at rotation. */
export function EsslWebhookOnce({ path, webhookKey, onDone }) {
  const [copied, setCopied] = useState('');
  const url = path ? `${window.location.origin}${path}` : null;
  const copy = async (text, what) => { try { await navigator.clipboard.writeText(text); setCopied(what); } catch { /* copy by hand */ } };
  const Row = ({ label, value, what }) => (
    <Field label={label}>
      <div className="flex gap-2">
        <code className="flex-1 min-w-0 rounded-xl p-2.5 text-[11.5px] break-all font-mono"
              style={{ background: 'var(--bg2)', border: '1px solid var(--line)', color: 'var(--ink)' }}>{value}</code>
        <button className="btn btn-sm shrink-0" onClick={() => copy(value, what)}>{copied === what ? 'Copied' : 'Copy'}</button>
      </div>
    </Field>
  );
  return (
    <Modal open onClose={onDone} title="Copy these into eBioServerNew now">
      <div className="space-y-3">
        <p className="text-[12.5px]" style={{ color: 'var(--mute)' }}>
          Shown once. In eBioServerNew open <b>Utilities → Web Hook</b>, paste the address, set the password to the key,
          turn encryption on, and save. If you lose either, rotate it from eBioServer setup.
        </p>
        {url && <Row label="Web hook address" value={url} what="url" />}
        {webhookKey && <Row label="Web hook password (32 characters)" value={webhookKey} what="key" />}
        <p className="text-[11px] leading-relaxed" style={{ color: 'var(--faint)' }}>
          The address itself is a secret: anyone who has it can send punches as your gym. Barbell also checks that each
          punch names a terminal you registered under Devices.
        </p>
        <button className="btn btn-primary w-full" onClick={onDone}>I have saved them</button>
      </div>
    </Modal>
  );
}

/** Settings for an eBioServerNew connection. Every switch defaults off. */
export function EsslSetupSheet({ provider, onClose, onSaved, onShowOnce }) {
  const cfg = provider.config || {};
  const [f, setF] = useState({
    baseUrl: cfg.baseUrl || '', username: cfg.username || '', location_code: cfg.location_code || '',
    membership_source: cfg.membership_source || 'barbell', access_control: cfg.access_control || 'off',
    validity_push: cfg.validity_push || 'off', expiry_date_format: cfg.expiry_date_format || '',
    log_date_format: cfg.log_date_format || 'yyyy-MM-dd', polling: cfg.polling || 'off',
    webhook_encryption: cfg.webhook_encryption || 'required', allowed_ips: cfg.allowed_ips || '',
  });
  const [password, setPassword] = useState('');
  const [hook, setHook] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirm, confirmDialog] = useConfirm();
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));
  useEffect(() => { api(`/admin/access/essl/providers/${provider.id}/webhook`).then(setHook).catch(() => setHook(null)); }, [provider.id]);

  const save = async () => {
    setBusy(true); setError('');
    try {
      if (f.access_control === 'on' && cfg.access_control !== 'on' && !(await confirm({
        title: 'Let Barbell block members at the terminals?',
        body: 'When a membership lapses (after the grace days in Settings) Barbell will ask eBioServer to block that member on every registered terminal, and unblock them when they renew. eSSL cannot confirm the terminal applied it — check at the device during your first week.',
        confirmLabel: 'Turn on',
      }))) { setBusy(false); return; }
      const config = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v === '' ? null : v]));
      if (password && !f.username) { setError('Set the user name with the password.'); setBusy(false); return; }
      const res = await api(`/admin/access/providers/${provider.id}`, { method: 'PATCH', body: JSON.stringify({ config }) });
      if (password) {
        await api(`/admin/access/providers/${provider.id}/rotate-secret`, { method: 'POST', body: JSON.stringify({ kind: 'password', value: password }) });
      } else if (res.note) {
        // The address changed and no password was typed: the old one was deleted.
        setError(res.note); setBusy(false); return;
      }
      onSaved(res.provider);
    } catch (e) { setError(e.message || 'Could not save.'); }
    setBusy(false);
  };

  const rotate = async (kind) => {
    if (!(await confirm({
      title: kind === 'bearer' ? 'Issue a new web hook address?' : 'Issue a new web hook key?',
      body: 'eBioServerNew will be refused until you paste the new value into it. Punches it holds meanwhile are retried by eBioServer, not lost.',
      confirmLabel: 'Issue new',
    }))) return;
    try {
      const r = await api(`/admin/access/providers/${provider.id}/rotate-secret`, { method: 'POST', body: JSON.stringify({ kind }) });
      onShowOnce(kind === 'bearer' ? { path: r.shownOnce } : { key: r.shownOnce });
    } catch (e) { setError(e.message || 'Could not rotate.'); }
  };

  const Toggle = ({ k, label, help, disabled }) => (
    <Field label={label} help={help}>
      <select className="input" value={f[k]} onChange={set(k)} disabled={disabled}>
        <option value="off">Off</option>
        <option value="on">On</option>
      </select>
    </Field>
  );
  const hasApi = !!(f.baseUrl && f.username);

  return (
    <Modal open onClose={onClose} title={`eBioServer setup — ${provider.name}`} wide>
      <div className="space-y-4">
        <section className="space-y-2">
          <Label>Web hook (punches pushed to Barbell)</Label>
          {hook ? (
            <div className="text-[12px] space-y-1" style={{ color: 'var(--mute)' }}>
              <div>Address: <code className="font-mono">{hook.path}</code> · key {hook.key ? <code className="font-mono">{hook.key.masked}</code> : 'not set'}</div>
              <div>Last 24 h: {hook.last24h.received} received, {hook.last24h.rejected} refused · last <When at={hook.last24h.lastReceivedAt} fallback="never" /></div>
              {hook.recentProblems.map((p) => <div key={`${p.at}${p.reason}`} style={{ color: 'var(--warn)' }}><When at={p.at} />: {p.reason}</div>)}
            </div>
          ) : <Loading label="Checking deliveries…" />}
          <div className="flex flex-wrap gap-1.5">
            <button className="btn btn-sm" onClick={() => rotate('bearer')}>New address</button>
            <button className="btn btn-sm" onClick={() => rotate('webhook_secret')}>New key</button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Encryption" help="Required: plaintext deliveries are refused.">
              <select className="input" value={f.webhook_encryption} onChange={set('webhook_encryption')}>
                <option value="required">Required</option>
                <option value="optional">Optional</option>
              </select>
            </Field>
            <Field label="Gym server public IP (optional)" help="Only accept deliveries from this address.">
              <input className="input" value={f.allowed_ips} onChange={set('allowed_ips')} placeholder="e.g. 203.0.113.7" />
            </Field>
            <Field label="Punch time format" help="As eBioServer writes LogDate. eSSL's sample uses yyyy-MM-dd.">
              <select className="input" value={f.log_date_format} onChange={set('log_date_format')}>
                {DATE_FORMATS.map((d) => <option key={d} value={d}>{d} HH:mm:ss</option>)}
              </select>
            </Field>
          </div>
        </section>

        <section className="space-y-2" style={{ borderTop: '1px solid var(--line)', paddingTop: 12 }}>
          <Label>eBioServer web service (optional — needs https on the internet)</Label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Web service address"><input className="input" value={f.baseUrl} onChange={set('baseUrl')} placeholder="https://…/webservice.asmx" /></Field>
            <Field label="Location code" help="Blank = every location."><input className="input" value={f.location_code} onChange={set('location_code')} /></Field>
            <Field label="User name"><input className="input" value={f.username} onChange={set('username')} autoComplete="off" /></Field>
            <Field label="Password" help={provider.secrets?.some((s) => s.kind === 'password') ? 'Saved. Type to replace.' : 'Not saved yet.'}>
              <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
            </Field>
            <Toggle k="polling" label="Also poll eBioServer for punches" help="Catches anything the web hook missed." disabled={!hasApi} />
          </div>
        </section>

        <section className="space-y-2" style={{ borderTop: '1px solid var(--line)', paddingTop: 12 }}>
          <Label>Memberships and access</Label>
          <Field label="Who owns membership expiry dates" help="Barbell: eSSL dates are compared, never applied. eSSL: later dates are applied, earlier ones wait for you.">
            <select className="input" value={f.membership_source} onChange={set('membership_source')}>
              <option value="barbell">Barbell</option>
              <option value="essl">My eSSL software</option>
              <option value="off">Do not compare</option>
            </select>
          </Field>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Toggle k="access_control" label="Block lapsed members at the terminals" help="Needs the web service. Off until you turn it on." disabled={!hasApi} />
            <Toggle k="validity_push" label="Send Barbell expiry dates to eBioServer" help="Needs the web service, a location code and the date format below." disabled={!hasApi || f.membership_source !== 'barbell'} />
            <Field label="eBioServer expiry date format" help="eSSL does not publish it. Confirm with your eSSL dealer, then test with one member.">
              <select className="input" value={f.expiry_date_format} onChange={set('expiry_date_format')}>
                <option value="">Not set</option>
                {DATE_FORMATS.map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            </Field>
          </div>
        </section>

        <ErrorLine>{error}</ErrorLine>
        <div className="flex gap-2">
          <button className="btn flex-1" onClick={onClose}>Close</button>
          <button className="btn btn-primary flex-1" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
      {confirmDialog}
    </Modal>
  );
}

/** A member list exported from the gym's eSSL software -- the way expiry dates come in. */
export function RosterSheet({ provider, onClose, onStarted }) {
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState('');
  const [dateFormat, setDateFormat] = useState('dd/MM/yyyy');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [rejected, setRejected] = useState([]);
  const onFile = async (file) => {
    setError(''); setRejected([]);
    if (!file) return;
    if (file.size > 3_000_000) { setError('That file is over 3 MB. Split it and import the parts.'); return; }
    setFileName(file.name);
    setText(await file.text());
  };
  const start = async () => {
    setBusy(true); setError('');
    try {
      const res = await api(`/admin/access/providers/${provider.id}/import-roster`, { method: 'POST', body: JSON.stringify({ csv: text, dateFormat }) });
      if (res.rejectedRows?.length) setRejected(res.rejectedRows);
      onStarted(res.job, res.rejectedRows?.length || 0);
    } catch (e) { setError(e.message || 'Could not import the file.'); }
    setBusy(false);
  };
  return (
    <Modal open onClose={onClose} title="Upload a member list">
      <div className="space-y-3">
        <p className="text-[12px]" style={{ color: 'var(--mute)' }}>
          Export your member list from your eSSL software as CSV. Barbell reads the <b>employee code</b> (required), and
          if present the name, mobile number, start date and expiry date. Nobody gets a Barbell login from this.
        </p>
        <input type="file" accept=".csv,text/csv" onChange={(e) => onFile(e.target.files?.[0])} aria-label="Member list CSV" />
        {fileName && <div className="text-[11px]" style={{ color: 'var(--faint)' }}>{fileName} · {text.split(/\r?\n/).filter(Boolean).length - 1} rows</div>}
        <Field label="Dates in the file are written as" help="A date that does not fit is refused for that row, never guessed.">
          <select className="input" value={dateFormat} onChange={(e) => setDateFormat(e.target.value)}>
            {DATE_FORMATS.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
        </Field>
        {rejected.length > 0 && (
          <div className="text-[11px] max-h-32 overflow-y-auto" style={{ color: 'var(--warn)' }}>
            {rejected.map((r) => <div key={r.line}>Row {r.line}: {r.reason}</div>)}
          </div>
        )}
        <ErrorLine>{error}</ErrorLine>
        <button className="btn btn-primary w-full" onClick={start} disabled={busy || !text}>{busy ? 'Importing…' : 'Import'}</button>
      </div>
    </Modal>
  );
}
