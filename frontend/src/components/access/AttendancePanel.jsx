/**
 * ATTENDANCE -- every scan and what became of it: counted, a repeat, or from
 * a number nobody is mapped to. A scan that gave nobody attendance is never
 * hidden; it says why, and offers the way to fix it.
 */
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api.js';
import { Empty } from '../UI.jsx';
import Chips from '../trainer/Chips.jsx';
import { Pill, Field, Loading, LoadError, When, SCAN_STATUS, scanReason, scanDirection } from './shared.jsx';
import MapForm from './MapForm.jsx';

const FILTERS = [['', 'All'], ['PROCESSED', 'Counted'], ['UNMATCHED', 'Not mapped'], ['IGNORED_DUPLICATE', 'Repeat scans'], ['REJECTED', 'Not counted']];

export function ScanRow({ e, compact, onMap }) {
  const s = SCAN_STATUS[e.status] || SCAN_STATUS.PENDING;
  const late = e.receivedAt && Math.abs(Date.parse(e.receivedAt) - Date.parse(e.occurredAt)) > 120_000;
  return (
    <div className="px-4 py-3 flex flex-wrap items-center gap-x-3 gap-y-2" style={{ borderTop: '1px solid var(--line)' }}>
      <div className="min-w-0 flex-1" style={{ flexBasis: 190 }}>
        <div className="text-[14px]" style={{ color: 'var(--ink)' }}>
          <span className="font-semibold">{e.member || <>Employee No. <span className="font-mono">{e.externalUserId || 'missing'}</span></>}</span>
          <span style={{ color: 'var(--mute)' }}> · {scanDirection(e)}</span>
        </div>
        <div className="text-[12.5px] mt-0.5" style={{ color: 'var(--mute)' }}>
          <When at={e.occurredAt} />
          {!compact && e.member && e.externalUserId && <> · No. <span className="font-mono">{e.externalUserId}</span></>}
          {e.device ? ` · ${e.device}` : ''}{!compact && e.branch ? ` · ${e.branch}` : ''}
          {!compact && late && <> · reached Barbell <When at={e.receivedAt} /></>}
          {e.source === 'demo' && <b style={{ color: 'var(--warn)' }}> · demo</b>}
        </div>
        {!compact && scanReason(e) && <div className="text-[12.5px] mt-0.5" style={{ color: 'var(--warn)' }}>{scanReason(e)}</div>}
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {!compact && (
          <span className="text-[12px]" style={{ color: 'var(--mute)' }}
                title={e.verification === 'verified' ? 'The message was signed by your own device connection.' : 'This type of machine cannot sign its messages. It is recognised by its serial number.'}>
            {e.verification === 'verified' ? 'Signed' : 'Not signed'}
          </span>
        )}
        <Pill tone={s.tone}>{s.label}</Pill>
        {!compact && onMap && e.status === 'UNMATCHED' && e.externalUserId && <button className="btn btn-sm" onClick={() => onMap(e)}>Map</button>}
      </div>
    </div>
  );
}

export default function AttendancePanel({ can, onToast, initial = {} }) {
  const [f, setF] = useState({ q: '', status: initial.status || '', type: '', from: '', to: '', deviceId: '' });
  const [query, setQuery] = useState('');
  const [devices, setDevices] = useState([]);
  const [rows, setRows] = useState(null);
  const [next, setNext] = useState(null);
  const [error, setError] = useState('');
  const [more, setMore] = useState(false);
  const [mapping, setMapping] = useState(null);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v?.target ? v.target.value : v }));

  useEffect(() => { const t = setTimeout(() => setQuery(f.q.trim()), 300); return () => clearTimeout(t); }, [f.q]);
  useEffect(() => { api('/admin/access/devices').then((d) => setDevices(d.devices || [])).catch(() => {}); }, []);

  const fetchPage = useCallback((before) => {
    const p = new URLSearchParams({ limit: '50' });
    for (const [k, v] of Object.entries({ q: query, status: f.status, type: f.type, from: f.from, to: f.to, deviceId: f.deviceId, before })) if (v) p.set(k, v);
    return api(`/admin/access/events?${p}`);
  }, [query, f.status, f.type, f.from, f.to, f.deviceId]);

  const [turn, setTurn] = useState(0);
  const reload = () => setTurn((n) => n + 1);
  useEffect(() => {
    let gone = false;
    setRows(null);
    fetchPage().then((r) => { if (!gone) { setRows(r.events); setNext(r.nextBefore); setError(''); } })
      .catch((e) => { if (!gone) setError(e.message || 'Could not load the scans.'); });
    return () => { gone = true; };
  }, [fetchPage, turn]);

  const older = async () => {
    setMore(true);
    try { const r = await fetchPage(next); setRows((x) => [...x, ...r.events]); setNext(r.nextBefore); } catch (e) { onToast(e.message || 'Could not load older scans.'); }
    setMore(false);
  };
  const filtered = !!(query || f.status || f.type || f.from || f.to || f.deviceId);
  const clear = () => { setF({ q: '', status: '', type: '', from: '', to: '', deviceId: '' }); setQuery(''); };

  return (
    <div className="space-y-3">
      <input className="input w-full" type="search" placeholder="Search by member name or Employee No." aria-label="Search scans" value={f.q} onChange={set('q')} />
      <Chips label="Result" value={f.status} onChange={set('status')} options={FILTERS} />
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        <Field label="From"><input className="input w-full" type="date" value={f.from} max={f.to || undefined} onChange={set('from')} /></Field>
        <Field label="To"><input className="input w-full" type="date" value={f.to} min={f.from || undefined} onChange={set('to')} /></Field>
        <Field label="Entry or exit">
          <select className="input w-full" value={f.type} onChange={set('type')}>
            <option value="">Both</option><option value="ENTRY">Came in</option><option value="EXIT">Went out</option><option value="DENIED">Refused</option><option value="UNKNOWN">Unknown</option>
          </select>
        </Field>
        <Field label="Device">
          <select className="input w-full" value={f.deviceId} onChange={set('deviceId')}>
            <option value="">All devices</option>
            {devices.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </Field>
      </div>
      {error ? <LoadError message={error} onRetry={reload} /> : !rows ? <Loading label="Loading scans…" /> : rows.length === 0 ? (
        filtered
          ? <Empty icon="search" title="Nothing matches" hint="Try other dates or another filter." action={<button className="btn btn-sm" onClick={clear}>Clear filters</button>} />
          : <Empty title="No scans yet" hint="When a member scans at the machine it appears here." />
      ) : (
        <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
          <div style={{ marginTop: -1 }}>{rows.map((e) => <ScanRow key={e.id} e={e} onMap={can.manage ? setMapping : undefined} />)}</div>
          {next && <div className="p-3" style={{ borderTop: '1px solid var(--line)' }}><button className="btn btn-sm w-full" onClick={older} disabled={more}>{more ? 'Loading…' : 'Show older'}</button></div>}
        </div>
      )}
      {mapping && (
        <MapForm employeeNo={mapping.externalUserId} providerId={mapping.providerId} onClose={() => setMapping(null)}
                 onSaved={(msg) => { setMapping(null); onToast(msg); reload(); }} />
      )}
    </div>
  );
}
