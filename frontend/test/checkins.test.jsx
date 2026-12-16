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
const { settingsBody, settingsFromDocument, emptySettings } = await import('../src/components/documents/DocumentForms.jsx');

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

  it('when on, shows a code for the chosen branch and never claims to open a door', async () => {
    serve({
      'GET /checkins': desk({ selfCheckinEnabled: true }),
      'GET /checkins/display-code': { token: 'SKQ1.gym.code', expiresAt: '2026-12-16T10:00:45Z', refreshInSec: 15, branch: { id: 'b_and', name: 'Andheri' } },
    });
    at(<QrCheckIn />, STAFF, '/x?tab=entrance');
    expect(await screen.findByRole('img', { name: 'Entrance check-in code' })).toBeTruthy();
    expect(callsTo('GET', '/checkins/display-code')[0][0]).toBe('/checkins/display-code?branchId=b_and');
    expect(screen.getByText(/It does not open the door/)).toBeTruthy();
  });
});

/* ─────────────── member ─────────────── */

const pass = (over = {}) => ({
  enabled: true, member: { name: 'Asha Rao' }, token: 'SKQ1.member.pass', expiresAt: '2026-12-16T10:00:45Z', refreshInSec: 30,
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
