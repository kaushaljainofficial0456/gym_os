/**
 * MANAGER PORTAL SHELL -- grouped sidebar with live counts on a computer, a
 * scrolling section row on a phone, a search bar that finds anyone from
 * anywhere (Ctrl/Cmd+K), and the portal session every page reads.
 *
 * The session comes from GET /api/manager/session, which answers 403 for
 * anyone who is not this gym's owner or an active manager of it. That
 * answer -- not anything in this file -- is the access control; this
 * screen only turns it into a page that says so instead of a crash.
 */
import { useEffect, useMemo, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../auth.jsx';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import Icon from '../../components/Icon.jsx';
import { Avatar, Spinner, ErrorState } from '../../components/UI.jsx';
import BrandMark from '../../components/brand/BrandMark.jsx';
import ThemeSwitch from '../../components/trainer/ThemeSwitch.jsx';
import CommandPalette from './CommandPalette.jsx';
import { PortalCtx, makePortal } from './portal.jsx';
import '../../components/trainer/workspace.css';
import '../../components/trainer/workspace-premium.css';
import './manager.css';

const SECTIONS = [
  {
    title: 'Front desk',
    items: [
      { to: '/manager/today', label: 'Today', icon: 'sunrise', perm: ['dashboard.view'], badge: 'today' },
      { to: '/manager/checkin', label: 'Check-in', icon: 'qr', perm: ['checkin.record', 'attendance.view'] },
      { to: '/manager/members', label: 'Members', icon: 'users', perm: ['members.view'] },
      { to: '/manager/classes', label: 'Classes', icon: 'calendar', perm: ['bookings.manage', 'classes.manage'] },
      { to: '/manager/leads', label: 'Enquiries', icon: 'inbox', perm: ['leads.manage'], badge: 'leads' },
      { to: '/manager/documents', label: 'Documents', icon: 'clipboard', perm: ['documents.view', 'documents.manage'] },
    ],
  },
  {
    title: 'Business',
    items: [
      { to: '/manager', label: 'Dashboard', icon: 'chart', end: true, perm: ['dashboard.view'] },
      { to: '/manager/payments', label: 'Payments', icon: 'wallet', perm: ['payments.record', 'reports.financial'] },
      { to: '/manager/plans', label: 'Plans', icon: 'card', perm: ['members.view', 'plans.manage'] },
      { to: '/manager/reports', label: 'Reports', icon: 'doc', perm: ['reports.financial'] },
    ],
  },
  {
    title: 'Admin',
    items: [
      { to: '/manager/branches', label: 'Branches', icon: 'globe', perm: ['branches.manage', 'branches.transfers'] },
      { to: '/manager/staff', label: 'Managers', icon: 'shield', owner: true },
      { to: '/manager/settings', label: 'Settings', icon: 'settings' },
    ],
  },
];

export default function ManagerLayout() {
  const { user, logout } = useAuth();
  const nav = useNavigate();
  const loc = useLocation();
  const { data, loading, error, reload } = useFetch(() => api('/manager/session'), []);
  const portal = useMemo(() => (data ? makePortal(data, reload) : null), [data, reload]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [counts, setCounts] = useState({});

  useEffect(() => {
    document.documentElement.classList.add('ws', 'mp-portal');
    return () => document.documentElement.classList.remove('ws', 'mp-portal');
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

  const allowed = (it) => (it.owner ? portal.isOwner : !it.perm || portal.can(...it.perm));
  const sections = SECTIONS.map((s) => ({ ...s, items: s.items.filter(allowed) })).filter((s) => s.items.length);
  const flat = sections.flatMap((s) => s.items);
  const roleLabel = portal.isOwner ? 'Gym owner' : 'Manager';

  return (
    <PortalCtx.Provider value={{ ...portal, openSearch: () => setSearchOpen(true) }}>
      <div className="ws-shell mp-shell min-h-screen" style={{ background: 'var(--bg)', color: 'var(--ink)' }}>
        <aside className="ws-side" aria-label="Manager Portal">
          <button className="ws-brand" onClick={() => nav('/manager')} aria-label="Manager Portal home">
            <BrandMark className="w-9 h-9 shrink-0" style={{ color: 'var(--ink)' }} />
            <span className="min-w-0 text-left">
              <span className="ws-brand-name">{portal.gym?.name || 'Your gym'}</span>
              <span className="ws-brand-gym">Manager Portal</span>
            </span>
          </button>
          <button className="mp-searchbar" onClick={() => setSearchOpen(true)} aria-label="Search members and enquiries">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
            <span className="flex-1 text-left">Search</span>
            <kbd>Ctrl K</kbd>
          </button>
          <nav className="ws-nav" aria-label="Main">
            {sections.map((sec) => (
              <div key={sec.title} className="ws-nav-group">
                <div className="ws-nav-title">{sec.title}</div>
                {sec.items.map((it) => (
                  <NavLink key={it.to} to={it.to} end={!!it.end} className={({ isActive }) => `ws-nav-item${isActive ? ' is-active' : ''}`}>
                    <Icon name={it.icon} size={19} strokeWidth={1.8} />
                    <span className="flex-1 truncate">{it.label}</span>
                    {it.badge && counts[it.badge] > 0 && <span className="ws-badge">{counts[it.badge]}</span>}
                  </NavLink>
                ))}
              </div>
            ))}
            {portal.isOwner && (
              <div className="ws-nav-group ws-nav-group--sep">
                <NavLink to="/app/trainer" className="ws-nav-item">
                  <Icon name="grid" size={19} strokeWidth={1.8} />
                  <span className="flex-1 truncate">Owner workspace</span>
                </NavLink>
              </div>
            )}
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

        <header className="ws-top app-header">
          <button className="flex items-center gap-2.5 min-w-0" onClick={() => nav('/manager')} aria-label="Manager Portal home">
            <BrandMark className="w-8 h-8 shrink-0" style={{ color: 'var(--ink)' }} />
            <span className="min-w-0 text-left">
              <span className="ws-brand-name truncate block">{portal.gym?.name}</span>
              <span className="ws-brand-gym">Manager Portal</span>
            </span>
          </button>
          <div className="ml-auto flex gap-1.5">
            <button onClick={() => setSearchOpen(true)} className="btn-secondary btn-sm" aria-label="Search">Search</button>
            <button onClick={() => logout('/manager/login')} className="btn-ghost btn-sm">Sign out</button>
          </div>
        </header>
        <nav className="mp-mobile-nav" aria-label="Sections">
          {flat.map((it) => (
            <NavLink key={it.to} to={it.to} end={!!it.end} className={({ isActive }) => (isActive ? 'is-active' : '')}>
              {it.label}{it.badge && counts[it.badge] > 0 ? ` · ${counts[it.badge]}` : ''}
            </NavLink>
          ))}
        </nav>

        <main className="ws-main">
          <div className="ws-content">
            <div key={loc.pathname} className="ws-route"><Outlet /></div>
          </div>
        </main>
        {searchOpen && <CommandPalette onClose={() => setSearchOpen(false)} items={flat} />}
      </div>
    </PortalCtx.Provider>
  );
}
