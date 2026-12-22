/**
 * PROFILE & SETTINGS -- your own account (password change through the
 * existing /api/auth/change-password), and, for the owner, when a
 * membership sold at the desk becomes active.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, ChevronRight } from 'lucide-react';
import { api } from '../../api.js';
import { Avatar, Button, Modal, PasswordInput, Toast } from '../../components/UI.jsx';
import Icon from '../../components/Icon.jsx';
import Switch from '../../components/trainer/Switch.jsx';
import { TINT, tileStyle } from '../../components/trainer/workspaceNav.js';
import { usePortal, Field, Notice, errText } from './portal.jsx';

const POLICIES = [
  ['ON_CREATE', 'Straight away', 'They can train now. Anything unpaid shows as owed.'],
  ['ON_ANY_PAYMENT', 'After the first payment', 'It waits until they pay something.'],
  ['ON_FULL_PAYMENT', 'Only when fully paid', 'It waits until nothing is owed.'],
];

const NavRow = ({ to, icon, tint, title, sub }) => (
  <Link to={to} className="ws-row">
    <span className="ws-tile ws-row-icon" style={{ ...tileStyle(tint), '--s': '36px' }}><Icon name={icon} size={18} strokeWidth={1.8} /></span>
    <span className="ws-row-main"><span className="ws-row-title">{title}</span><span className="ws-row-sub">{sub}</span></span>
    <ChevronRight className="ws-row-chev" size={18} strokeWidth={2} aria-hidden="true" />
  </Link>
);

export default function Settings() {
  const portal = usePortal();
  const [changing, setChanging] = useState(false);
  const [saved, setSaved] = useState('');
  return (
    <div className="ws-settings">
      <Toast message={saved} onDone={() => setSaved('')} />
      <h1 className="t-title">Settings</h1>
      {portal.isOwner && (
        <section className="ws-group-wrap">
          <h2 className="ws-group-title">Front desk</h2>
          <div className="ws-group">
            <NavRow to="/manager/staff" icon="shield" tint={TINT.purple} title="Managers" sub="Add people, and choose what each may do" />
            <NavRow to="/manager/setup" icon="clipboard" tint={TINT.green} title="Set up your gym" sub="The checklist for getting started" />
          </div>
        </section>
      )}
      {portal.isOwner && <ActivationPolicy onSaved={setSaved} />}
      {portal.isOwner && <HealthFormSetting onSaved={setSaved} />}
      <section className="ws-group-wrap">
        <h2 className="ws-group-title">You</h2>
        <div className="ws-group">
          <div className="ws-row ws-row--static">
            <Avatar name={portal.user?.name} size={36} />
            <span className="ws-row-main">
              <span className="ws-row-title">{portal.user?.name}</span>
              <span className="ws-row-sub">{portal.isOwner ? 'Gym owner' : 'Manager'} · {portal.user?.email}</span>
            </span>
          </div>
          <button type="button" className="ws-row" onClick={() => setChanging(true)}>
            <span className="ws-tile ws-row-icon" style={{ ...tileStyle(TINT.gray), '--s': '36px' }}><Icon name="lock" size={18} strokeWidth={1.8} /></span>
            <span className="ws-row-main"><span className="ws-row-title">Change password</span></span>
            <ChevronRight className="ws-row-chev" size={18} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
        {!portal.isOwner && <p className="t-sub px-1.5" style={{ fontSize: 14 }}>To change your name or email, ask the gym owner.</p>}
      </section>
      {changing && <ChangePassword onClose={() => setChanging(false)} onDone={() => { setChanging(false); setSaved('Password changed'); }} />}
    </div>
  );
}

function ChangePassword({ onClose, onDone }) {
  const [f, setF] = useState({ current: '', next: '', confirm: '' });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const save = async () => {
    setProblem('');
    if (!f.current) { setProblem('Enter your current password.'); return; }
    if (f.next.length < 8) { setProblem('Use at least 8 characters for the new password.'); return; }
    if (f.next !== f.confirm) { setProblem("The new passwords don't match."); return; }
    setBusy(true);
    try {
      await api('/auth/change-password', { method: 'POST', body: JSON.stringify({ current_password: f.current, new_password: f.next }) });
      onDone();
    } catch (e) { setProblem(errText(e)); setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title="Change password"
      footer={<div className="flex gap-2 justify-end"><button className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button><Button loading={busy} onClick={save}>Save</Button></div>}>
      <div className="grid gap-4">
        <Field label="Current password"><PasswordInput autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></Field>
        <Field label="New password" hint="At least 8 characters."><PasswordInput autoComplete="new-password" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} /></Field>
        <Field label="New password again"><PasswordInput autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} /></Field>
        {problem && <Notice tone="bad">{problem}</Notice>}
      </div>
    </Modal>
  );
}

/** Saves the moment a choice is tapped, like a phone's settings. */
function ActivationPolicy({ onSaved }) {
  const portal = usePortal();
  const [value, setValue] = useState(portal.settings?.activationPolicy || 'ON_CREATE');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const pick = async (next) => {
    if (next === value || busy) return;
    const before = value;
    setValue(next); setBusy(true); setProblem('');
    try {
      await api('/manager/settings', { method: 'PUT', body: JSON.stringify({ activationPolicy: next }) });
      onSaved('Saved for memberships sold from now on');
      portal.reload({ silent: true });
    } catch (e) { setValue(before); setProblem(errText(e)); } finally { setBusy(false); }
  };
  return (
    <section className="ws-group-wrap">
      <h2 className="ws-group-title" id="mp-activation">When does a new membership start working?</h2>
      <div className="ws-group" role="radiogroup" aria-labelledby="mp-activation">
        {POLICIES.map(([v, label, hint]) => (
          <button key={v} type="button" role="radio" aria-checked={value === v} className="ws-row ws-row--plain" onClick={() => pick(v)}>
            <span className="ws-row-main"><span className="ws-row-title">{label}</span><span className="ws-row-sub">{hint}</span></span>
            <span className="mp-tick">{value === v && <Check size={20} strokeWidth={2.4} aria-hidden="true" />}</span>
          </button>
        ))}
      </div>
      {problem && <Notice tone="bad">{problem}</Notice>}
    </section>
  );
}

/** Whether members are asked for the health declaration and waiver in
 *  their own Barbell app. The desk can always take it on the gym's device
 *  from a member's profile, whatever this says. */
function HealthFormSetting({ onSaved }) {
  const portal = usePortal();
  const [on, setOn] = useState(!!portal.settings?.healthFormInApp);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const save = async () => {
    const next = !on;
    setOn(next); setBusy(true); setProblem('');
    try {
      await api('/manager/settings', { method: 'PUT', body: JSON.stringify({ healthFormInApp: next }) });
      onSaved(next ? 'Members will be asked in the app' : 'Members are no longer asked');
      portal.reload({ silent: true });
    } catch (e) { setOn(!next); setProblem(errText(e)); } finally { setBusy(false); }
  };
  return (
    <section className="ws-group-wrap">
      <h2 className="ws-group-title">Health form and waiver</h2>
      <div className="ws-group">
        <div className="ws-row ws-row--plain">
          <span className="ws-row-main"><span className="ws-row-title" id="mp-health">Ask members in the app</span><span className="ws-row-sub">Eight health questions and a waiver they sign, once a year.</span></span>
          <Switch on={on} busy={busy} labelledBy="mp-health" onChange={save} />
        </div>
      </div>
      {problem && <Notice tone="bad">{problem}</Notice>}
      <p className="t-sub px-1.5" style={{ fontSize: 14 }}>You can also fill it in at the desk from a member's profile. The waiver is standard wording, so have your own lawyer check it.</p>
    </section>
  );
}
