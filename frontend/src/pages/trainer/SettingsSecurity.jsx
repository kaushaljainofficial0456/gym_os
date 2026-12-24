/**
 * SETTINGS -> TWO-STEP SIGN-IN (A-12): a code from an authenticator app
 * after the password, for the gym owner (and Barbell administrators).
 *
 * Turning it on signs the account out everywhere else (the server does
 * that: whoever else had a session now needs the code too). Turning it off
 * needs a code, so a borrowed, unlocked laptop cannot switch it off. When
 * Barbell requires it for owners (MFA_REQUIRED_ROLES), it cannot be turned
 * off here at all; Barbell support can reset it for a lost phone.
 */
import Art from '../../components/Art.jsx';
import { useState } from 'react';
import { ShieldCheck, ShieldAlert } from 'lucide-react';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Modal } from '../../components/UI.jsx';
import { CodeField, EnrolFlow, RecoveryCodes, RecoveryField } from '../../components/auth/TwoStep.jsx';
import { SettingsBack } from './SettingsGym.jsx';

const date = (iso) => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body) });

/** New recovery codes: a code from the app, then the ten new ones. */
function NewCodes({ onClose }) {
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr('');
    try { setCodes((await post('/auth/mfa/recovery-codes', { code })).recoveryCodes); } catch (ex) { setErr(ex.message); setCode(''); } finally { setBusy(false); }
  };
  if (codes) {
    return (
      <div className="space-y-4">
        <p className="t-sub" style={{ fontSize: '.85rem' }}>Your old recovery codes no longer work.</p>
        <RecoveryCodes codes={codes} />
        <button type="button" className="btn-primary w-full" onClick={onClose}>Done</button>
      </div>
    );
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      <p className="t-sub" style={{ fontSize: '.85rem' }}>This replaces all your recovery codes, used or not.</p>
      <CodeField value={code} onChange={setCode} />
      {err && <p role="alert" className="text-[13px]" style={{ color: 'rgb(var(--bad-rgb))' }}>{err}</p>}
      <button type="submit" className="btn-primary w-full" disabled={busy || code.length !== 6}>{busy ? 'Checking…' : 'Make new codes'}</button>
    </form>
  );
}

/** Turning it off: a code from the app, or a recovery code. */
function TurnOff({ onDone }) {
  const [useRecovery, setUseRecovery] = useState(false);
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr('');
    try {
      await post('/auth/mfa/disable', useRecovery ? { recoveryCode: recovery } : { code });
      onDone();
    } catch (ex) { setErr(ex.message); setCode(''); setRecovery(''); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="space-y-4">
      <p className="t-sub" style={{ fontSize: '.85rem' }}>
        After this, your password alone signs you in. Your recovery codes stop working.
      </p>
      {useRecovery ? <RecoveryField value={recovery} onChange={setRecovery} /> : <CodeField value={code} onChange={setCode} />}
      {err && <p role="alert" className="text-[13px]" style={{ color: 'rgb(var(--bad-rgb))' }}>{err}</p>}
      <button type="submit" className="btn w-full" style={{ color: 'var(--bad)', borderColor: 'rgb(var(--bad-rgb) / .4)' }}
        disabled={busy || (useRecovery ? recovery.length < 10 : code.length !== 6)}>
        {busy ? 'Checking…' : 'Turn off two-step sign-in'}
      </button>
      <button type="button" className="btn btn-sm w-full" onClick={() => { setUseRecovery(!useRecovery); setErr(''); }}>
        {useRecovery ? 'Use a code from my app' : 'Lost your phone? Use a recovery code'}
      </button>
    </form>
  );
}

export default function SettingsSecurity() {
  const status = useFetch(() => api('/auth/mfa'));
  const [sheet, setSheet] = useState(null);   // 'on' | 'codes' | 'off'
  const s = status.data;
  const close = () => { setSheet(null); status.reload({ silent: true }); };

  return (
    <div className="space-y-6">
      <div>
        <SettingsBack />
        <h1 className="t-title">Two-step sign-in</h1>
        <p className="t-sub mt-1.5">A code from your phone as well as your password, so a leaked password is not enough to get into your gym.</p>
      </div>

      {status.loading && !s && <div className="card p-5 t-sub">Loading…</div>}
      {status.error && !s && (
        <div className="card p-5 space-y-3">
          <p className="t-sub">{status.error.message || 'Could not load this.'}</p>
          <button type="button" className="btn btn-sm" onClick={() => status.reload()}>Try again</button>
        </div>
      )}

      {s && (
        <div className="card p-5 ws-hold">
        <div className="space-y-4">
          <div className="flex items-start gap-3">
            {s.enabled
              ? <ShieldCheck size={26} aria-hidden="true" style={{ color: 'rgb(var(--good-rgb))' }} className="shrink-0" />
              : <ShieldAlert size={26} aria-hidden="true" style={{ color: 'rgb(var(--warn-rgb))' }} className="shrink-0" />}
            <div className="min-w-0">
              <div className="t-card">{s.enabled ? 'On' : 'Off'}</div>
              <p className="t-sub" style={{ fontSize: '.85rem' }}>
                {s.enabled
                  ? `Since ${date(s.enabledAt)}. ${s.recoveryCodesLeft} of 10 recovery codes left.`
                  : 'Anyone with your password can sign in as you.'}
              </p>
              {s.required && <p className="t-sub mt-1" style={{ fontSize: '.8rem' }}>Barbell requires it for your account.</p>}
            </div>
          </div>

          {!s.available && !s.enabled && (
            <p className="t-sub" style={{ fontSize: '.85rem' }}>Two-step sign-in is not available yet. Please check back soon.</p>
          )}
          {s.enabled && s.recoveryCodesLeft <= 3 && (
            <p className="text-[13px]" style={{ color: 'rgb(var(--warn-rgb))' }}>
              {s.recoveryCodesLeft === 0 ? 'You have no recovery codes left.' : 'You are running low on recovery codes.'} Make new ones so a lost phone cannot lock you out.
            </p>
          )}

          {!s.enabled && s.available && s.eligible && (
            <>
              <p className="t-sub" style={{ fontSize: '.8rem' }}>Turning it on signs you out on every other device.</p>
              <button type="button" className="btn-primary w-full sm:w-auto" onClick={() => setSheet('on')}>Turn on</button>
            </>
          )}
          {s.enabled && (
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn max-sm:w-full" onClick={() => setSheet('codes')}>New recovery codes</button>
              {!s.required && <button type="button" className="btn max-sm:w-full" onClick={() => setSheet('off')}>Turn off</button>}
            </div>
          )}
        </div>
        <Art name={s.enabled ? 'shield' : 'lock'} size={132} eager />
        </div>
      )}

      <Modal open={sheet === 'on'} onClose={close} title="Turn on two-step sign-in">
        {sheet === 'on' && <EnrolFlow onEnabled={close} />}
      </Modal>
      <Modal open={sheet === 'codes'} onClose={close} title="New recovery codes">
        {sheet === 'codes' && <NewCodes onClose={close} />}
      </Modal>
      <Modal open={sheet === 'off'} onClose={close} title="Turn off two-step sign-in">
        {sheet === 'off' && <TurnOff onDone={close} />}
      </Modal>
    </div>
  );
}
