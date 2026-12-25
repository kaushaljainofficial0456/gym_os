/**
 * MANAGER PORTAL SHELL -- the owner workspace's own shell (sidebar, phone
 * top bar, floating tab bar, section tabs), over the portal's sections
 * (managerNav.js). Search finds anyone from anywhere (Ctrl/Cmd+K).
 *
 * The session comes from GET /api/manager/session, which answers 403 for
 * anyone who is not this gym's owner or an active manager of it. That
 * answer -- not anything in this file -- is the access control; this
 * screen only turns it into a page that says so instead of a crash.
 */
import { useEffect, useInsertionEffect, useMemo, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { MotionConfig, motion } from 'framer-motion';
import { useAuth } from '../../auth.jsx';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import Icon from '../../components/Icon.jsx';
import { Avatar, Spinner, ErrorState } from '../../components/UI.jsx';
import BrandMark from '../../components/brand/BrandMark.jsx';
import GlassTabBar from '../../components/GlassTabBar.jsx';
import { useBrand } from '../../brand/BrandProvider.jsx';
import GymMark from '../../brand/GymMark.jsx';
import SectionTabs from '../../components/trainer/SectionTabs.jsx';
import ThemeSwitch from '../../components/trainer/ThemeSwitch.jsx';
import useCompactTitle from '../../components/trainer/useCompactTitle.js';
import usePageFeel from '../../components/shell/pageFeel.js';
import { GLIDE } from '../../components/trainer/wsMotion.jsx';
import CommandPalette from './CommandPalette.jsx';
import { PortalCtx, makePortal } from './portal.jsx';
import { portalHubs, portalHubFor, portalPageFor, portalTabs } from './managerNav.js';
import '../../components/trainer/workspace.css';
import '../../components/trainer/workspace-premium.css';
import './manager.css';

const SearchGlyph = ({ size = 19 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
);

/** The gym's own mark and name, with "Manager Portal" under it. */
function PortalBrand({ name, size }) {
  const { brand } = useBrand();
  return (
    <>
      {brand ? <GymMark brand={brand} size={size} /> : <BrandMark className="shrink-0" style={{ width: size, height: size, color: 'var(--ink)' }} />}
      <span className="min-w-0 text-left">
        <span className="ws-brand-name truncate block">{name || 'Your gym'}</span>
        <span className="ws-brand-gym truncate block">Manager Portal</span>
      </span>
    </>
  );
}

export default function ManagerLayout() {
  const { user, logout } = useAuth();
  const nav = useNavigate();
  const loc = useLocation();
  const { data, loading, error, reload } = useFetch(() => api('/manager/session'), [], { keep: '/manager/session' });
  const portal = useMemo(() => (data ? makePortal(data, reload) : null), [data, reload]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [counts, setCounts] = useState({});
  const compactTitle = useCompactTitle(`${loc.pathname}${portal ? '' : '-loading'}`);
  const hubs = useMemo(() => (portal ? portalHubs(portal) : []), [portal]);
  const tabs = useMemo(() => portalTabs(hubs), [hubs]);
  const feel = usePageFeel(tabs);

  // Before anything measures itself (see TrainerLayout).
  useInsertionEffect(() => {
    document.documentElement.classList.add('ws');
    return () => document.documentElement.classList.remove('ws');
  }, []);

  // Ctrl/Cmd+K, or "/" outside a text field, opens search from any screen.
  useEffect(() => {
    const onKey = (e) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName) || e.target?.isContentEditable;
      if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing)) { e.preventDefault(); setSearchOpen(true); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Sidebar counts: people to call today, enquiries due. Refreshed on each
  // navigation so a finished call drops off without a reload.
  useEffect(() => {
    if (!portal?.can('dashboard.view')) return undefined;
    let alive = true;
    api('/manager/today').then((t) => {
      if (!alive) return;
      setCounts({ today: (t.renewals?.length || 0) + (t.dues?.length || 0) + (t.birthdays?.filter((b) => b.today).length || 0), leads: t.leads?.length || 0 });
    }).catch(() => {});
    return () => { alive = false; };
  }, [portal, loc.pathname]);

  if (loading && !data) return <div className="min-h-screen grid place-items-center"><Spinner label="Opening the Manager Portal…" /></div>;

  if (error) {
    const forbidden = error.status === 403;
    return (
      <div className="min-h-screen grid place-items-center p-6" style={{ background: 'var(--bg)', color: 'var(--ink)' }}>
        <div className="card p-8 max-w-md w-full text-center">
          {forbidden ? (
            <>
              <h1 className="t-title mb-2">No access to the Manager Portal</h1>
              <p className="t-sub mb-6">{error.data?.error || "This account isn't a manager or owner of this gym."} If you think this is wrong, ask your gym owner.</p>
              <div className="flex gap-2 justify-center flex-wrap">
                <button className="btn-secondary" onClick={() => nav('/app', { replace: true })}>Go to my app</button>
                <button className="btn-primary" onClick={() => logout('/manager/login')}>Sign out</button>
              </div>
            </>
          ) : <ErrorState error={error} onRetry={reload} />}
        </div>
      </div>
    );
  }

  const current = portalHubFor(hubs, loc.pathname.replace(/\/+$/, ''));
  const here = portalPageFor(hubs, loc.pathname);
  const flat = hubs.flatMap((h) => h.pages);
  const roleLabel = portal.isOwner ? 'Gym owner' : 'Manager';
  const home = hubs[0]?.to || '/manager/settings';
  const settings = hubs.find((h) => h.key === 'settings');
  const item = (h) => {
    const on = current?.key === h.key;
    const badge = h.pages.reduce((n, p) => n + (p.badge ? counts[p.badge] || 0 : 0), 0);
    return (
      <Link key={h.key} to={h.to} aria-current={on ? 'page' : undefined} className={`ws-nav-item${on ? ' is-active' : ''}`}>
        {on && <motion.span layoutId="mp-nav-pill" className="ws-nav-pill" transition={GLIDE} aria-hidden="true" />}
        <Icon name={h.icon} size={20} strokeWidth={1.8} />
        <span className="flex-1 truncate">{h.label}</span>
        {badge > 0 && <span className="ws-badge">{badge}</span>}
      </Link>
    );
  };

  return (
    <PortalCtx.Provider value={{ ...portal, hubs, counts, openSearch: () => setSearchOpen(true) }}>
      <MotionConfig reducedMotion="user">
      <div className="ws-shell min-h-screen" style={{ background: 'var(--bg)', color: 'var(--ink)' }}>
        <aside className="ws-side" aria-label="Manager Portal">
          <button className="ws-brand" onClick={() => nav(home)} aria-label="Manager Portal home">
            <PortalBrand name={portal.gym?.name} size={36} />
          </button>
          <button className="mp-searchbar" onClick={() => setSearchOpen(true)} aria-label="Search members and enquiries">
            <SearchGlyph size={16} />
            <span className="flex-1 text-left">Search</span>
            <kbd>Ctrl K</kbd>
          </button>
          <nav className="ws-nav ws-nav--simple" aria-label="Main">
            <div className="ws-nav-group">{hubs.filter((h) => h !== settings).map(item)}</div>
            <div className="ws-nav-group ws-nav-group--sep">
              {settings && item(settings)}
              {portal.isOwner && (
                <Link to="/app/trainer" className="ws-nav-item">
                  <Icon name="grid" size={20} strokeWidth={1.8} />
                  <span className="flex-1 truncate">Owner workspace</span>
                </Link>
              )}
            </div>
          </nav>
          <div className="ws-side-foot">
            <ThemeSwitch compact />
            <div className="flex items-center gap-2.5 mt-2.5">
              <Avatar name={user?.name} size={36} />
              <div className="min-w-0 flex-1">
                <div className="ws-user-name truncate">{user?.name}</div>
                <div className="ws-user-role">{roleLabel}</div>
              </div>
              <button onClick={() => logout('/manager/login')} className="ws-icon-btn" aria-label="Sign out" title="Sign out">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
                </svg>
              </button>
            </div>
          </div>
        </aside>

        <header className={`ws-top app-header${compactTitle ? ' is-compact' : ''}`}>
          <button className="ws-top-home flex items-center gap-2.5 min-w-0" onClick={() => nav(home)} aria-label="Manager Portal home">
            <PortalBrand name={portal.gym?.name} size={32} />
          </button>
          <span className="ws-top-title" aria-hidden="true">{compactTitle}</span>
          <div className="ml-auto shrink-0 flex items-center gap-2">
            <button type="button" className="ws-top-btn" onClick={() => setSearchOpen(true)} aria-label="Search" aria-haspopup="dialog"><SearchGlyph /></button>
          </div>
        </header>

        <main className="ws-main">
          <div className="ws-content">
            <SectionTabs badges={counts} at={here} />
            <div key={loc.pathname} {...feel} className="ws-route"><Outlet /></div>
          </div>
        </main>

        <div className="ws-tabs"><GlassTabBar items={tabs} ariaLabel="Manager Portal" /></div>
        {searchOpen && <CommandPalette onClose={() => setSearchOpen(false)} items={flat} />}
      </div>
      </MotionConfig>
    </PortalCtx.Provider>
  );
}
