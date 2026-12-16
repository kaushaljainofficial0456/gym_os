/**
 * PROFILE & SETTINGS -- your own account (password change through the
 * existing /api/auth/change-password), and, for the owner, when a
 * membership sold at the desk becomes active and whether members may check
 * themselves in with a QR code.
 */
import { useState } from 'react';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Card, PageHeader, PasswordInput, Button } from '../../components/UI.jsx';
import { usePortal, Field, Notice, errText } from './portal.jsx';
import SelfCheckinSetting from './SelfCheckinSetting.jsx';

const POLICIES = [
  ['ON_CREATE', 'As soon as it is registered', 'Members can train straight away; any balance shows as outstanding.'],
  ['ON_ANY_PAYMENT', 'Once any payment is recorded', 'An unpaid membership waits as "awaiting payment".'],
  ['ON_FULL_PAYMENT', 'Only when fully paid', 'Partly paid and unpaid memberships wait until the balance is cleared.'],
];

export default function Settings() {
  const portal = usePortal();
  return (
    <div className="grid gap-5 max-w-2xl">
      <PageHeader title="Profile & settings" />
      <Card>
        <div className="mp-section-title">Your profile</div>
        <dl className="mp-dl">
          <dt>Name</dt><dd>{portal.user?.name}</dd>
          <dt>Email</dt><dd>{portal.user?.email}</dd>
          {portal.user?.phone && (<><dt>Phone</dt><dd>{portal.user.phone}</dd></>)}
          <dt>Role</dt><dd>{portal.isOwner ? 'Gym owner' : 'Manager'} at {portal.gym?.name}</dd>
        </dl>
        {!portal.isOwner && <p className="t-sub mt-3" style={{ fontSize: '.78rem' }}>To change your name or email, ask the gym owner.</p>}
      </Card>
      <ChangePassword />
      {portal.isOwner && <ActivationPolicy />}
      {portal.isOwner && <SelfCheckin />}
      {portal.isOwner && <HealthFormSetting />}
    </div>
  );
}

function ChangePassword() {
  const [f, setF] = useState({ current: '', next: '', confirm: '' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const save = async () => {
    setMsg(null);
    if (!f.current) { setMsg({ tone: 'bad', text: 'Enter your current password.' }); return; }
    if (f.next.length < 8) { setMsg({ tone: 'bad', text: 'Use at least 8 characters for the new password.' }); return; }
    if (f.next !== f.confirm) { setMsg({ tone: 'bad', text: "The new passwords don't match." }); return; }
    setBusy(true);
    try {
      await api('/auth/change-password', { method: 'POST', body: JSON.stringify({ current_password: f.current, new_password: f.next }) });
      setF({ current: '', next: '', confirm: '' });
      setMsg({ tone: 'good', text: 'Password changed.' });
    } catch (e) { setMsg({ tone: 'bad', text: errText(e) }); } finally { setBusy(false); }
  };
  return (
    <Card>
      <div className="mp-section-title">Change password</div>
      <div className="grid gap-4">
        <Field label="Current password"><PasswordInput autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></Field>
        <Field label="New password" hint="At least 8 characters."><PasswordInput autoComplete="new-password" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} /></Field>
        <Field label="Confirm new password"><PasswordInput autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} /></Field>
        {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
        <div><Button loading={busy} onClick={save}>Change password</Button></div>
      </div>
    </Card>
  );
}

function ActivationPolicy() {
  const portal = usePortal();
  const [value, setValue] = useState(portal.settings?.activationPolicy || 'ON_CREATE');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const save = async () => {
    setBusy(true); setMsg(null);
    try {
      await api('/manager/settings', { method: 'PUT', body: JSON.stringify({ activationPolicy: value }) });
      setMsg({ tone: 'good', text: 'Saved. Applies to memberships sold from now on.' });
      portal.reload({ silent: true });
    } catch (e) { setMsg({ tone: 'bad', text: errText(e) }); } finally { setBusy(false); }
  };
  return (
    <Card>
      <div className="mp-section-title">When does a new membership become active?</div>
      <div className="grid gap-3" role="radiogroup">
        {POLICIES.map(([v, label, hint]) => (
          <label key={v} className="flex items-start gap-3 text-sm cursor-pointer">
            <input type="radio" name="activation" className="mt-1" checked={value === v} onChange={() => setValue(v)} />
            <span><b>{label}</b><span className="block t-sub" style={{ fontSize: '.78rem' }}>{hint}</span></span>
          </label>
        ))}
      </div>
      {msg && <div className="mt-3"><Notice tone={msg.tone}>{msg.text}</Notice></div>}
      <div className="mt-4"><Button loading={busy} disabled={value === portal.settings?.activationPolicy} onClick={save}>Save</Button></div>
    </Card>
  );
}

/* A failure to load hides the card rather than the settings page. */
function SelfCheckin() {
  const { data, error, reload } = useFetch(() => api('/checkins/settings'), []);
  if (error || !data) return null;
  return <SelfCheckinSetting enabled={data.selfCheckinEnabled} onChanged={() => reload({ silent: true })} />;
}

/** Whether members are asked for the health declaration and waiver in
 *  their own Barbell app. The desk can always take it on the gym's device
 *  from a member's profile, whatever this says. */
function HealthFormSetting() {
  const portal = usePortal();
  const [on, setOn] = useState(!!portal.settings?.healthFormInApp);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const save = async (next) => {
    setBusy(true); setMsg(null);
    try {
      await api('/manager/settings', { method: 'PUT', body: JSON.stringify({ healthFormInApp: next }) });
      setOn(next);
      setMsg({ tone: 'good', text: next ? 'On. Members who have not signed are asked the next time they open the app.' : 'Off. Members are no longer asked in the app.' });
      portal.reload({ silent: true });
    } catch (e) { setMsg({ tone: 'bad', text: errText(e) }); } finally { setBusy(false); }
  };
  return (
    <Card>
      <div className="mp-section-title">Health declaration and waiver</div>
      <p className="t-sub mb-4" style={{ fontSize: '.86rem' }}>
        Eight yes/no health questions and a liability waiver, signed by typing their name. A "yes" puts a health flag on the member's profile.
        It lasts a year. You can always take it at the desk from a member's profile.
      </p>
      <label className="flex items-start gap-3" style={{ cursor: busy ? 'wait' : 'pointer' }}>
        <input type="checkbox" checked={on} disabled={busy} onChange={(e) => save(e.target.checked)}
          style={{ marginTop: 3, width: 18, height: 18, accentColor: 'var(--accent)' }} />
        <span>
          <span className="font-semibold">Ask members in the Barbell app</span>
          <span className="t-sub block" style={{ fontSize: '.8rem' }}>Members who have not signed, or whose form is over a year old, are asked when they open the app. They can choose "Later".</span>
        </span>
      </label>
      {msg && <div className="mt-3"><Notice tone={msg.tone}>{msg.text}</Notice></div>}
      <p className="t-sub mt-4" style={{ fontSize: '.76rem' }}>The waiver is standard wording with your gym's name in it. Have your own lawyer check it suits your gym.</p>
    </Card>
  );
}
