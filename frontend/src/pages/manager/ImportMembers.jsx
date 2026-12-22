/**
 * ADD EXISTING MEMBERS TO BARBELL -- bring a gym's current members in
 * without registering each one at the desk.
 *
 *   1. Choose: upload an Excel/CSV, or type them in.
 *   2. Match columns: which column is the name, phone, expiry...
 *   3. Check: the server reads every row and says what will happen --
 *      ready, already a member, duplicate in the file, or needs fixing.
 *   4. Import: in batches of 100 (so 1,000 rows never time out), with a
 *      progress bar. Safe to retry: a row is never imported twice.
 *   5. Done: the summary, the problem rows as a CSV, and "invite them".
 *
 * Nobody gets a login from this: each member is the gym's record until
 * they accept an invitation and verify their email.
 */
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, downloadFile } from '../../api.js';
import { useFetch } from '../../utils.js';
import { PageHeader, Button, Spinner, ErrorState, Modal } from '../../components/UI.jsx';
import { usePortal, Table, Pager, Notice, Forbidden, Chip, errText, fmtDate, inr } from './portal.jsx';

const MAX_BYTES = 5 * 1024 * 1024;
const MANUAL_COLS = [['name', 'Full name'], ['phone', 'Phone'], ['email', 'Email'], ['plan', 'Plan'], ['startDate', 'Start date'], ['endDate', 'Expiry date'], ['amountPaid', 'Amount paid'], ['employeeNo', 'Hikvision Employee No.']];
const blankRow = () => Object.fromEntries(MANUAL_COLS.map(([k]) => [k, '']));
const ROW_STATUS = {
  READY: ['Ready', 'good'], WARNING: ['Ready, with a note', 'warn'], ERROR: ['Needs fixing', 'bad'],
  DUPLICATE: ['Duplicate in file', 'warn'], EXISTING: ['Already a member', 'mute'], IMPORTED: ['Imported', 'good'], FAILED: ['Failed, retry', 'bad'], PENDING: ['Not checked', 'mute'],
};
const STEPS = ['Choose', 'Match columns', 'Check', 'Import'];

function toBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(new Error('Could not read that file.'));
    r.readAsDataURL(file);
  });
}

function StepBar({ at }) {
  return (
    <ol className="flex flex-wrap gap-2 text-sm" aria-label="Import steps">
      {STEPS.map((s, i) => (
        <li key={s} aria-current={i === at ? 'step' : undefined}
          className="px-3 py-1 rounded-full"
          style={{ background: i === at ? 'var(--accent)' : 'var(--surface-2, rgba(0,0,0,.05))', color: i === at ? 'var(--on-accent, #fff)' : undefined, fontWeight: i === at ? 700 : 500, opacity: i > at ? 0.6 : 1 }}>
          {i + 1}. {s}
        </li>
      ))}
    </ol>
  );
}

export default function ImportMembers() {
  const portal = usePortal();
  const [params, setParams] = useSearchParams();
  const batchId = params.get('batch');
  const [stage, setStage] = useState(batchId ? 'check' : 'choose');
  const [upload, setUpload] = useState(null); // response of upload/manual
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  // An earlier import opened from the list (or the back button): go to it.
  useEffect(() => { if (batchId && stage === 'choose') setStage('check'); }, [batchId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!portal.can('members.import')) return <Forbidden what="importing members" />;

  const started = (out) => {
    setUpload(out);
    setParams({ batch: out.batchId }, { replace: true });
    setStage('map');
  };
  const restart = () => { setUpload(null); setErr(''); setParams({}, { replace: true }); setStage('choose'); };

  return (
    <div className="grid gap-5">
      <PageHeader title="Add Existing Members to Barbell" sub="Already have members in your gym? Bring them onto Barbell without registering each person again."
        right={<Link className="btn-ghost" to="/manager/members">Back to members</Link>} />
      <StepBar at={{ choose: 0, map: 1, check: 2, importing: 3, done: 3 }[stage]} />
      {err && <Notice tone="bad" onClose={() => setErr('')}>{err}</Notice>}
      {stage === 'choose' && <Choose busy={busy} setBusy={setBusy} setErr={setErr} onStarted={started} />}
      {stage === 'map' && upload && <MapColumns upload={upload} setErr={setErr} onChecked={() => setStage('check')} onBack={restart} />}
      {stage === 'map' && !upload && <ResumeMap batchId={batchId} setErr={setErr} onChecked={() => setStage('check')} onBack={restart} />}
      {(stage === 'check' || stage === 'importing' || stage === 'done') && batchId && (
        <CheckAndImport batchId={batchId} stage={stage} setStage={setStage} setErr={setErr} onRestart={restart} onRemap={() => setStage('map')} />
      )}
    </div>
  );
}

/* ---------------------------------------------------------- 1. choose */
function Choose({ busy, setBusy, setErr, onStarted }) {
  const [mode, setMode] = useState('file');
  const [rows, setRows] = useState(() => [blankRow(), blankRow(), blankRow()]);
  const recent = useFetch(() => api('/manager/onboarding/imports'), []);

  const pick = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErr('');
    if (file.size > MAX_BYTES) { setErr('That file is over 5 MB. Split it into smaller files, or save it as CSV.'); return; }
    if (!/\.(csv|txt|xlsx)$/i.test(file.name)) { setErr('Use an Excel file (.xlsx) or a CSV. Old .xls files: open in Excel and "Save as" .xlsx first.'); return; }
    setBusy(true);
    try {
      const out = await api('/manager/onboarding/imports/upload', { method: 'POST', body: JSON.stringify({ fileName: file.name, contentBase64: await toBase64(file) }) });
      onStarted(out);
    } catch (ex) { setErr(errText(ex)); } finally { setBusy(false); }
  };

  const saveManual = async () => {
    setErr(''); setBusy(true);
    try {
      const out = await api('/manager/onboarding/imports/manual', { method: 'POST', body: JSON.stringify({ rows }) });
      onStarted(out);
    } catch (ex) { setErr(errText(ex)); } finally { setBusy(false); }
  };
  const setCell = (i, k, v) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, [k]: v } : r)));

  return (
    <>
      <div className="mp-tabs" role="tablist" aria-label="How to add members">
        <button role="tab" aria-selected={mode === 'file'} onClick={() => setMode('file')}>Upload Excel or CSV</button>
        <button role="tab" aria-selected={mode === 'manual'} onClick={() => setMode('manual')}>Type them in</button>
      </div>
      {mode === 'file' ? (
        <div className="card p-5 grid gap-4">
          <div>
            <div className="font-semibold">Your member list, as it is</div>
            <p className="t-sub text-sm mt-1">Any Excel (.xlsx) or CSV with one member per row. You'll match the columns next, so the headings don't need to be exact. Up to 5,000 rows.</p>
          </div>
          <label className="btn-primary" style={{ width: 'fit-content', cursor: busy ? 'wait' : 'pointer' }}>
            {busy ? 'Reading file…' : 'Choose file'}
            <input type="file" accept=".csv,.xlsx,.txt,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={pick} disabled={busy} hidden />
          </label>
          <p className="t-sub text-sm">No list yet? <button type="button" className="link" onClick={() => downloadFile('/manager/onboarding/imports/template.csv', 'barbell-member-import-template.csv')}>Download the template</button>. At least a name and a phone (or email) per member; the expiry date keeps their membership as it is.</p>
        </div>
      ) : (
        <div className="card p-5 grid gap-3">
          <p className="t-sub text-sm">For a handful of members. Name and phone are enough; add the expiry date to carry their membership over. Dates like 31/01/2027.</p>
          <div style={{ overflowX: 'auto' }}>
            <table className="mp-table" style={{ minWidth: 760 }}>
              <thead><tr>{MANUAL_COLS.map(([, l]) => <th key={l}>{l}</th>)}<th /></tr></thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i}>
                    {MANUAL_COLS.map(([k, l]) => (
                      <td key={k}><input className="input" aria-label={`${l}, row ${i + 1}`} value={r[k]} onChange={(e) => setCell(i, k, e.target.value)}
                        inputMode={k === 'phone' ? 'tel' : k === 'amountPaid' ? 'decimal' : k === 'email' ? 'email' : undefined} /></td>
                    ))}
                    <td><button type="button" className="btn-ghost btn-sm" aria-label={`Remove row ${i + 1}`} onClick={() => setRows((rs) => (rs.length > 1 ? rs.filter((_, j) => j !== i) : [blankRow()]))}>✕</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setRows((rs) => [...rs, blankRow()])} disabled={rows.length >= 500}>Add a row</Button>
            <Button onClick={saveManual} loading={busy} disabled={!rows.some((r) => r.name.trim())}>Next: check them</Button>
          </div>
        </div>
      )}
      {recent.data?.imports?.length > 0 && (
        <div className="card p-4">
          <div className="mp-section-title">Earlier imports</div>
          <ul className="grid gap-1 text-sm">
            {recent.data.imports.slice(0, 5).map((b) => (
              <li key={b.id} className="flex flex-wrap gap-2 items-center">
                <span className="font-semibold">{b.fileName}</span>
                <span className="t-sub">{b.totalRows} rows · {fmtDate(b.createdAt)}{b.by ? ` · ${b.by}` : ''}</span>
                <Chip tone={b.status === 'IMPORTED' ? 'good' : 'mute'}>{b.status === 'IMPORTED' ? 'Imported' : 'Not finished'}</Chip>
                <Link className="link" to={`/manager/members/import?batch=${b.id}`}>Open</Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

/* ---------------------------------------------------------- 2. map */
function ResumeMap({ batchId, setErr, onChecked, onBack }) {
  const { data, error } = useFetch(() => api(`/manager/onboarding/imports/${batchId}?pageSize=5`), [batchId]);
  if (error) return <ErrorState error={error} />;
  if (!data) return <Spinner />;
  const b = data.batch;
  return <MapColumns upload={{ batchId, headers: b.headers, totalRows: b.totalRows, sample: data.rows.map((r) => r.raw), suggestedMapping: b.mapping || {}, options: b.options }} setErr={setErr} onChecked={onChecked} onBack={onBack} />;
}

function MapColumns({ upload, setErr, onChecked, onBack }) {
  const fields = useFetch(() => api('/manager/onboarding/fields'), []);
  const plans = useFetch(() => api('/manager/plans'), []);
  const [mapping, setMapping] = useState(upload.suggestedMapping || {});
  const [opts, setOpts] = useState({ defaultPlanId: upload.options?.defaultPlanId || '', allowSharedPhones: !!upload.options?.allowSharedPhones, dateOrder: upload.options?.dateOrder || 'AUTO', accessProviderId: upload.options?.accessProviderId || '' });
  const [busy, setBusy] = useState(false);
  const used = useMemo(() => new Set(Object.values(mapping).filter(Boolean)), [mapping]);

  if (fields.error) return <ErrorState error={fields.error} onRetry={fields.reload} />;
  if (!fields.data) return <Spinner />;
  const hik = fields.data.hikvisionConnections || [];
  const colIndex = (h) => upload.headers.indexOf(h);
  const sampleOf = (h) => {
    const i = colIndex(h);
    if (i < 0 || !upload.sample?.length) return '';
    return upload.sample.map((r) => r[i]).filter(Boolean).slice(0, 2).join(', ');
  };

  const check = async () => {
    setErr(''); setBusy(true);
    try {
      await api(`/manager/onboarding/imports/${upload.batchId}/validate`, { method: 'POST', body: JSON.stringify({ mapping, options: { ...opts, defaultPlanId: opts.defaultPlanId || null, accessProviderId: (mapping.employeeNo && opts.accessProviderId) || null } }) });
      onChecked();
    } catch (ex) { setErr(errText(ex)); } finally { setBusy(false); }
  };

  return (
    <div className="card p-5 grid gap-4">
      {upload.alreadyImported && <Notice tone="warn">This exact file was imported on {fmtDate(upload.alreadyImported.at)}. Members already here will be skipped, not added twice.</Notice>}
      <div>
        <div className="font-semibold">Which column has what?</div>
        <p className="t-sub text-sm mt-1">{upload.totalRows} rows found. We've guessed what we could; check the ones that matter: <b>name</b>, <b>phone</b>, and the <b>expiry date</b>.</p>
      </div>
      <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
        {fields.data.fields.map((f) => (
          <label key={f.key} className="grid gap-1 text-sm">
            <span className="font-semibold">{f.label}{['name', 'phone', 'endDate'].includes(f.key) && <span style={{ color: 'rgb(var(--bad-rgb))' }}> *</span>}</span>
            <select className="input" value={mapping[f.key] || ''} onChange={(e) => setMapping((m) => ({ ...m, [f.key]: e.target.value }))}>
              <option value="">— Not in my file —</option>
              {upload.headers.map((h) => <option key={h} value={h} disabled={used.has(h) && mapping[f.key] !== h}>{h}</option>)}
            </select>
            {mapping[f.key] && sampleOf(mapping[f.key]) && <span className="t-sub truncate" style={{ fontSize: '.75rem' }}>e.g. {sampleOf(mapping[f.key])}</span>}
          </label>
        ))}
      </div>
      <div className="grid gap-3" style={{ borderTop: '1px solid var(--line, rgba(0,0,0,.08))', paddingTop: 12 }}>
        <label className="grid gap-1 text-sm" style={{ maxWidth: 360 }}>
          <span className="font-semibold">Plan for rows with no plan</span>
          <select className="input" value={opts.defaultPlanId} onChange={(e) => setOpts((o) => ({ ...o, defaultPlanId: e.target.value }))}>
            <option value="">None — just the dates</option>
            {(plans.data?.plans || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-sm" style={{ maxWidth: 360 }}>
          <span className="font-semibold">Dates are written</span>
          <select className="input" value={opts.dateOrder} onChange={(e) => setOpts((o) => ({ ...o, dateOrder: e.target.value }))}>
            <option value="AUTO">Work it out from the file</option>
            <option value="DMY">Day first (31/01/2027)</option>
            <option value="MDY">Month first (01/31/2027)</option>
          </select>
        </label>
        {mapping.employeeNo && hik.length > 1 && (
          <label className="grid gap-1 text-sm" style={{ maxWidth: 360 }}>
            <span className="font-semibold">Employee Nos. are from</span>
            <select className="input" value={opts.accessProviderId} onChange={(e) => setOpts((o) => ({ ...o, accessProviderId: e.target.value }))}>
              <option value="">Choose a Hikvision connection</option>
              {hik.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        )}
        {mapping.employeeNo && hik.length < 2 && (
          <p className="t-sub text-sm">{hik.length
            ? `Each Employee No. is linked to the member on ${hik[0].name}, so their door scans count as visits.`
            : 'No Hikvision terminal is connected yet. The Employee Nos. are kept, and you can map them in one step under Access once it is.'}</p>
        )}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={opts.allowSharedPhones} onChange={(e) => setOpts((o) => ({ ...o, allowSharedPhones: e.target.checked }))} />
          Family members share one phone number (keep them as separate members)
        </label>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="ghost" onClick={onBack}>Start over</Button>
        <Button onClick={check} loading={busy}>Check the list</Button>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------- 3 + 4. check, import, done */
function CheckAndImport({ batchId, stage, setStage, setErr, onRestart, onRemap }) {
  const [filter, setFilter] = useState('');
  const [page, setPage] = useState(1);
  const [progress, setProgress] = useState(null);
  const [fixing, setFixing] = useState(null);
  const [fixedNote, setFixedNote] = useState('');
  const { data, error, reload } = useFetch(() => api(`/manager/onboarding/imports/${batchId}?pageSize=25&page=${page}${filter ? `&status=${filter}` : ''}`), [batchId, filter, page, stage]);

  useEffect(() => {
    if (data?.batch?.status === 'IMPORTED' && stage === 'check') setStage('done');
    if (data?.batch?.status === 'UPLOADED' && stage === 'check') onRemap();
  }, [data?.batch?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  const b = data.batch;
  const by = data.byStatus || {};
  const c = b.counts || {};
  const toImport = (by.READY || 0) + (by.WARNING || 0);

  const runImport = async () => {
    setErr(''); setStage('importing');
    let done = by.IMPORTED || 0;
    const total = done + toImport + (by.FAILED || 0);
    setProgress({ done, total });
    try {
      // One batch per request so a big list never hits the server's time limit.
      for (let guard = 0; guard < 200; guard += 1) {
        const out = await api(`/manager/onboarding/imports/${batchId}/import`, { method: 'POST', body: JSON.stringify({ limit: 100 }) });
        done = (out.counts?.IMPORTED || 0);
        setProgress({ done, total, failed: out.counts?.FAILED || 0 });
        if (out.done) break;
      }
      setStage('done');
    } catch (ex) {
      setErr(`${errText(ex)} Nothing is lost: press Import again and it carries on where it stopped.`);
      setStage('check');
    } finally { reload(); }
  };
  const retry = async () => {
    setErr('');
    try { await api(`/manager/onboarding/imports/${batchId}/retry`, { method: 'POST' }); await runImport(); } catch (ex) { setErr(errText(ex)); }
  };
  const problems = (by.ERROR || 0) + (by.DUPLICATE || 0) + (by.EXISTING || 0) + (by.FAILED || 0);
  const errorsCsv = () => downloadFile(`/manager/onboarding/imports/${batchId}/errors.csv`, `import-problems-${(b.fileName || 'members').replace(/\.[^.]+$/, '')}.csv`).catch((e) => setErr(errText(e)));

  return (
    <div className="grid gap-4">
      {stage === 'done' ? (
        <div className="card p-5 grid gap-3">
          <div className="font-grotesk" style={{ fontSize: '1.3rem', fontWeight: 800 }}>{by.IMPORTED || 0} members added</div>
          <ul className="t-sub text-sm grid gap-1">
            {c.withMembership > 0 && <li>{c.withMembership} with their membership dates carried over{c.expired ? ` (${c.expired} already expired, marked so)` : ''}</li>}
            {c.withPayment > 0 && <li>{c.withPayment} payments recorded, exactly as in your file</li>}
            {c.withEmployeeNo > 0 && <li>{c.withEmployeeNo} with a Hikvision Employee No.{b.options?.accessProviderId ? ', linked for door attendance' : ', kept until a terminal is connected'}</li>}
            {(by.EXISTING || 0) > 0 && <li>{by.EXISTING} were already members here: left unchanged</li>}
            {(by.DUPLICATE || 0) > 0 && <li>{by.DUPLICATE} were repeated in the file: added once</li>}
            {(by.ERROR || 0) > 0 && <li style={{ color: 'rgb(var(--bad-rgb))' }}>{by.ERROR} need fixing and were not added: press Fix on each one below</li>}
            {toImport > 0 && <li style={{ color: 'rgb(var(--good-rgb))' }}>{toImport} corrected row{toImport === 1 ? '' : 's'} ready to add</li>}
            {(by.FAILED || 0) > 0 && <li style={{ color: 'rgb(var(--bad-rgb))' }}>{by.FAILED} could not be saved — retry below</li>}
            <li>No one has a login yet. Invite them and each member sets up their own account.</li>
          </ul>
          <div className="flex flex-wrap gap-2">
            {toImport > 0 && <Button onClick={runImport}>Add {toImport} corrected member{toImport === 1 ? '' : 's'}</Button>}
            <Link className={toImport > 0 ? 'btn-secondary' : 'btn-primary'} to="/manager/members/onboarding?status=IMPORTED">Invite them to Barbell</Link>
            {problems > 0 && <Button variant="secondary" onClick={errorsCsv}>Download problem rows (CSV)</Button>}
            {(by.FAILED || 0) > 0 && <Button variant="secondary" onClick={retry}>Retry failed rows</Button>}
            <Button variant="ghost" onClick={onRestart}>Import another list</Button>
          </div>
        </div>
      ) : (
        <div className="card p-5 grid gap-3">
          <div className="mp-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))' }}>
            <Count label="Ready to add" value={(by.READY || 0) + (by.WARNING || 0)} tone="good" onClick={() => { setFilter(''); setPage(1); }} />
            <Count label="Already members" value={by.EXISTING} onClick={() => { setFilter('EXISTING'); setPage(1); }} />
            <Count label="Duplicates in file" value={by.DUPLICATE} onClick={() => { setFilter('DUPLICATE'); setPage(1); }} />
            <Count label="Need fixing" value={by.ERROR} tone={by.ERROR ? 'bad' : undefined} onClick={() => { setFilter('ERROR'); setPage(1); }} />
            {(by.IMPORTED || 0) > 0 && <Count label="Already imported" value={by.IMPORTED} />}
          </div>
          <p className="t-sub text-sm">
            {c.withMembership || 0} with membership dates{c.expired ? ` (${c.expired} expired)` : ''} · {c.withPayment || 0} with a payment · {c.noEmail || 0} without email (invite by WhatsApp or link)
            {c.withEmployeeNo ? ` · ${c.withEmployeeNo} with an Employee No.` : ''}
            {c.barbellAccounts ? ` · ${c.barbellAccounts} already use Barbell elsewhere` : ''}
          </p>
          {stage === 'importing' && progress ? (
            <div role="status" aria-live="polite">
              <div className="text-sm font-semibold">Adding members… {progress.done} of {progress.total}</div>
              <div style={{ height: 8, borderRadius: 4, background: 'rgba(0,0,0,.08)', overflow: 'hidden', marginTop: 6 }}>
                <div style={{ width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 100}%`, height: '100%', background: 'var(--accent)', transition: 'width .3s' }} />
              </div>
              <div className="t-sub text-xs mt-1">You can keep this page open; it carries on in batches.</div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button variant="ghost" onClick={onRemap}>Change columns</Button>
              {problems > 0 && <Button variant="secondary" onClick={errorsCsv}>Download problem rows (CSV)</Button>}
              <Button onClick={runImport} disabled={!toImport}>{toImport ? `Import ${toImport} member${toImport === 1 ? '' : 's'}` : 'Nothing to import'}</Button>
            </div>
          )}
        </div>
      )}

      <div className="mp-tabs" role="tablist" aria-label="Rows">
        {[['', 'All rows'], ['PROBLEMS', 'Problems'], ['WARNING', 'Notes'], ['IMPORTED', 'Imported']].map(([k, l]) => (
          <button key={k || 'all'} role="tab" aria-selected={filter === k} onClick={() => { setFilter(k); setPage(1); }}>{l}</button>
        ))}
      </div>
      <Table list head={['Row', 'Member', 'Membership', 'Paid', 'Status']} empty={!data.rows.length && <div className="t-sub p-4">No rows here.</div>}>
        {data.rows.map((r) => {
          const [label, tone] = ROW_STATUS[r.status] || [r.status, 'mute'];
          return (
            <tr key={r.row}>
              <td className="t-sub">{r.row}</td>
              <td>
                <div className="font-semibold">{r.member?.name || r.raw.filter(Boolean).slice(0, 2).join(' · ') || '—'}</div>
                <div className="t-sub" style={{ fontSize: '.75rem' }}>{[r.member?.phone, r.member?.email, r.member?.employeeNo && `Employee No. ${r.member.employeeNo}`].filter(Boolean).join(' · ')}</div>
              </td>
              <td className="text-sm">{r.member?.end ? `${r.member.plan ? `${r.member.plan} · ` : ''}${fmtDate(r.member.start)} – ${fmtDate(r.member.end)}${r.member.expired ? ' (expired)' : ''}` : <span className="t-sub">No membership</span>}</td>
              <td className="text-sm">{r.member?.paid != null ? inr(r.member.paid) : <span className="t-sub">—</span>}</td>
              <td>
                <Chip tone={tone}>{label}</Chip>
                {r.issues?.length > 0 && <ul className="text-xs mt-1 grid gap-0.5">{r.issues.map((i, k) => <li key={k} style={{ color: i.level === 'error' ? 'rgb(var(--bad-rgb))' : undefined }}>{i.message}</li>)}</ul>}
                {r.memberId && <Link className="link text-xs" to={`/manager/members/${r.memberId}`}>View member</Link>}
                {!r.memberId && FIXABLE.includes(r.status) && stage !== 'importing' && (
                  <button type="button" className="btn-secondary btn-sm mt-1" onClick={() => setFixing(r)}>Fix</button>
                )}
              </td>
            </tr>
          );
        })}
      </Table>
      <Pager page={data.page} pages={Math.max(1, Math.ceil(data.total / data.pageSize))} total={data.total} noun="rows" onPage={setPage} />
      {fixedNote && <Notice tone="good" onClose={() => setFixedNote('')}>{fixedNote}</Notice>}
      <FixRow batch={b} row={fixing} onClose={() => setFixing(null)}
        onFixed={(out) => { setFixing(null); setFixedNote(`Row ${out.row} is ready. ${stage === 'done' ? 'Press the Add button above to add it.' : 'It will be added when you import.'}`); reload(); }} />
    </div>
  );
}

const FIXABLE = ['ERROR', 'DUPLICATE', 'EXISTING', 'FAILED'];

/** Correct one row on screen: the same checks as the file, nothing re-uploaded. */
function FixRow({ batch, row, onClose, onFixed }) {
  const [cells, setCells] = useState([]);
  const [issues, setIssues] = useState([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    if (!row) return;
    setCells(batch.headers.map((_, i) => String(row.raw?.[i] ?? '')));
    setIssues(row.issues || []); setErr('');
  }, [row]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!row) return null;
  // The columns that were matched to a Barbell field come first.
  const mapped = new Map(Object.entries(batch.mapping || {}).map(([field, header]) => [header, field]));
  const order = batch.headers.map((h, i) => i).sort((a, b) => Number(mapped.has(batch.headers[b])) - Number(mapped.has(batch.headers[a])));
  const save = async () => {
    setBusy(true); setErr('');
    try {
      const out = await api(`/manager/onboarding/imports/${batch.id}/rows/${row.row}`, { method: 'PUT', body: JSON.stringify({ cells }) });
      if (out.status === 'READY' || out.status === 'WARNING') onFixed(out);
      else setIssues(out.issues || []);
    } catch (ex) { setErr(errText(ex)); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`Fix row ${row.row}`} sub="Change what is wrong and check again. Your file is not changed."
      footer={<div className="flex gap-2 justify-end"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>Check this row</Button></div>}>
      <div className="grid gap-3">
        {issues.length > 0 && (
          <ul className="text-sm grid gap-1" role="alert">
            {issues.map((i, k) => <li key={k} style={{ color: i.level === 'error' ? 'rgb(var(--bad-rgb))' : undefined }}>{i.message}</li>)}
          </ul>
        )}
        {err && <Notice tone="bad">{err}</Notice>}
        {order.map((i) => (
          <label key={i} className="grid gap-1 text-sm">
            <span className="font-semibold">{batch.headers[i]}{!mapped.has(batch.headers[i]) && <span className="t-sub font-normal"> · not imported</span>}</span>
            <input className="input" value={cells[i] ?? ''} maxLength={500} onChange={(e) => setCells((cs) => cs.map((c, j) => (j === i ? e.target.value : c)))} />
          </label>
        ))}
      </div>
    </Modal>
  );
}

function Count({ label, value, tone, onClick }) {
  const color = tone === 'good' ? 'rgb(var(--good-rgb))' : tone === 'bad' ? 'rgb(var(--bad-rgb))' : 'var(--ink)';
  return (
    <button type="button" className="card p-3 text-left" onClick={onClick} disabled={!onClick}>
      <div className="t-sub" style={{ fontSize: '.75rem' }}>{label}</div>
      <div className="font-grotesk" style={{ fontSize: '1.4rem', fontWeight: 800, color }}>{Number(value || 0)}</div>
    </button>
  );
}
