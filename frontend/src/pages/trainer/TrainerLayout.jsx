import { useEffect, useState } from 'react';
import { MotionConfig, motion } from 'framer-motion';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../auth.jsx';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { preloadScreens } from '../../preloadScreens.js';
import ThemeSwitch from '../../components/trainer/ThemeSwitch.jsx';
import AnnouncementBanner from '../../components/AnnouncementBanner.jsx';
import DemoBanner from '../../components/DemoBanner.jsx';
import AppTour, { isTourDone } from '../../components/AppTour.jsx';
import GlassTabBar from '../../components/GlassTabBar.jsx';
import Icon from '../../components/Icon.jsx';
import { Avatar } from '../../components/UI.jsx';
import BrandMark from '../../components/brand/BrandMark.jsx';
import { useBrand } from '../../brand/BrandProvider.jsx';
import GymLockup from '../../brand/GymLockup.jsx';
import { workspaceSections, workspaceTabs, hubForPath } from '../../components/trainer/workspaceNav.js';
import SectionTabs from '../../components/trainer/SectionTabs.jsx';
import NewMenu from '../../components/trainer/NewMenu.jsx';
import OwnerAssistant from '../../components/trainer/OwnerAssistant.jsx';
import { GLIDE } from '../../components/trainer/wsMotion.jsx';
import '../../components/trainer/workspace.css';
import '../../components/trainer/workspace-premium.css';

/**
 * THE OWNER & TRAINER WORKSPACE SHELL.
 *
 * Navigation used to be a drawer behind a hamburger at every screen size:
 * on a laptop the whole map of the product was one click away and out of
 * sight, so an owner had to remember where things were instead of seeing
 * them. Now it follows what gym and SaaS dashboards converge on:
 *   - a computer gets a permanent sidebar, grouped by job;
 *   - a phone gets a bottom tab bar for the four most-used places, and
 *     More, a page of every section as big tiles.
 * Both read the same list (workspaceNav.js).
 *
 * An owner's sidebar is eight plain sections rather than every page:
 * the pages inside a section are tabs along its top (SectionTabs), and
 * the quick actions sit behind "+ New" (NewMenu) -- beside the tab bar on
 * a phone, on Home on a computer.
 */
function OwnerNav({ pathname, badges }) {
  const [home, ...hubs] = workspaceSections(true)[0].items;
  const current = hubForPath(pathname);
  const settings = hubs.find((h) => h.key === 'settings');
  const item = (h) => {
    const on = h === home ? pathname === home.to || pathname === `${home.to}/` : current?.key === h.key;
    return (
      <Link key={h.to} to={h.to} aria-current={on ? 'page' : undefined} className={`ws-nav-item${on ? ' is-active' : ''}`}>
        {/* The highlight glides to the section you open (one shared pill,
            not one per item), the way a selection moves in macOS. */}
        {on && <motion.span layoutId="ws-nav-pill" className="ws-nav-pill" transition={GLIDE} aria-hidden="true" />}
        <Icon name={h.icon} size={20} strokeWidth={1.8} />
        <span className="flex-1 truncate">{h.label}</span>
        {h.badgeKey && badges[h.badgeKey] > 0 && <span className="ws-badge">{badges[h.badgeKey]}</span>}
      </Link>
    );
  };
  return (
    <nav className="ws-nav ws-nav--simple" data-tour="trainer-hamburger" aria-label="Main">
      <div className="ws-nav-group">
        {[home, ...hubs.filter((h) => h !== settings)].map(item)}
      </div>
      <div className="ws-nav-group ws-nav-group--sep">{item(settings)}</div>
    </nav>
  );
}

export default function TrainerLayout() {
  const { user, logout, isOwner, isTrainer } = useAuth();
  // The gym's own name and mark -- "<Gym> × Barbell" -- once the trainer
  // or owner belongs to a gym; before that, Barbell and the workspace.
  const { brand } = useBrand();
  const nav = useNavigate();
  const loc = useLocation();

  // The screens behind the nav, loaded while idle so the first tap is instant.
  useEffect(() => preloadScreens(isOwner ? [
    () => import('./Dashboard.jsx'), () => import('./Clients.jsx'), () => import('./Business.jsx'), () => import('./More.jsx'),
    () => import('./Messages.jsx'), () => import('./ClientProfile.jsx'), () => import('./AttendanceHub.jsx'), () => import('./Communication.jsx'),
  ] : [
    () => import('./Dashboard.jsx'), () => import('./Clients.jsx'), () => import('./ClientProfile.jsx'), () => import('./WorkoutBuilder.jsx'),
    () => import('./NutritionBuilder.jsx'), () => import('./Messages.jsx'), () => import('./Alerts.jsx'), () => import('./More.jsx'),
  ]), [isOwner]);

  // The workspace face and type scale (theme.css, html.ws). On <html> so
  // dialogs and sheets that portal to <body> pick it up too.
  useEffect(() => {
    document.documentElement.classList.add('ws');
    return () => document.documentElement.classList.remove('ws');
  }, []);

  // ── GUIDED APP TOUR ──
  // Triggered when JoinGym.jsx (trainer QR join) or EnterpriseOnboarding.jsx
  // (owner payment) sets localStorage 'sk-os-start-tour-next' before
  // redirecting here; consumed once so a refresh never restarts it.
  const [tourActive, setTourActive] = useState(false);
  useEffect(() => {
    const flag = localStorage.getItem('sk-os-start-tour-next');
    if (flag) {
      localStorage.removeItem('sk-os-start-tour-next');
      if (!isTourDone(user?.id)) setTourActive(true);
    }
  }, [user?.id]);
  useEffect(() => {
    const startTour = () => setTourActive(true);
    window.addEventListener('sk-os:start-tour', startTour);
    return () => window.removeEventListener('sk-os:start-tour', startTour);
  }, []);

  /* One unread count for the whole workspace. Silent on failure: a badge
     is a convenience, never a reason the navigation fails to render. */
  const unread = useFetch(() => api('/messages/unread'));
  /* Open private concerns, for the owner's Concerns tab. Owners only --
     the endpoint answers 404 to anyone else. Silent on failure too. */
  const concernCount = useFetch(() => (isOwner ? api('/concerns/gym?limit=1') : Promise.resolve(null)), [isOwner]);
  const badges = { messages: unread.data?.total || 0, concerns: concernCount.data?.open_count || 0 };
  const reloadConcerns = concernCount.reload;
  useEffect(() => {
    const onChange = () => reloadConcerns({ silent: true });
    window.addEventListener('sk-os:concerns-changed', onChange);
    return () => window.removeEventListener('sk-os:concerns-changed', onChange);
  }, [reloadConcerns]);
  const reloadUnread = unread.reload;
  useEffect(() => {
    const onRead = () => reloadUnread({ silent: true });
    window.addEventListener('sk-os:messages-read', onRead);
    return () => window.removeEventListener('sk-os:messages-read', onRead);
  }, [reloadUnread]);
  useEffect(() => { reloadUnread({ silent: true }); }, [loc.pathname, reloadUnread]);

  /* ASK BARBELL: the owner's assistant, in the top bar on every screen.
     Owner-only, matching the API (routes/assistant.js), which refuses
     anyone else. Any page can open it with 'sk-os:open-assistant'. */
  const [askOpen, setAskOpen] = useState(false);
  useEffect(() => {
    const openAsk = () => setAskOpen(true);
    window.addEventListener('sk-os:open-assistant', openAsk);
    return () => window.removeEventListener('sk-os:open-assistant', openAsk);
  }, []);

  const sections = workspaceSections(isOwner);
  const roleLabel = user?.role === 'GYM_OWNER' ? 'Gym owner' : user?.role === 'TRAINER' ? 'Trainer' : 'Admin';

  /* THE LARGE TITLE, iOS-STYLE. Each page opens on its big title; on a
     phone, once that has scrolled under the top bar, the bar shows the
     title small. Pages render their h1 after their data arrives, so the
     h1 is looked for as the page fills in, then watched. */
  const [compactTitle, setCompactTitle] = useState('');
  useEffect(() => {
    setCompactTitle('');
    const root = document.querySelector('.ws-content');
    if (!root) return undefined;
    let io = null;
    let watched = null;
    // A page's skeleton has its own h1 that the loaded page replaces, so
    // the heading is re-found whenever the page's DOM changes.
    const watch = () => {
      const h = root.querySelector('.ws-route h1');
      if (h === watched) return;
      io?.disconnect();
      watched = h;
      if (!h) { setCompactTitle(''); return; }
      io = new IntersectionObserver(([e]) => {
        if (!h.isConnected) return;
        setCompactTitle(e.isIntersecting || e.boundingClientRect.top > 0 ? '' : h.textContent.trim());
      }, { rootMargin: '-64px 0px 0px 0px' });
      io.observe(h);
    };
    watch();
    const mo = new MutationObserver(watch);
    mo.observe(root, { childList: true, subtree: true });
    return () => { mo.disconnect(); io?.disconnect(); };
  }, [loc.pathname]);

  return (
    <MotionConfig reducedMotion="user">
    <div className="ws-shell min-h-screen" style={{ background: 'var(--bg)', color: 'var(--ink)' }}>
      {/* ── computer: the permanent sidebar ── */}
      <aside className="ws-side" aria-label="Workspace">
        <button className="ws-brand" onClick={() => nav('/app/trainer')} aria-label={brand ? `${brand.gymName} home` : 'Home'}>
          {brand ? <GymLockup brand={brand} variant="stack" markSize={36} /> : (
            <>
              {/* The ring badge, not the wordmark PNG: that file is a wide
                  "barbell" logotype (1600x533), and cropped into this
                  square with object-cover it read as "rbe". */}
              <BrandMark className="w-9 h-9 shrink-0" style={{ color: 'var(--ink)' }} />
              <span className="min-w-0 text-left">
                <span className="ws-brand-name">Barbell</span>
                <span className="ws-brand-gym">{user?.orgName || 'Workspace'}</span>
              </span>
            </>
          )}
        </button>

        {isOwner ? <OwnerNav pathname={loc.pathname} badges={badges} /> : (
        <nav className="ws-nav" data-tour="trainer-hamburger" aria-label="Main">
          {sections.map((sec, i) => (
            <div key={sec.title || i} className="ws-nav-group">
              {sec.title && <div className="ws-nav-title">{sec.title}</div>}
              {sec.items.filter((it) => it.sidebar !== false).map((it) => (
                <NavLink key={it.to} to={it.to} end={!!it.end} className={({ isActive }) => `ws-nav-item${isActive ? ' is-active' : ''}`}>
                  {({ isActive }) => (
                    <>
                      {isActive && <motion.span layoutId="ws-nav-pill" className="ws-nav-pill" transition={GLIDE} aria-hidden="true" />}
                      <Icon name={it.icon} size={19} strokeWidth={1.8} />
                      <span className="flex-1 truncate">{it.label}</span>
                      {it.badgeKey && badges[it.badgeKey] > 0 && <span className="ws-badge">{badges[it.badgeKey]}</span>}
                    </>
                  )}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        )}

        {isOwner && (
          <button type="button" className="ws-nav-item ws-ask-side" onClick={() => setAskOpen(true)} aria-haspopup="dialog">
            <Icon name="sparkle" size={19} strokeWidth={1.8} />
            <span className="flex-1 truncate text-left">Ask Barbell</span>
          </button>
        )}

        <div className="ws-side-foot">
          <ThemeSwitch compact />
          <div className="flex items-center gap-2.5 mt-2.5">
            <Avatar name={user?.name} size={36} />
            <div className="min-w-0 flex-1">
              <div className="ws-user-name truncate">{user?.name}</div>
              <div className="ws-user-role">{roleLabel}</div>
            </div>
            <button onClick={logout} className="ws-icon-btn" aria-label="Sign out" title="Sign out">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
              </svg>
            </button>
          </div>
        </div>
      </aside>

      {/* ── phone & tablet: a slim top bar ── */}
      <header className={`ws-top app-header${compactTitle ? ' is-compact' : ''}`}>
        <button className="ws-top-home flex items-center gap-2.5 min-w-0" onClick={() => nav('/app/trainer')} aria-label={brand ? `${brand.gymName} home` : 'Home'}>
          {brand ? <GymLockup brand={brand} variant="stack" markSize={32} className="min-w-0" /> : (
            <>
              <BrandMark className="w-8 h-8 shrink-0" style={{ color: 'var(--ink)' }} />
              <span className="min-w-0 text-left">
                <span className="ws-brand-name">Barbell</span>
                {/* truncate: a long gym name must not push the bar wider than a 360px phone */}
                <span className="ws-brand-gym truncate">{user?.orgName || 'Workspace'}</span>
              </span>
            </>
          )}
        </button>
        {/* The page's own title, once its large title has scrolled away --
            the iOS navigation bar. Decorative: the page's h1 is the real one. */}
        <span className="ws-top-title" aria-hidden="true">{compactTitle}</span>
        <div className="ml-auto shrink-0 flex items-center gap-2">
          {isOwner && (
            <button type="button" className="ws-top-btn" onClick={() => setAskOpen(true)}
              aria-label="Ask Barbell about your gym" aria-haspopup="dialog">
              <Icon name="sparkle" size={19} strokeWidth={1.8} />
            </button>
          )}
          {/* An owner's phone tab bar is Home, Members, Payments and More,
              so Messages -- and its unread count -- lives up here. */}
          {isOwner && (
            <Link to="/app/trainer/messages" className="ws-top-btn"
              aria-label={badges.messages > 0 ? `Messages, ${badges.messages} unread` : 'Messages'}>
              <Icon name="chat" size={19} strokeWidth={1.8} />
              {badges.messages > 0 && <span className="ws-badge ws-top-badge" aria-hidden="true">{badges.messages}</span>}
            </Link>
          )}
        </div>
      </header>

      <main className="ws-main">
        <div className="ws-content">
          {/* Outside the pathname-keyed div so neither remounts (and
              refetches or restarts its countdown) on every navigation. */}
          <DemoBanner />
          <AnnouncementBanner />
          {/* Outside the keyed div too: switching tabs within a section
              animates the page, not the tabs above it. */}
          {isOwner && <SectionTabs badges={badges} />}
          <div key={loc.pathname} className="ws-route">
            <Outlet />
          </div>
        </div>
      </main>

      {/* ── phone & tablet: the bottom tab bar ── */}
      <div className="ws-tabs">
        <GlassTabBar items={workspaceTabs(isOwner)} ariaLabel="Workspace" tourId="trainer-hamburger"
          accessory={isOwner ? <NewMenu variant="fab" /> : null} />
      </div>

      {isOwner && <OwnerAssistant open={askOpen} onClose={() => setAskOpen(false)} />}

      <AppTour
        active={tourActive}
        userId={user?.id}
        onDone={() => setTourActive(false)}
        isTrainer={isTrainer && !isOwner}
        isOwner={isOwner}
      />
    </div>
    </MotionConfig>
  );
}
