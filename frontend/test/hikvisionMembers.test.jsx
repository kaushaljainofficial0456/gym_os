import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// Mapping members without a login, and the Employee No. step of the member
// import. Only the API is mocked: checked is what is offered and what is sent.
const apiMock = vi.fn();
vi.mock('../src/api.js', () => ({ api: (...args) => apiMock(...args), downloadFile: vi.fn() }));
vi.mock('../src/pages/manager/portal.jsx', async (orig) => ({ ...(await orig()), usePortal: () => ({ can: () => true }) }));
const { default: MembersPanel, candidatesFor } = await import('../src/components/access/MembersPanel.jsx');
const { default: ImportMembers } = await import('../src/pages/manager/ImportMembers.jsx');

const HIK = { id: 'p-hik', name: 'Reception terminal', status: 'ACTIVE', usesConnector: true, capabilities: {} };
const ESSL = { id: 'p-essl', name: 'eSSL gate', status: 'ACTIVE', usesConnector: false, capabilities: {} };
const UNMAPPED = [
  { id: 'u1', name: 'Asha Rao', role: 'CLIENT' },
  { id: 'c9', clientId: 'c9', name: 'Nisha Imported', role: 'CLIENT', noLogin: true },
];
const MAPPINGS = [{ id: 'm1', userId: 'u2', clientId: 'c2', userName: 'Vikram Jain', providerId: 'p-essl', providerName: 'eSSL gate', externalUserId: '1001', accessStatus: 'NOT_SUPPORTED' }];
const posts = (path) => apiMock.mock.calls.filter(([p, o]) => p === path && o?.method === 'POST').map(([, o]) => (o.body ? JSON.parse(o.body) : null));

function panel({ providers = [HIK, ESSL], pending = 0, mapImported = [] } = {}) {
  apiMock.mockImplementation(async (path, opts = {}) => {
    if (path === '/admin/access/providers') return { providers };
    if (path === '/admin/access/mappings' && opts.method !== 'POST') return { mappings: MAPPINGS, unmapped: UNMAPPED, importedNumbersPending: pending };
    if (path === '/admin/access/mappings') return { ok: true };
    if (path === '/admin/access/providers/p-hik/map-imported') return mapImported.shift();
    throw new Error(`unexpected ${path}`);
  });
}

describe('who can be mapped where', () => {
  const data = { unmapped: UNMAPPED, mappings: MAPPINGS };
  it('members without a login are offered on Hikvision only', () => {
    expect(candidatesFor(ESSL, data).map((p) => p.name)).toEqual(['Asha Rao']);
    expect(candidatesFor(null, data).map((p) => p.name)).toEqual(['Asha Rao']);
  });
  it('someone mapped on eSSL can also get their Hikvision number, but only once', () => {
    expect(candidatesFor(HIK, data).map((p) => p.name)).toEqual(['Asha Rao', 'Nisha Imported', 'Vikram Jain']);
    const mappedHere = [...MAPPINGS, { ...MAPPINGS[0], id: 'm2', providerId: 'p-hik' }];
    expect(candidatesFor(HIK, { unmapped: UNMAPPED, mappings: mappedHere }).map((p) => p.name)).toEqual(['Asha Rao', 'Nisha Imported']);
  });
});

describe('Members panel', () => {
  beforeEach(() => { apiMock.mockReset(); });

  it('maps an imported member by their member record', async () => {
    panel();
    render(<MembersPanel onToast={() => {}} canManage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Map a member' }));
    fireEvent.change(screen.getByDisplayValue('Asha Rao'), { target: { value: 'c9' } });
    fireEvent.change(screen.getByPlaceholderText('1001'), { target: { value: ' 2001 ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Map member' }));
    await waitFor(() => expect(posts('/admin/access/mappings')).toEqual([{ clientId: 'c9', externalUserId: '2001', providerId: 'p-hik' }]));
  });

  it('an eSSL-only gym sees the form it always had', async () => {
    panel({ providers: [ESSL] });
    render(<MembersPanel onToast={() => {}} canManage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Map a member' }));
    expect(screen.queryByRole('option', { name: /no login yet/ })).toBeNull();
    fireEvent.change(screen.getByPlaceholderText('GYM-0042'), { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Map member' }));
    await waitFor(() => expect(posts('/admin/access/mappings')).toEqual([{ userId: 'u1', externalUserId: '7', providerId: 'p-essl' }]));
  });

  it('maps the imported Employee Nos. in as many steps as it takes, and names a clash', async () => {
    const toast = vi.fn();
    panel({ pending: 203, mapImported: [
      { mapped: 200, remaining: 2, conflicts: [] },
      { mapped: 2, remaining: 0, conflicts: [{ name: 'Isha Bose', employeeNo: '3002', heldBy: 'Asha Rao' }] },
    ] });
    render(<MembersPanel onToast={toast} canManage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Map them on Reception terminal' }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(posts('/admin/access/providers/p-hik/map-imported')).toHaveLength(2);
    expect(toast.mock.calls[0][0]).toMatch(/^202 members mapped\. 1 not mapped: Employee No\. 3002 \(Isha Bose\) already belongs to Asha Rao/);
  });
});

describe('member import: Employee No.', () => {
  beforeEach(() => { apiMock.mockReset(); });
  const importApi = (connections) => apiMock.mockImplementation(async (path) => {
    if (path === '/manager/onboarding/imports') return { imports: [] };
    if (path === '/manager/onboarding/imports/manual') return { batchId: 'b1', headers: ['name', 'phone', 'employeeNo'], totalRows: 1, suggestedMapping: { name: 'name', phone: 'phone', employeeNo: 'employeeNo' } };
    if (path === '/manager/onboarding/fields') return { fields: [{ key: 'name', label: 'Full name' }, { key: 'phone', label: 'Phone' }, { key: 'employeeNo', label: 'Hikvision Employee No.' }], hikvisionConnections: connections };
    if (path === '/manager/plans') return { plans: [] };
    if (path.endsWith('/validate')) return { counts: {} };
    return new Promise(() => {});
  });
  const toMapping = async () => {
    render(<MemoryRouter><ImportMembers /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('tab', { name: 'Type them in' }));
    fireEvent.change(screen.getByLabelText('Full name, row 1'), { target: { value: 'Riya' } });
    fireEvent.change(screen.getByLabelText('Hikvision Employee No., row 1'), { target: { value: '2001' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next: check them' }));
    await screen.findByText('Which column has what?');
  };

  it('can be typed in, and goes to the only terminal without asking', async () => {
    importApi([{ id: 'p-hik', name: 'Reception terminal' }]);
    await toMapping();
    expect(posts('/manager/onboarding/imports/manual')[0].rows[0].employeeNo).toBe('2001');
    expect(screen.getByText(/linked to the member on Reception terminal/)).toBeTruthy();
    expect(screen.queryByText('Employee Nos. are from')).toBeNull();
  });
  it('asks which terminal when there are two', async () => {
    importApi([{ id: 'p-hik', name: 'Reception terminal' }, { id: 'p-2', name: 'Second floor' }]);
    await toMapping();
    fireEvent.change(screen.getByLabelText('Employee Nos. are from'), { target: { value: 'p-2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check the list' }));
    await waitFor(() => expect(posts('/manager/onboarding/imports/b1/validate')[0].options.accessProviderId).toBe('p-2'));
  });
  it('says the numbers are kept when no terminal is connected', async () => {
    importApi([]);
    await toMapping();
    expect(screen.getByText(/No Hikvision terminal is connected yet/)).toBeTruthy();
  });
});
