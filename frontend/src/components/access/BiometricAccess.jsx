/**
 * BIOMETRIC ACCESS -- the gym's fingerprint, face and card machines, in five
 * sections: Overview, Devices, Member mapping, Attendance, Settings.
 *
 * One component for the owner's page (pages/trainer/AccessControl.jsx) and
 * the Manager Portal's (pages/manager/Biometric.jsx). What each person may do
 * comes from the server (/me); a button they cannot use is not shown, and the
 * server checks every request again regardless.
 *
 * What the screens share is a set of refusals:
 *   * No credential is ever shown after it is saved.
 *   * No brand is offered that has no working connection.
 *   * Nothing is called working because it was saved.
 *   * Nothing biometric is stored or shown, and the screens say so.
 *
 * Old ?tab= links (connections, events, sync, health, audit) still land on
 * the panel they named.
 */
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api.js';
import { PageHeader, Seg } from '../UI.jsx';
import Chips from '../trainer/Chips.jsx';
import { useToast, Loading, LoadError, Label, Note } from './shared.jsx';
import OverviewPanel from './OverviewPanel.jsx';
import DevicesPanel from './DevicesPanel.jsx';
import MembersPanel from './MembersPanel.jsx';
import AttendancePanel from './AttendancePanel.jsx';
import ConnectionsPanel from './ConnectionsPanel.jsx';
import { SyncPanel, HealthPanel, SettingsPanel, AuditPanel } from './OpsPanels.jsx';

const SECTIONS = [['overview', 'Overview'], ['devices', 'Devices'], ['members', 'Member mapping'], ['attendance', 'Attendance'], ['settings', 'Settings']];
const SETTINGS = [['settings', 'Rules'], ['permissions', 'Who can do what'], ['security', 'Security'], ['advanced', 'Advanced']];
const ADVANCED = [['health', 'Problems'], ['connections', 'All connections'], ['sync', 'Updates'], ['audit', 'Change history']];
const KEYS = [...SECTIONS, ...SETTINGS, ...ADVANCED].map(([k]) => k);
const OLD = { events: 'attendance' };
const sectionOf = (tab) => (SECTIONS.some(([k]) => k === tab) ? tab : 'settings');

function PermissionsPanel({ isOwner }) {
  const rows = [
    ['See devices, mappings and attendance', 'Yes', 'Yes, unless you turn it off'],
    ['Map and unmap members, edit device details, test a device', 'Yes', 'Yes, unless you turn it off'],
    ['Connect, pause or remove devices, change settings, make new connector codes', 'Yes', 'Only if you allow it'],
    ['Decide what managers may do', 'Yes', 'Never'],
  ];
  return (
    <div className="card p-4">
      <Label>Who can do what</Label>
      <div style={{ overflowX: 'auto' }}>
        <table className="w-full text-[13.5px]" style={{ color: 'var(--ink)', borderCollapse: 'collapse' }}>
          <thead><tr style={{ color: 'var(--mute)' }}><th className="text-left font-normal py-2 pr-3">Action</th><th className="text-left font-normal py-2 pr-3">Owner</th><th className="text-left font-normal py-2">Manager</th></tr></thead>
          <tbody>{rows.map(([a, o, m]) => <tr key={a} style={{ borderTop: '1px solid var(--line)' }}><td className="py-2.5 pr-3">{a}</td><td className="py-2.5 pr-3">{o}</td><td className="py-2.5">{m}</td></tr>)}</tbody>
        </table>
      </div>
      {isOwner ? <a className="btn btn-sm mt-3" href="/manager/staff">Change a manager&apos;s permissions</a>
        : <p className="text-[13px] mt-3" style={{ color: 'var(--mute)' }}>Only the gym owner can change this.</p>}
    </div>
  );
}

function SecurityPanel() {
  return (
    <div className="card p-4 space-y-2 text-[14px] leading-relaxed" style={{ color: 'var(--ink)' }}>
      <Label>Security</Label>
      <p><b>Fingerprints and faces stay on the machine.</b> Barbell receives only the Employee No., the time and the kind of scan.</p>
      <p><b>Hikvision</b> scans are signed by the connector on your gym PC. A message that is unsigned, changed or repeated is refused.</p>
      <p><b>eSSL and ZKTeco</b> machines cannot sign. They are recognised by serial number, and by your gym&apos;s internet address if you set it: Devices, Advanced, Connection settings.</p>
      <p><b>Connector codes</b> are shown once and stored encrypted. If one may have been seen by someone else, make a new one: Devices, Advanced, New connector code.</p>
      <p><b>Every change is recorded</b> with who made it: Settings, Advanced, Change history.</p>
    </div>
  );
}

export default function BiometricAccess({ isOwner }) {
  const [tab, setTab] = useState(() => {
    const raw = new URLSearchParams(window.location.search).get('tab');
    const t = OLD[raw] || raw;
    return KEYS.includes(t) ? (t === 'advanced' ? 'health' : t) : 'overview';
  });
  const [intent, setIntent] = useState({});
  const [can, setCan] = useState(null);
  const [error, setError] = useState('');
  const [toast, showToast] = useToast(4500);
  const [syncKey, setSyncKey] = useState(0);

  const loadMe = useCallback(() => {
    setError('');
    api('/admin/access/me').then((r) => setCan(r.can)).catch((e) => setError(e.message || 'Could not load this page.'));
  }, []);
  useEffect(() => { loadMe(); }, [loadMe]);

  const choose = useCallback((k, next = {}) => {
    const t = k === 'advanced' ? 'health' : k;
    setTab(t);
    setIntent({ ...next, n: Date.now() });
    // Keep the tab in the URL so a refresh or a shared link lands in place.
    const u = new URL(window.location.href);
    u.searchParams.set('tab', t);
    window.history.replaceState(null, '', u);
  }, []);

  const section = sectionOf(tab);
  const inAdvanced = ADVANCED.some(([k]) => k === tab);
  const head = <PageHeader title="Biometric access" sub="Your fingerprint, face and card machines, and who scanned." />;
  if (error) return <div className="space-y-4">{head}<LoadError message={error} onRetry={loadMe} /></div>;
  if (!can) return <div className="space-y-4">{head}<Loading /></div>;

  const panel = { onToast: showToast, can, go: choose };
  return (
    <div className="space-y-4">
      {head}
      <div style={{ overflowX: 'auto', scrollbarWidth: 'none' }}>
        <Seg value={section} onChange={(k) => choose(k)} options={SECTIONS.map(([value, label]) => ({ value, label }))} />
      </div>
      {section === 'settings' && <Chips label="Settings" value={inAdvanced ? 'advanced' : tab} onChange={(k) => choose(k)} options={SETTINGS} />}
      {inAdvanced && <Chips label="Advanced" value={tab} onChange={(k) => choose(k)} options={ADVANCED} />}
      <div role="tabpanel" aria-label={[...SECTIONS, ...SETTINGS, ...ADVANCED].find(([k]) => k === tab)[1]}>
        {tab === 'overview' && <OverviewPanel {...panel} onAddDevice={() => choose('devices', { add: true })} />}
        {tab === 'devices' && <DevicesPanel key={intent.n} {...panel} autoAdd={!!intent.add} />}
        {tab === 'members' && <MembersPanel {...panel} />}
        {tab === 'attendance' && <AttendancePanel key={intent.n} {...panel} initial={intent} />}
        {tab === 'settings' && (
          <div className="space-y-3">
            <Note>How members scan is set per machine: Devices, Advanced.</Note>
            <SettingsPanel onToast={showToast} canEdit={can.connect} />
          </div>
        )}
        {tab === 'permissions' && <PermissionsPanel isOwner={isOwner} />}
        {tab === 'security' && <SecurityPanel />}
        {tab === 'health' && <HealthPanel onToast={showToast} />}
        {tab === 'connections' && <ConnectionsPanel onToast={showToast} canConnect={can.connect} onJob={() => setSyncKey((n) => n + 1)} />}
        {tab === 'sync' && <SyncPanel onToast={showToast} canManage={can.manage} refreshKey={syncKey} />}
        {tab === 'audit' && <AuditPanel />}
      </div>
      {toast}
    </div>
  );
}
