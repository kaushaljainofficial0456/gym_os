/**
 * eSSL / ZKTeco (ADMS) terminals: what to type into the machine, and the
 * settings of the connection. ADMS has no URL field -- the terminal takes a
 * host and a port and always calls /iclock/... -- so exactly those two values
 * are given.
 */
import { useState } from 'react';
import { api } from '../../api.js';
import { Modal } from '../UI.jsx';
import { Field, ErrorLine, Note } from './shared.jsx';

const Val = ({ children }) => (
  <code className="rounded-md px-1.5 py-0.5 font-mono text-[13px] break-all" style={{ background: 'var(--bg2)', border: '1px solid var(--line)', color: 'var(--ink)' }}>{children}</code>
);

export function TerminalAddress() {
  const https = window.location.protocol === 'https:';
  return (
    <div className="space-y-3">
      <ol className="space-y-2 text-[14px] list-decimal pl-5" style={{ color: 'var(--ink)' }}>
        <li>On the machine open <b>Menu, Comm., Cloud Server Setting</b> (on some models <b>ADMS</b>).</li>
        <li>Server address: <Val>{window.location.hostname}</Val></li>
        <li>Port: <Val>{https ? '443' : (window.location.port || '80')}</Val></li>
        {https && <li>Turn <b>HTTPS</b> on.</li>}
        <li>Turn the cloud server on, and check the machine&apos;s date and time.</li>
      </ol>
      {https && <Note tone="warn">Some older machines have no HTTPS option. They cannot reach Barbell directly; ask your dealer for a firmware update.</Note>}
    </div>
  );
}

export default function TerminalSettings({ provider, fresh, onClose, onSaved }) {
  const cfg = provider.config || {};
  const [ips, setIps] = useState(cfg.allowed_ips || '');
  const [mode, setMode] = useState(cfg.punch_mode || 'toggle');
  const [policy, setPolicy] = useState(cfg.ineligible_policy || 'record');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setSaving(true); setError('');
    try {
      const res = await api(`/admin/access/providers/${provider.id}`, {
        method: 'PATCH', body: JSON.stringify({ config: { allowed_ips: ips.trim() || null, punch_mode: mode, ineligible_policy: policy } }),
      });
      onSaved(res.provider);
    } catch (e) { setError(e.message || 'Could not save.'); }
    setSaving(false);
  };
  return (
    <Modal open onClose={onClose} title={fresh ? 'Connected — now set up the machine' : `${provider.name}: settings`} wide>
      <div className="space-y-4">
        <details open={fresh}>
          <summary className="text-[14px] font-semibold" style={{ cursor: 'pointer', color: 'var(--ink)' }}>What to enter on the machine</summary>
          <div className="mt-3"><TerminalAddress /></div>
        </details>
        {fresh && <Note>Then add the machine under <b>Devices</b> with its serial number. Scans from an unknown serial number are refused.</Note>}
        <Field label="How members scan" help="In and out: each scan alternates, arriving then leaving. Use it when members press no keys.">
          <select className="input w-full" value={mode} onChange={(e) => setMode(e.target.value)}>
            <option value="toggle">One machine for in and out</option>
            <option value="status">Members press In or Out first</option>
          </select>
        </Field>
        <Field label="Lapsed or blocked members" help="The machine decides whether the door opens. This decides whether Barbell counts the visit.">
          <select className="input w-full" value={policy} onChange={(e) => setPolicy(e.target.value)}>
            <option value="record">Record the visit and alert me</option>
            <option value="deny">Do not count the visit</option>
          </select>
        </Field>
        <Field label="Gym public IP (optional)" help="Only accept scans from this internet address. Separate several with commas. If your internet provider changes it, scans stop until you update it.">
          <input className="input w-full" value={ips} onChange={(e) => setIps(e.target.value)} placeholder="e.g. 203.0.113.7" autoComplete="off" />
        </Field>
        <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--mute)' }}>
          These machines cannot sign their messages, so their scans show as &ldquo;Not signed&rdquo;. Setting your gym&apos;s IP is the strongest check available. Fingerprints and faces never leave the machine.
        </p>
        <ErrorLine>{error}</ErrorLine>
        <div className="flex gap-2">
          <button className="btn flex-1" onClick={onClose}>Close</button>
          <button className="btn btn-primary flex-1" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </Modal>
  );
}
