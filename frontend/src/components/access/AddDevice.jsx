/**
 * ADD A DEVICE -- eight small steps, from brand to a scan that worked.
 *
 * Every step says who can do it: most are the gym's own, the ones on the
 * machine or the gym PC are marked for a technician. Closing it half way
 * loses nothing: once the connection exists, Devices offers "Continue setup",
 * which comes back in at the test. (A connector code is shown once; after
 * closing, a new one is made.)
 *
 * It never says "connected" because something was saved. Step 4 asks the
 * machine, and step 7 waits for a real scan.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { Modal } from '../UI.jsx';
import { Pill, Field, ErrorLine, Loading, Note, DEVICE_STATE, SCAN_STATUS, scanDirection } from './shared.jsx';
import { TerminalAddress } from './TerminalSettings.jsx';
import { ConnectorCode } from './HikvisionSetup.jsx';
import { MapListForm } from './MapList.jsx';
import { mapImported } from './MembersPanel.jsx';
import MapForm from './MapForm.jsx';

export const STEPS = ['Brand', 'Model', 'Connect', 'Test', 'Members', 'Employee Nos.', 'Try a scan', 'Finish'];
const TYPES = [['fingerprint', 'Fingerprint'], ['face', 'Face'], ['rfid', 'Card'], ['other', 'Other']];
const EVIDENCE = {
  reference: 'This connection was built for this model. It has not been confirmed on a real gym machine yet, so the test scan matters.',
  reported: 'Reported to work this way by other software companies. We have not confirmed it ourselves, so the test scan matters.',
};

function Who({ technician }) {
  return <Pill tone={technician ? 'warn' : 'good'}>{technician ? 'A technician may be needed' : 'You can do this'}</Pill>;
}
function Choice({ title, sub, onClick, disabled }) {
  return (
    <button type="button" disabled={disabled} onClick={onClick} className="w-full text-left rounded-xl px-4 py-3"
            style={{ border: '1px solid var(--line)', background: 'var(--bg2)', minHeight: 52, opacity: disabled ? 0.6 : 1 }}>
      <div className="text-[15px] font-semibold" style={{ color: 'var(--ink)' }}>{title}</div>
      {sub && <div className="text-[13px] leading-snug" style={{ color: 'var(--mute)' }}>{sub}</div>}
    </button>
  );
}
const P = ({ children }) => <p className="text-[14px] leading-relaxed" style={{ color: 'var(--mute)' }}>{children}</p>;

export default function AddDevice({ resume = null, onClose, onDone, onOther }) {
  const [step, setStep] = useState(resume ? 3 : 0);
  const [brands, setBrands] = useState(null);
  const [brand, setBrand] = useState(null);
  const [model, setModel] = useState('');
  const [f, setF] = useState({ name: '', serial: '', type: 'fingerprint', mode: 'both' });
  const [provider, setProvider] = useState(resume?.provider || null);
  const [device, setDevice] = useState(resume?.device || null);
  const [secret, setSecret] = useState(null);
  const [previous, setPrevious] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const started = useRef(new Date().toISOString());
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const viaPc = provider ? !!provider.usesConnector : brand?.method === 'gym_pc';

  useEffect(() => { api('/admin/access/providers/catalogue').then((r) => setBrands(r.brands || [])).catch((e) => setError(e.message || 'Could not load the brands.')); }, []);

  const run = async (fn) => {
    setBusy(true); setError('');
    try { return await fn(); } catch (e) { setError(e.message || 'That did not work.'); return null; } finally { setBusy(false); }
  };
  const go = (n) => { setError(''); setNote(''); setStep(n); };

  const register = async (conn, serial) => {
    const r = await api('/admin/access/devices', {
      method: 'POST',
      body: JSON.stringify({
        name: f.name.trim() || conn.name, deviceIdentifier: serial.trim(), deviceType: f.type,
        direction: f.mode === 'entry' || f.mode === 'exit' ? f.mode : 'both', providerId: conn.id, brand: brand?.key || null, model: model.trim() || null,
      }),
    });
    setDevice(r.device);
    setPrevious(r.previousMappings || null);
  };

  /* The connection is kept in state once made, so a serial that is refused
     can be corrected without making a second connection. */
  const connect = () => run(async () => {
    const name = f.name.trim();
    if (!name) throw new Error('Give the machine a name, like "Reception".');
    if (!viaPc && !f.serial.trim()) throw new Error('Enter the serial number. Barbell only accepts scans from a machine it knows.');
    let conn = provider;
    if (!conn) {
      const config = viaPc ? { direction_mode: f.mode === 'keys' ? 'attendance_status' : 'toggle' } : { punch_mode: f.mode === 'keys' ? 'status' : 'toggle' };
      const r = await api('/admin/access/providers', { method: 'POST', body: JSON.stringify({ providerKey: brand.adapter, displayName: name, config, secrets: {} }) });
      conn = r.provider;
      setProvider(conn);
      if (r.connector) setSecret(r.connector.secretShownOnce);
    }
    if (f.serial.trim() && !device) await register(conn, f.serial);
  });
  const newCode = () => run(async () => {
    const r = await api(`/admin/access/providers/${provider.id}/rotate-secret`, { method: 'POST', body: JSON.stringify({ kind: 'hmac_secret' }) });
    setSecret(r.shownOnce);
    setStep(2);
  });

  /* ── step 4: is it talking to us? ── */
  const [state, setState] = useState(null);
  const poll = useCallback(async () => {
    if (!provider) return;
    try {
      const [d, c] = await Promise.all([
        api('/admin/access/devices'),
        provider.usesConnector ? api(`/admin/access/providers/${provider.id}/connector`) : null,
      ]);
      setState({ device: (d.devices || []).find((x) => x.providerId === provider.id) || null, connector: c?.connector || null, unregistered: c?.unregisteredDevices || [] });
    } catch { /* the next poll tries again; the Test button reports errors */ }
  }, [provider]);
  useEffect(() => {
    if (step !== 3) return undefined;
    poll();
    const t = setInterval(poll, 5000);
    return () => clearInterval(t);
  }, [step, poll]);
  const live = state?.device || device;
  const online = state?.device?.health?.state === 'online';
  const test = () => run(async () => { const r = await api(`/admin/access/providers/${provider.id}/test`, { method: 'POST' }); setNote(r.message || (r.ok ? 'It works.' : 'It did not answer.')); await poll(); });

  /* ── steps 5 and 6: people ── */
  const [people, setPeople] = useState(null);
  const loadPeople = useCallback(() => api('/admin/access/people?limit=1').then(setPeople).catch((e) => setError(e.message)), []);
  useEffect(() => { if (step === 4 || step === 5 || step === 7) loadPeople(); }, [step, loadPeople]);
  const connection = provider ? [{ id: provider.id, name: provider.name, terminal: true }] : [];

  /* ── step 7: a real scan ── */
  const [scan, setScan] = useState(null);
  const [mapping, setMapping] = useState(false);
  useEffect(() => { if (step === 6) { started.current = new Date().toISOString(); setScan(null); } }, [step]);
  useEffect(() => {
    if (step !== 6 || !provider) return undefined;
    let gone = false;
    const look = async () => {
      try {
        const r = await api(`/admin/access/events?providerId=${provider.id}&limit=5`);
        const fresh = (r.events || []).find((e) => e.receivedAt >= started.current);
        if (!gone && fresh) setScan(fresh);
      } catch { /* try again on the next tick */ }
    };
    const t = setInterval(look, 3000);
    look();
    return () => { gone = true; clearInterval(t); };
  }, [step, provider, mapping]);

  // A function, not a component: one defined here would be remounted, losing
  // keyboard focus, on every poll.
  const next = ({ to, label = 'Next', disabled, skip }) => (
    <div className="flex gap-2 pt-1">
      {skip && <button className="btn flex-1" onClick={() => go(to)}>{skip}</button>}
      <button className="btn btn-primary flex-1" disabled={busy || disabled} onClick={() => go(to)}>{label}</button>
    </div>
  );

  let body = null;
  if (step === 0) {
    body = !brands ? (error ? null : <Loading />) : (
      <div className="space-y-2">
        <P>Which brand is your machine? The name is usually on the front.</P>
        {brands.map((b) => (
          <Choice key={b.key} title={b.name} sub={b.note} disabled={!b.adapter}
                  onClick={() => { setBrand(b); setModel(''); go(1); }} />
        ))}
        {onOther && <button className="btn-ghost btn-sm" onClick={onOther}>My system is something else (webhook, API, CSV file or demo)</button>}
      </div>
    );
  } else if (step === 1) {
    const known = brand.models.find((m) => m.name === model);
    body = (
      <div className="space-y-3">
        <P>The model is on a label on the back or bottom of the machine, or in its menu under System Info.</P>
        {brand.models.length > 0 && (
          <Field label="Model">
            <select className="input w-full" value={known ? model : model === '' ? '' : 'other'} onChange={(e) => setModel(e.target.value === 'other' ? ' ' : e.target.value)}>
              <option value="">Choose…</option>
              {brand.models.map((m) => <option key={m.name} value={m.name}>{m.name}</option>)}
              <option value="other">Another model</option>
            </select>
          </Field>
        )}
        {(!brand.models.length || (model !== '' && !known)) && (
          <Field label="Model name"><input className="input w-full" value={model.trimStart()} onChange={(e) => setModel(e.target.value || (brand.models.length ? ' ' : ''))} placeholder="As written on the label" autoComplete="off" /></Field>
        )}
        {known ? <Note>{EVIDENCE[known.evidence]}</Note>
          : (model.trim() || !brand.models.length) && (
            <Note tone="warn">
              {brand.method === 'gym_pc'
                ? 'We have not checked this model. It should work if it is on your gym network and supports Hikvision ISAPI. Ask your installer, and rely on the test scan.'
                : <>Check one thing first: on the machine open <b>Menu, Comm.</b> (or Network) and look for <b>Cloud Server</b> or <b>ADMS</b>. If it is there, it can connect. If not, this machine cannot send scans to Barbell.</>}
            </Note>
          )}
        {next({ to: 2, disabled: !model.trim() && brand.models.length > 0 })}
      </div>
    );
  } else if (step === 2) {
    const made = !!provider && (viaPc || !!device);
    body = !made ? (
      <div className="space-y-3">
        <Who technician={false} />
        <Field label="Name for this machine"><input className="input w-full" value={f.name} onChange={set('name')} placeholder="Reception" autoComplete="off" /></Field>
        <Field label={viaPc ? 'Serial number (if you have it)' : 'Serial number'} help={viaPc ? 'You can leave this empty. The gym PC reads it from the machine in the next step.' : 'On the machine: Menu, System Info, Device Info. Type it exactly.'}>
          <input className="input w-full font-mono" value={f.serial} onChange={set('serial')} autoComplete="off" />
        </Field>
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label="How members scan">
            <select className="input w-full" value={f.mode} onChange={set('mode')}>
              <option value="both">One machine for in and out</option>
              <option value="keys">Members press In or Out first</option>
              <option value="entry">Entry only</option>
              <option value="exit">Exit only</option>
            </select>
          </Field>
          <Field label="Members use"><select className="input w-full" value={f.type} onChange={set('type')}>{TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
        </div>
        <ErrorLine>{error}</ErrorLine>
        <button className="btn btn-primary w-full" disabled={busy} onClick={connect}>{busy ? 'Connecting…' : provider ? 'Try this serial number' : 'Create the connection'}</button>
      </div>
    ) : (
      <div className="space-y-3">
        <Who technician />
        {viaPc ? (
          <>
            <P>Install the <b>Barbell Connector</b> on a Windows PC on the same network as the machine. The PC must stay on during gym hours. The installer asks for these three values.</P>
            {secret ? <ConnectorCode connectionId={provider.id} secret={secret} />
              : <><Note tone="warn">The connector code was shown once and is not kept. If it was not entered on the PC, make a new one.</Note><button className="btn btn-sm" disabled={busy} onClick={newCode}>Make a new code</button></>}
          </>
        ) : (
          <>
            <P>Enter this on the machine, then come back here.</P>
            <TerminalAddress />
          </>
        )}
        <Note>If the machine is already used for staff or teacher attendance, do not reset it and do not delete anyone on it. Only the server address is changed{viaPc ? ' on the PC' : ''}.
          {!viaPc && ' A machine sends its scans to one server only: if other software already receives them, ask your installer before changing the address.'}</Note>
        {next({ to: 3, label: 'Done, test it' })}
      </div>
    );
  } else if (step === 3) {
    const s = live?.health ? DEVICE_STATE[live.health.state] : null;
    body = !provider ? <Loading /> : (
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[15px] font-semibold" style={{ color: 'var(--ink)' }}>{live?.name || provider.name}</span>
          <Pill tone={s?.tone || 'warn'}>{s?.label || 'No machine registered yet'}</Pill>
        </div>
        <P>{online ? 'Barbell can hear the machine.' : live?.health?.problem || (viaPc ? 'Waiting for the gym PC to report. This checks by itself every few seconds.' : 'Waiting for the machine. This checks by itself every few seconds.')}</P>
        {!live && viaPc && state?.unregistered.map((serial) => (
          <Note key={serial} tone="good">
            Found a machine: <b className="font-mono break-all">{serial}</b>
            <button className="btn btn-primary btn-sm mt-2 block" disabled={busy} onClick={() => run(async () => { await register(provider, serial); await poll(); })}>Use this machine</button>
          </Note>
        ))}
        {note && <Note role="status">{note}</Note>}
        <ErrorLine>{error}</ErrorLine>
        <div className="flex flex-wrap gap-2">
          <button className="btn btn-sm" disabled={busy} onClick={test}>{busy ? 'Testing…' : 'Test now'}</button>
          {!resume?.device && <button className="btn btn-sm" onClick={() => go(2)}>Show the instructions</button>}
          {resume && viaPc && <button className="btn btn-sm" disabled={busy} onClick={newCode}>I need a new connector code</button>}
        </div>
        {next({ to: 4, disabled: !online, skip: online ? null : 'Continue anyway' })}
      </div>
    );
  } else if (step === 4) {
    body = (
      <div className="space-y-3">
        <Who technician={false} />
        <P>Each member needs two things: a record in Barbell, and their finger, face or card saved on the machine under an <b>Employee No.</b> (also called User ID). Barbell never receives fingerprints or faces, so they are always enrolled at the machine.</P>
        {people && <Note>{people.counts.mapped + people.counts.unmapped} people are in Barbell. <a className="link" href="/manager/members/import" target="_blank" rel="noreferrer">Import members from a spreadsheet</a></Note>}
        {previous && (
          <Note tone="good">This machine was connected before, with {previous.count} {previous.count === 1 ? 'member' : 'members'} mapped. Bring them back only if the machine has not been reset since.
            <button className="btn btn-sm mt-2 block" disabled={busy} onClick={() => run(async () => {
              const r = await api(`/admin/access/providers/${provider.id}/restore-mappings`, { method: 'POST', body: JSON.stringify({ fromProviderId: previous.providerId }) });
              setPrevious(null); setNote(`${r.mapped} brought back${r.skipped ? `, ${r.skipped} skipped` : ''}.`); loadPeople();
            })}>Bring them back</button></Note>
        )}
        {people?.importedNumbersPending > 0 && (
          <Note tone="good">{people.importedNumbersPending} imported members already have an Employee No.
            <button className="btn btn-sm mt-2 block" disabled={busy} onClick={() => run(async () => { setNote(await mapImported(provider.id)); loadPeople(); })}>Map them now</button></Note>
        )}
        {note && <Note role="status">{note}</Note>}
        <ErrorLine>{error}</ErrorLine>
        {next({ to: 5 })}
      </div>
    );
  } else if (step === 5) {
    body = (
      <div className="space-y-3">
        <Who technician={false} />
        <P>Tell Barbell which Employee No. is which member. Paste the list from the machine, or do it one by one later under Member mapping.</P>
        {people && <Note>{people.counts.mapped} mapped, {people.counts.unmapped} not mapped.</Note>}
        {provider && <MapListForm connections={connection} providerId={provider.id} onDone={loadPeople} />}
        {next({ to: 6, label: 'Next: try a scan' })}
      </div>
    );
  } else if (step === 6) {
    const s = scan && SCAN_STATUS[scan.status];
    body = (
      <div className="space-y-3">
        <P>Ask one member to scan on the machine now. The scan should appear here within a few seconds.</P>
        {!scan ? <Loading label="Waiting for a scan…" /> : (
          <Note tone={scan.member ? 'good' : 'warn'} role="status">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[15px] font-semibold">{scan.member || `Employee No. ${scan.externalUserId}`}</span>
              <Pill tone={s?.tone}>{s?.label}</Pill>
            </div>
            <div className="mt-1" style={{ color: 'var(--mute)' }}>
              {scan.member ? `${scanDirection(scan)}. The machine, the connection and the mapping all work.` : 'The scan arrived, but this number is not mapped to anyone, so it gave no attendance.'}
            </div>
            {!scan.member && <button className="btn btn-primary btn-sm mt-2" onClick={() => setMapping(true)}>Map this number</button>}
          </Note>
        )}
        {next({ to: 7, disabled: !scan?.member, skip: scan?.member ? null : 'Do this later' })}
        {mapping && <MapForm employeeNo={scan.externalUserId} providerId={provider.id} connections={connection} onClose={() => setMapping(false)} onSaved={(m) => { setMapping(false); setNote(m); }} />}
      </div>
    );
  } else {
    body = (
      <div className="space-y-3">
        <Note tone={scan?.member ? 'good' : 'warn'} role="status">
          {scan?.member ? `${live?.name || provider?.name} is set up and a real scan has been counted.`
            : `${live?.name || provider?.name} is saved, but no mapped member has scanned yet. Do not rely on it until a scan shows as Counted under Attendance.`}
        </Note>
        {people?.counts.unmapped > 0 && <P>{people.counts.unmapped} people still have no Employee No. Until they do, their scans give no attendance.</P>}
        <button className="btn btn-primary w-full" onClick={() => onDone(scan?.member ? 'Device set up.' : 'Device saved. Try a scan before relying on it.')}>Finish</button>
      </div>
    );
  }

  const back = step === 1 || (step === 2 && !provider) || step > 3 ? () => go(step - 1) : undefined;
  return (
    <Modal open onClose={() => (provider ? onDone('') : onClose())} title={resume ? 'Continue setup' : 'Add a device'} sub={`Step ${step + 1} of ${STEPS.length}: ${STEPS[step]}`} onBack={back} wide>
      <div className="flex gap-1 mb-4" aria-hidden="true">
        {STEPS.map((s, i) => <span key={s} className="flex-1 rounded-full" style={{ height: 4, background: i <= step ? 'var(--accent)' : 'var(--line)' }} />)}
      </div>
      {body}
      {step === 0 && <ErrorLine>{error}</ErrorLine>}
    </Modal>
  );
}
