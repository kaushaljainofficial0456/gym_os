/**
 * HIKVISION — the Barbell Connector setup and status sheets.
 *
 * A Hikvision terminal stays on the gym network; the Barbell Connector
 * (a Windows service on a gym PC) reads it and posts signed events here.
 * The owner needs three things for the PC: this site's address, the
 * connection ID and the connector secret. The secret is shown ONCE, here,
 * and never again -- rotating issues a new one.
 */
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api.js';
import { Modal } from '../UI.jsx';
import { Field, ErrorLine, Loading, When, Pill, Note } from './shared.jsx';

/** Where the connector posts: <endpoint>/heartbeat and <endpoint>/events. */
export const connectorEndpoint = (connectionId) => `${window.location.origin}/api/access/connector/${connectionId}`;

/**
 * The "barbell" part of the connector's config.json, ready to paste. The key
 * names are the ones connector/src/config.js reads; the test runs this text
 * through that loader, so the two cannot drift apart. The terminal's own
 * address and password are never part of it: they stay on the gym PC.
 */
export const connectorConfigBlock = ({ connectionId, secret }) =>
  `"barbell": ${JSON.stringify({ url: window.location.origin, connectionId, connectorSecret: secret }, null, 2)}`;

function Copyable({ label, value, help, mono = true, block = false }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => { try { await navigator.clipboard.writeText(value); setCopied(true); } catch { /* copy by hand */ } };
  return (
    <Field label={label} help={help}>
      <div className="flex gap-2 items-start">
        <code className={`flex-1 min-w-0 rounded-xl p-2.5 text-[11.5px] break-all ${mono ? 'font-mono' : ''} ${block ? 'whitespace-pre-wrap' : ''}`}
              style={{ background: 'var(--bg2)', border: '1px solid var(--line)', color: 'var(--ink)' }}>{value}</code>
        <button className="btn btn-sm shrink-0" onClick={copy} aria-label={`Copy ${label}`}>{copied ? 'Copied' : 'Copy'}</button>
      </div>
    </Field>
  );
}

const Step = ({ n, children }) => (
  <li className="flex gap-2.5">
    <span className="w-5 h-5 shrink-0 rounded-full grid place-items-center text-[10.5px] font-bold"
          style={{ background: 'var(--accent-soft)', color: 'var(--ink)' }}>{n}</span>
    <div className="text-[12.5px] leading-snug" style={{ color: 'var(--ink)' }}>{children}</div>
  </li>
);

/** What the installer on the gym PC asks for. */
export function ConnectorCode({ connectionId, secret }) {
  return (
    <div className="space-y-3">
      <Note tone="warn">The connector code is shown <b>once</b>. Enter it on the gym PC before leaving this step.</Note>
      <Copyable label="Barbell address" value={window.location.origin} />
      <Copyable label="Connection ID" value={connectionId} />
      <Copyable label="Connector code" value={secret} />
      <details>
        <summary className="text-[13px]" style={{ cursor: 'pointer', color: 'var(--mute)' }}>For the technician: config.json</summary>
        <div className="space-y-3 mt-2">
          <Copyable label="For config.json" block value={connectorConfigBlock({ connectionId, secret })}
                    help={'Editing config.json by hand? Replace its whole "barbell" section with this. Leave "devices" as it is.'} />
          <Copyable label="Connector endpoint" value={connectorEndpoint(connectionId)} help="The connector builds this itself." />
        </div>
      </details>
    </div>
  );
}

/** Shown once: after connecting, and after rotating the connector secret. */
export function ConnectorSecretOnce({ connectionId, secret, fresh, onDone }) {
  return (
    <Modal open onClose={onDone} title={fresh ? 'Connected — now install the Barbell Connector' : 'New connector secret'} wide>
      <div className="space-y-3">
        <p className="text-[13px]" style={{ color: 'var(--mute)' }}>
          The connector secret is shown <b>once</b> and cannot be retrieved afterwards. Enter it on the gym PC now.
          {!fresh && ' The connector stops being accepted until it has the new secret; scans wait on the PC meanwhile.'}
        </p>
        <Copyable label="Barbell address" value={window.location.origin} />
        <Copyable label="Connection ID" value={connectionId} />
        <Copyable label="Connector secret" value={secret} />
        <Copyable label="For config.json" block value={connectorConfigBlock({ connectionId, secret })}
                  help={'Editing config.json by hand? Replace its whole "barbell" section with this. Leave "devices" as it is.'} />
        <Copyable label="Connector endpoint" value={connectorEndpoint(connectionId)}
                  help="For reference. The connector builds this itself and adds /heartbeat or /events." />
        {fresh && (
          <ol className="space-y-2.5 pt-2" style={{ borderTop: '1px solid var(--line)' }}>
            <Step n={1}>On a Windows PC on the <b>same network as the terminal</b>, put these values into the connector: the installer (<b>install.ps1</b>) asks for them, or paste the block above into <b>config.json</b>.</Step>
            <Step n={2}>The connector&apos;s terminal test prints the terminal&apos;s <b>serial number</b>. Under <b>Devices</b>, add a device with that serial as its identifier and choose this connection.</Step>
            <Step n={3}>Under <b>Member mapping</b>, map each member to their <b>Employee No.</b> on the terminal. Scans by unmapped people are kept for review, not counted.</Step>
            <Step n={4}>Press <b>Test it</b>. It turns green once the connector reports in and can reach the terminal.</Step>
          </ol>
        )}
        <p className="text-[11px] leading-relaxed" style={{ color: 'var(--faint)' }}>
          The terminal is never exposed to the internet: the PC connects out to Barbell. Faces, fingerprints and photos never
          leave the terminal — Barbell receives the Employee No., the time and the event codes.
        </p>
        <button className="btn btn-primary w-full" onClick={onDone}>I have saved it</button>
      </div>
    </Modal>
  );
}

function Row({ k, children }) {
  return (
    <div className="flex justify-between gap-3 text-[12px] py-1" style={{ borderBottom: '1px solid var(--line)' }}>
      <span style={{ color: 'var(--mute)' }}>{k}</span>
      <span className="text-right" style={{ color: 'var(--ink)' }}>{children}</span>
    </div>
  );
}

/** Connector status and settings. */
export function HikvisionSheet({ provider, onClose, onSaved, onRotate, canConnect = true }) {
  const cfg = provider.config || {};
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [mode, setMode] = useState(cfg.direction_mode || 'toggle');
  const [policy, setPolicy] = useState(cfg.ineligible_policy || 'record');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try { setData(await api(`/admin/access/providers/${provider.id}/connector`)); setError(''); } catch (e) { setError(e.message || 'Could not load the connector status.'); }
  }, [provider.id]);
  useEffect(() => { load(); const t = setInterval(load, 15000); return () => clearInterval(t); }, [load]);

  const save = async () => {
    setSaving(true); setError('');
    try {
      const res = await api(`/admin/access/providers/${provider.id}`, {
        method: 'PATCH', body: JSON.stringify({ config: { direction_mode: mode, ineligible_policy: policy } }),
      });
      onSaved(res.provider);
    } catch (e) { setError(e.message || 'Could not save.'); }
    setSaving(false);
  };

  const c = data?.connector;
  return (
    <Modal open onClose={onClose} title="Barbell Connector" wide>
      <div className="space-y-4">
        {!data && !error && <Loading />}
        {data && (
          <>
            <div className="flex items-center gap-2">
              {c ? <Pill tone={c.online ? 'good' : 'bad'}>{c.online ? 'Connector online' : 'Connector offline'}</Pill>
                : <Pill tone="warn">Connector not installed yet</Pill>}
              <span className="text-[11px]" style={{ color: 'var(--mute)' }}>Connection ID <code className="font-mono">{data.providerId}</code></span>
            </div>
            {data.unregisteredDevices?.length > 0 && (
              <div className="rounded-xl p-2.5 text-[12px]" role="alert"
                   style={{ background: 'var(--bg2)', border: '1px solid var(--line)', color: 'var(--warn)' }}>
                Not registered yet: <span className="font-mono break-all">{data.unregisteredDevices.join(', ')}</span>.
                Add it under <b>Devices</b> with exactly this serial number and choose this connection. Its scans wait on the gym PC until then.
              </div>
            )}
            <Copyable label="Barbell address" value={window.location.origin} />
            <Copyable label="Connector endpoint" value={connectorEndpoint(data.providerId)} />
            {c && (
              <div>
                <Row k="Gym PC">{c.hostname || '—'} · v{c.version || '?'}</Row>
                <Row k="Last report"><When at={c.lastHeartbeatAt} fallback="never" /></Row>
                <Row k="Last delivery"><When at={c.lastDeliveryAt} fallback="none yet" /></Row>
                <Row k="Last scan received"><When at={c.lastEventAt} fallback="none yet" /></Row>
                <Row k="Waiting on the PC">{c.queuePending}{c.queueFailed ? ` · ${c.queueFailed} could not be delivered` : ''}</Row>
                <Row k="Reconnects to terminal">{c.reconnectCount}</Row>
                <Row k="Non-member events ignored">{c.eventsIgnored}</Row>
                {c.diagnostics?.lastDeliveryError && <Row k="Last delivery error">{c.diagnostics.lastDeliveryError}</Row>}
              </div>
            )}
            {c?.devices?.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold" style={{ color: 'var(--mute)' }}>Terminals</div>
                {c.devices.map((d) => (
                  <div key={d.serial} className="rounded-xl p-2.5 text-[12px]" style={{ background: 'var(--bg2)', border: '1px solid var(--line)' }}>
                    <div className="flex justify-between gap-2">
                      <span className="font-mono break-all" style={{ color: 'var(--ink)' }}>{d.serial}</span>
                      <Pill tone={d.online && d.streamConnected ? 'good' : 'bad'}>{d.online ? (d.streamConnected ? 'Streaming' : 'Reachable') : 'Unreachable'}</Pill>
                    </div>
                    <div style={{ color: 'var(--mute)' }}>{[d.model, d.firmware].filter(Boolean).join(' · ')} · last scan <When at={d.lastEventAt} fallback="none" /></div>
                    {d.lastError && <div style={{ color: 'var(--warn)' }}>{d.lastError}</div>}
                  </div>
                ))}
              </div>
            )}
            <div className="text-[12px]" style={{ color: 'var(--mute)' }}>
              Last 24 h: {data.last24h.processed} counted · {data.last24h.unmatched} unmapped · {data.last24h.duplicates} duplicate
              · {data.last24h.rejected} rejected · {data.last24h.authFailures} refused signatures
            </div>
            {data.recentAuthFailures?.length > 0 && (
              <ul className="text-[11px] space-y-0.5" style={{ color: 'var(--warn)' }}>
                {data.recentAuthFailures.slice(0, 3).map((x) => <li key={x.at}>{x.reason} · <When at={x.at} /></li>)}
              </ul>
            )}
          </>
        )}
        {!canConnect && <ErrorLine>{error}</ErrorLine>}
        {canConnect && <div className="space-y-3 pt-1" style={{ borderTop: '1px solid var(--line)' }}>
          <Field label="How members scan" help="In and out: each verified scan alternates — arriving, then leaving. Entry-only and exit-only terminals are set per device.">
            <select className="input" value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="toggle">One terminal, in and out</option>
              <option value="attendance_status">Terminal sends Check-in / Check-out</option>
            </select>
          </Field>
          <Field label="Lapsed or blocked members" help="The terminal decides whether the door opens. This decides whether Barbell counts the visit.">
            <select className="input" value={policy} onChange={(e) => setPolicy(e.target.value)}>
              <option value="record">Record the visit and alert me</option>
              <option value="deny">Do not count the visit</option>
            </select>
          </Field>
          <ErrorLine>{error}</ErrorLine>
          <div className="flex gap-2">
            <button className="btn flex-1" onClick={onRotate}>Rotate connector secret</button>
            <button className="btn btn-primary flex-1" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save settings'}</button>
          </div>
        </div>}
      </div>
    </Modal>
  );
}
