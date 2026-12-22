/**
 * ACCESS CONTROL — connecting the gym's doors to SK OS, and running them.
 *
 * The page is a shell; each tab is its own panel under
 * components/access/. What they share is a set of refusals, stated once
 * here because they are the design:
 *
 *   * No credential is ever shown after it is saved.
 *   * No vendor adapter is offered that does not exist.
 *   * No connection is called working because it saved.
 *   * No control is rendered that the connection cannot perform --
 *     capabilities come from the server, per connection.
 *   * Nothing biometric is stored or shown, and the screens say so.
 *
 * Owner-only in the router. The server checks its own permissions on
 * every call regardless; hiding a tab is a convenience, not the control.
 */
import { useState } from 'react';
import { PageHeader, Seg } from '../../components/UI.jsx';
import Chips from '../../components/trainer/Chips.jsx';
import { useToast } from '../../components/access/shared.jsx';
import ConnectionsPanel from '../../components/access/ConnectionsPanel.jsx';
import DevicesPanel from '../../components/access/DevicesPanel.jsx';
import MembersPanel from '../../components/access/MembersPanel.jsx';
import { EventsPanel, SyncPanel, HealthPanel, SettingsPanel, AuditPanel } from '../../components/access/OpsPanels.jsx';

/* Four places, in the order they are needed. The eight panels are the same;
   a section with several shows them as smaller choices under its name. The
   ?tab= links keep the panel names they always had. */
const SECTIONS = [
  ['doors', 'Doors', [['connections', 'Connected systems'], ['devices', 'Devices']]],
  ['people', 'Members', [['members', 'Members']]],
  ['activity', 'Who came in', [['events', 'Who came in']]],
  ['more', 'Settings', [['settings', 'Rules'], ['health', 'Problems'], ['sync', 'Updates'], ['audit', 'Change history']]],
];
const PANELS = SECTIONS.flatMap(([, , panels]) => panels.map(([k]) => k));

export default function AccessControl() {
  const [tab, setTab] = useState(() => {
    const fromUrl = new URLSearchParams(window.location.search).get('tab');
    return PANELS.includes(fromUrl) ? fromUrl : 'connections';
  });
  const [toast, showToast] = useToast();
  const [syncKey, setSyncKey] = useState(0);

  const choose = (k) => {
    setTab(k);
    // Keep the tab in the URL so a refresh or a shared link lands in place.
    const u = new URL(window.location.href);
    u.searchParams.set('tab', k);
    window.history.replaceState(null, '', u);
  };

  const section = SECTIONS.find(([, , panels]) => panels.some(([k]) => k === tab));

  // A job started from a connection is followed in Updates.
  const onJob = () => setSyncKey((n) => n + 1);

  return (
    <div className="space-y-4">
      <PageHeader title="Door access" sub="Connect your door, and see who comes in." />
      <Seg value={section[0]} onChange={(k) => choose(SECTIONS.find(([key]) => key === k)[2][0][0])} options={SECTIONS.map(([value, label]) => ({ value, label }))} />
      {section[2].length > 1 && <Chips label={section[1]} value={tab} onChange={choose} options={section[2]} />}
      <div role="tabpanel" aria-label={section[2].find(([k]) => k === tab)[1]}>
        {tab === 'connections' && <ConnectionsPanel onToast={showToast} onJob={onJob} />}
        {tab === 'devices' && <DevicesPanel onToast={showToast} canManage />}
        {tab === 'members' && <MembersPanel onToast={showToast} canManage />}
        {tab === 'events' && <EventsPanel />}
        {tab === 'sync' && <SyncPanel onToast={showToast} canManage refreshKey={syncKey} />}
        {tab === 'health' && <HealthPanel onToast={showToast} />}
        {tab === 'settings' && <SettingsPanel onToast={showToast} canEdit />}
        {tab === 'audit' && <AuditPanel />}
      </div>
      {toast}
    </div>
  );
}
