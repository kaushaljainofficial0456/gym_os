/**
 * Many members at once: paste or upload the list the machine exports, see
 * exactly what would happen to each row, then confirm. Nothing uncertain is
 * mapped -- two members with one name are left for a person to decide.
 */
import { useState } from 'react';
import { api } from '../../api.js';
import { Modal } from '../UI.jsx';
import { Pill, Field, ErrorLine, Note } from './shared.jsx';
import { parseList } from './parseList.js';

const ROW = {
  ready: ['good', 'Will be mapped'], mapped: ['good', 'Mapped'], already: ['mute', 'Already mapped'],
  not_found: ['warn', 'Not found'], ambiguous: ['warn', 'More than one'], conflict: ['bad', 'Number clash'], invalid: ['bad', 'Bad number'],
};
const CHUNK = 500;

export function MapListForm({ connections, providerId: given, onDone }) {
  const [providerId, setProviderId] = useState(given || connections[0]?.id || '');
  const [text, setText] = useState('');
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const rows = parseList(text);

  const send = async (dryRun) => {
    setBusy(true); setError('');
    try {
      const all = { results: [], summary: { ready: 0, mapped: 0, already: 0, problems: 0 } };
      for (let i = 0; i < rows.length; i += CHUNK) {
        const r = await api(`/admin/access/providers/${providerId}/map-list`, { method: 'POST', body: JSON.stringify({ rows: rows.slice(i, i + CHUNK), dryRun }) });
        all.results.push(...r.results.map((x) => ({ ...x, row: x.row + i })));
        for (const k of Object.keys(all.summary)) all.summary[k] += r.summary[k];
      }
      setResult({ ...all, done: !dryRun });
      if (!dryRun) onDone?.(all.summary.mapped);
    } catch (e) { setError(e.message || 'That did not work.'); }
    setBusy(false);
  };
  const onFile = async (file) => {
    setError(''); setResult(null);
    if (!file) return;
    if (!/\.(csv|txt)$/i.test(file.name)) { setError('Use a CSV file. In Excel: File, Save As, CSV.'); return; }
    if (file.size > 1_000_000) { setError('That file is over 1 MB. Split it and add the parts one by one.'); return; }
    setText(await file.text());
  };

  if (result) {
    const s = result.summary;
    const problems = result.results.filter((r) => !['ready', 'mapped', 'already'].includes(r.status));
    return (
      <div className="space-y-3">
        <Note tone={result.done || s.ready ? 'good' : 'warn'} role="status">
          {result.done ? `${s.mapped} mapped.` : `${s.ready} will be mapped.`}
          {s.already ? ` ${s.already} already mapped.` : ''}{s.problems ? ` ${s.problems} need you to look at them.` : ''}
        </Note>
        <div className="rounded-xl overflow-auto" style={{ border: '1px solid var(--line)', maxHeight: 280 }}>
          {[...problems, ...result.results.filter((r) => !problems.includes(r))].slice(0, 300).map((r, i) => (
            <div key={r.row} className="px-3 py-2 flex items-center justify-between gap-2" style={{ borderTop: i ? '1px solid var(--line)' : 'none' }}>
              <div className="min-w-0 text-[13px]">
                <span className="font-mono" style={{ color: 'var(--ink)' }}>{r.employeeNo || '—'}</span> <span style={{ color: 'var(--ink)' }}>{r.name || r.given}</span>
                {r.message && <div className="text-[12px]" style={{ color: 'var(--mute)' }}>{r.message}</div>}
              </div>
              <Pill tone={ROW[r.status]?.[0]}>{ROW[r.status]?.[1] || r.status}</Pill>
            </div>
          ))}
        </div>
        <ErrorLine>{error}</ErrorLine>
        <div className="flex gap-2">
          <button className="btn flex-1" disabled={busy} onClick={() => { setResult(null); if (result.done) setText(''); }}>{result.done ? 'Add another list' : 'Back'}</button>
          {!result.done && <button className="btn btn-primary flex-1" disabled={busy || !s.ready} onClick={() => send(false)}>{busy ? 'Mapping…' : `Map ${s.ready}`}</button>}
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      {connections.length > 1 && !given && (
        <Field label="Which device is this list from?">
          <select className="input w-full" value={providerId} onChange={(e) => setProviderId(e.target.value)}>{connections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        </Field>
      )}
      <Field label="Paste the list" help="One member per line: Employee No., name, phone. Members are found by phone first, then by exact name.">
        <textarea className="input w-full font-mono" rows={6} value={text} onChange={(e) => setText(e.target.value)} placeholder={'1001, Asha Rao, 9876500001\n1002, Vikram Jain, 9876500002'} style={{ fontSize: 13 }} />
      </Field>
      <label className="btn btn-sm" style={{ cursor: 'pointer' }}>Choose a CSV file<input type="file" accept=".csv,.txt,text/csv" hidden onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ''; }} /></label>
      <ErrorLine>{error}</ErrorLine>
      <button className="btn btn-primary w-full" disabled={busy || !rows.length || !providerId} onClick={() => send(true)}>{busy ? 'Checking…' : rows.length ? `Check ${rows.length} ${rows.length === 1 ? 'row' : 'rows'}` : 'Check the list'}</button>
    </div>
  );
}

export default function MapList({ connections, onClose, onDone }) {
  return <Modal open onClose={onClose} title="Map many members" wide><MapListForm connections={connections} onDone={onDone} /></Modal>;
}
