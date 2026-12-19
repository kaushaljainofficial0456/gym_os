/**
 * LAN CONNECTOR screens (Hikvision today; any vendor whose device lives only
 * on the gym's private network). The connector runs on a computer at the
 * gym, reads the terminal there and posts signed punches to Barbell -- so
 * these screens explain where it runs and what to type, show the signing
 * secret exactly once, and never ask for the terminal's password: that is
 * typed into the connector, on the gym's computer, and stays there.
 */
import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { Modal, useConfirm } from '../UI.jsx';
import { Pill, Label, Field, ErrorLine, When } from './shared.jsx';

export const STATUS_PILL = {
  IMPLEMENTED: { tone: 'mute', label: 'Built' },
  AUTOMATED_TEST_PASSED: { tone: 'warn', label: 'Tested in simulation' },
  REAL_HARDWARE_VERIFIED: { tone: 'good', label: 'Verified on this model' },
  REQUIRES_VENDOR_DOCUMENTATION: { tone: 'mute', label: 'Needs vendor docs' },
  REQUIRES_CREDENTIALS: { tone: 'mute', label: 'Needs vendor access' },
  UNSUPPORTED: { tone: 'mute', label: 'Not supported' },
};

/** The models known for one adapter, with how far each is proven. */
export function ModelsFor({ providerKey }) {
  const [rows, setRows] = useState(null);
  useEffect(() => {
    api('/admin/access/compatibility').then((c) => {
      const out = [];
      for (const m of c.manufacturers || []) {
        for (const model of m.models || []) {
          for (const meth of model.methods || []) {
            if (meth.provider === providerKey) out.push({ maker: m.name, model: model.model, firmware: model.firmware, status: meth.status, note: meth.note, limitations: model.limitations || [] });
          }
        }
      }
      setRows(out);
    }).catch(() => setRows([]));
  }, [providerKey]);
  if (!rows || !rows.length) return null;
  return (
    <div className="rounded-xl p-3 space-y-2" style={{ background: 'var(--bg2)', border: '1px solid var(--line)' }}>
      <Label>Known models</Label>
      {rows.map((r) => {
        const s = STATUS_PILL[r.status] || STATUS_PILL.IMPLEMENTED;
        return (
          <div key={`${r.maker}-${r.model}`} className="text-[11.5px] leading-snug" style={{ color: 'var(--mute)' }}>
            <div className="flex items-center justify-between gap-2">
              <span style={{ color: 'var(--ink)' }}><b>{r.maker} {r.model}</b>{r.firmware?.length ? ` · firmware ${r.firmware.join(', ')}` : ' · no firmware verified yet'}</span>
              <Pill tone={s.tone}>{s.label}</Pill>
            </div>
            {r.limitations.map((l) => <div key={l}>• {l}</div>)}
          </div>
        );
      })}
    </div>
  );
}

function CopyRow({ label, value }) {
  const [copied, setCopied] = useState(false);
  return (
    <Field label={label}>
      <div className="flex gap-2">
        <code className="flex-1 min-w-0 rounded-xl p-2.5 text-[11.5px] break-all font-mono"
              style={{ background: 'var(--bg2)', border: '1px solid var(--line)', color: 'var(--ink)' }}>{value}</code>
        <button className="btn btn-sm shrink-0"
                onClick={async () => { try { await navigator.clipboard.writeText(value); setCopied(true); } catch { /* copy by hand */ } }}>
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </Field>
  );
}

/** What to run at the gym. The secret is only filled in on the one-time screen. */
function Steps({ connectionId, secret }) {
  const origin = window.location.origin;
  const run = `node hikvision-connector.mjs run --device http://<terminal-ip> --user <terminal-user> --barbell ${origin} --connection ${connectionId}`;
  return (
    <ol className="space-y-2 text-[12.5px] leading-snug list-decimal pl-4" style={{ color: 'var(--ink)' }}>
      <li>On a computer <b>on the same network as the terminal</b> (with Node 18 or newer), copy <code>tools/device-connector/</code> from Barbell.</li>
      <li>Read the terminal (changes nothing on it; the password is typed there and not stored):
        <code className="block mt-1 font-mono text-[11px] break-all">node hikvision-connector.mjs probe --device http://&lt;terminal-ip&gt; --user &lt;terminal-user&gt;</code></li>
      <li>Under <b>Devices</b>, add the terminal with the <b>serial number</b> the probe printed, and pick this connection.</li>
      <li>Set the secret on that computer as <code>BARBELL_CONNECTOR_SECRET</code>{secret ? ' (below)' : ' (shown once when you connected; issue a new one if lost)'}, then start it:
        <code className="block mt-1 font-mono text-[11px] break-all">{run}</code></li>
      <li>Until you add <code>--pass-minors</code> with the event codes your own test punch produced (the <code>events</code> command shows them), punches arrive as <b>unknown</b> and do not count as attendance.</li>
    </ol>
  );
}

export function ConnectorOnce({ connectionId, secret, onDone }) {
  return (
    <Modal open onClose={onDone} title="Copy the connector secret now" wide>
      <div className="space-y-3">
        <p className="text-[12.5px]" style={{ color: 'var(--mute)' }}>
          Shown once. The connector signs every batch with it; anyone holding it can send punches as this connection.
        </p>
        <CopyRow label="Connection id" value={connectionId} />
        <CopyRow label="Connector secret" value={secret} />
        <Steps connectionId={connectionId} secret={secret} />
        <button className="btn btn-primary w-full" onClick={onDone}>I have saved it</button>
      </div>
    </Modal>
  );
}

export function ConnectorSetupSheet({ provider, onClose, onSaved, onShowOnce }) {
  const cfg = provider.config || {};
  const [mode, setMode] = useState(cfg.punch_mode || 'toggle');
  const [ips, setIps] = useState(cfg.allowed_ips || '');
  const [devices, setDevices] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirm, confirmDialog] = useConfirm();
  useEffect(() => {
    api('/admin/access/devices').then((d) => setDevices((d.devices || []).filter((x) => x.provider === provider.name))).catch(() => setDevices([]));
  }, [provider.name]);

  const save = async () => {
    setBusy(true); setError('');
    try {
      const res = await api(`/admin/access/providers/${provider.id}`, {
        method: 'PATCH', body: JSON.stringify({ config: { punch_mode: mode, allowed_ips: ips.trim() || null } }),
      });
      onSaved(res.provider);
    } catch (e) { setError(e.message || 'Could not save.'); }
    setBusy(false);
  };
  const rotate = async () => {
    if (!(await confirm({
      title: 'Issue a new connector secret?',
      body: 'The connector at the gym is refused until it is restarted with the new secret. Punches it reads meanwhile are kept on the terminal and sent when it reconnects.',
      confirmLabel: 'Issue new secret',
    }))) return;
    setBusy(true);
    try {
      const r = await api(`/admin/access/providers/${provider.id}/rotate-secret`, { method: 'POST', body: JSON.stringify({ kind: 'webhook_secret' }) });
      onShowOnce({ connectionId: provider.id, secret: r.shownOnce });
    } catch (e) { setError(e.message || 'Could not rotate.'); }
    setBusy(false);
  };

  return (
    <Modal open onClose={onClose} title={`Connector — ${provider.name}`} wide>
      <div className="space-y-4">
        <section className="space-y-2">
          <Label>Terminals reporting through this connector</Label>
          {devices && devices.length === 0 && (
            <p className="text-[12px]" style={{ color: 'var(--warn)' }}>None registered yet — punches are kept as refused until you add the terminal's serial under Devices.</p>
          )}
          {(devices || []).map((d) => (
            <div key={d.id} className="text-[12px] flex items-center justify-between gap-2" style={{ color: 'var(--mute)' }}>
              <span><b style={{ color: 'var(--ink)' }}>{d.name}</b> · <span className="font-mono">{d.identifier}</span></span>
              <span>{d.online ? <Pill tone="good">Reporting</Pill> : <Pill tone="warn">Last report <When at={d.lastSeenAt} fallback="never" /></Pill>}</span>
            </div>
          ))}
        </section>
        <section className="space-y-2" style={{ borderTop: '1px solid var(--line)', paddingTop: 12 }}>
          <Label>Running the connector</Label>
          <Steps connectionId={provider.id} />
          <button className="btn btn-sm" disabled={busy} onClick={rotate}>Issue a new secret</button>
        </section>
        <section className="space-y-3" style={{ borderTop: '1px solid var(--line)', paddingTop: 12 }}>
          <Field label="How members punch" help="In and out: each punch alternates. Check-in / check-out: only if the terminal records attendance status.">
            <select className="input" value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="toggle">One terminal, in and out</option>
              <option value="status">The terminal records check-in / check-out</option>
            </select>
          </Field>
          <Field label="Gym public IP (optional)" help="Only accept the connector from this address.">
            <input className="input" value={ips} onChange={(e) => setIps(e.target.value)} placeholder="e.g. 203.0.113.7" autoComplete="off" />
          </Field>
          <ModelsFor providerKey={provider.providerKey} />
          <ErrorLine>{error}</ErrorLine>
          <div className="flex gap-2">
            <button className="btn flex-1" onClick={onClose}>Close</button>
            <button className="btn btn-primary flex-1" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
          </div>
        </section>
      </div>
      {confirmDialog}
    </Modal>
  );
}
