import { useState, useEffect, useRef, useCallback, useMemo, lazy, Suspense } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../auth.jsx';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import Logo from '../../components/Logo.jsx';
import { useBrand } from '../../brand/BrandProvider.jsx';
import GymLockup from '../../brand/GymLockup.jsx';
import CoachBriefDrawer from '../../components/CoachBriefDrawer.jsx';
import OnboardingWizard from '../../components/OnboardingWizard.jsx';
import FeaturePopup from '../../components/FeaturePopup.jsx';
import SharedInboxGate from '../../components/share/SharedInboxGate.jsx';
import HealthDeclarationGate from '../../components/HealthDeclarationGate.jsx';
import { prefetchBody } from '../../components/anatomy/prefetchBody.js';
import AppTour, { isTourDone } from '../../components/AppTour.jsx';
import Icon from '../../components/Icon.jsx';
import GlassTabBar from '../../components/GlassTabBar.jsx';
import AnnouncementBanner from '../../components/AnnouncementBanner.jsx';
import DemoBanner from '../../components/DemoBanner.jsx';
import { Avatar } from '../../components/UI.jsx';
import NotificationBell from '../../components/NotificationBell.jsx';
import NotificationPermissionPrompt from '../../components/NotificationPermissionPrompt.jsx';
import { useUnits } from '../../unitsContext.jsx';
import './client-premium.css';

// The Barbell plan screen, also shown in place of any page once an
// independent client's free trial is over (see below). Lazy, so gym members
// never download it.
const Plan = lazy(() => import('./Plan.jsx'));
// What stays reachable when the plan is locked: paying, account settings
// (export, delete, sign out) and help.
const PLAN_OPEN_ROUTES = ['/app/client/plan', '/app/client/settings', '/app/client/help'];

// Map route paths to feature IDs for first-time popups
const FEATURE_MAP = {
  '/app/client': 'home',
  '/app/client/workout': 'workout',
  '/app/client/nutrition': 'nutrition',
  '/app/client/progress': 'progress',
};

// MERGE FIX: these were unicode glyphs ('⌂', '⌁', '◍', '⇗') left over from
// before the bottom nav switched to <Icon name={l.icon}>. None of those
// glyphs are keys in Icon.jsx's PATHS table, so all four nav icons would
// silently render as the generic fallback glyph — same bug class already
// fixed at 9 other sites (see UI.jsx), just missed here.
/* Five, because Community earned a place in the bar.
   It was buried in the profile menu -- a social surface reachable only by
   opening a drawer and reading a list, which is the one place people do
   not look for other people. The four that were here are the things you
   do; this is the reason to come back when you have not done them. */
const NAV = [
  { to: '/app/client', end: true, label: 'Home', icon: 'home' },
  { to: '/app/client/workout', label: 'Workout', icon: 'strength' },
  { to: '/app/client/nutrition', label: 'Nutrition', icon: 'food' },
  { to: '/app/client/progress', label: 'Progress', icon: 'trending' },
  { to: '/app/client/community', label: 'Community', icon: 'users' },
];

/* Grouped, because a flat list of eight rows makes the reader scan all
   eight to find one. The groups are "who I am" / "what I use" / "how it
   behaves", which is also the order people look for them in.
   ── 'Measurements' and 'Goals' used to point at bare /app/client/profile,
   the same destination as 'Profile' itself: three rows, one landing place,
   so two of them silently lied about where they'd take you. Profile drives
   its panels off internal `activeSection` state, so they now carry the
   section in the URL (?section=…) and Profile opens it directly. */
const PROFILE_MENU = [
  [
    { to: '/app/client/profile', label: 'Profile', icon: 'user' },
    /* One destination, because there is now one Measurements screen. This
       pointed at Profile's "My Metrics" panel while Progress held body
       measurements under the same word -- two screens, one job, and a
       nav row that named the wrong one. */
    { to: '/app/client/progress?section=measurements', label: 'Measurements', icon: 'ruler' },
    { to: '/app/client/profile?section=goal', label: 'Goals', icon: 'target' },
  ],
  [
    { to: '/app/client/tournaments', label: 'Tournaments', icon: 'trophy' },
    { to: '/app/client/nutrition-tracker', label: 'Nutrition tracker', icon: 'food' },
    { to: '/app/client/membership', label: 'Membership', icon: 'clipboard' },
  ],
  [
    { to: '/app/client/settings', label: 'Settings', icon: 'settings' },
    // Was '⚙️'/'❓' -- literal emoji, neither a key in Icon.jsx's PATHS
    // table, same bug class this file's own comment above already flags as
    // fixed at 9 other sites. 'bulb' has no dedicated question-mark glyph
    // in the shared icon set; it's the closest semantic fit ("here's
    // something to know") rather than adding a one-off icon for one row.
    { to: '/app/client/help', label: 'Help', icon: 'bulb' },
  ],
];

export default function ClientLayout() {
  const { user, logout, isIndependent } = useAuth();
  const { brand } = useBrand();
  /* The header's real height (it grows with the phone's safe area), for
     anything that sticks under it -- the workout clock. */
  const headerRef = useRef(null);
  useEffect(() => {
    const el = headerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const set = () => document.documentElement.style.setProperty('--app-top', `${Math.round(el.getBoundingClientRect().height)}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => { ro.disconnect(); document.documentElement.style.removeProperty('--app-top'); };
  }, []);
  const units = useUnits();
  const loc = useLocation();
  const nav = useNavigate();
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [coachOpen, setCoachOpen] = useState(false);
  const [featurePopup, setFeaturePopup] = useState(null);
  // Guided first-run tour (see AppTour.jsx): activated only in the session
  // where OnboardingWizard completes — i.e. genuinely brand-new users.
  // Returning users' onboarding_completed is already true server-side, so
  // this state never flips for them (TEST 10: existing users log straight in).
  const [tourActive, setTourActive] = useState(false);
  const dropdownRef = useRef(null);

  // The 3D body (Workout hero, muscle picker) is fetched and decoded while
  // the app sits idle after start-up, so it is ready the moment it is shown.
  useEffect(() => { prefetchBody({ delay: 1500 }); }, []);

  // Help page's "Replay app tour" button — same activation path, no URL hacks.
  useEffect(() => {
    const startTour = () => setTourActive(true);
    window.addEventListener('sk-os:start-tour', startTour);
    return () => window.removeEventListener('sk-os:start-tour', startTour);
  }, []);

  // Show feature popup on first visit to each page. Suppressed while the
  // tour drives navigation — otherwise its modal would collide with the
  // tour spotlight on every step that lands on a FEATURE_MAP route.
  useEffect(() => {
    const featureId = FEATURE_MAP[loc.pathname];
    if (featureId && !tourActive) {
      // Small delay to let the page render first
      const timer = setTimeout(() => setFeaturePopup(featureId), 500);
      return () => clearTimeout(timer);
    }
  }, [loc.pathname, tourActive]);

  const briefFetch = useFetch(() => api('/intel/coach/brief'));
  const weeklyFetch = useFetch(() => api('/intel/coach/weekly'));
  const homeFetch = useFetch(() => api('/tracking/me/home'));

  // THE BARBELL PLAN (independent clients only; a gym covers its members).
  // The server holds every other request with 402 plan_required once the
  // trial is over; api.js announces that, so a trial that ends while the
  // app is open locks without a reload.
  const planFetch = useFetch(() => (isIndependent ? api('/plan/status') : Promise.resolve({ applies: false })), [isIndependent]);
  const [planHeld, setPlanHeld] = useState(false);
  // Paying from the lock screen swaps it straight for the page underneath,
  // which would otherwise be the only sign the payment worked.
  const [planPaidUntil, setPlanPaidUntil] = useState(null);
  useEffect(() => {
    const held = () => setPlanHeld(true);
    const paid = (e) => {
      setPlanHeld(false);
      setPlanPaidUntil(e.detail?.paidUntil || null);
      planFetch.reload({ silent: true });
      homeFetch.reload({ silent: true });
    };
    window.addEventListener('barbell:plan-required', held);
    window.addEventListener('barbell:plan-paid', paid);
    return () => {
      window.removeEventListener('barbell:plan-required', held);
      window.removeEventListener('barbell:plan-paid', paid);
    };
  }, [planFetch.reload, homeFetch.reload]);
  const plan = planFetch.data;
  const planLocked = !!isIndependent && (planHeld || (plan?.applies && plan.access === 'locked'));
  const showLock = planLocked && !PLAN_OPEN_ROUTES.some((r) => loc.pathname.startsWith(r));
  const trialEnding = !planLocked && plan?.applies && plan.access === 'trial' && plan.trialDaysLeft <= 3
    && !loc.pathname.startsWith('/app/client/plan');

  const hasBrief = briefFetch.data?.ok;
  const briefPriority = briefFetch.data?.priority;

  // Onboarding state — server-side check via /me/home
  const clientData = homeFetch.data?.client;
  const needsOnboarding = clientData && !clientData.onboardingCompleted;
  const [onboardingDone, setOnboardingDone] = useState(false);
  const showOnboarding = needsOnboarding && !onboardingDone;
  // The first-visit popup waits until /me/home has answered and nothing else
  // owns the screen: a brand-new member otherwise got the "Home" popup
  // stacked on top of the welcome wizard, burying it on the first screen.
  const [shareShowing, setShareShowing] = useState(false);
  const [healthShowing, setHealthShowing] = useState(false);
  const showFeaturePopup = featurePopup && clientData && !showOnboarding && !tourActive && !shareShowing && !healthShowing;

  // ClientLayout persists across client-page navigation (Outlet swaps only
  // the page below it), so /tracking/me/home is fetched once here and handed
  // down via Outlet context — every child page used to call
  // useFetch(() => api('/tracking/me/home')) itself, doubling that request
  // on every single navigation. Memoized on the fetch's own fields (not on
  // homeFetch's render-fresh object identity) so layout-only re-renders
  // (profile dropdown, coach drawer, feature popup) don't push a new context
  // value and re-render whichever child page is mounted.
  const homeCtx = useMemo(
    () => ({ data: homeFetch.data, loading: homeFetch.loading, error: homeFetch.error, reload: homeFetch.reload }),
    [homeFetch.data, homeFetch.loading, homeFetch.error, homeFetch.reload]
  );

  useEffect(() => {
    if (!dropdownOpen) return;
    const handler = (e) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [dropdownOpen]);

  useEffect(() => {
    setDropdownOpen(false);
    setPlanPaidUntil(null);
  }, [loc.pathname]);

  // Gym members get Check in (their QR code), Classes (booking) and
  // Documents (waivers and agreements from their gym); independent members,
  // who have no gym, get their Barbell plan instead.
  const menu = useMemo(() => (isIndependent
    ? PROFILE_MENU.map((g, i) => (i === 1 ? [...g, { to: '/app/client/plan', label: 'Barbell plan', icon: 'card' }] : g))
    : PROFILE_MENU.map((g, i) => (i === 1 ? [...g, { to: '/app/client/checkin', label: 'Check in', icon: 'qr' }, { to: '/app/client/classes', label: 'Classes', icon: 'calendar' }, { to: '/app/client/documents', label: 'Documents', icon: 'doc' }] : g))), [isIndependent]);

  const handleMenuClick = useCallback((item) => {
    setDropdownOpen(false);
    nav(item.to);
  }, [nav]);

  // WIDTH IS PER-ROUTE, and only widens on a genuinely large screen.
  //
  // Every client page is a single centred 512px column, which is right for
  // a phone-first product and right for Home/Workout/Nutrition at any
  // size -- they are task screens, not dashboards. Progress is the one
  // exception: it is an analytics surface with charts that gain real
  // information density from width, and squeezing 11 sections into 512px
  // on a 27" monitor wastes the screen it is being read on.
  //
  // A first attempt put a fixed side rail INSIDE the 512px column, which
  // collapsed the main column to ~180px and stacked the hero's stat
  // labels on top of each other. The container has to widen first; the
  // two-column layout is then the page's own business.
  //
  // Community is the second such surface, and it reproduced that exact
  // bug: its xl sidebar was added without adding the route here, so
  // `1fr + 360px` was asked to fit inside 512px and the main column
  // collapsed to ~130px -- rank, streak and volume all overlapping. If a
  // page grows an xl side column, its route belongs in this list, or it
  // will scramble the same way.
  const WIDE_ROUTES = ['/app/client/progress', '/app/client/community'];
  const wide = WIDE_ROUTES.some((r) => loc.pathname.startsWith(r));

  return (
    <div className={`client-shell min-h-screen mx-auto px-4 pb-28 pt-0 ${wide ? 'max-w-lg xl:max-w-6xl' : 'max-w-lg'}`}>
      {/* ── TOP HEADER ── */}
      <header className="app-header client-header px-1" ref={headerRef}>
        <div className="flex items-center justify-between gap-2">
          {/* LEFT: Profile button */}
          <div className="relative" ref={dropdownRef}>
            <button
              onClick={() => setDropdownOpen((v) => !v)}
              data-tour="header-profile"
              className="chrome-btn gap-2 py-1.5 px-2"
              aria-expanded={dropdownOpen}
              aria-haspopup="menu"
              aria-label="Profile menu"
            >
              <Avatar name={user?.name} src={user?.avatar} size={30} />
              <div className="hidden sm:flex flex-col items-start">
                <span className="font-grotesk text-[11px] font-semibold leading-none" style={{ color: 'var(--ink)' }}>{user?.name?.split(' ')[0]}</span>
                <span className="text-[9px] mt-0.5" style={{ color: 'var(--faint)' }}>Profile</span>
              </div>
              <svg className={`w-3 h-3 shrink-0 transition-transform duration-200 ${dropdownOpen ? 'rotate-180' : ''}`} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 4.5L6 7.5L9 4.5" />
              </svg>
            </button>

            {/* ── PROFILE DROPDOWN ── */}
            {dropdownOpen && (
              <div role="menu" className="absolute left-0 top-full mt-1.5 w-60 overflow-hidden anim-scaleIn z-50 card !p-0"
                style={{ borderRadius: 'var(--r-lg)', boxShadow: 'var(--e-3)' }}>
                {/* Identity — who you're signed in as, before any action */}
                <div className="flex items-center gap-3 px-4 py-3.5" style={{ borderBottom: '1px solid var(--line)' }}>
                  <Avatar name={user?.name} src={user?.avatar} size={38} />
                  <div className="flex-1 min-w-0">
                    <div className="font-grotesk text-[13px] font-bold truncate" style={{ color: 'var(--ink)' }}>{user?.name || 'User'}</div>
                    <div className="text-[10.5px] truncate mt-0.5" style={{ color: 'var(--faint)' }}>{user?.email || ''}</div>
                  </div>
                </div>

                {menu.map((group, gi) => (
                  <div key={gi} className="py-1" style={gi > 0 ? { borderTop: '1px solid var(--line)' } : undefined}>
                    {group.map((item) => (
                      <button
                        key={item.label}
                        role="menuitem"
                        onClick={() => handleMenuClick(item)}
                        className="menu-row"
                        aria-current={loc.pathname + loc.search === item.to ? 'page' : undefined}
                      >
                        <span className="menu-icon"><Icon name={item.icon} size={16} /></span>
                        {item.label}
                      </button>
                    ))}
                  </div>
                ))}

                <div className="py-1" style={{ borderTop: '1px solid var(--line)' }}>
                  <button role="menuitem" onClick={logout} className="menu-row menu-row-danger">
                    {/* Was '⏻' — a Unicode power symbol next to eight real
                        SVG icons, rendering at a different weight and
                        baseline than every row above it. */}
                    <span className="menu-icon">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
                      </svg>
                    </span>
                    Sign out
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* CENTER: the gym's own name -- "<Gym> × Barbell" -- for anyone
              in a gym; plain Barbell for an independent member. min-w-0 so
              a long gym name truncates instead of pushing the bell off. */}
          {brand ? (
            <div className="flex items-center justify-center min-w-0 flex-1 px-1">
              <GymLockup brand={brand} markSize={26} />
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <Logo alt="" aria-hidden="true" className="w-7 h-7 rounded-lg object-cover" />
              <span className="font-brand text-[13px] font-bold leading-none" style={{ color: 'var(--ink)', letterSpacing: '.02em' }}>Barbell</span>
            </div>
          )}

          {/* RIGHT: ONE bell. It previously sat beside a second,
              identical-looking bell for the Coach brief -- the comment
              that used to live here argued they were distinguishable by a
              text label, which is an argument about the markup rather
              than about a person scanning a header. The brief is now the
              pinned first item inside this panel, where its difference
              from a gym update can actually be stated. */}
          <div className="flex items-center gap-1.5">
            <NotificationBell
              hasBrief={hasBrief}
              briefPriority={briefPriority}
              onOpenCoach={() => setCoachOpen(true)}
            />
          </div>
        </div>
      </header>

      {/* ── COACH BRIEF DRAWER ── */}
      <CoachBriefDrawer
        open={coachOpen}
        onClose={() => setCoachOpen(false)}
        briefFetch={briefFetch}
        weeklyFetch={weeklyFetch}
      />

      {/* ── ONBOARDING WIZARD ── */}
      {showOnboarding && (
        <OnboardingWizard
          open={true}
          initialName={user?.name || ''}
          onComplete={() => {
            setOnboardingDone(true);
            // Onboarding saves unit_system as part of its one profile PUT,
            // so the units provider has to re-read it -- nothing here
            // reloads the page.
            units.refresh();
            // silent: true -- avoids a spinner flash on the exact frame
            // the app tour is about to start, for the same reason as
            // every other reload() call fixed this pass.
            homeFetch.reload({ silent: true });
            // Setup just finished for a brand-new user → start the guided
            // app tour automatically (skipped/completed tours are remembered
            // per-user by AppTour and never auto-start again).
            if (!isTourDone(user?.id)) setTourActive(true);
          }}
        />
      )}

      {/* ── GUIDED APP TOUR ── */}
      <AppTour
        active={tourActive}
        userId={user?.id}
        onDone={() => setTourActive(false)}
        isClient={!isIndependent}
        isIndependent={isIndependent}
      />

      {/* ── MAIN CONTENT ── */}
      {/* AnnouncementBanner lives OUTSIDE the pathname-keyed div: that key
          exists purely to replay the fade-up animation on the routed page
          content on every navigation (by forcing React to tear down and
          recreate the div) -- it must not also tear down the banner, or
          every navigation refetches /me/announcements for no reason (same
          fix TrainerLayout already has; this file just didn't match it). */}
      <div className="pt-4">
        {/* Same placement and the same reason as AnnouncementBanner
            just below: outside the pathname-keyed div, so navigating
            does not remount the countdown. Renders nothing for an
            ordinary member. */}
        <DemoBanner />
        <AnnouncementBanner />
        {planPaidUntil && (
          <div className="row mb-3 flex items-center justify-between gap-3" role="status" style={{ background: 'rgb(var(--good-rgb) / .10)', borderColor: 'rgb(var(--good-rgb) / .3)' }}>
            <span className="t-sub" style={{ color: 'var(--ink)' }}>
              Paid, thank you. Barbell is yours until {new Date(planPaidUntil).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}. Your receipt is under Barbell plan.
            </span>
            <button type="button" className="btn btn-sm shrink-0" onClick={() => setPlanPaidUntil(null)}>OK</button>
          </div>
        )}
        {trialEnding && (
          <button type="button" onClick={() => nav('/app/client/plan')} className="row w-full text-left mb-3" style={{ border: '1px solid var(--line)' }}>
            <span className="t-sub" style={{ color: 'var(--ink)' }}>
              {plan.trialDaysLeft === 0 ? 'Your free trial ends today.' : `${plan.trialDaysLeft} ${plan.trialDaysLeft === 1 ? 'day' : 'days'} left in your free trial.`}
              {' '}<span className="underline">See plans</span>
            </span>
          </button>
        )}
        {/* The page itself, as the document's main landmark: VoiceOver's
            rotor and "skip to content" land here, past the header. */}
        <main key={loc.pathname} id="main" className="anim-route">
          {showLock ? (
            <Suspense fallback={null}><Plan locked /></Suspense>
          ) : (
            <Outlet context={homeCtx} />
          )}
        </main>
      </div>

      {/* ── FEATURE POPUP ── */}
      {showFeaturePopup && <FeaturePopup featureId={featurePopup} onClose={() => setFeaturePopup(null)} />}

      {/* ── SHARED WITH YOU: a workout or meal someone sent in the app.
          Waits until nothing else owns the screen. ── */}
      <SharedInboxGate ready={!!clientData && !showOnboarding && !tourActive && !showLock && !showFeaturePopup && !healthShowing} onShowing={setShareShowing} />

      {/* ── HEALTH DECLARATION AND WAIVER: only when the member's gym asks
          for it in the app, and only when nothing else owns the screen. ── */}
      <HealthDeclarationGate ready={!!clientData && !showOnboarding && !tourActive && !showLock && !showFeaturePopup && !shareShowing}
        defaultName={user?.name || ''} onShowing={setHealthShowing} />

      {/* ── NOTIFICATION PERMISSION PROMPT ── */}
      <NotificationPermissionPrompt />

      {/* ── BOTTOM NAV — a floating glass pill whose lens slides,
          stretches and can be dragged between tabs (GlassTabBar.jsx).
          Built for a thumb first: it needs no hover at all. ── */}
      <GlassTabBar items={NAV} ariaLabel="Main" tourId="bottom-nav" />
    </div>
  );
}
