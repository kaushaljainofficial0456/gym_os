import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// Health declaration + gym documents (docs/GYM_OPERATIONS.md §14). The server
// enforces every permission; these tests check the screens ask only for what
// the user may see, never prefill or answer for the member at the desk, and
// show ONE "Before you train" sheet rather than competing pop-ups.
const apiMock = vi.fn();
const downloadMock = vi.fn();
vi.mock('../src/api.js', () => ({ api: (...a) => apiMock(...a), downloadFile: (...a) => downloadMock(...a) }));

const { PortalCtx, makePortal } = await import('../src/pages/manager/portal.jsx');
const { default: HealthModal, HealthChips } = await import('../src/pages/manager/HealthModal.jsx');
const { default: HealthDeclarationGate, stepsFor } = await import('../src/components/HealthDeclarationGate.jsx');
const { default: MemberDocumentsCard } = await import('../src/components/documents/MemberDocumentsCard.jsx');

/** Route api() calls by method + path. Unknown calls fail loudly. */
function serve(table) {
  apiMock.mockImplementation((path, opts = {}) => {
    const key = `${opts.method || 'GET'} ${path.split('?')[0]}`;
    const h = table[key];
    if (!h) return Promise.reject(new Error(`unexpected ${key}`));
    return Promise.resolve(typeof h === 'function' ? h(path, opts) : h);
  });
}
const calls = (method = 'GET') => apiMock.mock.calls.filter(([, o]) => (o?.method || 'GET') === method).map(([p]) => p);
const body = (path) => JSON.parse(apiMock.mock.calls.find(([p, o]) => p === path && o?.method === 'POST')[1].body);

const withPortal = (ui, { perms = [], settings = {}, role = 'MANAGER' } = {}) => render(
  <MemoryRouter>
    <PortalCtx.Provider value={makePortal({ role, permissions: perms, settings })}>{ui}</PortalCtx.Provider>
  </MemoryRouter>,
);

const QUESTIONS = [{ id: 'heart', text: 'Heart condition?' }, { id: 'joints', text: 'Joint problem?' }];
const FORM = { version: 'a1', questions: QUESTIONS, attestation: 'My answers are true.', validDays: 365 };
const answerAllNo = () => QUESTIONS.forEach((q) => fireEvent.click(screen.getAllByRole('radio', { name: 'No' })[QUESTIONS.indexOf(q)]));
const waiverDoc = (over = {}) => ({
  document: { id: 'gdoc_w', title: 'Liability waiver', kindLabel: 'Waiver', description: '' },
  version: { id: 'gdv_w1', versionNumber: 1, format: 'TEXT', bodyText: 'Train safely.', publishedAt: '2026-12-01T10:00:00Z' },
  consentText: 'I have read and agree to "Liability waiver" (version 1).',
  status: 'PENDING', reason: null, dueOn: null, signature: null, ...over,
});

const restore = [];
beforeEach(() => {
  apiMock.mockReset(); downloadMock.mockReset();
  try { sessionStorage.clear(); } catch { /* */ }
  const gc = HTMLCanvasElement.prototype.getContext;
  restore.push(() => { HTMLCanvasElement.prototype.getContext = gc; });
  HTMLCanvasElement.prototype.getContext = () => null; // jsdom has no canvas
});
afterEach(() => { while (restore.length) restore.pop()(); });

describe('health status chips', () => {
  it('show the status; the flag only when the server sent it', () => {
    const { rerender } = render(<HealthChips health={{ status: 'CURRENT' }} />);
    expect(screen.getByText('Health form current')).toBeTruthy();
    expect(screen.queryByText('Health flag')).toBeNull();
    rerender(<HealthChips health={{ status: 'DUE', flagged: true }} />);
    expect(screen.getByText('Health form due')).toBeTruthy();
    expect(screen.getByText('Health flag')).toBeTruthy();
    rerender(<HealthChips health={{ status: 'NONE' }} />);
    expect(screen.getByText('No health form')).toBeTruthy();
  });
});

describe('desk: health declaration (health.record)', () => {
  it('reads only the blank form, needs the member present, never prefills their name, sends memberPresent', async () => {
    serve({
      'GET /manager/members/c1/health/form': { member: { id: 'c1', name: 'Asha Rao' }, form: FORM, current: { status: 'NONE' } },
      'POST /manager/members/c1/health': { ok: true, health: { status: 'CURRENT' } },
    });
    const onSaved = vi.fn();
    withPortal(<HealthModal memberId="c1" mode="sign" onClose={() => {}} onSaved={onSaved} />, { perms: ['members.view', 'health.record'] });
    const hand = await screen.findByRole('button', { name: 'Hand the device over' });
    expect(hand.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('Asha Rao is here with me and will fill this in themselves.'));
    fireEvent.click(hand);
    const name = screen.getByLabelText('Type your full name to sign');
    expect(name.value).toBe('', 'the member types their own name');
    answerAllNo();
    fireEvent.click(screen.getByLabelText('I confirm the statements above'));
    fireEvent.change(name, { target: { value: 'Asha Rao' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign and save' }));
    expect(await screen.findByText(/health declaration is saved/)).toBeTruthy();
    expect(body('/manager/members/c1/health')).toMatchObject({ memberPresent: true, version: 'a1', signedName: 'Asha Rao', agree: true });
    expect(calls()).not.toContain('/manager/members/c1/health'), 'never the answers endpoint';
    expect(onSaved).toHaveBeenCalledWith('Health declaration saved');
    expect(screen.queryByText(/Next: sign/)).toBeNull(), 'no waiver linked: nothing to offer';
  });

  it('then offers the linked waiver, signed by the member at the desk through the documents system', async () => {
    serve({
      'GET /manager/members/c1/health/form': { member: { id: 'c1', name: 'Asha Rao' }, form: FORM, current: { status: 'DUE' } },
      'POST /manager/members/c1/health': { ok: true, health: { status: 'CURRENT' } },
      'GET /documents/clients/c1/gdoc_w/sign-in-person': waiverDoc({ consentText: 'I have read and agree to "Liability waiver" (version 1). I am signing in person on the gym’s device, and I typed my own name.' }),
      'POST /documents/clients/c1/gdoc_w/sign-in-person': { signatureId: 'sig_d', alreadySigned: false, ...waiverDoc({ status: 'SIGNED' }) },
    });
    const onSaved = vi.fn();
    withPortal(<HealthModal memberId="c1" mode="sign" onClose={() => {}} onSaved={onSaved} />,
      { perms: ['members.view', 'members.edit', 'health.record'], settings: { healthWaiver: { id: 'gdoc_w', title: 'Liability waiver' } } });
    fireEvent.click(await screen.findByLabelText('Asha Rao is here with me and will fill this in themselves.'));
    fireEvent.click(screen.getByRole('button', { name: 'Hand the device over' }));
    answerAllNo();
    fireEvent.click(screen.getByLabelText('I confirm the statements above'));
    fireEvent.change(screen.getByLabelText('Type your full name to sign'), { target: { value: 'Asha Rao' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign and save' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Next: sign Liability waiver' }));

    // The desk sign flow: confirm presence again, then the member reads and signs.
    fireEvent.click(await screen.findByLabelText('Asha Rao is here with me and will read and sign this themselves.'));
    fireEvent.click(screen.getByRole('button', { name: 'Hand the device over' }));
    await screen.findByLabelText('Liability waiver, full text');
    fireEvent.change(screen.getByPlaceholderText('Type your full name'), { target: { value: 'Asha Rao' } });
    fireEvent.click(screen.getByLabelText(/I am signing in person/));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sign document' }).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Sign document' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('Waiver signed at the desk'));
    expect(body('/documents/clients/c1/gdoc_w/sign-in-person')).toEqual({
      versionId: 'gdv_w1', signerName: 'Asha Rao', agree: true, signatureImage: null, memberPresent: true,
    });
  });
});

describe('health.view: the answers', () => {
  it('shows answers and what was confirmed; a legacy row shows the old waiver words as signed', async () => {
    serve({
      'GET /manager/members/c1/health': {
        member: { id: 'c1', name: 'Asha Rao' }, form: FORM, history: [{ legacy: true }],
        current: {
          status: 'CURRENT', flagged: true, signedAt: '2026-11-01T10:00:00Z', signedName: 'Asha Rao', source: 'MEMBER', legacy: true,
          expiresAt: '2027-11-01T10:00:00Z', formVersion: 'v1', legacyWaiverText: 'The old waiver words', attestationText: null,
          answers: [{ id: 'heart', text: 'Heart condition?', yes: false }, { id: 'joints', text: 'Joint problem?', yes: true }], details: 'Old knee injury',
        },
      },
    });
    withPortal(<HealthModal memberId="c1" mode="view" onClose={() => {}} />, { perms: ['members.view', 'health.view'] });
    expect(await screen.findByText('Old knee injury')).toBeTruthy();
    expect(screen.getByText('Health flag')).toBeTruthy();
    expect(screen.getByText('The old waiver words')).toBeTruthy();
    expect(screen.getByText(/Earlier combined form they signed \(v1\)/)).toBeTruthy();
    expect(calls()).toEqual(['/manager/members/c1/health']);
  });
});

describe('member: one "Before you train" sheet', () => {
  const renderGate = () => render(<MemoryRouter initialEntries={['/app/client']}><HealthDeclarationGate ready defaultName="Asha Rao" /></MemoryRouter>);

  it('steps come from the server answer', () => {
    expect(stepsFor({ showSheet: false, health: { asked: true, status: 'NONE' } })).toEqual([]);
    expect(stepsFor({ showSheet: true, health: { asked: true, status: 'DUE' }, waiver: { documentId: 'd', title: 'W', status: 'SIGNED' } }).map((s) => s.kind)).toEqual(['health']);
    expect(stepsFor({ showSheet: true, health: { asked: true, status: 'CURRENT' }, waiver: { documentId: 'd', title: 'W', status: 'PENDING' } }).map((s) => s.kind)).toEqual(['waiver']);
  });

  it('nothing to ask: no sheet, and no other request', async () => {
    serve({ 'GET /me/gym-requirements': { health: { asked: false, status: 'NONE' }, waiver: null, otherDocuments: 2, showSheet: false } });
    renderGate();
    await waitFor(() => expect(apiMock).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Before you train')).toBeNull();
  });

  it('health form then the linked waiver in ONE sheet; other documents are only a link', async () => {
    serve({
      'GET /me/gym-requirements': { health: { asked: true, status: 'NONE' }, waiver: { documentId: 'gdoc_w', title: 'Liability waiver', versionId: 'gdv_w1', status: 'PENDING' }, otherDocuments: 1, showSheet: true },
      'GET /me/health-declaration': { required: true, gym: 'Gym A', form: FORM, current: { status: 'NONE' } },
      'POST /me/health-declaration': { ok: true },
      'GET /documents/mine/gdoc_w': waiverDoc(),
      'POST /documents/mine/gdoc_w/sign': { signatureId: 'sig_m', alreadySigned: false, ...waiverDoc({ status: 'SIGNED' }) },
    });
    renderGate();
    expect(await screen.findByText('Step 1 of 2')).toBeTruthy();
    expect(screen.getAllByText('Before you train')).toHaveLength(1);
    await screen.findAllByRole('radio', { name: 'No' }); // the form is lazy-loaded
    answerAllNo();
    fireEvent.click(screen.getByLabelText('I confirm the statements above'));
    fireEvent.click(await screen.findByRole('button', { name: 'Submit' }));
    expect(await screen.findByText('Step 2 of 2')).toBeTruthy();
    expect(body('/me/health-declaration')).toMatchObject({ version: 'a1', signedName: 'Asha Rao', agree: true });

    await screen.findByLabelText('Liability waiver, full text');
    fireEvent.change(screen.getByPlaceholderText('Type your full name'), { target: { value: 'Asha Rao' } });
    fireEvent.click(screen.getByLabelText('I have read and agree to "Liability waiver" (version 1).'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sign document' }).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Sign document' }));
    expect(await screen.findByText('All done')).toBeTruthy();
    expect(body('/documents/mine/gdoc_w/sign')).toEqual({ versionId: 'gdv_w1', signerName: 'Asha Rao', agree: true, signatureImage: null });
    expect(screen.getByRole('link', { name: 'Open Documents' }).getAttribute('href')).toBe('/app/client/documents');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  it('"Later" hides it for the visit', async () => {
    serve({
      'GET /me/gym-requirements': { health: { asked: true, status: 'DUE' }, waiver: null, otherDocuments: 0, showSheet: true },
      'GET /me/health-declaration': { required: true, gym: 'Gym A', form: FORM, current: { status: 'DUE' } },
    });
    const { unmount } = renderGate();
    expect(await screen.findByText('Time to update your health form')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Later' }));
    await waitFor(() => expect(screen.queryByText('Time to update your health form')).toBeNull());
    unmount();
    apiMock.mockClear();
    renderGate();
    await new Promise((r) => setTimeout(r, 20));
    expect(apiMock).not.toHaveBeenCalled();
  });
});

describe('documents card: sign at the desk', () => {
  const card = {
    counts: { total: 2, SIGNED: 1 }, history: [],
    items: [
      { document: { id: 'gdoc_w', title: 'Liability waiver' }, status: 'PENDING', reason: null, signature: null },
      { document: { id: 'gdoc_c', title: 'Contract' }, status: 'SIGNED', reason: null, signature: { id: 's1', signedAt: '2026-12-01T10:00:00Z', expiresAt: null } },
    ],
  };
  it('is offered only with canDesk, and only for documents still to sign', async () => {
    serve({ 'GET /documents/clients/c1': card });
    const { unmount } = render(<MemoryRouter><MemberDocumentsCard clientId="c1" memberName="Asha Rao" canManage={false} /></MemoryRouter>);
    await screen.findByText('Contract');
    expect(screen.queryByRole('button', { name: 'Sign at the desk' })).toBeNull();
    unmount();
    render(<MemoryRouter><MemberDocumentsCard clientId="c1" memberName="Asha Rao" canManage={false} canDesk /></MemoryRouter>);
    await screen.findByText('Contract');
    expect(screen.getAllByRole('button', { name: 'Sign at the desk' })).toHaveLength(1);
  });
});
