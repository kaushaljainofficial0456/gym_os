/**
 * MEMBER MAPPING -- which Employee No. on the machine is which member.
 *
 * One row per person, mapped or not, so the work left is a filter away.
 * Nothing biometric is stored or shown: the machine keeps fingerprints and
 * faces, Barbell keeps only the number.
 */
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api.js';
import { Modal, Empty, useConfirm } from '../UI.jsx';
import Chips from '../trainer/Chips.jsx';
import { Pill, Field, ErrorLine, Loading, LoadError, Note, ACCESS_STATUS } from './shared.jsx';
import MapForm from './MapForm.jsx';
import MapList from './MapList.jsx';

function OverrideForm({ mapping, onClose, onSaved }) {
  const [access, setAccess] = useState(mapping.overrideAccess || (mapping.desiredAccess === 'DENIED' ? 'ALLOWED' : 'DENIED'));
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async (clear = false) => {
    setBusy(true); setError('');
    try {
      const r = await api(`/admin/access/mappings/${mapping.id}/override`, {
        method: 'POST', body: JSON.stringify(clear ? { access: null } : { access, reason: reason.trim() }),
      });
      onSaved(r.message || (clear ? 'Override cleared.' : 'Override saved.'));
    } catch (e) { setError(e.message || 'Could not save the override.'); }
    setBusy(false);
  };
  return (
    <Modal open onClose={onClose} title={`Override access for ${mapping.userName}`}>
      <div className="space-y-3">
        <p className="text-[12px]" style={{ color: 'var(--mute)' }}>
          An override beats the membership rule until you clear it. Who set it, when and why are recorded.
        </p>
        <Field label="Access">
          <select className="input" value={access} onChange={(e) => setAccess(e.target.value)}>
            <option value="ALLOWED">Allow, whatever the membership says</option>
            <option value="DENIED">Deny, whatever the membership says</option>
          </select>
        </Field>
        <Field label="Reason" help="Required. It is what someone reviewing this later will read.">
          <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Paid in cash at the desk" />
        </Field>
        <ErrorLine>{error}</ErrorLine>
        <div className="flex gap-2">
          {mapping.overrideAccess && <button className="btn flex-1" onClick={() => save(true)} disabled={busy}>Clear override</button>}
          <button className="btn btn-primary flex-1" onClick={() => save(false)} disabled={busy}>{busy ? 'Saving…' : 'Save override'}</button>
        </div>
      </div>
    </Modal>
  );
}

/** Map the Employee Nos. a member import brought in, however many calls it takes. */
export async function mapImported(providerId) {
  let mapped = 0; let conflicts = []; let more = true;
  while (more) {
    const r = await api(`/admin/access/providers/${providerId}/map-imported`, { method: 'POST' });
    mapped += r.mapped; conflicts = r.conflicts || []; more = r.remaining > 0 && r.mapped > 0;
  }
  const first = conflicts[0];
  return `${mapped} ${mapped === 1 ? 'member' : 'members'} mapped.${first
    ? ` ${conflicts.length} not mapped: Employee No. ${first.employeeNo} (${first.name}) already belongs to ${first.heldBy}${conflicts.length > 1 ? ', and others' : ''}.` : ''}`;
}

function PersonRow({ p, can, busy, manyConnections, onMap, onAction }) {
  const [more, setMore] = useState(false);
  const mapped = p.mappings.length > 0;
  return (
    <div className="px-4 py-3" style={{ borderTop: '1px solid var(--line)' }}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1" style={{ flexBasis: 170 }}>
          <div className="text-[14.5px] font-semibold truncate" style={{ color: 'var(--ink)' }}>{p.name}</div>
          <div className="text-[12.5px] truncate" style={{ color: 'var(--mute)' }}>
            {p.phone || 'No phone'}{p.role === 'TRAINER' ? ' · Trainer' : p.noLogin ? ' · not on the app yet' : ''}{p.inactive ? ' · no longer active' : ''}
          </div>
        </div>
        <div className="text-[13.5px]" style={{ color: 'var(--ink)', minWidth: 90 }}>
          {mapped ? p.mappings.map((m) => (
            <div key={m.id}><span className="font-mono font-semibold">{m.employeeNo}</span>{manyConnections && <span className="text-[12px]" style={{ color: 'var(--mute)' }}> {m.providerName || 'any device'}</span>}</div>
          )) : null}
        </div>
        <Pill tone={mapped ? 'good' : 'warn'}>{mapped ? 'Mapped' : 'Not mapped'}</Pill>
        {can.manage && (mapped
          ? <button className="btn btn-sm" aria-expanded={more} onClick={() => setMore((v) => !v)}>{more ? 'Close' : 'Edit'}</button>
          : <button className="btn btn-primary btn-sm" onClick={() => onMap({ person: p })}>Map</button>)}
      </div>
      {more && (
        <div className="mt-3 space-y-2">
          {p.mappings.map((m) => (
            <div key={m.id} className="rounded-xl p-3" style={{ background: 'var(--bg2)', border: '1px solid var(--line)' }}>
              <div className="text-[13px]" style={{ color: 'var(--ink)' }}>Employee No. <b className="font-mono">{m.employeeNo}</b> on {m.providerName || 'any device'}</div>
              {m.overrideAccess && <div className="text-[12.5px] mt-0.5" style={{ color: 'var(--warn)' }}>Always {m.overrideAccess === 'ALLOWED' ? 'allowed' : 'refused'}: {m.overrideReason}</div>}
              {m.desiredAccess === 'DENIED' && m.accessStatus !== 'DENIED' && <div className="text-[12.5px] mt-0.5" style={{ color: 'var(--warn)' }}>Their membership has ended, but the machine may still open for them ({(ACCESS_STATUS[m.accessStatus] || ACCESS_STATUS.NOT_SUPPORTED).label.toLowerCase()}).</div>}
              {m.syncError && <div className="text-[12.5px] mt-0.5" style={{ color: 'var(--bad)' }}>{m.syncError}</div>}
              <div className="flex flex-wrap gap-2 mt-2">
                <button className="btn btn-sm" disabled={busy} onClick={() => onMap({ person: p, mapping: m })}>Change number</button>
                <button className="btn btn-sm" disabled={busy} onClick={() => onAction('override', p, m)}>Allow or block</button>
                <button className="btn btn-sm" style={{ color: 'rgb(var(--bad-rgb))' }} disabled={busy} onClick={() => onAction('unmap', p, m)}>Unmap</button>
              </div>
            </div>
          ))}
          {manyConnections && <button className="btn btn-sm" onClick={() => onMap({ person: p })}>Add a number on another device</button>}
        </div>
      )}
    </div>
  );
}

export default function MembersPanel({ onToast, can, go }) {
  const [status, setStatus] = useState('all');
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [sheet, setSheet] = useState(null);
  const [busy, setBusy] = useState('');
  const [confirm, confirmDialog] = useConfirm();

  useEffect(() => { const t = setTimeout(() => { setQ(text.trim()); setPage(1); }, 300); return () => clearTimeout(t); }, [text]);
  const load = useCallback(async () => {
    try {
      setData(await api(`/admin/access/people?${new URLSearchParams({ q, status, page: String(page) })}`));
      setError('');
    } catch (e) { setError(e.message || 'Could not load the members.'); }
  }, [q, status, page]);
  useEffect(() => { load(); }, [load]);

  const act = async (kind, p, m) => {
    if (kind === 'override') { setSheet({ kind: 'override', mapping: { ...m, userName: p.name } }); return; }
    if (kind === 'unmap' && !(await confirm({
      title: `Unmap ${p.name}?`, body: 'Their next scans will show as not mapped and give no attendance until they are mapped again. Past attendance stays.', confirmLabel: 'Unmap',
    }))) return;
    setBusy(kind);
    try {
      if (kind === 'unmap') { await api(`/admin/access/mappings/${m.id}`, { method: 'DELETE' }); onToast(`${p.name} is no longer mapped.`); }
      if (kind === 'imported') onToast(await mapImported(p.id));
      if (kind === 'earlier') {
        const r = await api('/admin/access/events/reprocess-unmatched', { method: 'POST' });
        onToast(r.examined === 0 ? 'No earlier scans are waiting.' : `${r.matched} of ${r.examined} earlier scans now belong to a member.`);
      }
      if (kind === 'check') {
        const r = await api('/admin/access/access-sync/run', { method: 'POST' });
        onToast(`Checked ${r.evaluated}: ${r.denied} should be refused, ${r.pushed} updated at the door${r.failed ? `, ${r.failed} failed` : ''}.`);
      }
      await load();
    } catch (e) { onToast(e.message || 'That did not work.'); }
    setBusy('');
  };

  if (error && !data) return <LoadError message={error} onRetry={load} />;
  if (!data) return <Loading label="Loading members…" />;
  const { people, counts, connections, pages, total } = data;
  const terminals = connections.filter((c) => c.terminal);
  const saved = (msg) => { setSheet(null); onToast(msg); load(); };

  return (
    <div className="space-y-3">
      {!connections.length && <Note tone="warn">No device is connected yet, so nobody can be mapped. <button className="link" onClick={() => go('devices')}>Go to Devices</button></Note>}
      <div className="flex flex-wrap gap-2">
        <input className="input flex-1" style={{ minWidth: 200 }} type="search" placeholder="Search name, phone or Employee No." aria-label="Search members" value={text} onChange={(e) => setText(e.target.value)} />
        {can.manage && terminals.length > 0 && <button className="btn btn-primary" onClick={() => setSheet({ kind: 'list' })}>Map many</button>}
      </div>
      <Chips label="Show" value={status} onChange={(v) => { setStatus(v); setPage(1); }}
             options={[['all', 'Everyone', counts.mapped + counts.unmapped], ['unmapped', 'Not mapped', counts.unmapped], ['mapped', 'Mapped', counts.mapped]]} />
      {can.manage && data.importedNumbersPending > 0 && terminals.length > 0 && (
        <Note>
          {data.importedNumbersPending} {data.importedNumbersPending === 1 ? 'member has' : 'members have'} an Employee No. from your member import that is not mapped yet.
          <span className="flex flex-wrap gap-2 mt-2">
            {terminals.map((c) => <button key={c.id} className="btn btn-sm" disabled={!!busy} onClick={() => act('imported', c)}>{busy === 'imported' ? 'Mapping…' : `Map them on ${c.name}`}</button>)}
          </span>
        </Note>
      )}
      <ErrorLine>{error}</ErrorLine>
      {people.length === 0 ? (
        q || status !== 'all'
          ? <Empty icon="search" title={status === 'unmapped' && !q ? 'Everyone is mapped' : 'Nobody matches'} hint={q ? 'Check the spelling, or search by phone.' : undefined} />
          : <Empty icon="users" title="No members yet" hint="Add or import your members first, then map them here." />
      ) : (
        <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
          <div style={{ marginTop: -1 }}>
            {people.map((p) => (
              <PersonRow key={p.key} p={p} can={can} busy={!!busy} manyConnections={connections.length > 1} onAction={act}
                         onMap={(x) => (connections.length ? setSheet({ kind: 'map', ...x }) : onToast('Connect a device first.'))} />
            ))}
          </div>
        </div>
      )}
      {pages > 1 && (
        <div className="flex items-center justify-between gap-2">
          <button className="btn btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
          <span className="text-[13px]" style={{ color: 'var(--mute)' }}>Page {page} of {pages} · {total} people</span>
          <button className="btn btn-sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      )}
      {can.manage && connections.length > 0 && (
        <details className="card p-4">
          <summary className="text-[13.5px] font-semibold" style={{ cursor: 'pointer', color: 'var(--ink)' }}>More tools</summary>
          <div className="flex flex-wrap gap-2 mt-3">
            <button className="btn btn-sm" disabled={!!busy} onClick={() => act('earlier')}>{busy === 'earlier' ? 'Working…' : 'Match earlier scans again'}</button>
            <button className="btn btn-sm" disabled={!!busy} onClick={() => act('check')}>{busy === 'check' ? 'Checking…' : 'Check who has lapsed'}</button>
          </div>
        </details>
      )}
      {sheet?.kind === 'map' && <MapForm person={sheet.person} mapping={sheet.mapping} connections={connections} onClose={() => setSheet(null)} onSaved={saved} />}
      {sheet?.kind === 'list' && <MapList connections={terminals} onClose={() => { setSheet(null); load(); }} onDone={() => load()} />}
      {sheet?.kind === 'override' && <OverrideForm mapping={sheet.mapping} onClose={() => setSheet(null)} onSaved={saved} />}
      {confirmDialog}
    </div>
  );
}
