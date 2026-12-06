/**
 * THE GYM PAYWALL, AS THE APP SHOWS IT.
 *
 * Barbell is sold to gyms. A new gym has the whole product free for 7 days;
 * after that, or once its package runs out, the server answers every
 * feature request with 402 gym_plan_required (backend/src/services/
 * enterprise/gymAccess.js). This file is the screen that answer becomes:
 *
 *   owner           "Get subscription", into the package checkout the
 *                   Enterprise screens already have
 *   trainer/member  "ask your gym owner" (they cannot pay for the gym)
 *   owner, in trial a slim countdown banner with the same button
 *
 * The server decides; this only renders. The state comes from
 * GET /auth/gym-access when the layout mounts, and from api.js's
 * 'barbell:gym-locked' event whenever any request is refused, so a trial
 * that ends while the app is open locks without a reload. Paying fires
 * 'barbell:gym-paid', which asks the server again and lifts the lock.
 */
import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';

export const GYM_SUBSCRIBE_PATH = '/app/trainer/enterprise/onboarding';

// What a locked owner can still open: the Enterprise screens (to pay and
// to see invoices) and two-step sign-in. A locked member keeps account
// settings (export or delete their data) and help.
export const GYM_OPEN_ROUTES_OWNER = [
  '/app/trainer/enterprise/onboarding',
  '/app/trainer/enterprise/billing',
  '/app/trainer/settings/security',
];
export const GYM_OPEN_ROUTES_MEMBER = ['/app/client/settings', '/app/client/help'];

export function isGymOpenRoute(pathname, routes) {
  if (routes === GYM_OPEN_ROUTES_OWNER && /^\/app\/trainer\/enterprise\/?$/.test(pathname)) return true;
  return routes.some((r) => pathname === r || pathname.startsWith(`${r}/`));
}

export function useGymAccess() {
  const { user } = useAuth();
  const [access, setAccess] = useState(null);
  // A refusal the server just gave: { reason, canSubscribe }. Held until
  // the server says otherwise, so a stale page cannot paint over it.
  const [held, setHeld] = useState(null);

  const load = useCallback(() => api('/auth/gym-access')
    .then((a) => {
      setAccess(a);
      if (a?.state !== 'locked') setHeld(null);
    })
    .catch(() => { /* the lock still arrives with the next refused request */ }), []);

  useEffect(() => {
    if (!user?.orgId) { setAccess(null); setHeld(null); return; }
    load();
  }, [user?.orgId, load]);

  useEffect(() => {
    const onLocked = (e) => setHeld(e.detail?.gymAccess || { state: 'locked' });
    const onPaid = () => { setHeld(null); load(); };
    window.addEventListener('barbell:gym-locked', onLocked);
    window.addEventListener('barbell:gym-paid', onPaid);
    return () => {
      window.removeEventListener('barbell:gym-locked', onLocked);
      window.removeEventListener('barbell:gym-paid', onPaid);
    };
  }, [load]);

  const locked = !!held || access?.state === 'locked';
  const info = held ? { ...access, ...held, state: 'locked' } : access;
  return { locked, info, trial: !locked && access?.state === 'trial' ? access : null };
}

const OWNER_COPY = {
  trial_ended: ['Your free trial has ended', 'Get a subscription to keep using Barbell. Everything you set up during the trial is still here.'],
  expired: ['Your subscription has ended', 'Renew to keep using Barbell. Your members, plans and history are safe.'],
  cancelled: ['Your subscription was cancelled', 'Get a subscription to use Barbell again. Your data is still here.'],
  unpaid: ['Get your Barbell subscription', 'Choose a package for your gym to unlock Barbell for you, your trainers and your members.'],
};

// settingsPath: where this person can still export or delete their data
// (a member's account settings); omitted where there is no such page.
export function GymLockScreen({ info, isOwner, settingsPath }) {
  const nav = useNavigate();
  const { logout } = useAuth();
  const owner = isOwner && info?.canSubscribe !== false;
  const [title, body] = owner
    ? (OWNER_COPY[info?.reason] || OWNER_COPY.unpaid)
    : ['Barbell is paused for your gym', 'Your gym\'s Barbell subscription isn\'t active right now. Ask your gym owner to renew it. Everything you have logged is safe and will be here when it is back.'];
  return (
    <section className="card p-6 sm:p-8 max-w-xl mx-auto my-6 text-center" role="alert" aria-live="polite" data-testid="gym-lock">
      <div className="mx-auto mb-4 w-12 h-12 rounded-2xl grid place-items-center" style={{ background: 'rgb(var(--accent-rgb) / .16)', color: 'var(--ink)' }} aria-hidden="true">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" />
        </svg>
      </div>
      <h1 className="font-grotesk text-2xl font-bold" style={{ color: 'var(--ink)' }}>{title}</h1>
      <p className="mt-2 text-sm" style={{ color: 'var(--mute)' }}>{body}</p>
      <div className="mt-6 flex flex-col sm:flex-row gap-2 justify-center">
        {owner ? (
          <>
            <button type="button" className="btn-primary" onClick={() => nav(GYM_SUBSCRIBE_PATH)}>Get subscription</button>
            {(info?.reason === 'expired' || info?.reason === 'cancelled') && (
              <button type="button" className="btn" onClick={() => nav('/app/trainer/enterprise/billing')}>Billing &amp; invoices</button>
            )}
          </>
        ) : (
          <button type="button" className="btn" onClick={logout}>Sign out</button>
        )}
      </div>
      {!isOwner && settingsPath && (
        <p className="mt-4 text-xs" style={{ color: 'var(--faint)' }}>
          Account settings (export or delete your data) stay open: <Link to={settingsPath} className="underline">open settings</Link>.
        </p>
      )}
    </section>
  );
}

export function GymTrialBanner({ trial }) {
  const nav = useNavigate();
  const { pathname } = useLocation();
  // Not on the Enterprise screens: the owner is already where the button goes.
  if (!trial?.canSubscribe || pathname.startsWith('/app/trainer/enterprise')) return null;
  const days = Number(trial.trialDaysLeft) || 0;
  const text = days <= 1 ? 'Your free trial ends today.' : `Free trial: ${days} days left.`;
  return (
    <div className="row mb-3 flex items-center justify-between gap-3" role="status" data-testid="gym-trial"
      style={{ border: '1px solid var(--line)' }}>
      <span className="t-sub" style={{ color: 'var(--ink)' }}>{text} Subscribe any time to keep Barbell running for your gym.</span>
      <button type="button" className="btn btn-sm shrink-0" onClick={() => nav(GYM_SUBSCRIBE_PATH)}>Get subscription</button>
    </div>
  );
}
