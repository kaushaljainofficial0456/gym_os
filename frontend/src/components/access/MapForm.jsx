/**
 * Give one member their Employee No. Opened three ways: from a member (who is
 * known), from a scan (the number is known), or empty.
 *
 * A member with no Barbell login can be mapped on a fingerprint, face or card
 * machine, because it knows people by number. Other systems need the login.
 */
import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { Modal } from '../UI.jsx';
import { Field, ErrorLine } from './shared.jsx';

export const mappedMessage = (name, r) => `${name} is mapped.${r?.matchedEarlier ? ` ${r.matchedEarlier} earlier ${r.matchedEarlier === 1 ? 'scan is' : 'scans are'} now theirs.` : ''}`;

export function PersonPicker({ value, onPick }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let gone = false;
    const t = setTimeout(() => {
      api(`/admin/access/people?limit=8&q=${encodeURIComponent(q.trim())}`)
        .then((r) => { if (!gone) { setFound(r.people); setError(''); } })
        .catch((e) => { if (!gone) setError(e.message || 'Could not search.'); });
    }, 250);
    return () => { gone = true; clearTimeout(t); };
  }, [q]);
  if (value) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-xl p-3" style={{ border: '1px solid var(--line)', background: 'var(--bg2)' }}>
        <span className="text-[14px] font-semibold truncate" style={{ color: 'var(--ink)' }}>{value.name}</span>
        <button type="button" className="btn-ghost btn-sm shrink-0" onClick={() => onPick(null)}>Change</button>
      </div>
    );
  }
  return (
    <div>
      <input className="input w-full" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or phone" aria-label="Find a member" autoComplete="off" />
      <ErrorLine>{error}</ErrorLine>
      <div className="mt-2 rounded-xl overflow-hidden" style={{ border: '1px solid var(--line)' }}>
        {!found ? <div className="p-3 text-[13px]" style={{ color: 'var(--mute)' }}>Searching…</div>
          : found.length === 0 ? <div className="p-3 text-[13px]" style={{ color: 'var(--mute)' }}>Nobody matches.</div>
            : found.map((p, i) => (
              <button key={p.key} type="button" onClick={() => onPick(p)} className="w-full text-left px-3 py-2.5 flex justify-between gap-2"
                      style={{ borderTop: i ? '1px solid var(--line)' : 'none', minHeight: 44 }}>
                <span className="text-[14px] truncate" style={{ color: 'var(--ink)' }}>{p.name}</span>
                <span className="text-[12.5px] shrink-0" style={{ color: 'var(--mute)' }}>{p.mappings.length ? `No. ${p.mappings.map((m) => m.employeeNo).join(', ')}` : p.phone || (p.role === 'TRAINER' ? 'Trainer' : '')}</span>
              </button>
            ))}
      </div>
    </div>
  );
}

export default function MapForm({ person: given = null, mapping = null, employeeNo = '', providerId: from = '', connections: known = null, onClose, onSaved }) {
  const [person, setPerson] = useState(given);
  const [no, setNo] = useState(mapping?.employeeNo || employeeNo);
  const [connections, setConnections] = useState(known);
  const [providerId, setProviderId] = useState(from || known?.[0]?.id || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (known) return;
    api('/admin/access/people?limit=1').then((r) => { setConnections(r.connections); setProviderId((x) => x || r.connections[0]?.id || ''); }).catch((e) => setError(e.message));
  }, [known]);
  const others = (connections || []).some((c) => !c.terminal);

  const save = async (e) => {
    e?.preventDefault();
    setError('');
    if (!person) { setError('Choose a member.'); return; }
    if (!no.trim()) { setError('Enter the Employee No. from the machine.'); return; }
    setBusy(true);
    try {
      const r = mapping
        ? await api(`/admin/access/mappings/${mapping.id}`, { method: 'PATCH', body: JSON.stringify({ externalUserId: no.trim() }) })
        : await api('/admin/access/mappings', {
          method: 'POST',
          body: JSON.stringify({ ...(person.userId ? { userId: person.userId } : { clientId: person.clientId }), externalUserId: no.trim(), providerId: providerId || null }),
        });
      onSaved(mapping ? `${person.name} now has Employee No. ${no.trim()}.` : mappedMessage(person.name, r));
    } catch (err) { setError(err.message || 'Could not save.'); setBusy(false); }
  };

  return (
    <Modal open onClose={onClose} title={mapping ? `Change ${person.name}'s Employee No.` : 'Map a member'}>
      <form className="space-y-3" onSubmit={save}>
        {!mapping && (given
          ? <div className="text-[15px] font-semibold" style={{ color: 'var(--ink)' }}>{given.name}</div>
          : <div><div className="text-[12.5px] mb-1" style={{ color: 'var(--mute)' }}>Member</div><PersonPicker value={person} onPick={setPerson} /></div>)}
        <Field label="Employee No." help="The number this person has on the machine. Some machines call it User ID or PIN.">
          <input className="input w-full font-mono" value={no} onChange={(e) => setNo(e.target.value)} placeholder="1001" autoComplete="off" readOnly={!mapping && !!employeeNo} />
        </Field>
        {!mapping && !from && connections && (connections.length > 1 || others) && (
          <Field label="Device connection" help="Each machine numbers its own people.">
            <select className="input w-full" value={providerId} onChange={(e) => setProviderId(e.target.value)}>
              {connections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              {others && <option value="">Any connection</option>}
            </select>
          </Field>
        )}
        {connections?.length === 0 && <div className="text-[13px]" style={{ color: 'var(--warn)' }}>No device is connected yet. Add one first.</div>}
        <ErrorLine>{error}</ErrorLine>
        <div className="flex gap-2">
          <button type="button" className="btn flex-1" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary flex-1" disabled={busy || connections?.length === 0}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  );
}
