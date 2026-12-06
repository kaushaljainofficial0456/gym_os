/**
 * The gym paywall in the app (components/GymAccess.jsx): a gym whose trial
 * or package is over shows "Get subscription" to its owner and "ask your
 * gym owner" to everyone else; a gym in its trial shows the owner a
 * countdown; paying lifts the lock without a reload. The shell below is
 * the same few lines TrainerLayout and ClientLayout use.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { AuthProvider } from '../src/auth.jsx';
import { api } from '../src/api.js';
import {
  useGymAccess, GymLockScreen, GymTrialBanner, isGymOpenRoute,
  GYM_OPEN_ROUTES_OWNER, GYM_OPEN_ROUTES_MEMBER, GYM_SUBSCRIBE_PATH,
} from '../src/components/GymAccess.jsx';

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const OWNER = { id: 'u1', name: 'Owner', email: 'o@example.test', role: 'GYM_OWNER', orgId: 'g1' };
const MEMBER = { id: 'u2', name: 'Member', email: 'm@example.test', role: 'CLIENT', orgId: 'g1' };

function fakeServer(user, routes) {
  fetch.mockImplementation(async (url) => {
    const path = String(url).replace(/^.*\/api/, '');
    if (path === '/auth/me') return json(200, { user });
    const handler = routes[path];
    if (!handler) return json(404, { error: 'not found' });
    const [status, out] = handler();
    return json(status, out);
  });
}

function Shell({ owner }) {
  const gym = useGymAccess();
  const loc = useLocation();
  const routes = owner ? GYM_OPEN_ROUTES_OWNER : GYM_OPEN_ROUTES_MEMBER;
  const show = gym.locked && !isGymOpenRoute(loc.pathname, routes);
  return (
    <div>
      {owner && <GymTrialBanner trial={gym.trial} />}
      {show
        ? <GymLockScreen info={gym.info} isOwner={owner} settingsPath={owner ? undefined : '/app/client/settings'} />
        : <output data-testid="page">{loc.pathname}</output>}
    </div>
  );
}

const start = async (user, at = '/app/trainer') => {
  render(
    <AuthProvider>
      <MemoryRouter initialEntries={[at]}>
        <Routes><Route path="*" element={<Shell owner={user.role === 'GYM_OWNER'} />} /></Routes>
      </MemoryRouter>
    </AuthProvider>,
  );
  await act(async () => {});
};

describe('the gym paywall in the app', () => {
  beforeEach(() => { vi.stubGlobal('fetch', vi.fn()); localStorage.clear(); });
  afterEach(() => vi.unstubAllGlobals());

  it('a locked owner sees why, and "Get subscription" opens the package checkout', async () => {
    fakeServer(OWNER, { '/auth/gym-access': () => [200, { applies: true, state: 'locked', reason: 'trial_ended', canSubscribe: true }] });
    await start(OWNER);
    expect(await screen.findByText('Your free trial has ended')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Get subscription' }));
    // The checkout is one of the screens a locked owner can still open.
    expect((await screen.findByTestId('page')).textContent).toBe(GYM_SUBSCRIBE_PATH);
  });

  it('a locked member is told to ask the gym owner, and is never offered a subscription', async () => {
    fakeServer(MEMBER, { '/auth/gym-access': () => [200, { applies: true, state: 'locked', reason: 'expired', canSubscribe: false }] });
    await start(MEMBER, '/app/client');
    expect(await screen.findByText('Barbell is paused for your gym')).toBeTruthy();
    expect(screen.getByText(/Ask your gym owner to renew it/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Get subscription' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
    // Their data rights stay one tap away.
    fireEvent.click(screen.getByRole('link', { name: 'open settings' }));
    expect((await screen.findByTestId('page')).textContent).toBe('/app/client/settings');
  });

  it('an owner in the free trial sees the days left, and can subscribe early', async () => {
    fakeServer(OWNER, { '/auth/gym-access': () => [200, { applies: true, state: 'trial', trialDaysLeft: 5, canSubscribe: true }] });
    await start(OWNER);
    expect(await screen.findByText(/Free trial: 5 days left\./)).toBeTruthy();
    expect(screen.getByTestId('page').textContent).toBe('/app/trainer');
    fireEvent.click(screen.getByRole('button', { name: 'Get subscription' }));
    expect((await screen.findByTestId('page')).textContent).toBe(GYM_SUBSCRIBE_PATH);
    // Already at the checkout: no banner pointing at it.
    expect(screen.queryByTestId('gym-trial')).toBeNull();
  });

  it('a gym that is paid for, or not a gym at all, shows nothing', async () => {
    fakeServer(OWNER, { '/auth/gym-access': () => [200, { applies: true, state: 'active', canSubscribe: true }] });
    await start(OWNER);
    await waitFor(() => expect(fetch.mock.calls.some(([u]) => String(u).endsWith('/auth/gym-access'))).toBe(true));
    expect(screen.queryByTestId('gym-lock')).toBeNull();
    expect(screen.queryByTestId('gym-trial')).toBeNull();
  });

  it('any request the server refuses mid-session locks the screen; paying lifts it without a reload', async () => {
    let paid = false;
    let open = true;
    fakeServer(OWNER, {
      '/auth/gym-access': () => [200, paid || open ? { applies: true, state: 'active', canSubscribe: true } : { applies: true, state: 'locked', reason: 'trial_ended', canSubscribe: true }],
      '/messages/unread': () => (paid ? [200, { total: 0 }] : [402, { error: 'gym_plan_required', message: 'Your free trial has ended.', gymAccess: { state: 'locked', reason: 'trial_ended', canSubscribe: true } }]),
    });
    await start(OWNER);
    expect(screen.getByTestId('page')).toBeTruthy();
    open = false; // the trial ends while the app is open
    await act(async () => { await api('/messages/unread').catch(() => {}); });
    expect(await screen.findByText('Your free trial has ended')).toBeTruthy();

    paid = true;
    await act(async () => { window.dispatchEvent(new CustomEvent('barbell:gym-paid')); });
    await waitFor(() => expect(screen.queryByTestId('gym-lock')).toBeNull());
    expect(screen.getByTestId('page').textContent).toBe('/app/trainer');
  });

  it('what stays open while locked: the owner\'s billing screens and two-step; a member\'s settings and help', () => {
    for (const p of ['/app/trainer/enterprise', '/app/trainer/enterprise/', '/app/trainer/enterprise/onboarding', '/app/trainer/enterprise/billing', '/app/trainer/settings/security']) {
      expect(isGymOpenRoute(p, GYM_OPEN_ROUTES_OWNER)).toBe(true);
    }
    for (const p of ['/app/trainer', '/app/trainer/clients', '/app/trainer/enterprise/qr', '/app/trainer/settings', '/app/trainer/enterprise/onboardingx']) {
      expect(isGymOpenRoute(p, GYM_OPEN_ROUTES_OWNER)).toBe(false);
    }
    expect(isGymOpenRoute('/app/client/settings', GYM_OPEN_ROUTES_MEMBER)).toBe(true);
    expect(isGymOpenRoute('/app/client/help', GYM_OPEN_ROUTES_MEMBER)).toBe(true);
    expect(isGymOpenRoute('/app/client/workout', GYM_OPEN_ROUTES_MEMBER)).toBe(false);
    expect(isGymOpenRoute('/app/trainer/enterprise', GYM_OPEN_ROUTES_MEMBER)).toBe(false);
  });
});

describe('the free trial on the owner\'s Plan & billing page', () => {
  beforeEach(() => { vi.stubGlobal('fetch', vi.fn()); localStorage.clear(); });
  afterEach(() => vi.unstubAllGlobals());

  it('shows the days left and the trial member seats, with Get subscription and Join QR codes', async () => {
    const { default: EnterpriseDashboard } = await import('../src/pages/trainer/EnterpriseDashboard.jsx');
    const endsAt = new Date(Date.now() + 3 * 86_400_000 - 60_000).toISOString();
    fakeServer(OWNER, {
      '/enterprise/status': () => [200, {
        billingStatus: 'SETUP', onboardingCompleted: false, subscription: null,
        trial: { endsAt, seats: 10 }, purchasedCapacity: 10, activeClients: 4, availableCapacity: 6, activeTrainers: 1,
      }],
    });
    render(
      <AuthProvider>
        <MemoryRouter initialEntries={['/app/trainer/enterprise']}>
          <Routes>
            <Route path="/app/trainer/enterprise" element={<EnterpriseDashboard />} />
            <Route path="*" element={<output data-testid="page">{'moved'}</output>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>,
    );
    expect(await screen.findByText('Free trial · 3 days left')).toBeTruthy();
    expect(screen.getByText(/Up to 10 members can join by QR code during the trial \(4 joined, 6 left\)/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Join QR codes' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Get subscription' }));
    expect(await screen.findByTestId('page')).toBeTruthy();
  });
});
