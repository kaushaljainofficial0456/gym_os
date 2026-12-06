/**
 * Two-step sign-in (A-12) in the app: a sign-in that the server answers
 * with { mfaRequired } or { mfaEnrollmentRequired } must not count as
 * signed in until the second step is done, and everyone else must sign in
 * exactly as before.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { AuthProvider, useAuth } from '../src/auth.jsx';

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const OWNER = { id: 'u1', name: 'Owner', email: 'o@example.test', role: 'GYM_OWNER' };

/** A tiny fake server: routes by path, and /auth/me answers only once a session was issued. */
function fakeServer(routes) {
  const calls = [];
  let session = false;
  fetch.mockImplementation(async (url, opts = {}) => {
    const path = String(url).replace(/^.*\/api/, '');
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    calls.push({ path, body });
    if (path === '/auth/me') return session ? json(200, { user: OWNER }) : json(401, { error: 'Not signed in' });
    const handler = routes[path];
    if (!handler) return json(404, { error: 'not found' });
    const [status, out] = handler(body, calls);
    if (status === 200 && out?.token) session = true;
    return json(status, out);
  });
  return calls;
}

function Harness() {
  const { login, user } = useAuth();
  const [outcome, setOutcome] = useState('');
  const go = () => login('o@example.test', 'pw').then(
    (u) => setOutcome(`in:${u.id}`),
    (e) => setOutcome(`out:${e.message}${e.cancelled ? ':cancelled' : ''}`));
  return (
    <div>
      <button type="button" onClick={go}>Sign in</button>
      <output data-testid="outcome">{outcome}</output>
      <output data-testid="user">{user?.id || ''}</output>
    </div>
  );
}

// The dialog's own Sign in button: portalled to the end of <body>, so last.
const dialogSignIn = () => { const all = screen.getAllByRole('button', { name: 'Sign in' }); return all[all.length - 1]; };

const start = async () => {
  render(<AuthProvider><Harness /></AuthProvider>);
  await act(async () => {});   // the mount-time /auth/me probe settles
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
};

describe('two-step sign-in in the app', () => {
  beforeEach(() => { vi.stubGlobal('fetch', vi.fn()); localStorage.clear(); });
  afterEach(() => vi.unstubAllGlobals());

  it('without two-step on, signs straight in and shows no dialog', async () => {
    fakeServer({ '/auth/login': () => [200, { token: 't', user: OWNER }] });
    await start();
    await waitFor(() => expect(screen.getByTestId('outcome').textContent).toBe('in:u1'));
    expect(screen.queryByText('Two-step sign-in')).toBeNull();
  });

  it('asks for the code, refuses a wrong one, and signs in only after the right one', async () => {
    let tries = 0;
    const calls = fakeServer({
      '/auth/login': () => [200, { mfaRequired: true, mfaToken: 'challenge-token-123', methods: ['totp', 'recovery'] }],
      '/auth/mfa/verify': (b) => {
        tries += 1;
        return b.code === '123456' ? [200, { token: 't', user: OWNER }] : [422, { error: 'That code is not right. Try the current one from your app.', code: 'wrong_code' }];
      },
    });
    await start();
    const input = await screen.findByLabelText('Code from your app');
    // Not signed in while the dialog waits: no session, no user.
    expect(screen.getByTestId('user').textContent).toBe('');
    expect(screen.getByTestId('outcome').textContent).toBe('');

    fireEvent.change(input, { target: { value: '000 000' } });
    fireEvent.click(dialogSignIn());
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'That code is not right. Try the current one from your app.');
    expect(screen.getByTestId('user').textContent).toBe('');

    fireEvent.change(screen.getByLabelText('Code from your app'), { target: { value: '123-456' } });
    fireEvent.click(dialogSignIn());
    await waitFor(() => expect(screen.getByTestId('outcome').textContent).toBe('in:u1'));
    expect(tries).toBe(2);
    // The code went with the challenge, digits only.
    expect(calls.filter((c) => c.path === '/auth/mfa/verify').map((c) => c.body)).toEqual([
      { mfaToken: 'challenge-token-123', code: '000000' },
      { mfaToken: 'challenge-token-123', code: '123456' },
    ]);
    await waitFor(() => expect(screen.queryByLabelText('Code from your app')).toBeNull());
  });

  it('signs in with a recovery code and says how many are left', async () => {
    const calls = fakeServer({
      '/auth/login': () => [200, { mfaRequired: true, mfaToken: 'challenge-token-123' }],
      '/auth/mfa/verify': (b) => (b.recoveryCode ? [200, { token: 't', user: OWNER, recoveryCodesLeft: 2 }] : [422, { error: 'no' }]),
    });
    await start();
    fireEvent.click(await screen.findByRole('button', { name: /Use a recovery code/ }));
    fireEvent.change(screen.getByLabelText('Recovery code'), { target: { value: 'ABCDE-FGHJK' } });
    fireEvent.click(dialogSignIn());
    expect(await screen.findByText(/You have 2 left/)).toBeTruthy();
    expect(calls.find((c) => c.path === '/auth/mfa/verify').body).toEqual({ mfaToken: 'challenge-token-123', recoveryCode: 'abcde-fghjk' });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(screen.getByTestId('outcome').textContent).toBe('in:u1'));
  });

  it('closing the dialog abandons the sign-in quietly', async () => {
    fakeServer({ '/auth/login': () => [200, { mfaRequired: true, mfaToken: 'challenge-token-123' }] });
    await start();
    await screen.findByLabelText('Code from your app');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.getByTestId('outcome').textContent).toBe('out::cancelled'));
    expect(screen.getByTestId('user').textContent).toBe('');
  });

  it('an expired sign-in ends with the server’s message, back on the form', async () => {
    fakeServer({
      '/auth/login': () => [200, { mfaRequired: true, mfaToken: 'challenge-token-123' }],
      '/auth/mfa/verify': () => [410, { error: 'This sign-in has expired. Please sign in again.', code: 'mfa_challenge_expired' }],
    });
    await start();
    fireEvent.change(await screen.findByLabelText('Code from your app'), { target: { value: '123456' } });
    fireEvent.click(dialogSignIn());
    await waitFor(() => expect(screen.getByTestId('outcome').textContent).toBe('out:This sign-in has expired. Please sign in again.'));
  });

  it('an account that must have it sets it up, sees its recovery codes, then signs in', async () => {
    const calls = fakeServer({
      '/auth/login': () => [200, { mfaEnrollmentRequired: true, mfaToken: 'enrol-token-123' }],
      '/auth/mfa/setup': () => [200, { secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', otpauthUrl: 'otpauth://totp/Barbell:o%40example.test?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Barbell', account: 'o@example.test', issuer: 'Barbell' }],
      '/auth/mfa/enable': (b) => (b.code === '654321'
        ? [200, { token: 't', user: OWNER, recoveryCodes: ['aaaaa-bbbbb', 'ccccc-ddddd'] }]
        : [422, { error: 'That code is not right. Try the current one from your app.' }]),
    });
    await start();
    fireEvent.click(await screen.findByRole('button', { name: 'Set up' }));
    expect((await screen.findByTestId('mfa-secret')).textContent).toBe('JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP');
    fireEvent.change(screen.getByLabelText('Then enter the code it shows'), { target: { value: '654321' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    const list = await screen.findByTestId('mfa-recovery-codes');
    expect(list.textContent).toContain('aaaaa-bbbbb');
    // Not finished until the codes are saved.
    expect(screen.getByTestId('outcome').textContent).toBe('');
    const cont = screen.getByRole('button', { name: 'Continue' });
    expect(cont.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('I have saved these codes'));
    fireEvent.click(cont);
    await waitFor(() => expect(screen.getByTestId('outcome').textContent).toBe('in:u1'));
    expect(calls.find((c) => c.path === '/auth/mfa/setup').body).toEqual({ mfaToken: 'enrol-token-123' });
    expect(calls.find((c) => c.path === '/auth/mfa/enable').body).toEqual({ mfaToken: 'enrol-token-123', code: '654321' });
  });
});

/* A gym's very first owner (Enterprise sign-up, /auth/setup-org). When
   Barbell requires two-step for owners the server answers with a set-up
   challenge instead of a session (2026-12-06 audit); the app must walk the
   new owner through it, exactly as at sign-in, and not count them signed in
   before. */
function SetupOrgHarness() {
  const { setupOrg, user } = useAuth();
  const [outcome, setOutcome] = useState('');
  const go = () => setupOrg({ orgName: 'New Gym', ownerName: 'Owner', email: 'o@example.test', password: 'Strong-Owner-Pass-1' }).then(
    (u) => setOutcome(`in:${u.id}`),
    (e) => setOutcome(`out:${e.message}`));
  return (
    <div>
      <button type="button" onClick={go}>Create my gym</button>
      <output data-testid="outcome">{outcome}</output>
      <output data-testid="user">{user?.id || ''}</output>
    </div>
  );
}

describe('a new gym owner and two-step sign-in', () => {
  beforeEach(() => { vi.stubGlobal('fetch', vi.fn()); localStorage.clear(); });
  afterEach(() => vi.unstubAllGlobals());

  const create = async () => {
    render(<AuthProvider><SetupOrgHarness /></AuthProvider>);
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Create my gym' }));
  };

  it('without the requirement, is signed straight in as before', async () => {
    fakeServer({ '/auth/setup-org': () => [200, { token: 't', user: OWNER }] });
    await create();
    await waitFor(() => expect(screen.getByTestId('outcome').textContent).toBe('in:u1'));
    expect(screen.queryByText('Two-step sign-in')).toBeNull();
  });

  it('when owners must use it, sets it up before being signed in', async () => {
    const calls = fakeServer({
      '/auth/setup-org': () => [200, { mfaEnrollmentRequired: true, mfaToken: 'enrol-token-456' }],
      '/auth/mfa/setup': () => [200, { secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', otpauthUrl: 'otpauth://totp/Barbell:o%40example.test?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Barbell', account: 'o@example.test', issuer: 'Barbell' }],
      '/auth/mfa/enable': (b) => (b.code === '654321'
        ? [200, { token: 't', user: OWNER, recoveryCodes: ['aaaaa-bbbbb', 'ccccc-ddddd'] }]
        : [422, { error: 'That code is not right. Try the current one from your app.' }]),
    });
    await create();
    fireEvent.click(await screen.findByRole('button', { name: 'Set up' }));
    expect(screen.getByTestId('user').textContent).toBe('');   // no session while setting up
    fireEvent.change(await screen.findByLabelText('Then enter the code it shows'), { target: { value: '654321' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    await screen.findByTestId('mfa-recovery-codes');
    expect(screen.getByTestId('outcome').textContent).toBe('');
    fireEvent.click(screen.getByLabelText('I have saved these codes'));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(screen.getByTestId('outcome').textContent).toBe('in:u1'));
    expect(calls.find((c) => c.path === '/auth/mfa/enable').body).toEqual({ mfaToken: 'enrol-token-456', code: '654321' });
  });
});
