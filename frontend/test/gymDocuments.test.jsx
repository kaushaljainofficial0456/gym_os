import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// Waivers and contracts. Every status, count and permission comes from the
// server; these tests check the screens show it faithfully, hide what a
// read-only manager cannot do, and send exactly what the API expects.
const apiMock = vi.fn();
const downloadMock = vi.fn();
vi.mock('../src/api.js', () => ({ api: (...a) => apiMock(...a), downloadFile: (...a) => downloadMock(...a) }));

const { PortalCtx, makePortal } = await import('../src/pages/manager/portal.jsx');
const { default: ManagerDocuments } = await import('../src/pages/manager/Documents.jsx');
const { default: DocumentDetail } = await import('../src/pages/manager/DocumentDetail.jsx');
const { default: MemberDocumentsCard } = await import('../src/components/documents/MemberDocumentsCard.jsx');
const { default: MyDocuments } = await import('../src/pages/client/Documents.jsx');
const { default: DocumentSign } = await import('../src/pages/client/DocumentSign.jsx');
const { readPdf, fileNameFor, reasonText } = await import('../src/components/documents/docShared.jsx');

const COUNTS = { total: 3, SIGNED: 1, PENDING: 1, OUTDATED: 1, EXPIRED: 0 };

function route(path, url, el, perms) {
  const tree = (
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path={path} element={el} />
        <Route path="*" element={<div data-testid="elsewhere" />} />
      </Routes>
    </MemoryRouter>
  );
  return render(perms ? <PortalCtx.Provider value={makePortal({ role: 'MANAGER', permissions: perms })}>{tree}</PortalCtx.Provider> : tree);
}

/** Route api() calls by method + path. Unknown calls fail the test loudly. */
function serve(table) {
  apiMock.mockImplementation((path, opts = {}) => {
    const key = `${opts.method || 'GET'} ${path.split('?')[0]}`;
    const h = table[key];
    if (!h) return Promise.reject(new Error(`unexpected ${key}`));
    return Promise.resolve(typeof h === 'function' ? h(path, opts) : h);
  });
}

const docDetail = (over = {}) => ({
  id: 'gdoc_1', kind: 'WAIVER', kindLabel: 'Waiver', title: 'Liability waiver', description: '', status: 'ACTIVE',
  requirement: 'ASSIGNED', renewalMonths: null, branchId: null, branchName: null, currentVersionId: 'gdv_1',
  updatedAt: '2026-12-01T10:00:00Z', counts: COUNTS, assignedCount: 3,
  versions: [
    { id: 'gdv_2', versionNumber: 2, format: 'TEXT', status: 'DRAFT', requiresResign: true, changeNote: '', bodyText: 'Draft text', updatedAt: '2026-12-02T10:00:00Z', publishedAt: null, contentSha256: null },
    { id: 'gdv_1', versionNumber: 1, format: 'TEXT', status: 'PUBLISHED', requiresResign: true, changeNote: '', bodyText: 'Live text', updatedAt: '2026-12-01T10:00:00Z', publishedAt: '2026-12-01T10:00:00Z', contentSha256: 'ab'.repeat(32) },
  ],
  ...over,
});
const members = {
  counts: COUNTS, total: 3, document: {},
  items: [
    { clientId: 'c1', name: 'Asha Rao', email: 'a@x', status: 'SIGNED', reason: null, dueOn: null, overdue: false, signature: { id: 'sig_1', versionNumber: 1, signedAt: '2026-12-03T10:00:00Z', expiresAt: null } },
    { clientId: 'c2', name: 'Ben Das', email: 'b@x', status: 'PENDING', reason: null, dueOn: '2026-12-20', overdue: false, signature: null },
  ],
};

beforeEach(() => { apiMock.mockReset(); downloadMock.mockReset(); });

describe('manager: documents list', () => {
  it('is forbidden without a documents permission, and asks the server nothing', () => {
    route('/manager/documents', '/manager/documents', <ManagerDocuments />, ['members.view']);
    expect(screen.getByText("You don't have access to documents")).toBeTruthy();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('lists documents with signed counts; a read-only manager gets no create button', async () => {
    serve({
      'GET /documents': {
        canManage: false, branches: [],
        documents: [{ id: 'gdoc_1', title: 'Liability waiver', kindLabel: 'Waiver', status: 'ACTIVE', requirement: 'ALL_MEMBERS', counts: COUNTS, currentVersion: { versionNumber: 1, publishedAt: '2026-12-01T10:00:00Z' }, draftVersionNumber: null }],
      },
    });
    route('/manager/documents', '/manager/documents', <ManagerDocuments />, ['documents.view']);
    expect(await screen.findByText('Liability waiver')).toBeTruthy();
    expect(screen.getByText('1/3')).toBeTruthy();
    expect(screen.getByText('1 in use · 2 signatures outstanding')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New document' })).toBeNull();
  });

  it('creates a document: checks the form first, then posts the settings and content and opens it', async () => {
    serve({
      'GET /documents': { canManage: true, branches: [], documents: [] },
      'POST /documents': (p, o) => ({ id: 'gdoc_9', ...JSON.parse(o.body) }),
    });
    route('/manager/documents', '/manager/documents', <ManagerDocuments />, ['documents.manage']);
    fireEvent.click((await screen.findAllByRole('button', { name: 'New document' }))[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    expect(await screen.findByText('Give the document a title.')).toBeTruthy();
    expect(apiMock).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByPlaceholderText('e.g. Liability waiver'), { target: { value: 'House rules' } });
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    expect(await screen.findByText('Write the document text.')).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText('Write the full text members will read and accept.'), { target: { value: 'Re-rack your weights.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    await screen.findByTestId('elsewhere');
    const body = JSON.parse(apiMock.mock.calls.find((c) => c[1]?.method === 'POST')[1].body);
    expect(body).toEqual({
      kind: 'WAIVER', title: 'House rules', description: null, requirement: 'ALL_MEMBERS', renewalMonths: null, branchId: null,
      requiredForBooking: false, requiredForCheckin: false, content: { format: 'TEXT', bodyText: 'Re-rack your weights.' }, publish: true,
    });
  });
});

describe('manager: one document', () => {
  it('a read-only manager sees status and records but no way to change anything', async () => {
    serve({ 'GET /documents/gdoc_1': docDetail(), 'GET /documents/gdoc_1/members': members });
    route('/manager/documents/:id', '/manager/documents/gdoc_1', <DocumentDetail />, ['documents.view']);
    expect(await screen.findByText('Asha Rao')).toBeTruthy();
    expect(screen.getByText('1 of 3 signed · chosen members')).toBeTruthy();
    expect(screen.getByText(/Not signed yet\..*due 20 Dec 2026/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Assign members' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ask to sign again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Settings' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Record' })).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: 'Versions' }));
    expect(await screen.findByText('Version 2')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'New version' })).toBeNull();
  });

  it('filters by status and searches through the server', async () => {
    serve({ 'GET /documents/gdoc_1': docDetail(), 'GET /documents/gdoc_1/members': members });
    route('/manager/documents/:id', '/manager/documents/gdoc_1', <DocumentDetail />, ['documents.view']);
    await screen.findByText('Asha Rao');
    fireEvent.click(screen.getByRole('tab', { name: /Needs signature/ }));
    await waitFor(() => expect(apiMock.mock.calls.some(([p]) => p.includes('status=PENDING'))).toBe(true));
    fireEvent.change(screen.getByLabelText('Search members'), { target: { value: 'ben' } });
    await waitFor(() => expect(apiMock.mock.calls.some(([p]) => p.includes('q=ben') && p.includes('status=PENDING'))).toBe(true));
  });

  it('publishes a draft as a minor correction (no re-signing) only when chosen', async () => {
    serve({
      'GET /documents/gdoc_1': docDetail(), 'GET /documents/gdoc_1/members': members,
      'POST /documents/versions/gdv_2/publish': { ok: true },
    });
    route('/manager/documents/:id', '/manager/documents/gdoc_1', <DocumentDetail />, ['documents.view', 'documents.manage']);
    await screen.findByText('Asha Rao');
    expect(screen.getByRole('button', { name: 'Assign members' })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Versions' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Publish' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Minor correction' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith('/documents/versions/gdv_2/publish', expect.objectContaining({ method: 'POST' })));
    const call = apiMock.mock.calls.find(([p]) => p.endsWith('/publish'));
    expect(JSON.parse(call[1].body)).toEqual({ requiresResign: false });
  });

  it('assigns the chosen members with a due date', async () => {
    serve({
      'GET /documents/gdoc_1': docDetail(), 'GET /documents/gdoc_1/members': members,
      'GET /manager/members': { members: [{ id: 'c7', name: 'Chen Li', phone: '99' }, { id: 'c8', name: 'Dev P', phone: '98' }], total: 2 },
      'POST /documents/gdoc_1/assignments': { assigned: 1, alreadyAssigned: 0 },
    });
    route('/manager/documents/:id', '/manager/documents/gdoc_1', <DocumentDetail />, ['documents.manage', 'members.view']);
    fireEvent.click(await screen.findByRole('button', { name: 'Assign members' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Assign' }));
    expect(await within(dialog).findByText('Choose at least one member.')).toBeTruthy();
    fireEvent.click(await within(dialog).findByLabelText(/Chen Li/));
    fireEvent.change(dialog.querySelector('input[type="date"]'), { target: { value: '2026-12-31' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Assign' }));
    await waitFor(() => expect(apiMock.mock.calls.some(([p, o]) => p === '/documents/gdoc_1/assignments' && o?.method === 'POST')).toBe(true));
    const call = apiMock.mock.calls.find(([p, o]) => p === '/documents/gdoc_1/assignments' && o?.method === 'POST');
    expect(JSON.parse(call[1].body)).toEqual({ clientIds: ['c7'], dueOn: '2026-12-31' });
  });

  it('opens a signature record and revokes it only with a reason', async () => {
    serve({
      'GET /documents/gdoc_1': docDetail(), 'GET /documents/gdoc_1/members': members,
      'GET /documents/signatures/sig_1': {
        id: 'sig_1', status: 'VALID', signerName: 'Asha Rao', signedAt: '2026-12-03T10:00:00Z', consentText: 'I have read and agree.',
        document: { title: 'Liability waiver', kindLabel: 'Waiver' }, version: { versionNumber: 1 }, member: { name: 'Asha Rao', email: 'a@x' },
        integrity: { evidenceIntact: true, versionMatches: true }, contentSha256: 'ab'.repeat(32),
      },
      'POST /documents/signatures/sig_1/revoke': { ok: true },
    });
    route('/manager/documents/:id', '/manager/documents/gdoc_1', <DocumentDetail />, ['documents.manage']);
    fireEvent.click(await screen.findByRole('button', { name: 'Record' }));
    expect(await screen.findByText('Integrity check passed')).toBeTruthy();
    expect(screen.getByText('I have read and agree.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Download record (PDF)' }));
    expect(downloadMock).toHaveBeenCalledWith('/documents/signatures/sig_1/record.pdf', expect.stringMatching(/\.pdf$/));
    fireEvent.click(screen.getByRole('button', { name: 'Revoke signature' }));
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    expect(await screen.findByText('Say why the signature is being revoked.')).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('e.g. signed on behalf of someone else'), { target: { value: 'Signed by a parent' } });
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith('/documents/signatures/sig_1/revoke', { method: 'POST', body: JSON.stringify({ reason: 'Signed by a parent' }) }));
  });
});

describe("manager: a member's documents card", () => {
  it('shows each document the member must sign and their signing history', async () => {
    serve({
      'GET /documents/clients/c2': {
        counts: { total: 2, SIGNED: 1 },
        items: [
          { document: { id: 'gdoc_1', title: 'Liability waiver' }, status: 'OUTDATED', reason: 'new_version', dueOn: null, overdue: false, signature: { id: 'sig_old', signedAt: '2026-11-01T10:00:00Z' } },
          { document: { id: 'gdoc_2', title: 'House rules' }, status: 'SIGNED', reason: null, signature: { id: 'sig_2', signedAt: '2026-12-01T10:00:00Z', expiresAt: '2027-12-01' } },
        ],
        history: [{ id: 'sig_2', documentTitle: 'House rules', versionNumber: 1, status: 'VALID', signedAt: '2026-12-01T10:00:00Z' }],
      },
    });
    render(<MemoryRouter><MemberDocumentsCard clientId="c2" canManage={false} /></MemoryRouter>);
    expect(await screen.findByText('Liability waiver')).toBeTruthy();
    expect(screen.getByText('1 of 2 signed')).toBeTruthy();
    expect(screen.getByText('Sign again')).toBeTruthy();
    expect(screen.getByText('The document was updated and needs signing again.')).toBeTruthy();
    expect(screen.getByText(/renews 1 Dec 2027/)).toBeTruthy();
    expect(screen.getByText('Signing history (1)')).toBeTruthy();
  });
});

describe('member: my documents', () => {
  it('explains, rather than shows an empty list, when the member has no gym', async () => {
    serve({ 'GET /documents/mine': { enabled: false, reason: 'no_gym', items: [], history: [], needsAction: 0 } });
    route('/app/client/documents', '/app/client/documents', <MyDocuments />);
    expect(await screen.findByText('No gym documents')).toBeTruthy();
  });

  it('puts what needs signing first and lets the member download a signed copy', async () => {
    serve({
      'GET /documents/mine': {
        enabled: true, needsAction: 1,
        items: [
          { document: { id: 'gdoc_1', title: 'Liability waiver', kindLabel: 'Waiver' }, status: 'PENDING', reason: null, dueOn: '2026-12-20', overdue: false, signature: null },
          { document: { id: 'gdoc_2', title: 'House rules', kindLabel: 'Policy' }, status: 'SIGNED', reason: null, signature: { id: 'sig_2', signedAt: '2026-12-01T10:00:00Z' } },
        ],
        history: [{ id: 'sig_2', documentId: 'gdoc_2', documentTitle: 'House rules', versionNumber: 1, status: 'VALID', signedAt: '2026-12-01T10:00:00Z' }],
      },
    });
    downloadMock.mockResolvedValue();
    route('/app/client/documents', '/app/client/documents', <MyDocuments />);
    expect(await screen.findByText('1 to sign')).toBeTruthy();
    const toSign = screen.getByRole('region', { name: 'To sign' });
    expect(within(toSign).getByRole('link').getAttribute('href')).toBe('/app/client/documents/gdoc_1');
    expect(within(toSign).getByText(/Please sign by 20 Dec 2026/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Download copy' }));
    expect(downloadMock).toHaveBeenCalledWith('/documents/mine/signatures/sig_2/record.pdf', 'House-rules-v1-signed.pdf');
  });
});

describe('member: read and sign', () => {
  const textDoc = (over = {}) => ({
    document: { id: 'gdoc_1', title: 'Liability waiver', kindLabel: 'Waiver', description: '' },
    version: { id: 'gdv_1', versionNumber: 1, format: 'TEXT', bodyText: 'Train safely.', publishedAt: '2026-12-01T10:00:00Z' },
    consentText: 'I have read and agree to "Liability waiver" (version 1).',
    status: 'PENDING', reason: null, dueOn: null, signature: null, ...over,
  });
  const page = () => route('/app/client/documents/:documentId', '/app/client/documents/gdoc_1', <DocumentSign />);
  const signBtn = () => screen.getByRole('button', { name: 'Sign document' });
  const sizes = {};
  const restore = [];
  const fake = (proto, prop, get) => {
    const d = Object.getOwnPropertyDescriptor(proto, prop);
    restore.push(() => (d ? Object.defineProperty(proto, prop, d) : delete proto[prop]));
    Object.defineProperty(proto, prop, { configurable: true, get });
  };
  beforeEach(() => {
    sizes.scrollHeight = 0; sizes.clientHeight = 0;
    fake(HTMLElement.prototype, 'scrollHeight', () => sizes.scrollHeight);
    fake(HTMLElement.prototype, 'clientHeight', () => sizes.clientHeight);
    const gc = HTMLCanvasElement.prototype.getContext;
    restore.push(() => { HTMLCanvasElement.prototype.getContext = gc; });
    HTMLCanvasElement.prototype.getContext = () => null; // jsdom has no canvas
  });
  afterEach(() => { while (restore.length) restore.pop()(); });

  it('waits until a long document has been scrolled to the end, a name typed and the box ticked', async () => {
    sizes.scrollHeight = 1000; sizes.clientHeight = 200;
    serve({ 'GET /documents/mine/gdoc_1': textDoc(), 'POST /documents/mine/gdoc_1/sign': { signatureId: 'sig_9', alreadySigned: false, ...textDoc({ status: 'SIGNED', signature: { id: 'sig_9', signedAt: '2026-12-12T10:00:00Z' } }) } });
    page();
    const reader = await screen.findByLabelText('Liability waiver, full text');
    expect(screen.getByText('Scroll to the end of the document to continue.')).toBeTruthy();
    expect(signBtn().disabled).toBe(true);

    reader.scrollTop = 790;
    fireEvent.scroll(reader);
    await waitFor(() => expect(screen.queryByText('Scroll to the end of the document to continue.')).toBeNull());

    fireEvent.change(screen.getByPlaceholderText('Type your full name'), { target: { value: '  Asha Rao ' } });
    expect(signBtn().disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('I have read and agree to "Liability waiver" (version 1).'));
    expect(signBtn().disabled).toBe(false);
    fireEvent.click(signBtn());

    expect(await screen.findByText('Thank you, it is signed')).toBeTruthy();
    const call = apiMock.mock.calls.find(([, o]) => o?.method === 'POST');
    expect(call[0]).toBe('/documents/mine/gdoc_1/sign');
    expect(JSON.parse(call[1].body)).toEqual({ versionId: 'gdv_1', signerName: 'Asha Rao', agree: true, signatureImage: null });
    downloadMock.mockResolvedValue();
    fireEvent.click(screen.getByRole('button', { name: 'Download signed copy' }));
    expect(downloadMock).toHaveBeenCalledWith('/documents/mine/signatures/sig_9/record.pdf', 'Liability-waiver-v1-signed.pdf');
  });

  it('a short document that fits on screen counts as read at once', async () => {
    serve({ 'GET /documents/mine/gdoc_1': textDoc() });
    page();
    await screen.findByLabelText('Liability waiver, full text');
    await waitFor(() => expect(screen.queryByText('Scroll to the end of the document to continue.')).toBeNull());
  });

  it('when the gym publishes a new version mid-signing, loads it and starts again', async () => {
    let version = 1;
    serve({
      'GET /documents/mine/gdoc_1': () => (version === 1 ? textDoc() : textDoc({
        version: { id: 'gdv_2', versionNumber: 2, format: 'TEXT', bodyText: 'New rules.' },
        consentText: 'I have read and agree to "Liability waiver" (version 2).',
      })),
    });
    const base = apiMock.getMockImplementation();
    apiMock.mockImplementation((p, o = {}) => {
      if (o.method === 'POST') {
        version = 2;
        return Promise.reject(Object.assign(new Error('changed'), { status: 409, data: { error: 'This document was updated.', code: 'version_changed' } }));
      }
      return base(p, o);
    });
    page();
    await screen.findByText('Train safely.');
    fireEvent.change(screen.getByPlaceholderText('Type your full name'), { target: { value: 'Asha Rao' } });
    fireEvent.click(screen.getByLabelText(/version 1/));
    fireEvent.click(signBtn());
    expect(await screen.findByText('New rules.')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toMatch(/updated this document/);
    expect(screen.getByLabelText(/version 2/).checked).toBe(false);
    expect(screen.getByPlaceholderText('Type your full name').value).toBe('');
  });

  it('a PDF must be downloaded before the member can sign', async () => {
    serve({ 'GET /documents/mine/gdoc_1': textDoc({ version: { id: 'gdv_1', versionNumber: 1, format: 'PDF', fileName: 'waiver.pdf' } }) });
    downloadMock.mockResolvedValue();
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Download the PDF' }));
    await waitFor(() => expect(downloadMock).toHaveBeenCalledWith('/documents/mine/gdoc_1/file', 'waiver.pdf'));
    await waitFor(() => expect(screen.queryByText('Download and read the PDF to continue.')).toBeNull());
  });

  it('sends a drawn signature as a PNG', async () => {
    const ctx = { fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {} };
    HTMLCanvasElement.prototype.getContext = () => ctx;
    const toDataURL = HTMLCanvasElement.prototype.toDataURL;
    restore.push(() => { HTMLCanvasElement.prototype.toDataURL = toDataURL; });
    HTMLCanvasElement.prototype.toDataURL = () => 'data:image/png;base64,iVBORw0KGgo=';
    serve({ 'GET /documents/mine/gdoc_1': textDoc(), 'POST /documents/mine/gdoc_1/sign': { signatureId: 'sig_9', ...textDoc({ status: 'SIGNED', signature: { id: 'sig_9' } }) } });
    page();
    const pad = await screen.findByRole('img', { name: /Signature pad/ });
    fireEvent.pointerDown(pad, { clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(pad, { clientX: 40, clientY: 20, pointerId: 1 });
    fireEvent.pointerUp(pad, { pointerId: 1 });
    fireEvent.change(screen.getByPlaceholderText('Type your full name'), { target: { value: 'Asha Rao' } });
    fireEvent.click(screen.getByLabelText(/I have read and agree/));
    fireEvent.click(signBtn());
    await screen.findByText('Thank you, it is signed');
    const call = apiMock.mock.calls.find(([, o]) => o?.method === 'POST');
    expect(JSON.parse(call[1].body).signatureImage).toBe('data:image/png;base64,iVBORw0KGgo=');
  });

  it('an already-signed document shows the record instead of the form', async () => {
    serve({ 'GET /documents/mine/gdoc_1': textDoc({ status: 'SIGNED', signature: { id: 'sig_1', signedAt: '2026-12-01T10:00:00Z', expiresAt: null } }) });
    page();
    expect(await screen.findByText(/You signed this on 1 Dec 2026/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sign document' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Download signed copy' })).toBeTruthy();
  });

  it('a document that does not apply reads as not available', async () => {
    apiMock.mockRejectedValue(Object.assign(new Error('Document not found.'), { status: 404 }));
    page();
    expect(await screen.findByText('Document not available')).toBeTruthy();
  });
});

describe('document helpers', () => {
  it('refuses non-PDFs and files over 3 MB before uploading', async () => {
    await expect(readPdf(new File(['x'], 'a.png', { type: 'image/png' }))).rejects.toThrow('Only PDF files');
    await expect(readPdf({ type: 'application/pdf', size: 3 * 1024 * 1024 + 1 })).rejects.toThrow('larger than 3 MB');
    const url = await readPdf(new File(['%PDF-1.4'], 'a.pdf', { type: 'application/pdf' }));
    expect(url.startsWith('data:application/pdf;base64,')).toBe(true);
  });
  it('makes safe download names and explains statuses', () => {
    expect(fileNameFor('Liability waiver / 2026', 'v1')).toBe('Liability-waiver-2026-v1.pdf');
    expect(reasonText('OUTDATED', 'renewal_requested')).toBe('The gym asked for this to be signed again.');
    expect(reasonText('SIGNED')).toBe('');
  });
});
