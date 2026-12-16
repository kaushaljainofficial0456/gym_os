import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// QR check-in screens. Every rule (signature, expiry, one use per code,
// membership, branch, documents, permissions) is the server's; these tests
// check that the screens send exactly what the API expects, record nothing
// until staff decide, hide what a person cannot do, and say plainly what
// happened: success, refusal (with the reasons) and duplicate.
const apiMock = vi.fn();
vi.mock('../src/api.js', () => ({ api: (...a) => apiMock(...a), downloadFile: vi.fn() }));

const { PortalCtx, makePortal } = await import('../src/pages/manager/portal.jsx');
const { default: QrCheckIn } = await import('../src/pages/manager/QrCheckIn.jsx');
const { default: MemberCheckIn } = await import('../src/pages/client/CheckIn.jsx');
const { settingsBody, settingsFromDocument, emptySettings, SettingsFields } = await import('../src/components/documents/DocumentForms.jsx');
const { default: EntranceDisplay } = await import('../src/pages/public/EntranceDisplay.jsx');
const { actionText } = await import('../src/pages/manager/portal.jsx');

const BRANCHES = [{ id: 'b_and', name: 'Andheri', status: 'ACTIVE' }, { id: 'b_ban', name: 'Bandra', status: 'ACTIVE' }, { id: 'b_old', name: 'Old Town', status: 'INACTIVE' }];
const STAFF = { role: 'MANAGER', permissions: ['checkin.record'], branches: BRANCHES, branchScope: null, today: '2026-12-16' };
const OWNER = { ...STAFF, role: 'GYM_OWNER', permissions: ['checkin.record', 'checkin.override'] };

function at(el, session = STAFF, url = '/x') {
  return render(
    <PortalCtx.Provider value={makePortal(session, vi.fn())}>
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path="/x" element={el} />
          <Route path="*" element={<div data-testid="elsewhere" />} />
        </Routes>
      </MemoryRouter>
    </PortalCtx.Provider>,
  );
}
const member = (el) => render(<MemoryRouter>{el}</MemoryRouter>);

function serve(table) {
  apiMock.mockImplementation((path, opts = {}) => {
    const key = `${opts.method || 'GET'} ${path.split('?')[0]}`;
    const h = table[key];
    if (!h) return Promise.reject(new Error(`unexpected ${key}`));
    if (typeof h === 'function') { try { return Promise.resolve(h(path, opts)); } catch (e) { return Promise.reject(e); } }
    return Promise.resolve(h);
  });
}
const apiError = (status, data) => Object.assign(new Error(data.error), { status, data });
const callsTo = (method, path) => apiMock.mock.calls.filter((c) => c[0].split('?')[0] === path && (c[1]?.method || 'GET') === method);
const bodyOf = (method, path) => JSON.parse(callsTo(method, path).at(-1)[1].body || '{}');

const desk = (over = {}) => ({
  today: '2026-12-16', branches: BRANCHES, selfCheckinEnabled: false, recent: [], branchScope: null,
  canOverride: false, canChangeSettings: false, ...over,
});
const view = (over = {}) => ({
  member: { id: 'c1', name: 'Asha Rao', phone: '•••• 3210' }, branch: { id: 'b_and', name: 'Andheri' }, day: '2026-12-16',
  eligible: true, reasons: [], membership: { planName: 'Monthly', endDate: '2027-01-10' }, alreadyInside: null,
  canOverride: false, expiresAt: '2026-12-16T10:00:45Z', ...over,
});
const NOT_PAID = [{ code: 'PAYMENT_PENDING', message: 'This membership is waiting for payment.' }];

/** Paste a code into the scanner's typed field (jsdom has no camera). */
async function scan(button, code = 'SKQ1.abc.def', action = 'Look up') {
  fireEvent.click(await screen.findByRole('button', { name: button }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByLabelText('QR code payload'), { target: { value: code } });
  fireEvent.click(within(dialog).getByRole('button', { name: action }));
}

beforeEach(() => { apiMock.mockReset(); });

/* ─────────────── staff: scan a member ─────────────── */

describe('staff QR check-in', () => {
  it('is closed to staff without checkin.record, without asking the server', () => {
    at(<QrCheckIn />, { ...STAFF, permissions: ['members.view'] });
    expect(screen.getByText(/don't have access to QR check-in/)).toBeTruthy();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('a scan only looks the member up; Admit records them, at the chosen branch', async () => {
    serve({
      'GET /checkins': desk(),
      'POST /checkins/inspect': view(),
      'POST /checkins/admit': { result: 'ADMITTED', member: { id: 'c1', name: 'Asha Rao' }, branch: { id: 'b_and', name: 'Andheri' } },
    });
    at(<QrCheckIn />);
    // Only open branches are offered.
    const select = await screen.findByLabelText('Branch');
    expect([...select.options].map((o) => o.textContent)).toEqual(['Andheri', 'Bandra']);
    await scan('Scan member’s code');
    expect(await screen.findByText('Asha Rao')).toBeTruthy();
    expect(screen.getByText('Can come in')).toBeTruthy();
    expect(bodyOf('POST', '/checkins/inspect')).toEqual({ token: 'SKQ1.abc.def', branchId: 'b_and' });
    expect(callsTo('POST', '/checkins/admit')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Admit' }));
    expect(await screen.findByText('Asha Rao admitted at Andheri. Attendance recorded.')).toBeTruthy();
    expect(bodyOf('POST', '/checkins/admit')).toEqual({ token: 'SKQ1.abc.def', branchId: 'b_and' });
    expect(screen.queryByRole('region', { name: 'Scan result' })).toBeNull();
  });

  it('a refused member shows why; without override only Deny is offered, and Deny is recorded', async () => {
    serve({
      'GET /checkins': desk(),
      'POST /checkins/inspect': view({ eligible: false, reasons: NOT_PAID }),
      'POST /checkins/deny': { result: 'DENIED', member: { id: 'c1', name: 'Asha Rao' } },
    });
    at(<QrCheckIn />);
    await scan('Scan member’s code');
    expect(await screen.findByText('Cannot come in')).toBeTruthy();
    expect(screen.getByText(/waiting for payment/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Admit' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Override/ })).toBeNull();
    expect(screen.getByText(/Only a manager allowed to override/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    expect(await screen.findByText('Asha Rao was not let in. The refusal is recorded.')).toBeTruthy();
  });

  it('override needs the permission and a reason, which is sent with the admit', async () => {
    serve({
      'GET /checkins': desk({ canOverride: true }),
      'POST /checkins/inspect': view({ eligible: false, reasons: NOT_PAID }),
      'POST /checkins/admit': { result: 'OVERRIDDEN', member: { id: 'c1', name: 'Asha Rao' }, branch: { id: 'b_and', name: 'Andheri' } },
    });
    at(<QrCheckIn />, OWNER);
    await scan('Scan member’s code');
    fireEvent.click(await screen.findByRole('button', { name: 'Override & admit…' }));
    const go = screen.getByRole('button', { name: 'Override & admit' });
    expect(go.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Why are you letting them in?'), { target: { value: 'Paying at the desk now' } });
    expect(go.disabled).toBe(false);
    fireEvent.click(go);
    expect(await screen.findByText(/admitted by override at Andheri/)).toBeTruthy();
    expect(bodyOf('POST', '/checkins/admit')).toEqual({ token: 'SKQ1.abc.def', branchId: 'b_and', override: { reason: 'Paying at the desk now' } });
  });

  it('a used code is refused with the server’s words and cannot be decided again', async () => {
    serve({
      'GET /checkins': desk(),
      'POST /checkins/inspect': view(),
      'POST /checkins/admit': () => { throw apiError(409, { error: 'This code has already been used. A new one is needed.', code: 'qr_replayed' }); },
    });
    at(<QrCheckIn />);
    await scan('Scan member’s code');
    fireEvent.click(await screen.findByRole('button', { name: 'Admit' }));
    expect(await screen.findByText('This code has already been used. A new one is needed.')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Scan result' })).toBeNull();
  });

  it('an expired or foreign code never shows a member', async () => {
    serve({
      'GET /checkins': desk(),
      'POST /checkins/inspect': () => { throw apiError(410, { error: 'That code has expired. Ask the member to refresh it in the app.', code: 'qr_expired' }); },
    });
    at(<QrCheckIn />);
    await scan('Scan member’s code');
    expect(await screen.findByText(/That code has expired/)).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Scan result' })).toBeNull();
  });

  it('a member already inside is a duplicate, said so, and counted once', async () => {
    serve({
      'GET /checkins': desk(),
      'POST /checkins/inspect': view({ alreadyInside: { since: '2026-12-16T09:05:00Z' } }),
      'POST /checkins/admit': { result: 'DUPLICATE', member: { id: 'c1', name: 'Asha Rao' }, branch: { id: 'b_and', name: 'Andheri' } },
    });
    at(<QrCheckIn />);
    await scan('Scan member’s code');
    expect(await screen.findByText(/Admitting again won’t count a second visit/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Admit' }));
    expect(await screen.findByText('Asha Rao is already checked in. Nothing was counted twice.')).toBeTruthy();
  });

  it('switching branch clears a result looked up for the other branch', async () => {
    serve({ 'GET /checkins': desk(), 'POST /checkins/inspect': view() });
    at(<QrCheckIn />);
    await scan('Scan member’s code');
    expect(await screen.findByRole('region', { name: 'Scan result' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Branch'), { target: { value: 'b_ban' } });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Scan result' })).toBeNull());
    expect(callsTo('POST', '/checkins/admit')).toHaveLength(0);
  });

  it('a manager limited to one branch works only there', async () => {
    serve({ 'GET /checkins': desk({ branchScope: ['b_ban'] }), 'POST /checkins/inspect': view({ branch: { id: 'b_ban', name: 'Bandra' } }) });
    at(<QrCheckIn />, { ...STAFF, branchScope: ['b_ban'] });
    const select = await screen.findByLabelText('Branch');
    expect([...select.options].map((o) => o.textContent)).toEqual(['Bandra']);
    await scan('Scan member’s code');
    await screen.findByText('Asha Rao');
    expect(bodyOf('POST', '/checkins/inspect').branchId).toBe('b_ban');
  });

  it('today’s list shows check-ins, duplicates and refusals', async () => {
    serve({
      'GET /checkins': desk({
        recent: [
          { id: 'e1', at: '2026-12-16T09:00:00Z', outcome: 'CHECKED_IN', method: 'qr_self', member: { id: 'c1', name: 'Asha Rao' }, branch: { id: 'b_and', name: 'Andheri' }, reasons: [] },
          { id: 'e2', at: '2026-12-16T09:10:00Z', outcome: 'REFUSED', method: 'qr_staff', member: { id: 'c2', name: 'Ravi K' }, branch: null, reasons: ['PAYMENT_PENDING'] },
          { id: 'e3', at: '2026-12-16T09:20:00Z', outcome: 'DUPLICATE', method: 'qr_staff', member: { id: 'c1', name: 'Asha Rao' }, branch: null, reasons: [] },
        ],
      }),
    });
    at(<QrCheckIn />);
    expect(await screen.findByText('Refused')).toBeTruthy();
    expect(screen.getByText('Checked in')).toBeTruthy();
    expect(screen.getByText('Already in')).toBeTruthy();
    expect(screen.getByText(/QR check-ins today/).textContent).toMatch(/1$/);
  });
});

/* ─────────────── staff: entrance code ─────────────── */

describe('entrance code', () => {
  it('is off by default; a manager is told to ask the owner', async () => {
    serve({ 'GET /checkins': desk() });
    at(<QrCheckIn />, STAFF, '/x?tab=entrance');
    expect(await screen.findByText('Member self check-in is off')).toBeTruthy();
    expect(callsTo('GET', '/checkins/display-code')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /Turn on/ })).toBeNull();
  });

  it('the owner can turn it on from here', async () => {
    serve({ 'GET /checkins': desk({ canChangeSettings: true }), 'PUT /checkins/settings': { selfCheckinEnabled: true } });
    at(<QrCheckIn />, OWNER, '/x?tab=entrance');
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on self check-in' }));
    expect(await screen.findByText('Self check-in is on.')).toBeTruthy();
    expect(bodyOf('PUT', '/checkins/settings')).toEqual({ selfCheckinEnabled: true });
  });

  it('when on, shows a code for the chosen branch on this device only when asked, and never claims to open a door', async () => {
    serve({
      'GET /checkins': desk({ selfCheckinEnabled: true }),
      'GET /checkins/displays': { displays: [] },
      'GET /checkins/display-code': { token: 'SKQ1.gym.code', expiresAt: '2026-12-16T10:00:45Z', refreshInSec: 15, branch: { id: 'b_and', name: 'Andheri' } },
    });
    at(<QrCheckIn />, STAFF, '/x?tab=entrance');
    // The door screen should not be a signed-in device: the preview is opt-in.
    fireEvent.click(await screen.findByRole('button', { name: 'Show the code on this device' }));
    expect(await screen.findByRole('img', { name: 'Entrance check-in code' })).toBeTruthy();
    expect(callsTo('GET', '/checkins/display-code')[0][0]).toBe('/checkins/display-code?branchId=b_and');
    expect(screen.getByText(/It does not open the door/)).toBeTruthy();
  });
});

/* ─────────────── member ─────────────── */

const soon = () => new Date(Date.now() + 45_000).toISOString();
const pass = (over = {}) => ({
  enabled: true, member: { name: 'Asha Rao' }, token: 'SKQ1.member.pass', expiresAt: soon(), refreshInSec: 30,
  permitted: { valid: true, all: false, branches: [{ id: 'b_and', name: 'Andheri' }], homeMissing: false },
  selfCheckinEnabled: false, recent: [], ...over,
});

describe('member check-in', () => {
  it('shows my personal code, where I can check in, and no scan button while self check-in is off', async () => {
    serve({ 'GET /checkins/mine/pass': pass() });
    member(<MemberCheckIn />);
    expect(await screen.findByRole('img', { name: 'Check-in code for Asha Rao' })).toBeTruthy();
    expect(screen.getByText('Andheri')).toBeTruthy();
    expect(screen.getByText(/a screenshot won’t work/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Scan the gym/ })).toBeNull();
  });

  it('scanning the gym’s code checks me in', async () => {
    serve({ 'GET /checkins/mine/pass': pass({ selfCheckinEnabled: true }), 'POST /checkins/mine/self': { result: 'CHECKED_IN', branch: { id: 'b_and', name: 'Andheri' } } });
    member(<MemberCheckIn />);
    await scan('Scan the gym’s code', 'SKQ1.gym.code', 'Check in');
    expect(await screen.findByText('You’re checked in at Andheri'.replace('’', "'"))).toBeTruthy();
    expect(bodyOf('POST', '/checkins/mine/self')).toEqual({ code: 'SKQ1.gym.code' });
  });

  it('a second scan says I am already in', async () => {
    serve({ 'GET /checkins/mine/pass': pass({ selfCheckinEnabled: true }), 'POST /checkins/mine/self': { result: 'DUPLICATE', branch: { id: 'b_and', name: 'Andheri' } } });
    member(<MemberCheckIn />);
    await scan('Scan the gym’s code', 'SKQ1.gym.code', 'Check in');
    expect(await screen.findByText("You're already checked in at Andheri")).toBeTruthy();
  });

  it('a refusal lists the server’s reasons', async () => {
    serve({
      'GET /checkins/mine/pass': pass({ selfCheckinEnabled: true }),
      'POST /checkins/mine/self': () => { throw apiError(403, { error: 'Sign the waiver first.', code: 'not_eligible', result: 'REFUSED', reasons: [{ code: 'DOCUMENTS_PENDING', message: 'Sign the waiver first.' }] }); },
    });
    member(<MemberCheckIn />);
    await scan('Scan the gym’s code', 'SKQ1.gym.code', 'Check in');
    expect(await screen.findByText("You can't check in here")).toBeTruthy();
    expect(screen.getByText('Sign the waiver first.')).toBeTruthy();
  });

  it('another error (an expired or foreign code) is said in the server’s words', async () => {
    serve({
      'GET /checkins/mine/pass': pass({ selfCheckinEnabled: true }),
      'POST /checkins/mine/self': () => { throw apiError(403, { error: 'That code is for a different gym.', code: 'qr_other_gym' }); },
    });
    member(<MemberCheckIn />);
    await scan('Scan the gym’s code', 'SKQ1.gym.code', 'Check in');
    expect(await screen.findByText('That code is for a different gym.')).toBeTruthy();
  });

  it('someone who is not a member of the gym gets an explanation, not a code', async () => {
    serve({ 'GET /checkins/mine/pass': { enabled: false, reason: 'not_a_member' } });
    member(<MemberCheckIn />);
    expect(await screen.findByText('Check-in is not available yet')).toBeTruthy();
    expect(screen.queryByRole('img', { name: /Check-in code/ })).toBeNull();
  });
});

/* ─────────────── documents: required before check-in ─────────────── */

describe('document setting', () => {
  it('carries "must be signed before checking in" both ways', () => {
    expect(settingsBody({ ...emptySettings(), title: 'Waiver', requiredForCheckin: true }).requiredForCheckin).toBe(true);
    expect(settingsBody({ ...emptySettings(), title: 'Waiver' }).requiredForCheckin).toBe(false);
    expect(settingsFromDocument({ kind: 'WAIVER', title: 'W', requirement: 'ALL_MEMBERS', requiredForCheckin: true }).requiredForCheckin).toBe(true);
  });
});

/* ─────────────── audit fixes ─────────────── */

describe('today’s list layout (audit fix 4)', () => {
  it('long names truncate and the outcome chip never shrinks or spills', async () => {
    serve({ 'GET /checkins': desk({ recent: [{ id: 'e1', at: '2026-12-16T09:00:00Z', outcome: 'REFUSED', method: 'qr_staff_override', member: { id: 'c1', name: 'Anantharamakrishnan Venkatasubramanian Iyer' }, branch: { id: 'b_and', name: 'Andheri' }, reasons: [] }] }) });
    at(<QrCheckIn />);
    const row = (await screen.findByText('Refused')).closest('li');
    // The row is a grid item: without min-w-0 it grows to its no-wrap text and pushes the chip out.
    expect(row.className).toContain('min-w-0');
    expect(row.querySelector('.mp-row-main').className).toContain('min-w-0');
    expect(screen.getByText('Refused').closest('span.shrink-0')).toBeTruthy();
    expect(row.querySelector('.mp-row-title').className).toContain('truncate');
  });
});

describe('entrance screens (audit fix 3)', () => {
  const on = (extra = {}) => serve({ 'GET /checkins': desk({ selfCheckinEnabled: true }), 'GET /checkins/displays': { displays: [] }, ...extra });

  it('set up a screen for the chosen branch: the link is shown once, holds the key in the #fragment, and the list never shows it', async () => {
    let listed = [];
    on({
      'GET /checkins/displays': () => ({ displays: listed }),
      'POST /checkins/displays': () => {
        listed = [{ id: 'dsp_1', label: 'Front door', branch: { id: 'b_ban', name: 'Bandra' }, createdAt: '2026-12-16T09:00:00Z', lastSeenAt: null }];
        return { display: listed[0], key: 'SKD1.A.dsp_1.secretsecretsecretsecretsecretsecretsecret00' };
      },
    });
    at(<QrCheckIn />, STAFF, '/x?tab=entrance');
    fireEvent.change(await screen.findByLabelText('Branch'), { target: { value: 'b_ban' } });
    fireEvent.change(screen.getByLabelText('Screen name'), { target: { value: 'Front door' } });
    fireEvent.click(screen.getByRole('button', { name: 'Set up a screen at Bandra' }));
    const link = await screen.findByLabelText('Link for Front door');
    expect(link.value).toBe(`${window.location.origin}/entrance#key=${encodeURIComponent('SKD1.A.dsp_1.secretsecretsecretsecretsecretsecretsecret00')}`);
    expect(bodyOf('POST', '/checkins/displays')).toEqual({ branchId: 'b_ban', label: 'Front door' });
    expect(screen.getByText(/shown only once/)).toBeTruthy();
    // Listed by name and branch; no member names; no code fetched on this device.
    expect(await screen.findByText('Not opened yet', { exact: false })).toBeTruthy();
    expect(callsTo('GET', '/checkins/display-code')).toHaveLength(0);
    expect(screen.queryByText('QR check-ins today', { exact: false })).toBeNull();
  });

  it('switch a screen off after confirming', async () => {
    on({
      'GET /checkins/displays': { displays: [{ id: 'dsp_1', label: 'Front door', branch: { id: 'b_and', name: 'Andheri' }, createdAt: '2026-12-16T09:00:00Z', lastSeenAt: '2026-12-16T09:30:00Z' }] },
      'DELETE /checkins/displays/dsp_1': { revoked: true },
    });
    at(<QrCheckIn />, STAFF, '/x?tab=entrance');
    fireEvent.click(await screen.findByRole('button', { name: 'Switch off' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Switch off' }));
    await waitFor(() => expect(callsTo('DELETE', '/checkins/displays/dsp_1')).toHaveLength(1));
  });
});

describe('the entrance screen page (audit fix 3)', () => {
  const realFetch = globalThis.fetch;
  const KEY = 'SKD1.A.dsp_1.secretsecretsecretsecretsecretsecretsecret00';
  const reply = (status, body) => Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(body) });
  const open = (hash) => { window.history.replaceState(null, '', `/entrance${hash}`); return render(<EntranceDisplay />); };
  afterEachRestore();
  function afterEachRestore() { beforeEach(() => { globalThis.fetch = realFetch; window.history.replaceState(null, '', '/'); }); }

  it('sends only the display key (header, no cookies, never the portal API helper) and shows the code and the place', async () => {
    const f = vi.fn(() => reply(200, { token: 'SKQ1.gym.code', expiresAt: new Date(Date.now() + 45_000).toISOString(), refreshInSec: 15, gym: { name: 'Iron Den' }, branch: { name: 'Andheri' } }));
    globalThis.fetch = f;
    open(`#key=${encodeURIComponent(KEY)}`);
    expect(await screen.findByRole('img', { name: 'Entrance check-in code' })).toBeTruthy();
    expect(screen.getByTestId('entrance-place').textContent).toBe('Iron Den · Andheri');
    const [url, opts] = f.mock.calls[0];
    expect(url).toBe('/api/checkins/display/code');
    expect(opts.headers).toEqual({ 'X-Display-Key': KEY });
    expect(opts.credentials).toBe('omit');
    expect(apiMock).not.toHaveBeenCalled();
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    expect(screen.getByText(/does not open the door/)).toBeTruthy();
  });

  it('a missing, revoked or switched-off screen says so in words and shows no code', async () => {
    globalThis.fetch = vi.fn();
    const { unmount } = open('');
    expect(screen.getByRole('alert').textContent).toMatch(/not set up/);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    unmount();
    for (const [code, words] of [['display_revoked', /switched off by the gym/], ['self_checkin_disabled', /Self check-in is turned off/], ['display_invalid', /not set up/]]) {
      globalThis.fetch = vi.fn(() => reply(code === 'self_checkin_disabled' ? 409 : 401, { error: 'x', code }));
      const r = open(`#key=${encodeURIComponent(KEY)}`);
      expect((await screen.findByRole('alert')).textContent).toMatch(words);
      expect(screen.queryByRole('img', { name: 'Entrance check-in code' })).toBeNull();
      expect(screen.queryByText(/This code changes every 15 seconds/)).toBeNull();
      r.unmount();
    }
  });
});

describe('member pass after a failed refresh (audit fix 8)', () => {
  it('keeps the code until it expires, then takes it off the screen and offers to retry', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let n = 0;
      serve({ 'GET /checkins/mine/pass': () => { n += 1; if (n === 1) return pass({ expiresAt: new Date(Date.now() + 45_000).toISOString() }); throw apiError(429, { error: 'Too many requests.' }); } });
      member(<MemberCheckIn />);
      expect(await screen.findByRole('img', { name: 'Check-in code for Asha Rao' })).toBeTruthy();
      // The 30 s refresh fails: the old code is still valid for 15 s, so it stays.
      await vi.advanceTimersByTimeAsync(31_000);
      expect(screen.getByRole('img', { name: 'Check-in code for Asha Rao' })).toBeTruthy();
      // Past its expiry it is removed, never shown as if it still worked.
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await screen.findByTestId('pass-expired')).toBeTruthy();
      expect(screen.queryByRole('img', { name: 'Check-in code for Asha Rao' })).toBeNull();
      expect(screen.getByText(/couldn’t get a new code/)).toBeTruthy();
      // A failed refresh is retried sooner than every 30 s.
      expect(n).toBeGreaterThanOrEqual(3);
      // A good refresh brings a code back.
      serve({ 'GET /checkins/mine/pass': pass({ token: 'SKQ1.fresh', expiresAt: new Date(Date.now() + 45_000).toISOString() }) });
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByRole('img', { name: 'Check-in code for Asha Rao' })).toBeTruthy();
    } finally { vi.useRealTimers(); }
  });
});

describe('activity feed labels (audit fix 5)', () => {
  const ACTIONS = ['checkin.qr_admitted', 'checkin.qr_override', 'checkin.qr_denied', 'checkin.self_enabled', 'checkin.self_disabled',
    'checkin.display_created', 'checkin.display_revoked', 'document.created', 'document.updated', 'document.archived', 'document.restored',
    'document.version_drafted', 'document.draft_deleted', 'document.version_published', 'document.assigned', 'document.unassigned',
    'document.renewal_requested', 'document.signed', 'document.signature_revoked', 'class_type.created', 'class_type.updated',
    'class_type.archived', 'class_type.restored', 'class_schedule.created', 'class_schedule.updated', 'class_schedule.ended',
    'class_session.created', 'class_session.updated', 'class_session.cancelled', 'class.booking.created', 'class.booking.cancelled',
    'class.attendance.marked', 'branch.create', 'branch.update', 'branch.deactivate', 'branch.reactivate', 'member.home_branch',
    'member.home_branch.bulk', 'member.home_branch.requested', 'member.home_branch.request_cancelled',
    'member.home_branch.transfer_approved', 'member.home_branch.transfer_rejected', 'plan.branch_access', 'plan.branch_access.applied',
    'staff.branch_scope'];
  it('every gym-operations audit action reads as words, not its code', () => {
    for (const a of ACTIONS) {
      const t = actionText(a);
      expect(t, a).not.toBe(a.replace(/[._]/g, ' '));
      expect(t, a).not.toMatch(/[._]/);
    }
    expect(actionText('checkin.qr_override')).toMatch(/overriding/);
    expect(actionText('member.checked_in')).toBe('checked in'); // existing labels unchanged
  });
});

describe('document branch hint (audit fix 6)', () => {
  // Matches the server: who must sign is gym-wide, but a branch-tagged
  // document's booking / QR check-in gates apply at that branch only
  // (pendingGates; backend gymDocuments.test.js "gates ... by branch").
  it('says signing is gym-wide and that a branch limits the booking and QR check-in rules to that branch', () => {
    render(<SettingsFields f={{ ...emptySettings(), branchId: '' }} setF={() => {}} branches={[{ id: 'b_and', name: 'Andheri' }]} />);
    const hint = screen.getByText(/Who must sign is gym-wide/);
    expect(hint.textContent).toBe('Who must sign is gym-wide. If you pick a branch, the “before booking” and “before QR check-in” rules apply only at that branch.');
    expect(screen.queryByText(/arrive with multi-location/)).toBeNull();
    expect(screen.queryByText(/whichever branch a member visits/)).toBeNull();
  });
  it('shows no branch field (or hint) for a gym without branches', () => {
    render(<SettingsFields f={emptySettings()} setF={() => {}} branches={[]} />);
    expect(screen.queryByText(/Who must sign is gym-wide/)).toBeNull();
  });
});
