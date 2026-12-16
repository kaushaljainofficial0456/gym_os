import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// Multi-location, staff screens. Every rule (who may edit which branch, the
// home-branch requirement, applying a plan rule to current members) is the
// server's; these tests check the screens show its answers faithfully, hide
// what a person cannot do, and send exactly what the API expects.
const apiMock = vi.fn();
vi.mock('../src/api.js', () => ({ api: (...a) => apiMock(...a), downloadFile: vi.fn() }));

const { PortalCtx, makePortal } = await import('../src/pages/manager/portal.jsx');
const { default: Branches } = await import('../src/pages/manager/Branches.jsx');
const { default: Plans } = await import('../src/pages/manager/Plans.jsx');
const { default: Staff } = await import('../src/pages/manager/Staff.jsx');
const { default: Members } = await import('../src/pages/manager/Members.jsx');
const { default: MemberBranchesCard } = await import('../src/components/branches/MemberBranchesCard.jsx');
const { default: SaleFields, emptySale, saleErrors, salePayload, saleTotals } = await import('../src/pages/manager/SaleFields.jsx');
const { SessionModal } = await import('../src/pages/manager/ClassForms.jsx');
const bits = await import('../src/pages/manager/branchBits.jsx');

const BRANCHES = [{ id: 'b_and', name: 'Andheri', status: 'ACTIVE' }, { id: 'b_ban', name: 'Bandra', status: 'ACTIVE' }, { id: 'b_old', name: 'Old Town', status: 'INACTIVE' }];
const ALL_PERMS = ['members.view', 'members.create', 'plans.manage', 'payments.record', 'branches.manage', 'branches.transfers', 'classes.manage', 'bookings.manage'];
const OWNER = { role: 'GYM_OWNER', permissions: ALL_PERMS, branches: BRANCHES, branchScope: null, today: '2026-12-14',
  catalogue: { permissions: [{ key: 'members.view', label: 'View members', group: 'Members' }] } };

function at(el, session = OWNER, url = '/x', path = '/x') {
  return render(
    <PortalCtx.Provider value={makePortal(session, vi.fn())}>
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path={path} element={el} />
          <Route path="*" element={<div data-testid="elsewhere" />} />
        </Routes>
      </MemoryRouter>
    </PortalCtx.Provider>,
  );
}

/** Route api() calls by method + path. Unknown calls fail the test loudly. */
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

const listOut = (over = {}) => ({
  branches: [
    { id: 'b_and', name: 'Andheri', address: '1 Link Rd', phone: null, timezone: null, status: 'ACTIVE', homeMembers: 12, upcomingSessions: 4, pendingTransfers: 1, canEdit: true },
    { id: 'b_ban', name: 'Bandra', address: null, phone: null, timezone: null, status: 'ACTIVE', homeMembers: 3, upcomingSessions: 0, pendingTransfers: 0, canEdit: true },
  ],
  unassignedMembers: 5, scope: null, canCreate: true, canTransfer: true, canSetPlanRules: true, ...over,
});

beforeEach(() => { apiMock.mockReset(); });

/* ─────────────── helpers ─────────────── */

describe('branch helpers', () => {
  it('say each rule in words; legacy (no rule) is every branch', () => {
    expect(bits.ruleText(OWNER, { access: 'ALL' })).toBe('Every branch');
    expect(bits.ruleText(OWNER, { rule: null })).toBe('Every branch');
    expect(bits.ruleText(OWNER, { access: 'HOME' })).toBe('Home branch only');
    expect(bits.ruleText(OWNER, { access: 'SELECTED', branchIds: ['b_ban', 'b_old'] })).toBe('Bandra, Old Town');
    expect(bits.ruleText(OWNER, { access: 'SELECTED', branchIds: [] })).toBe('No branch');
  });
  it('a home-branch plan needs a home branch only at a gym with open branches, for someone without one', () => {
    const home = { branchAccess: { access: 'HOME' } };
    expect(bits.needsHomeBranch(OWNER, home, null)).toBe(true);
    expect(bits.needsHomeBranch(OWNER, home, 'b_and')).toBe(false);
    expect(bits.needsHomeBranch({ ...OWNER, branches: [] }, home, null)).toBe(false);
    expect(bits.needsHomeBranch(OWNER, { branchAccess: { access: 'ALL' } }, null)).toBe(false);
  });
  it('class forms offer a scoped manager only their branches and no whole-gym choice', () => {
    expect(bits.classBranches({ branches: BRANCHES, branchScope: null })).toEqual({ branches: BRANCHES, wholeGym: true });
    expect(bits.classBranches({ branches: BRANCHES, branchScope: ['b_ban'] })).toEqual({ branches: [BRANCHES[1]], wholeGym: false });
  });
});

/* ─────────────── the Branches page ─────────────── */

describe('manager: branches', () => {
  it('is forbidden without a branch permission, and asks the server nothing', () => {
    at(<Branches />, { role: 'MANAGER', permissions: ['members.view'], branches: BRANCHES, branchScope: null });
    expect(screen.getByText(/don't have access to branches/i)).toBeTruthy();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('a gym with no branches is told it works as one location, and the owner can add one', async () => {
    serve({ 'GET /branches': listOut({ branches: [], unassignedMembers: 0 }), 'POST /branches': { branch: { id: 'b_new' } } });
    at(<Branches />, { ...OWNER, branches: [] });
    expect(await screen.findByText('Your gym is one location')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: /home branches/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add a branch' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name' }), { target: { value: ' Andheri ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save branch' }));
    await waitFor(() => expect(callsTo('POST', '/branches').length).toBe(1));
    expect(bodyOf('POST', '/branches')).toEqual({ name: 'Andheri', address: null, phone: null, timezone: null });
  });

  it('the owner: branches with their counts, members without a home branch, requests waiting', async () => {
    serve({ 'GET /branches': listOut() });
    at(<Branches />);
    expect(await screen.findByText('Andheri')).toBeTruthy();
    expect(screen.getByText('1 Link Rd')).toBeTruthy();
    expect(screen.getByText(/5 members have no home branch/)).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Change requests · 1' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Close' })).toHaveLength(2);
  });

  it('on a phone (headings hidden) every number says what it counts', async () => {
    serve({ 'GET /branches': listOut() });
    at(<Branches />);
    const andheri = (await screen.findByText('Andheri')).closest('tr');
    expect(andheri.textContent).toMatch(/12 home members/);
    expect(andheri.textContent).toMatch(/4 upcoming classes/);
    const bandra = screen.getByText('Bandra').closest('tr');
    expect(bandra.textContent).toMatch(/3 home members/);
    expect(bandra.textContent).toMatch(/0 upcoming classes/);
    // The words are for phones only (the table keeps its column headings on a computer).
    for (const el of andheri.querySelectorAll('td[data-ls="meta"] span')) expect(el.className).toContain('sm:hidden');
    expect(andheri.querySelector('td[data-ls="primary"]').textContent).toMatch(/Andheri/);
  });

  it('closing shows what it affects before anything is changed', async () => {
    serve({
      'GET /branches': listOut(),
      'GET /branches/b_and/impact': { homeMembers: 12, plansListing: 2, upcomingSessions: 4, upcomingBookings: 9, activeTimetables: 1, pendingTransfers: 1, scopedManagers: 0, lastOpenBranch: false },
      'POST /branches/b_and/status': { branch: { id: 'b_and', status: 'INACTIVE' }, changed: true },
    });
    at(<Branches />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Close' }))[0]);
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(/12 members have it as their home branch/)).toBeTruthy();
    expect(within(dialog).getByText(/2 plans include it/)).toBeTruthy();
    expect(within(dialog).getByText(/4 upcoming classes \(9 bookings\) stay on the timetable\. Nothing is cancelled/)).toBeTruthy();
    expect(callsTo('POST', '/branches/b_and/status')).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close branch' }));
    await waitFor(() => expect(bodyOf('POST', '/branches/b_and/status')).toEqual({ status: 'INACTIVE' }));
  });

  it('a manager with branches.manage edits only their branch, never its time zone; no add or close', async () => {
    const mgr = { role: 'MANAGER', permissions: ['branches.manage'], branches: BRANCHES, branchScope: ['b_ban'] };
    serve({
      'GET /branches': listOut({ canCreate: false, canTransfer: false, canSetPlanRules: false, scope: ['b_ban'], branches: listOut().branches.map((b) => ({ ...b, canEdit: b.id === 'b_ban' })) }),
      'PATCH /branches/b_ban': { branch: { id: 'b_ban' } },
    });
    at(<Branches />, mgr);
    await screen.findByText('Bandra');
    expect(screen.queryByRole('button', { name: 'Add a branch' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
    expect(screen.queryByRole('tab', { name: /home branches/i })).toBeNull();
    const edits = screen.getAllByRole('button', { name: 'Edit' });
    expect(edits).toHaveLength(1);
    fireEvent.click(edits[0]);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByText('Time zone')).toBeNull();
    fireEvent.change(within(dialog).getByRole('textbox', { name: /Address/ }), { target: { value: 'Hill Rd' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save branch' }));
    await waitFor(() => expect(bodyOf('PATCH', '/branches/b_ban')).toEqual({ name: 'Bandra', address: 'Hill Rd', phone: null }));
  });

  it('home branches: members on home-branch plans first; assigning sends the members and the branch', async () => {
    serve({
      'GET /branches': listOut(),
      'GET /branches/members/unassigned': { total: 2, members: [{ id: 'c1', name: 'Asha', email: 'a@x', phone: null, homePlan: true }, { id: 'c2', name: 'Ravi', email: 'r@x', phone: '98', homePlan: false }] },
      'POST /branches/members/home': { assigned: 2, skipped: 0 },
    });
    at(<Branches />, OWNER, '/x?tab=home');
    expect(await screen.findByText('Asha')).toBeTruthy();
    expect(screen.getByText((_, el) => el?.tagName === 'P' && /2 members have no home branch\. 1 of them is on a home-branch plan/.test(el.textContent))).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Home branch to give' }), { target: { value: 'b_ban' } });
    fireEvent.click(screen.getByRole('button', { name: 'Assign 2 members' }));
    await waitFor(() => expect(bodyOf('POST', '/branches/members/home')).toEqual({ branchId: 'b_ban', clientIds: ['c1', 'c2'] }));
  });

  it('change requests: approve with a note; a refusal from the server is shown', async () => {
    const req = { id: 'btr_1', clientId: 'c1', memberName: 'Asha', fromBranch: { id: 'b_and', name: 'Andheri' }, toBranch: { id: 'b_ban', name: 'Bandra' }, status: 'PENDING', reason: 'Moved', createdAt: '2026-12-10T10:00:00Z' };
    let fail = true;
    serve({
      'GET /branches': listOut(),
      'GET /branches/transfers': { requests: [req] },
      'POST /branches/transfers/btr_1/approve': () => { if (fail) { fail = false; throw apiError(403, { error: 'You can only do this for your branches.', code: 'branch_out_of_scope' }); } return { request: { ...req, status: 'APPROVED' } }; },
    });
    at(<Branches />, OWNER, '/x?tab=requests');
    expect(await screen.findByText(/Andheri →/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Welcome' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve' }));
    expect(await within(dialog).findByText('You can only do this for your branches.')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(callsTo('POST', '/branches/transfers/btr_1/approve')).toHaveLength(2));
    expect(bodyOf('POST', '/branches/transfers/btr_1/approve')).toEqual({ note: 'Welcome' });
  });
});

/* ─────────────── plans ─────────────── */

const plan = (id, name, branchAccess) => ({ id, name, description: null, price: 1000, durationCount: 1, durationUnit: 'month', durationLabel: '1 month', benefits: [], archived: false, branchAccess });

describe('manager: plan branch rules', () => {
  it('shows what each plan covers; only the owner can change it', async () => {
    serve({ 'GET /manager/plans': { plans: [plan('p1', 'Monthly', { access: 'ALL', configured: false, branchIds: [] }), plan('p2', 'Bandra only', { access: 'SELECTED', configured: true, branchIds: ['b_ban'] })] } });
    const { unmount } = at(<Plans />);
    expect(await screen.findByText('Every branch')).toBeTruthy();
    expect(screen.getByText('Bandra')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Branches' })).toHaveLength(2);
    unmount();
    at(<Plans />, { role: 'MANAGER', permissions: ['members.view', 'plans.manage'], branches: BRANCHES, branchScope: null });
    await screen.findAllByText('Every branch');
    expect(screen.queryByRole('button', { name: 'Branches' })).toBeNull();
  });

  it('a single-location gym sees no branch column at all', async () => {
    serve({ 'GET /manager/plans': { plans: [plan('p1', 'Monthly', { access: 'ALL', configured: false, branchIds: [] })] } });
    at(<Plans />, { ...OWNER, branches: [] });
    await screen.findByText('Monthly');
    expect(screen.queryByText('Every branch')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Branches' })).toBeNull();
  });

  it('saving applies to new sales; current members change only after "apply", with the count confirmed', async () => {
    let count = 7;
    serve({
      'GET /manager/plans': { plans: [plan('p1', 'Monthly', { access: 'ALL', configured: false, branchIds: [] })] },
      'PUT /branches/plans/p1/access': { rule: { access: 'SELECTED', branchIds: ['b_and'] }, preview: { affectedMembers: 7, affectedMemberships: 8 } },
      'POST /branches/plans/p1/access/apply': (_p, o) => {
        if (JSON.parse(o.body).confirmMembers !== count) throw apiError(409, { error: 'The number of members changed. Check it and confirm again.', code: 'preview_changed', affectedMembers: count, affectedMemberships: count });
        return { affectedMembers: count, affectedMemberships: count };
      },
    });
    at(<Plans />);
    fireEvent.click(await screen.findByRole('button', { name: 'Branches' }));
    let dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: /Chosen branches/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText('Choose at least one branch.')).toBeTruthy();
    expect(callsTo('PUT', '/branches/plans/p1/access')).toHaveLength(0);
    // Closed branches are not offered.
    expect(within(dialog).queryByRole('checkbox', { name: 'Old Town' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Andheri' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(bodyOf('PUT', '/branches/plans/p1/access')).toEqual({ access: 'SELECTED', branchIds: ['b_and'] }));
    dialog = await screen.findByRole('dialog', { name: 'Saved for new memberships' });
    expect(within(dialog).getByText('7 current members')).toBeTruthy();
    expect(within(dialog).getByText(/Their access stays as it is unless you apply/)).toBeTruthy();
    expect(callsTo('POST', '/branches/plans/p1/access/apply')).toHaveLength(0);
    count = 9; // someone renewed meanwhile
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply to 7 current members' }));
    expect(await within(dialog).findByRole('button', { name: 'Apply to 9 current members' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply to 9 current members' }));
    await waitFor(() => expect(callsTo('POST', '/branches/plans/p1/access/apply')).toHaveLength(2));
    expect(bodyOf('POST', '/branches/plans/p1/access/apply')).toEqual({ confirmMembers: 9 });
  });

  it('"keep current members as they are" applies nothing', async () => {
    serve({
      'GET /manager/plans': { plans: [plan('p1', 'Monthly', { access: 'ALL', configured: false, branchIds: [] })] },
      'PUT /branches/plans/p1/access': { rule: { access: 'HOME', branchIds: [] }, preview: { affectedMembers: 2, affectedMemberships: 2 } },
    });
    at(<Plans />);
    fireEvent.click(await screen.findByRole('button', { name: 'Branches' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: /Home branch only/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Keep current members as they are' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(callsTo('POST', '/branches/plans/p1/access/apply')).toHaveLength(0);
  });
});

/* ─────────────── selling at the desk ─────────────── */

describe('manager: home branch at the desk', () => {
  const HOME = plan('p_home', 'Home plan', { access: 'HOME', configured: true, branchIds: [] });
  function Form({ currentHomeId = null, session = OWNER }) {
    return (
      <PortalCtx.Provider value={makePortal(session, vi.fn())}>
        <SaleFields sale={{ ...emptySale('2026-12-14'), planId: 'p_home' }} set={vi.fn()} plans={[HOME]} plan={HOME} totals={saleTotals(emptySale('2026-12-14'), HOME)} canPay today="2026-12-14" currentHomeId={currentHomeId} />
      </PortalCtx.Provider>
    );
  }

  it('a home-branch plan asks for the home branch (open, in the seller\'s scope) and will not go without it', () => {
    render(<Form session={{ ...OWNER, role: 'MANAGER', branchScope: ['b_ban'] }} />);
    expect(screen.getByText('Covers: Home branch only')).toBeTruthy();
    const select = screen.getByRole('combobox', { name: /^Home branch/ });
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Choose a branch…', 'Bandra']);
    const sale = { ...emptySale('2026-12-14'), planId: 'p_home' };
    const totals = saleTotals(sale, HOME);
    expect(saleErrors(sale, HOME, totals, '2026-12-14', true).homeBranchId).toMatch(/home branch/);
    expect(saleErrors({ ...sale, homeBranchId: 'b_ban' }, HOME, totals, '2026-12-14', true).homeBranchId).toBeUndefined();
    expect(salePayload({ ...sale, homeBranchId: 'b_ban' }, totals).homeBranchId).toBe('b_ban');
    expect('homeBranchId' in salePayload(sale, totals)).toBe(false);
  });

  it('a member who has a home branch keeps it: shown, not editable from a sale', () => {
    render(<Form currentHomeId="b_and" />);
    expect(screen.getByText('Andheri')).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: /^Home branch/ })).toBeNull();
  });

  it('a gym without branches shows no branch field', () => {
    render(<Form session={{ ...OWNER, branches: [] }} />);
    expect(screen.queryByText(/Home branch/)).toBeNull();
    expect(screen.queryByText(/Covers:/)).toBeNull();
  });
});

/* ─────────────── a member's page, the member list, managers ─────────────── */

describe('manager: a member\'s branches', () => {
  const view = (over = {}) => ({
    hasBranches: true, homeBranch: { id: 'b_and', name: 'Andheri' },
    permitted: { valid: true, all: false, branches: [{ id: 'b_and', name: 'Andheri' }], homeMissing: false },
    branches: BRANCHES.slice(0, 2), pendingRequest: null, recentRequests: [],
    memberships: [{ membershipId: 's1', rule: 'HOME', legacy: false, all: false, homeMissing: false, branchIds: ['b_and'] }, { membershipId: 's0', rule: null, legacy: true, all: true, homeMissing: false, branchIds: [] }],
    canChangeHome: true, ...over,
  });
  const subs = [{ id: 's1', planName: 'Home plan', status: 'ACTIVE' }, { id: 's0', planName: 'Old monthly', status: 'EXPIRED' }];

  it('home branch, where they can train today and each current membership\'s rule; changing the home branch', async () => {
    serve({ 'GET /branches/members/c1': view(), 'PUT /branches/members/c1/home': { changed: true, homeBranch: { id: 'b_ban', name: 'Bandra' } } });
    const onChanged = vi.fn();
    at(<MemberBranchesCard clientId="c1" memberships={subs} onChanged={onChanged} />);
    expect(await screen.findByText('Home plan')).toBeTruthy();
    expect(screen.getByText('Home branch only · Andheri')).toBeTruthy();
    expect(screen.queryByText('Old monthly')).toBeNull(); // ended memberships are not listed
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'New home branch' }), { target: { value: 'b_ban' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(bodyOf('PUT', '/branches/members/c1/home')).toEqual({ branchId: 'b_ban' }));
    expect(onChanged).toHaveBeenCalledWith('Home branch saved');
  });

  it('without branches.transfers: no Change and no decision buttons; a home-branch plan without a home says why', async () => {
    serve({ 'GET /branches/members/c1': view({ canChangeHome: false, homeBranch: null, permitted: { valid: true, all: true, branches: [{ id: 'b_and', name: 'Andheri' }, { id: 'b_ban', name: 'Bandra' }], homeMissing: true }, pendingRequest: { id: 'btr_1', fromBranch: null, toBranch: { id: 'b_ban', name: 'Bandra' }, createdAt: '2026-12-10T10:00:00Z', reason: null } }) });
    at(<MemberBranchesCard clientId="c1" memberships={subs} />);
    // D5: every branch until a home branch is set, and staff are told why.
    expect(await screen.findByText('Every branch until a home branch is set (their plan covers the home branch)')).toBeTruthy();
    expect(screen.getByText(/as their home branch/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Change' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });
});

describe('manager: member list and managers', () => {
  it('the member list filters by home branch (or none)', async () => {
    serve({ 'GET /manager/plans': { plans: [] }, 'GET /manager/members': { members: [], total: 0, page: 1, pages: 1, counts: {} } });
    at(<Members />, OWNER, '/x?branch=none');
    const select = await screen.findByRole('combobox', { name: 'Home branch' });
    expect(select.value).toBe('none');
    expect(apiMock.mock.calls.some((c) => c[0] === '/manager/members?branch=none')).toBe(true);
    fireEvent.change(select, { target: { value: 'b_and' } });
    await waitFor(() => expect(apiMock.mock.calls.some((c) => c[0] === '/manager/members?branch=b_and')).toBe(true));
  });

  it('the owner limits a manager to some branches, or gives back all of them', async () => {
    const staff = [{ id: 'gm_1', name: 'Priya', email: 'p@x', phone: null, status: 'ACTIVE', accountSetUp: true, joinedAt: '2026-01-01', permissions: ['members.view'], branchIds: null }];
    serve({ 'GET /manager/staff': { staff, defaults: [] }, 'GET /manager/audit': { entries: [] }, 'PUT /branches/staff/gm_1/scope': { branchIds: ['b_ban'] } });
    at(<Staff />);
    expect(await screen.findByText(/All branches/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Branches' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: /Only these branches/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText('Choose at least one branch, or all branches.')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Bandra' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(bodyOf('PUT', '/branches/staff/gm_1/scope')).toEqual({ branchIds: ['b_ban'] }));
  });
});

/* ─────────────── classes ─────────────── */

describe('manager: classes at a scoped manager\'s branches', () => {
  it('the class form offers only their branches and no "main gym"', () => {
    render(
      <PortalCtx.Provider value={makePortal({ role: 'MANAGER', permissions: ['classes.manage'] }, vi.fn())}>
        <MemoryRouter>
          <SessionModal classTypes={[{ id: 't1', name: 'Spin', status: 'ACTIVE', defaultDurationMin: 45, defaultCapacity: 10 }]} coaches={[]}
            {...bits.classBranches({ branches: BRANCHES.slice(0, 2), branchScope: ['b_ban'] })} defaultDate="2026-12-15" onClose={vi.fn()} onDone={vi.fn()} />
        </MemoryRouter>
      </PortalCtx.Provider>,
    );
    const select = screen.getByRole('combobox', { name: 'Branch' });
    const options = within(select).getAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['Choose a branch', 'Bandra']);
    expect(options[0].disabled).toBe(true);
  });
});

/* ─────────────── member ─────────────── */

const { default: WhereYouTrain } = await import('../src/components/branches/WhereYouTrain.jsx');
const { default: MyClasses } = await import('../src/pages/client/Classes.jsx');

describe('member: where I can train', () => {
  const mine = (over = {}) => ({
    enabled: true, today: '2026-12-14', hasBranches: true, homeBranch: { id: 'b_and', name: 'Andheri' },
    permitted: { valid: true, all: false, branches: [{ id: 'b_and', name: 'Andheri' }], homeMissing: false },
    branches: [{ id: 'b_and', name: 'Andheri' }, { id: 'b_ban', name: 'Bandra' }], pendingRequest: null, recentRequests: [], ...over,
  });

  it('a gym with no branches (or no gym) shows nothing at all', async () => {
    serve({ 'GET /branches/mine': mine({ hasBranches: false, branches: [], homeBranch: null }) });
    const { container, unmount } = render(<MemoryRouter><WhereYouTrain /></MemoryRouter>);
    await waitFor(() => expect(apiMock).toHaveBeenCalled());
    expect(container.textContent).toBe('');
    unmount();
    serve({ 'GET /branches/mine': { enabled: false, reason: 'no_gym' } });
    const again = render(<MemoryRouter><WhereYouTrain /></MemoryRouter>);
    await waitFor(() => expect(apiMock).toHaveBeenCalledTimes(2));
    expect(again.container.textContent).toBe('');
  });

  it('shows the home branch and today\'s branches; asks to move (never moves directly) and can withdraw', async () => {
    let pending = null;
    serve({
      'GET /branches/mine': () => mine({ pendingRequest: pending }),
      'POST /branches/mine/transfer-requests': (_p, o) => { pending = { id: 'btr_1', fromBranch: { id: 'b_and', name: 'Andheri' }, toBranch: { id: 'b_ban', name: 'Bandra' }, createdAt: '2026-12-14T09:00:00Z', ...JSON.parse(o.body) }; return { request: pending }; },
      'POST /branches/mine/transfer-requests/btr_1/cancel': () => { pending = null; return { request: { id: 'btr_1', status: 'CANCELLED' } }; },
    });
    render(<MemoryRouter><WhereYouTrain /></MemoryRouter>);
    expect(await screen.findByText('Where you can train')).toBeTruthy();
    expect(screen.getAllByText('Andheri')).toHaveLength(2); // home, and today
    fireEvent.click(screen.getByRole('button', { name: 'Ask to change home branch' }));
    const select = screen.getByRole('combobox', { name: 'New home branch' });
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Choose a branch…', 'Bandra']);
    fireEvent.change(select, { target: { value: 'b_ban' } });
    fireEvent.change(screen.getByRole('textbox', { name: /Reason/ }), { target: { value: 'Closer to work' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    await waitFor(() => expect(bodyOf('POST', '/branches/mine/transfer-requests')).toEqual({ toBranchId: 'b_ban', reason: 'Closer to work' }));
    expect(await screen.findByText((_, el) => el?.tagName === 'SPAN' && el.textContent === 'You asked on 14 Dec 2026 to move to Bandra. Waiting for the gym.')).toBeTruthy();
    expect(apiMock.mock.calls.some((c) => c[0].includes('/home') && c[1]?.method === 'PUT')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(callsTo('POST', '/branches/mine/transfer-requests/btr_1/cancel')).toHaveLength(1));
    expect(await screen.findByRole('button', { name: 'Ask to change home branch' })).toBeTruthy();
  });

  it('a home-branch plan with no home branch says so; a decision is reported; a refusal is shown', async () => {
    serve({
      'GET /branches/mine': mine({ homeBranch: null, permitted: { valid: true, all: true, branches: [{ id: 'b_and', name: 'Andheri' }, { id: 'b_ban', name: 'Bandra' }], homeMissing: true },
        recentRequests: [{ id: 'btr_0', toBranch: { id: 'b_ban', name: 'Bandra' }, status: 'REJECTED', decisionNote: 'Bandra is full' }] }),
      'POST /branches/mine/transfer-requests': () => { throw apiError(409, { error: 'You already have a request waiting.', code: 'transfer_pending' }); },
    });
    render(<MemoryRouter><WhereYouTrain /></MemoryRouter>);
    expect(await screen.findByText(/Your plan is for your home branch, and you don’t have one yet, so you can use every branch until one is set/)).toBeTruthy();
    expect(screen.getByText('Every branch')).toBeTruthy(); // today
    // A member with no home branch asked for a first one, not a move.
    expect(screen.getByText(/Your request for Bandra as your home branch was not approved: “Bandra is full”/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ask for a home branch' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'New home branch' }), { target: { value: 'b_ban' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'You already have a request waiting.');
  });
});

describe('member: classes at branches', () => {
  const s = (over) => ({
    id: 'cls', classTypeId: 't1', name: 'Spin', color: '#2f6fed', kind: 'GROUP', trainerName: null, date: '2026-12-14', time: '18:00', durationMin: 45,
    capacity: 10, booked: 2, waitlisted: 0, spotsLeft: 8, waitlistCapacity: 0, status: 'SCHEDULED', myBooking: null, canBook: true, action: 'BOOK', blocked: null, ...over,
  });
  it('filters by branch, and a class at a branch the membership does not include says so and links to where I can train', async () => {
    serve({
      'GET /classes/mine/sessions': {
        enabled: true, from: '2026-12-14', to: '2026-12-27', today: '2026-12-14', classTypes: [{ id: 't1', name: 'Spin' }],
        branches: [{ id: 'b_and', name: 'Andheri' }, { id: 'b_ban', name: 'Bandra' }],
        sessions: [
          s({ id: 'c_and', branchId: 'b_and', branchName: 'Andheri' }),
          s({ id: 'c_ban', time: '19:00', branchId: 'b_ban', branchName: 'Bandra', canBook: false, action: null,
            blocked: { code: 'BRANCH_NOT_INCLUDED', message: 'The membership does not include Bandra. It covers Andheri.' } }),
        ],
      },
      'GET /classes/mine/bookings': { upcoming: [], history: [] },
    });
    render(<MemoryRouter><MyClasses /></MemoryRouter>);
    expect(await screen.findByText('The membership does not include Bandra. It covers Andheri.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'See where you can train' }).getAttribute('href')).toBe('/app/client/membership');
    expect(screen.getAllByRole('button', { name: /^Book Spin/ })).toHaveLength(1);
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by branch' }), { target: { value: 'b_and' } });
    expect(screen.queryByText(/does not include Bandra/)).toBeNull();
    expect(screen.getAllByRole('button', { name: /^Book Spin/ })).toHaveLength(1);
  });
});
