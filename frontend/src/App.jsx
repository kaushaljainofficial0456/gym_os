import { Suspense, useEffect, useState } from 'react';
// Route screens: a screen whose code vanished in a deploy reloads into the
// new version instead of failing (see lazyWithReload.js).
import { lazyWithReload as lazy } from './lazyWithReload.js';
import { Navigate, Route, Routes, useParams } from 'react-router-dom';
import { useAuth, isTrainerRole } from './auth.jsx';
import { getStoredUser, peekReturnTo } from './api.js';
import { Spinner } from './components/UI.jsx';
import { TAB, startScreen } from './tabs.js';
import ClickSparkLazy from './components/ClickSparkLazy.jsx';
import { ErrorBoundary } from './components/ErrorBoundary.jsx';
// Login/SignUp stay eager: they're the first thing an unauthenticated visitor
// needs, so there's no "next page" to defer them in favor of.
import Login from './pages/Login.jsx';
import { loginHome, readPickedRole } from './loginDestination.js';
// Password recovery is lazy: it is reached from an email link or a
// single tap off the login form, never on first paint.
const ForgotPassword = lazy(() => import('./pages/ForgotPassword.jsx'));
const ResetPassword = lazy(() => import('./pages/ResetPassword.jsx'));
// Sign-up is one tap further than sign-in and most visits never open it.
const SignUp = lazy(() => import('./pages/SignUp.jsx'));
// The signed-out screens' shared frame: eager with Login, which renders in it.
import AuthLayout from './components/auth/AuthLayout.jsx';
import ArrivalHost from './components/ArrivalHost.jsx';
// The two signed-in shells are lazy too. Eager, they put framer-motion and the
// whole app chrome -- onboarding wizard, app tour, notification bell, coach
// drawer -- into the entry chunk, so a signed-out visitor on /login downloaded
// all of it: first-paint JS was 140 kB gzipped with them, 84 kB without.
//
// A lazy shell around lazy pages would make a signed-in visitor wait for one
// download before the next could start. So a returning user's shell starts
// downloading as this module loads, in parallel with the /auth/me probe that
// has to finish before any route renders anyway. A signed-out visitor has no
// stored user and never fetches it (e2e/performance.spec.js holds both).
const loadTrainerLayout = () => import('./pages/trainer/TrainerLayout.jsx');
const loadClientLayout = () => import('./pages/client/ClientLayout.jsx');
const TrainerLayout = lazy(loadTrainerLayout);
const TrainerMore = lazy(() => import('./pages/trainer/More.jsx'));
const AttendanceHub = lazy(() => import('./pages/trainer/AttendanceHub.jsx'));
const ClientLayout = lazy(loadClientLayout);
const storedRole = getStoredUser()?.role;
if (storedRole && storedRole !== 'MANAGER') {
  (isTrainerRole(storedRole) ? loadTrainerLayout : loadClientLayout)();
  // ...and the screen being opened: its code and its first reads (tabs.js).
  startScreen(storedRole);
}

// Every other page is route-split: previously all of these were static
// imports, so the entry bundle (the one thing every visitor downloads
// before anything renders, even the login page) included every trainer and
// client page plus their dependency trees -- most notably WorkoutBuilder's
// 3D muscle picker, which alone pulls in three.js (~735 kB before gzip).
// None of that is needed until the specific route is actually visited.
// SetupOrg/IndependentLogin are one tap past Login's landing screen (not
// the first thing a visitor needs), and IndependentLogin in particular
// pulls in Google's own GSI script on top -- both split like every other
// non-entry page rather than joining Login/SignUp's eager pair.
const SetupOrg = lazy(() => import('./pages/SetupOrg.jsx'));
const ClaimMembership = lazy(() => import('./pages/ClaimMembership.jsx'));
const IndependentLogin = lazy(() => import('./pages/IndependentLogin.jsx'));
const TrainerSignUp = lazy(() => import('./pages/TrainerSignUp.jsx'));
const JoinGym = lazy(() => import('./pages/JoinGym.jsx'));
const Dashboard = lazy(TAB['/app/trainer']);
const Clients = lazy(TAB['/app/trainer/clients']);
const ClientProfile = lazy(() => import('./pages/trainer/ClientProfile.jsx'));
const WorkoutBuilder = lazy(() => import('./pages/trainer/WorkoutBuilder.jsx'));
const NutritionBuilder = lazy(() => import('./pages/trainer/NutritionBuilder.jsx'));
const Alerts = lazy(() => import('./pages/trainer/Alerts.jsx'));
const Concerns = lazy(() => import('./pages/trainer/Concerns.jsx'));
const GymConcerns = lazy(() => import('./pages/trainer/GymConcerns.jsx'));
const Reports = lazy(() => import('./pages/trainer/Reports.jsx'));
const Communication = lazy(() => import('./pages/trainer/Communication.jsx'));
const Messages = lazy(() => import('./pages/trainer/Messages.jsx'));
const Business = lazy(() => import('./pages/trainer/Business.jsx'));
const EnterpriseOnboarding = lazy(() => import('./pages/trainer/EnterpriseOnboarding.jsx'));
const EnterpriseDashboard = lazy(() => import('./pages/trainer/EnterpriseDashboard.jsx'));
const EnterpriseQR = lazy(() => import('./pages/trainer/EnterpriseQR.jsx'));
const GymBranding = lazy(() => import('./pages/trainer/GymBranding.jsx'));
const SettingsHub = lazy(() => import('./pages/trainer/SettingsHub.jsx'));
const SettingsGym = lazy(() => import('./pages/trainer/SettingsGym.jsx'));
const SettingsPayouts = lazy(() => import('./pages/trainer/SettingsPayouts.jsx'));
const SettingsSecurity = lazy(() => import('./pages/trainer/SettingsSecurity.jsx'));
const EnterpriseBilling = lazy(() => import('./pages/trainer/EnterpriseBilling.jsx'));
const Home = lazy(TAB['/app/client']);
const Workout = lazy(TAB['/app/client/workout']);
const Nutrition = lazy(TAB['/app/client/nutrition']);
const NutritionTracker = lazy(() => import('./pages/client/NutritionTracker.jsx'));
const Progress = lazy(TAB['/app/client/progress']);
const Profile = lazy(() => import('./pages/client/Profile.jsx'));
const Settings = lazy(() => import('./pages/client/Settings.jsx'));
const Help = lazy(() => import('./pages/client/Help.jsx'));
// Community is now three screens: the home that lists the member's
// communities, the gym community (unchanged), and one private friend
// community.
const CommunityHub = lazy(() => import('./pages/client/CommunityHub.jsx'));
const Community = lazy(() => import('./pages/client/Community.jsx'));
const FriendCommunity = lazy(() => import('./pages/client/FriendCommunity.jsx'));
const Membership = lazy(() => import('./pages/client/Membership.jsx'));
const Plan = lazy(() => import('./pages/client/Plan.jsx'));
const DailyHistory = lazy(() => import('./pages/client/DailyHistory.jsx'));
const SessionHistory = lazy(() => import('./pages/client/SessionHistory.jsx'));
const GymCrowd = lazy(() => import('./pages/trainer/GymCrowd.jsx'));
const AccessControl = lazy(() => import('./pages/trainer/AccessControl.jsx'));
const MyAttendance = lazy(() => import('./pages/trainer/MyAttendance.jsx'));
const Trainers = lazy(() => import('./pages/trainer/Trainers.jsx'));
const Analytics = lazy(() => import('./pages/trainer/Analytics.jsx'));
// Jarvis, the owner's assistant: one lazy entry; nobody else downloads it.
const JarvisMode = lazy(() => import('./pages/jarvis/JarvisMode.jsx'));
const JarvisHost = lazy(() => import('./pages/jarvis/JarvisHost.jsx'));

/* Jarvis mode's floating panel, for owners, on every page of the app
   (both workspace layouts), so moving around never switches it off. Its
   code loads only once the mode is turned on (or was on before a reload). */
function JarvisModeMount() {
  const [want, setWant] = useState(() => { try { return sessionStorage.getItem('jarvis-mode') === '1'; } catch { return false; } });
  useEffect(() => {
    const on = (e) => { if (e.detail?.on) setWant(true); };
    window.addEventListener('jarvis:mode', on);
    return () => window.removeEventListener('jarvis:mode', on);
  }, []);
  if (!want) return null;
  return <ErrorBoundary fallback={() => null}><Suspense fallback={null}><JarvisHost /></Suspense></ErrorBoundary>;
}
const HealthDevices = lazy(() => import('./pages/client/HealthDevices.jsx'));
const BurnDetail = lazy(() => import('./pages/client/BurnDetail.jsx'));
// Design-system showcase — same treatment it already had.
const DesignSystem = lazy(() => import('./pages/DesignSystem.jsx'));
const SharedMeal = lazy(() => import('./pages/public/SharedMeal.jsx'));
const LegalConsent = lazy(() => import('./pages/LegalConsent.jsx'));
const PrivacyPolicy = lazy(() => import('./pages/PrivacyPolicy.jsx'));
// Public legal/compliance pages (Razorpay website review). All unauthenticated
// on purpose: an external reviewer must be able to open them without an
// account. See pages/legal/ and components/SiteFooter.jsx.
const About = lazy(() => import('./pages/legal/About.jsx'));
const Contact = lazy(() => import('./pages/legal/Contact.jsx'));
const Terms = lazy(() => import('./pages/legal/Terms.jsx'));
const Privacy = lazy(() => import('./pages/legal/Privacy.jsx'));
const RefundPolicy = lazy(() => import('./pages/legal/RefundPolicy.jsx'));
const ShippingPolicy = lazy(() => import('./pages/legal/ShippingPolicy.jsx'));
// Dev-only: onboarding wizard preview for testing scroll-wheel selectors.
// Gated on import.meta.env.DEV so it tree-shakes out of production builds.
const DevOnboardingPreview = import.meta.env.DEV
  ? lazy(() => import('./pages/DevOnboardingPreview.jsx'))
  : null;
const SharedWorkout = lazy(() => import('./pages/public/SharedWorkout.jsx'));
const CommunityInvite = lazy(() => import('./pages/public/CommunityInvite.jsx'));
const TournamentPublicArea = lazy(() => import('./pages/public/TournamentArea.jsx'));
const TournamentArea = lazy(() => import('./pages/tournaments/Area.jsx'));
// The founder-approved demo's three public screens. Split like every
// other non-entry page: a prospect loads exactly one of them, and nobody
// signing in normally should pay for any of them.
const DemoRequest = lazy(() => import('./pages/public/DemoRequest.jsx'));
const DemoStart = lazy(() => import('./pages/public/DemoStart.jsx'));
const DemoExpired = lazy(() => import('./pages/public/DemoExpired.jsx'));
// Manager Portal (front desk): its own shell and sign-in screen. Lazy --
// nobody outside a gym's staff ever downloads it.
const AccountSetup = lazy(() => import('./pages/AccountSetup.jsx'));
const ManagerLogin = lazy(() => import('./pages/manager/ManagerLogin.jsx'));
// Every portal page sits behind this one lazy module (ManagerRoutes.jsx),
// so the first download carries one stub for the portal, not sixteen.
const ManagerRoutes = lazy(() => import('./pages/manager/ManagerRoutes.jsx'));

const PageFallback = <div className="min-h-screen grid place-items-center"><Spinner /></div>;
// Small helper so each route below stays a one-liner instead of repeating
// the same <Suspense fallback={...}> wrapper 16 times.
// ErrorBoundary here, not just Suspense: a render crash anywhere in a
// lazy-loaded page previously white-screened the ENTIRE app (nav, sidebar,
// everything) with no recovery but a manual refresh -- now it's contained
// to the page that broke, with a real recovery affordance and a reported
// crash (see ErrorBoundary.jsx). One boundary per route means one page
// crashing never takes the rest of the app down with it.
const page = (El) => <ErrorBoundary><Suspense fallback={PageFallback}><El /></Suspense></ErrorBoundary>;
// Same, for a screen inside AuthLayout: the stage is already on screen, so
// the wait is a spinner in the panel, not a blank page.
const PanelFallback = <div className="py-20 grid place-items-center"><Spinner /></div>;
const authPage = (El) => <ErrorBoundary><Suspense fallback={PanelFallback}><El /></Suspense></ErrorBoundary>;

// `fallback` distinguishes "not logged in" from "logged in, wrong role for
// this subtree" — e.g. a trainer hitting an /app/client/* URL is still
// authenticated, so bouncing to /login (which looked identical to a real
// session-expiry) was confusing. Sends them to their own home instead,
// matching the role-aware redirect the catch-all route below already uses.
/**
 * Owner-only area of the trainer workspace.
 *
 * Sends a trainer back to their own dashboard rather than rendering a
 * page that is guaranteed to 403. This is a ROUTING convenience, not the
 * security boundary -- every one of these endpoints enforces the role
 * itself, and still would if this component were deleted.
 */
/** /g/<gym code> -> the sign-up form, in that gym's colours, code filled in. */
function GymLinkRedirect() {
  const { code } = useParams();
  return <Navigate to={`/signup?gym=${encodeURIComponent(code || '')}`} replace />;
}

function OwnerOnly({ ok, ready, children }) {
  if (!ready) return <div className="min-h-screen grid place-items-center"><Spinner /></div>;
  if (!ok) return <Navigate to="/app/trainer" replace />;
  return children;
}

function Require({ ready, ok, fallback = '/login', children }) {
  if (!ready) return <div className="min-h-screen grid place-items-center"><Spinner /></div>;
  if (!ok()) return <Navigate to={fallback} replace />;
  return children;
}

// Mirror of Require, for routes ONLY an unauthenticated visitor should see
// (login, signup, setup-org, independent-client sign-in). Root cause of
// "the app forces a signed-in user back through the login flow": every
// OTHER route in this file redirects away when its own condition isn't
// met, but these five had no such guard at all -- Login.jsx itself never
// reads auth state either, so it rendered unconditionally regardless of
// session validity. Landing here for any reason while a valid session
// exists (a restored browser tab, a stale bookmark, browser back/forward)
// showed the login screen instead of the dashboard. `authedHome` computes
// the SAME destination the /app route and the catch-all route below
// already use, so this can't drift from what "already signed in" means
// elsewhere in this file.
function GuestOnly({ ready, authed, target, children }) {
  if (!ready) return PanelFallback;
  // Signing in on a page that sent the person here ("sign in to link your
  // membership", a shared meal) returns them there -- unless they must go
  // somewhere first (terms, a gym join), which wins. Login also consumes it,
  // but this redirect renders first and Login is gone by then.
  if (authed) return <Navigate to={(target === '/app/client' && peekReturnTo()) || target} replace />;
  return children;
}

// Where an authenticated user belongs right now -- extracted so /app,
// the catch-all route, and GuestOnly's five entry routes can never
// disagree about what "already signed in" resolves to.
function authedHome(needsTerms, pendingGym, isTrainer, isManager = false) {
  // A MANAGER account exists only to run a gym's front desk: it has no
  // trainer workspace and no member app, so its home is the portal.
  return needsTerms ? '/legal' : pendingGym ? '/join' : isManager ? '/manager' : isTrainer ? '/app/trainer' : '/app/client';
}

// A CLIENT or TRAINER account can exist with no gym yet -- registered
// directly (no gymCode) or self-served via /signup/trainer, waiting on a
// QR scan to actually join an org (see auth.js's /register,
// /register-trainer). orgId (camelCase, straight off login/register) and
// org_id (snake_case, off /auth/me on a page refresh -- auth.jsx's own
// comment on this pre-existing inconsistency) are both checked so this
// never flips depending on which shape happened to load last.
function needsGymJoin(user) {
  return !!user && ['CLIENT', 'TRAINER'].includes(user.role) && !user.orgId && !user.org_id;
}

export default function App() {
  const { ready, user, isTrainer, isClient, isOwner, termsAccepted } = useAuth();
  const authed = !!user;
  const pendingGym = needsGymJoin(user);
  // Must accept terms before accessing the app (but /legal itself must not
  // redirect back to /legal in an infinite loop).
  const needsTerms = authed && !termsAccepted;
  const isManager = user?.role === 'MANAGER';
  const home = authedHome(needsTerms, pendingGym, isTrainer, isManager);
  // A gym owner who signed in on /login with the "Manager" tab picked goes
  // to the Manager Portal instead of the workspace (see loginDestination.js).
  const signedInHome = loginHome(user?.role, readPickedRole(), home);

  return (
    <ClickSparkLazy>
    <ArrivalHost />
    {isOwner && <JarvisModeMount />}
    <Routes>
      {/* Every signed-out screen shares one AuthLayout, so the stage -- the
          brand mark and its draw-in -- carries on from screen to screen instead
          of being torn down and redrawn at every step. */}
      <Route element={<AuthLayout />}>
        <Route path="/login" element={<GuestOnly ready={ready} authed={authed} target={signedInHome}><Login /></GuestOnly>} />
        {/* The reset emails already linked to /reset-password; the route
            did not exist, so every one of them landed on a 404. Both are
            public on purpose -- someone who cannot sign in is by
            definition not signed in. */}
        <Route path="/forgot-password" element={authPage(ForgotPassword)} />
        <Route path="/reset-password" element={authPage(ResetPassword)} />
        <Route path="/signup" element={<GuestOnly ready={ready} authed={authed} target={home}>{authPage(SignUp)}</GuestOnly>} />
        <Route path="/signup/trainer" element={<GuestOnly ready={ready} authed={authed} target={home}>{authPage(TrainerSignUp)}</GuestOnly>} />
        <Route path="/setup-org" element={<GuestOnly ready={ready} authed={authed} target={home}>{authPage(SetupOrg)}</GuestOnly>} />
        <Route path="/independent" element={<GuestOnly ready={ready} authed={authed} target={home}>{authPage(IndependentLogin)}</GuestOnly>} />
        {/* A gym's invitation to a member it imported. Not GuestOnly: the
            link is often tested on the front-desk device, which is signed in. */}
        <Route path="/claim" element={authPage(ClaimMembership)} />
      </Route>
      {/* Design-system showcase. Intentionally unauthenticated: it renders
          only static demo data, and needing a login to check a colour token
          is friction that stops people checking. */}
      <Route path="/design" element={page(DesignSystem)} />
      {/* Share Meals preview -- PUBLIC on purpose (see SharedMeal.jsx):
          a recipient must be able to preview a shared meal before ever
          being asked to log in. Saving it into their own diet still
          requires auth, enforced by the API route it calls, not by this
          route being gated. */}
      <Route path="/share/:id" element={page(SharedMeal)} />
      {/* Shared Workout preview — PUBLIC on purpose (see SharedWorkout.jsx):
          a recipient must be able to preview a shared workout before ever
          being asked to log in. Importing it still requires auth, enforced
          by the API route it calls. */}
      <Route path="/workout-share/:id" element={page(SharedWorkout)} />
      {/* Community invitation — PUBLIC on purpose (see CommunityInvite.jsx):
          an invite link is usually opened on a phone that is not signed in,
          and it must be able to say what it is an invitation to before
          asking for a login. Joining still requires auth, enforced by the
          API route it calls, not by this route being gated. */}
      <Route path="/invite/:code" element={page(CommunityInvite)} />
      {/* Tournament QR — PUBLIC on purpose (see TournamentPublic.jsx): most
          people scanning it have no account, and they can still read the
          board and enter. The /screen view is for the gym TV. */}
      <Route path="/t/:code/*" element={page(TournamentPublicArea)} />
      {/* ---- Founder-approved interactive demo ----
          All three are PUBLIC, and deliberately NOT wrapped in GuestOnly
          like /login and /signup are. A prospect part-way through a demo
          IS authenticated (they hold a demo session), and bouncing them
          off their own demo's screens into the app would break both the
          pre-demo screen on a refresh and the expiry screen entirely --
          which is the exact moment the conversion CTA has to render.

          /demo/:token only ever READS. Starting the clock is a POST
          behind a button, and expiry is enforced server-side on every
          request (backend auth.js), so none of these routes decides
          anything about access. */}
      <Route path="/demo" element={page(DemoRequest)} />
      <Route path="/demo/:token" element={page(DemoStart)} />
      <Route path="/demo-expired" element={page(DemoExpired)} />
      {/* A gym's join link (shared from Branding): sign-up in the gym's own
          colours with its code filled in. See SignUp's ?gym=. */}
      <Route path="/g/:code" element={<GymLinkRedirect />} />
      {/* QR-based gym join -- any authenticated CLIENT or TRAINER with no
          org yet lands here (see needsGymJoin above) instead of a normal
          dashboard, which would otherwise 404/empty-state on every
          org-scoped call it tries to make. */}
      <Route path="/join" element={
        <Require ready={ready} ok={() => authed && !needsTerms && ['CLIENT', 'TRAINER'].includes(user?.role)} fallback={authed && needsTerms ? '/legal' : undefined}>{page(JoinGym)}</Require>
      } />
      {/* Legal consent — authenticated users who haven't accepted the
          current terms version are redirected here. Must NOT redirect
          back to itself. Public routes (/login, /signup, /privacy-policy)
          are exempt. */}
      <Route path="/legal" element={
        <Require ready={ready} ok={() => authed}>
          {page(LegalConsent)}
        </Require>
      } />
      <Route path="/privacy-policy" element={page(PrivacyPolicy)} />
      {/* Public legal/compliance pages — no auth gate, matching
          /privacy-policy above. /privacy-policy and /privacy render the
          same policy (the former is kept so existing links don't break). */}
      <Route path="/about" element={page(About)} />
      <Route path="/contact" element={page(Contact)} />
      <Route path="/terms" element={page(Terms)} />
      <Route path="/privacy" element={page(Privacy)} />
      <Route path="/refund-policy" element={page(RefundPolicy)} />
      <Route path="/shipping-policy" element={page(ShippingPolicy)} />
      {/* Dev-only onboarding preview — gated by Vite's import.meta.env.DEV.
          Does NOT exist in production builds (tree-shaken away). */}
      {import.meta.env.DEV && (
        <Route path="/dev/onboarding" element={DevOnboardingPreview ? page(DevOnboardingPreview) : <Navigate to="/login" replace />} />
      )}
      {/* ---- Manager Portal ----
          Its own sign-in screen and shell. Who may open it is decided by
          the server (GET /api/manager/session: this gym's owner, or an
          ACTIVE manager of it); ManagerLayout turns a refusal into a
          "no access" page. The sign-in screen uses the same
          /api/auth/login as everything else -- no second auth system. */}
      <Route path="/account/setup" element={page(AccountSetup)} />
      <Route path="/manager/login" element={
        <GuestOnly ready={ready} authed={authed && (isManager || isOwner)} target={needsTerms ? '/legal' : '/manager'}>{page(ManagerLogin)}</GuestOnly>
      } />
      <Route path="/manager/*" element={
        <Require ready={ready} ok={() => authed && !needsTerms} fallback={authed ? '/legal' : '/manager/login'}>{page(ManagerRoutes)}</Require>
      } />
      <Route path="/app" element={
        <Require ready={ready} ok={() => authed}>
          <Navigate to={home} replace />
        </Require>
      } />
      <Route path="/app/trainer" element={
        <Require ready={ready} ok={() => authed && isTrainer && !pendingGym} fallback={authed ? (pendingGym ? '/join' : needsTerms ? '/legal' : isManager ? '/manager' : '/app/client') : '/login'}>{page(TrainerLayout)}</Require>
      }>
        <Route index element={page(Dashboard)} />
        {/* The same screens for every role: anyone can host or compete. */}
        <Route path="tournaments/*" element={page(TournamentArea)} />
        <Route path="clients" element={page(Clients)} />
        <Route path="more" element={page(TrainerMore)} />
        <Route path="clients/:id" element={page(ClientProfile)} />
        <Route path="workouts" element={page(WorkoutBuilder)} />
        <Route path="nutrition" element={page(NutritionBuilder)} />
        <Route path="alerts" element={page(Alerts)} />
        {/* Private concerns: the owner's inbox, or a trainer's read-only
            equipment/hygiene list. The API decides what each may see. */}
        <Route path="concerns" element={isOwner ? page(Concerns) : page(GymConcerns)} />
        <Route path="reports" element={page(Reports)} />
        <Route path="communication" element={<OwnerOnly ok={isOwner} ready={ready}>{page(Communication)}</OwnerOnly>} />
        <Route path="messages" element={page(Messages)} />
        {/* ONE ROUTE, TWO JOBS -- because "attendance" means different
            things to the two people who open it. An owner wants the
            roster: who is in, who is late, whose correction is waiting.
            A trainer wants their OWN hours.

            This was OwnerOnly, so a trainer had no way to see any of it.
            The entire self-service side -- history, totals, and the
            correction-request workflow -- was built, tested and reachable
            only by someone not allowed to use it: the trainer's one point
            of contact with their own attendance was a check-in button on
            the dashboard, after which the record vanished from their
            view. Both endpoints were already scoped server-side, so this
            is a UI that finally matches what the API always allowed. */}
        <Route path="attendance" element={isOwner ? page(AttendanceHub) : page(MyAttendance)} />
        {/* Owner-only. A trainer reaching these by URL gets the same
            403 the API returns -- the route guard is a convenience, the
            permission check on the server is the control. */}
        <Route path="crowd" element={isOwner ? page(GymCrowd) : page(MyAttendance)} />
        <Route path="access" element={isOwner ? page(AccessControl) : page(MyAttendance)} />
        {/* OWNER-ONLY, GATED AT THE ROUTER.
            The sidebar already hides these from a trainer, so the only
            way in is typing the URL -- and doing that mounted the page,
            which called an owner-only endpoint, took a 403 and landed in
            the ErrorBoundary. A trainer saw "Something went wrong" (and
            on Attendance, not even that much) for what is simply a part
            of the app that is not theirs. The backend was right to
            refuse; the UI was wrong to render a crash instead of taking
            them somewhere they can be. */}
        <Route path="trainers" element={<OwnerOnly ok={isOwner} ready={ready}>{page(Trainers)}</OwnerOnly>} />
        <Route path="analytics" element={<OwnerOnly ok={isOwner} ready={ready}>{page(Analytics)}</OwnerOnly>} />
        <Route path="business" element={<OwnerOnly ok={isOwner} ready={ready}>{page(Business)}</OwnerOnly>} />
        <Route path="jarvis" element={<OwnerOnly ok={isOwner} ready={ready}>{page(JarvisMode)}</OwnerOnly>} />
        {/* Enterprise: SK OS billing THIS gym (packages/QR/upgrades) --
            distinct from Business above (this gym billing ITS OWN
            clients). Owner-only; TrainerLayout only shows the nav link
            to isOwner, but the routes themselves are the real gate. */}
        <Route path="enterprise" element={<OwnerOnly ok={isOwner} ready={ready}>{page(EnterpriseDashboard)}</OwnerOnly>} />
        <Route path="enterprise/onboarding" element={<OwnerOnly ok={isOwner} ready={ready}>{page(EnterpriseOnboarding)}</OwnerOnly>} />
        <Route path="enterprise/qr" element={<OwnerOnly ok={isOwner} ready={ready}>{page(EnterpriseQR)}</OwnerOnly>} />
        <Route path="enterprise/brand" element={<OwnerOnly ok={isOwner} ready={ready}>{page(GymBranding)}</OwnerOnly>} />
        {/* Settings: one list of every setting (SettingsHub), and the two
            screens that used to be cards on Setup & billing. */}
        <Route path="settings" element={<OwnerOnly ok={isOwner} ready={ready}>{page(SettingsHub)}</OwnerOnly>} />
        <Route path="settings/gym" element={<OwnerOnly ok={isOwner} ready={ready}>{page(SettingsGym)}</OwnerOnly>} />
        <Route path="settings/payouts" element={<OwnerOnly ok={isOwner} ready={ready}>{page(SettingsPayouts)}</OwnerOnly>} />
        <Route path="settings/security" element={<OwnerOnly ok={isOwner} ready={ready}>{page(SettingsSecurity)}</OwnerOnly>} />
        <Route path="enterprise/billing" element={<OwnerOnly ok={isOwner} ready={ready}>{page(EnterpriseBilling)}</OwnerOnly>} />
      </Route>
      <Route path="/app/client" element={
        <Require ready={ready} ok={() => authed && isClient && !pendingGym} fallback={authed ? (pendingGym ? '/join' : needsTerms ? '/legal' : isManager ? '/manager' : '/app/trainer') : '/login'}>{page(ClientLayout)}</Require>
      }>
        <Route index element={page(Home)} />
        <Route path="tournaments/*" element={page(TournamentArea)} />
        <Route path="workout" element={page(Workout)} />
        <Route path="nutrition" element={page(Nutrition)} />
        <Route path="nutrition-tracker" element={page(NutritionTracker)} />
        <Route path="progress" element={page(Progress)} />
        <Route path="profile" element={page(Profile)} />
        <Route path="membership" element={page(Membership)} />
        <Route path="plan" element={page(Plan)} />
        <Route path="settings" element={page(Settings)} />
        <Route path="community" element={page(CommunityHub)} />
        <Route path="community/gym" element={page(Community)} />
        <Route path="community/c/:id" element={page(FriendCommunity)} />
        <Route path="help" element={page(Help)} />
        <Route path="day/:date" element={page(DailyHistory)} />
        <Route path="history" element={page(SessionHistory)} />
        <Route path="health" element={page(HealthDevices)} />
        <Route path="burn" element={page(BurnDetail)} />
      </Route>
      <Route path="*" element={<Navigate to={authed ? home : '/login'} replace />} />
    </Routes>
    </ClickSparkLazy>
  );
}
