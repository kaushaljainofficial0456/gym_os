/**
 * MORE -- every part of the portal on one screen, for a phone, the same
 * page the owner workspace has (pages/trainer/More.jsx).
 */
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { useAuth } from '../../auth.jsx';
import Icon from '../../components/Icon.jsx';
import { Avatar } from '../../components/UI.jsx';
import ThemeSwitch from '../../components/trainer/ThemeSwitch.jsx';
import { TINT, tileStyle } from '../../components/trainer/workspaceNav.js';
import { usePortal } from './portal.jsx';

const Row = ({ to, icon, tint, label }) => (
  <Link to={to} className="ws-row ws-row--nav">
    <span className="ws-tile ws-row-icon" style={{ ...tileStyle(tint), '--s': '34px' }}><Icon name={icon} size={17} strokeWidth={1.8} /></span>
    <span className="ws-row-main"><span className="ws-row-title">{label}</span></span>
    <ChevronRight className="ws-row-chev" size={18} strokeWidth={2} aria-hidden="true" />
  </Link>
);

export default function More() {
  const portal = usePortal();
  const { logout } = useAuth();
  // One heading per section with several pages; the single ones sit together.
  const single = portal.hubs.filter((h) => h.pages.length === 1);
  const groups = [
    ...(single.length ? [{ key: 'desk', label: 'Front desk', pages: single.map((h) => h.pages[0]) }] : []),
    ...portal.hubs.filter((h) => h.pages.length > 1),
  ];
  return (
    <div className="ws-settings ws-more">
      <h1 className="t-title">Everything</h1>
      {groups.map((g) => (
        <section key={g.key} className="ws-group-wrap">
          <h2 className="ws-group-title">{g.label}</h2>
          <div className="ws-group">{g.pages.map((p) => <Row key={p.to} {...p} />)}</div>
        </section>
      ))}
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
          <div className="ws-row ws-row--static">
            <span className="ws-row-main"><span className="ws-row-title">Appearance</span></span>
            <ThemeSwitch compact />
          </div>
          {portal.isOwner && <Row to="/app/trainer" icon="grid" tint={TINT.gray} label="Owner workspace" />}
          <button type="button" className="ws-row ws-row--danger" onClick={() => logout('/manager/login')}>Sign out</button>
        </div>
      </section>
    </div>
  );
}
