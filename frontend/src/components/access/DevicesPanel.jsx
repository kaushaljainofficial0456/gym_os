/**
 * DEVICES — each machine: is it working, and what can be done about it.
 *
 * The card says one thing in words (online, offline, paused…) and what to do
 * when it is not online. Serial numbers, the connector and new codes are
 * under Advanced, because they are needed once.
 *
 * A device matters to Barbell for two reasons: it tells us which BRANCH an
 * event happened at, and a one-way reader tells us what an event MEANS
 * when the payload does not say. Both are set here.
 *
 * "Online" is never stored. It is derived on the server from when the
 * device last spoke, so a panel that was unplugged an hour ago shows
 * offline here even though nothing about its configuration changed.
 *
 * Removal shows its consequences first -- how many past events point at
 * this device, and whether it is the gym's only one -- because removing
 * the only door is how live occupancy quietly stops updating.
 */
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api.js';
import { Modal, Empty, useConfirm } from '../UI.jsx';
import { Pill, Field, ErrorLine, Loading, LoadError, When, DEVICE_STATE } from './shared.jsx';
import AddDevice from './AddDevice.jsx';
import TerminalSettings from './TerminalSettings.jsx';
import { ConnectorSecretOnce, HikvisionSheet } from './HikvisionSetup.jsx';

const TYPES = [
  ['turnstile', 'Turnstile / gate'], ['rfid', 'RFID / card reader'], ['qr', 'QR scanner'],
  ['fingerprint', 'Fingerprint reader'], ['face', 'Face recognition'], ['manual', 'Front desk'], ['other', 'Other'],
];
const DIRECTIONS = [
  ['both', 'Both ways — the device says which'], ['entry', 'Entry only'], ['exit', 'Exit only'],
];

function DeviceForm({ initial, providers = [], branches, brands = [], onClose, onSaved }) {
  const editing = !!initial?.id;
  const [f, setF] = useState({
    name: initial?.name || '',
    deviceIdentifier: initial?.identifier || '',
    deviceType: initial?.type || 'turnstile',
    direction: initial?.direction || 'both',
    branchId: initial?.branchId || '',
    providerId: providers[0]?.id || '',
    brand: initial?.brand || '',
    model: initial?.model || '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));

  const save = async () => {
    setBusy(true); setError('');
    try {
      if (!f.name.trim()) throw new Error('Give the device a name people will recognise, like "Front turnstile".');
      if (!editing && !f.deviceIdentifier.trim()) throw new Error('The device ID is how Barbell recognises its events. Copy it from your access system.');
      const body = {
        name: f.name.trim(), deviceType: f.deviceType, direction: f.direction, branchId: f.branchId || null,
        ...(editing ? { ...(f.brand ? { brand: f.brand } : {}), ...(f.model.trim() ? { model: f.model.trim() } : {}) } : { deviceIdentifier: f.deviceIdentifier.trim(), providerId: f.providerId || null }),
      };
      await api(editing ? `/admin/access/devices/${initial.id}` : '/admin/access/devices', {
        method: editing ? 'PATCH' : 'POST', body: JSON.stringify(body),
      });
      onSaved(editing ? 'Device updated.' : 'Device added.');
    } catch (e) { setError(e.message || 'Could not save the device.'); }
    setBusy(false);
  };

  return (
    <Modal open onClose={onClose} title={editing ? `Edit ${initial.name}` : 'Add a reader to another system'}>
      <div className="space-y-3">
        <Field label="Name"><input className="input" value={f.name} onChange={set('name')} placeholder="Front turnstile" /></Field>
        <Field label="Device ID" help={editing ? 'Fixed once added — events are matched on it.' : 'Exactly as your access system reports it, e.g. a serial number.'}>
          <input className="input font-mono" value={f.deviceIdentifier} onChange={set('deviceIdentifier')} disabled={editing} placeholder="ZK-FRONT-1" />
        </Field>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <Field label="Type">
            <select className="input" value={f.deviceType} onChange={set('deviceType')}>
              {TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </Field>
          <Field label="Direction" help="A one-way reader lets Barbell know what its events mean.">
            <select className="input" value={f.direction} onChange={set('direction')}>
              {DIRECTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </Field>
        </div>
        {branches.length > 0 && (
          <Field label="Branch" help="Every event from this device counts toward this branch.">
            <select className="input" value={f.branchId} onChange={set('branchId')}>
              <option value="">Whole gym</option>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </Field>
        )}
        {!editing && providers.length > 0 && (
          <Field label="Connection">
            <select className="input" value={f.providerId} onChange={set('providerId')}>
              <option value="">None</option>
              {providers.filter((p) => p.status !== 'DISABLED').map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
        )}
        {editing && initial.terminal && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <Field label="Brand">
              <select className="input" value={f.brand} onChange={set('brand')}>
                <option value="">Not set</option>
                {brands.filter((b) => b.adapter === initial.providerKey).map((b) => <option key={b.key} value={b.key}>{b.name}</option>)}
              </select>
            </Field>
            <Field label="Model"><input className="input" value={f.model} onChange={set('model')} autoComplete="off" /></Field>
          </div>
        )}
        <ErrorLine>{error}</ErrorLine>
        <div className="flex gap-2">
          <button className="btn flex-1" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary flex-1" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </Modal>
  );
}

function RemoveSheet({ device, onClose, onRemoved }) {
  const [impact, setImpact] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api(`/admin/access/devices/${device.id}/impact`).then(setImpact).catch((e) => setError(e.message));
  }, [device.id]);
  const remove = async () => {
    setBusy(true);
    try {
      await api(`/admin/access/devices/${device.id}?disconnect=1`, { method: 'DELETE' });
      onRemoved(`${device.name} removed.`);
    } catch (e) { setError(e.message || 'Could not remove it.'); setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`Remove ${device.name}?`}>
      <div className="space-y-3">
        {!impact && !error && <Loading label="Checking what this affects…" />}
        {impact && (
          <ul className="space-y-1.5 text-[12.5px] list-disc pl-5" style={{ color: 'var(--mute)' }}>
            {impact.consequences.map((c) => <li key={c}>{c}</li>)}
          </ul>
        )}
        <ErrorLine>{error}</ErrorLine>
        <div className="flex gap-2">
          <button className="btn flex-1" onClick={onClose}>Keep it</button>
          <button className="btn btn-danger flex-1" onClick={remove} disabled={busy || !impact}>{busy ? 'Removing…' : 'Remove device'}</button>
        </div>
      </div>
    </Modal>
  );
}

function DeviceCard({ d, brand, provider, can, busy, onAction }) {
  const [more, setMore] = useState(false);
  const s = DEVICE_STATE[d.health.state] || DEVICE_STATE.quiet;
  const setUp = d.terminal && d.health.state === 'waiting';
  return (
    <div className="card p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="font-bold text-[17px] truncate" style={{ color: 'var(--ink)' }}>{d.name}</div>
          <div className="text-[13.5px]" style={{ color: 'var(--mute)' }}>{[brand?.name || (d.terminal ? null : d.provider), d.model, d.branch].filter(Boolean).join(' · ') || 'Model not set'}</div>
        </div>
        <Pill tone={s.tone}>{s.label}</Pill>
      </div>
      {d.health.problem && <div className="text-[14px] mt-2.5 leading-snug" style={{ color: s.tone === 'mute' ? 'var(--mute)' : 'var(--warn)' }}>{d.health.problem}</div>}
      <div className="text-[13.5px] mt-2" style={{ color: 'var(--mute)' }}>Last scan: <When at={d.lastEventAt} fallback="none yet" /></div>
      <div className="flex flex-wrap items-center gap-2 mt-3">
        {setUp && can.connect && <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => onAction('resume', d)}>Continue setup</button>}
        {can.manage && provider?.capabilities?.supportsTestConnection && <button className="btn btn-sm" disabled={busy} onClick={() => onAction('test', d)}>Test</button>}
        {can.manage && <button className="btn btn-sm" disabled={busy} onClick={() => onAction('edit', d)}>Edit</button>}
        <button className="btn-ghost btn-sm" aria-expanded={more} onClick={() => setMore((v) => !v)}>{more ? 'Less' : 'Advanced'}</button>
      </div>
      {more && (
        <div className="mt-3 pt-3 space-y-3" style={{ borderTop: '1px solid var(--line)' }}>
          <dl className="grid gap-1 text-[13px]" style={{ gridTemplateColumns: 'auto 1fr', columnGap: 14, color: 'var(--mute)' }}>
            <dt>Serial number</dt><dd className="font-mono break-all" style={{ color: 'var(--ink)' }}>{d.identifier}</dd>
            <dt>Type</dt><dd style={{ color: 'var(--ink)' }}>{TYPES.find(([v]) => v === d.type)?.[1] || d.type}, {d.direction === 'both' ? 'both ways' : `${d.direction} only`}</dd>
            <dt>Connection</dt><dd style={{ color: 'var(--ink)' }}>{d.provider || 'None'}</dd>
            <dt>Last contact</dt><dd style={{ color: 'var(--ink)' }}><When at={d.lastSeenAt} fallback="never" /></dd>
          </dl>
          <div className="flex flex-wrap gap-2">
            {d.usesConnector && provider && <button className="btn btn-sm" disabled={busy} onClick={() => onAction('connector', d)}>Gym PC status</button>}
            {can.connect && d.providerKey === 'essl' && provider && <button className="btn btn-sm" disabled={busy} onClick={() => onAction('settings', d)}>Connection settings</button>}
            {can.connect && d.usesConnector && provider && <button className="btn btn-sm" disabled={busy} onClick={() => onAction('rotate', d)}>New connector code</button>}
            {can.connect && <button className="btn btn-sm" disabled={busy} onClick={() => onAction(d.status === 'DISABLED' ? 'resume-scans' : 'pause', d)}>{d.status === 'DISABLED' ? 'Turn back on' : 'Pause'}</button>}
            {can.connect && <button className="btn btn-sm" style={{ color: 'rgb(var(--bad-rgb))' }} disabled={busy} onClick={() => onAction('remove', d)}>Remove</button>}
          </div>
          {!can.connect && <div className="text-[12.5px]" style={{ color: 'var(--mute)' }}>Only the owner can connect, pause or remove devices.</div>}
        </div>
      )}
    </div>
  );
}

export default function DevicesPanel({ onToast, can, go, autoAdd = false }) {
  const [devices, setDevices] = useState(null);
  const [providers, setProviders] = useState([]);
  const [brands, setBrands] = useState([]);
  const [branches, setBranches] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState(autoAdd && can.connect ? { kind: 'wizard' } : null);
  const [confirm, confirmDialog] = useConfirm();

  const load = useCallback(async () => {
    try {
      const [d, p] = await Promise.all([api('/admin/access/devices'), api('/admin/access/providers')]);
      setDevices(d.devices || []);
      setProviders((p.providers || []).filter((x) => x.status !== 'DISABLED'));
      setError('');
    } catch (e) { setError(e.message || 'Could not load the devices.'); }
  }, []);
  useEffect(() => {
    load();
    api('/admin/access/providers/catalogue').then((c) => setBrands(c.brands || [])).catch(() => {});
    api('/admin/branches').then((b) => setBranches(b.branches || [])).catch(() => setBranches([]));
    const t = setInterval(() => { if (!document.hidden) load(); }, 20_000);
    return () => clearInterval(t);
  }, [load]);

  const done = (msg) => { setSheet(null); if (msg) onToast(msg); load(); };
  const act = async (kind, d) => {
    const provider = providers.find((p) => p.id === d.providerId);
    if (kind === 'resume') { setSheet({ kind: 'wizard', resume: { provider, device: d } }); return; }
    if (['edit', 'remove', 'connector', 'settings'].includes(kind)) { setSheet({ kind, device: d, provider }); return; }
    if (kind === 'pause' && !(await confirm({ title: `Pause ${d.name}?`, body: 'Its scans are not accepted while it is paused, so members get no attendance from it.', confirmLabel: 'Pause' }))) return;
    if (kind === 'rotate' && !(await confirm({
      title: 'Make a new connector code?', body: 'The gym PC is refused until the new code is entered on it. Scans wait on the PC meanwhile and are sent once it has it.', confirmLabel: 'Make a new code',
    }))) return;
    setBusy(true);
    try {
      if (kind === 'test') { const r = await api(`/admin/access/providers/${provider.id}/test`, { method: 'POST' }); onToast(r.message || (r.ok ? 'It works.' : 'It did not answer.')); }
      if (kind === 'pause') { await api(`/admin/access/devices/${d.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'DISABLED' }) }); onToast(`${d.name} is paused.`); }
      if (kind === 'resume-scans') { await api(`/admin/access/devices/${d.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'ACTIVE' }) }); onToast(`${d.name} is on again.`); }
      if (kind === 'rotate') {
        const r = await api(`/admin/access/providers/${provider.id}/rotate-secret`, { method: 'POST', body: JSON.stringify({ kind: 'hmac_secret' }) });
        setSheet({ kind: 'secret', provider, secret: r.shownOnce });
      }
      await load();
    } catch (e) { onToast(e.message || 'That did not work.'); }
    setBusy(false);
  };

  if (error && !devices) return <LoadError message={error} onRetry={load} />;
  if (!devices) return <Loading label="Loading devices…" />;
  const used = new Set(devices.map((d) => d.providerId));
  const unfinished = providers.filter((p) => ['essl', 'hikvision'].includes(p.providerKey) && !used.has(p.id));
  const others = providers.filter((p) => !['essl', 'hikvision', 'demo', 'csv_import'].includes(p.providerKey));

  return (
    <div className="space-y-3">
      {can.connect && (devices.length > 0 || unfinished.length > 0) && (
        <div className="flex flex-wrap justify-end gap-2">
          {others.length > 0 && <button className="btn btn-sm" onClick={() => setSheet({ kind: 'reader' })}>Add a reader to {others.length === 1 ? others[0].name : 'another system'}</button>}
          <button className="btn btn-primary btn-sm" onClick={() => setSheet({ kind: 'wizard' })}>Add a device</button>
        </div>
      )}
      <ErrorLine>{error}</ErrorLine>
      {devices.length === 0 && unfinished.length === 0 ? (
        <Empty icon="shield" title="No devices yet" hint={can.connect ? 'Add your fingerprint, face or card machine. It takes eight short steps.' : 'Ask the gym owner to add one.'}
               action={can.connect ? <button className="btn btn-primary" onClick={() => setSheet({ kind: 'wizard' })}>Add a device</button> : null} />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 items-start">
          {unfinished.map((p) => (
            <div key={p.id} className="card p-5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="font-bold text-[17px]" style={{ color: 'var(--ink)' }}>{p.name}</div><Pill tone="warn">Setup not finished</Pill>
              </div>
              <div className="text-[14px] mt-2.5" style={{ color: 'var(--mute)' }}>No machine is registered on this connection yet, so no scans are accepted.</div>
              {can.connect && (
                <div className="flex flex-wrap gap-2 mt-3">
                  {p.usesConnector ? <button className="btn btn-primary btn-sm" onClick={() => setSheet({ kind: 'wizard', resume: { provider: p, device: null } })}>Continue setup</button>
                    : <button className="btn btn-primary btn-sm" onClick={() => setSheet({ kind: 'reader', only: p })}>Enter the serial number</button>}
                  <button className="btn btn-sm" style={{ color: 'rgb(var(--bad-rgb))' }} disabled={busy} onClick={async () => {
                    if (!(await confirm({ title: `Remove ${p.name}?`, body: 'Its connector code stops working. Past attendance stays.', confirmLabel: 'Remove' }))) return;
                    try { await api(`/admin/access/providers/${p.id}`, { method: 'DELETE' }); done(`${p.name} removed.`); } catch (e) { onToast(e.message); }
                  }}>Remove</button>
                </div>
              )}
            </div>
          ))}
          {devices.map((d) => <DeviceCard key={d.id} d={d} can={can} busy={busy} onAction={act} brand={brands.find((b) => b.key === d.brand)} provider={providers.find((p) => p.id === d.providerId)} />)}
        </div>
      )}
      {sheet?.kind === 'wizard' && <AddDevice resume={sheet.resume} onClose={() => setSheet(null)} onDone={done} onOther={() => { setSheet(null); go('connections'); }} />}
      {sheet?.kind === 'edit' && <DeviceForm initial={sheet.device} branches={branches} brands={brands} onClose={() => setSheet(null)} onSaved={done} />}
      {sheet?.kind === 'reader' && <DeviceForm initial={sheet.only ? { type: 'fingerprint' } : undefined} providers={sheet.only ? [sheet.only] : others} branches={branches} onClose={() => setSheet(null)} onSaved={done} />}
      {sheet?.kind === 'remove' && <RemoveSheet device={sheet.device} onClose={() => setSheet(null)} onRemoved={done} />}
      {sheet?.kind === 'connector' && <HikvisionSheet canConnect={can.connect} provider={sheet.provider} onClose={() => setSheet(null)} onSaved={() => done('Settings saved.')} onRotate={() => { const d = sheet.device; setSheet(null); act('rotate', d); }} />}
      {sheet?.kind === 'settings' && <TerminalSettings provider={sheet.provider} onClose={() => setSheet(null)} onSaved={() => done('Settings saved.')} />}
      {sheet?.kind === 'secret' && <ConnectorSecretOnce connectionId={sheet.provider.id} secret={sheet.secret} onDone={() => setSheet(null)} />}
      {confirmDialog}
    </div>
  );
}
