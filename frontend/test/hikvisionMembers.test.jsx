import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// Mapping members without a login, and the Employee No. step of the member
// import. Only the API is mocked: checked is what is offered and what is sent.
const apiMock = vi.fn();
vi.mock('../src/api.js', () => ({ api: (...args) => apiMock(...args), downloadFile: vi.fn() }));
vi.mock('../src/pages/manager/portal.jsx', async (orig) => ({ ...(await orig()), usePortal: () => ({ can: () => true }) }));
const { default: ImportMembers } = await import('../src/pages/manager/ImportMembers.jsx');
const posts = (path) => apiMock.mock.calls.filter(([p, o]) => p === path && o?.method === 'POST').map(([, o]) => (o.body ? JSON.parse(o.body) : null));

describe('member import: Employee No.', () => {
  beforeEach(() => { apiMock.mockReset(); });
  const importApi = (connections) => apiMock.mockImplementation(async (path) => {
    if (path === '/manager/onboarding/imports') return { imports: [] };
    if (path === '/manager/onboarding/imports/manual') return { batchId: 'b1', headers: ['name', 'phone', 'employeeNo'], totalRows: 1, suggestedMapping: { name: 'name', phone: 'phone', employeeNo: 'employeeNo' } };
    if (path === '/manager/onboarding/fields') return { fields: [{ key: 'name', label: 'Full name' }, { key: 'phone', label: 'Phone' }, { key: 'employeeNo', label: 'Employee No.' }], hikvisionConnections: connections };
    if (path === '/manager/plans') return { plans: [] };
    if (path.endsWith('/validate')) return { counts: {} };
    return new Promise(() => {});
  });
  const toMapping = async () => {
    render(<MemoryRouter><ImportMembers /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('tab', { name: 'Type them in' }));
    fireEvent.change(screen.getByLabelText('Full name, row 1'), { target: { value: 'Riya' } });
    fireEvent.change(screen.getByLabelText('Employee No. on the machine, row 1'), { target: { value: '2001' } });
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
  it('shows what the check found, and imports it', async () => {
    importApi([]);
    const base = apiMock.getMockImplementation();
    let done = false;
    const row = () => ({ row: 1, status: done ? 'IMPORTED' : 'READY', raw: ['Riya'], member: { name: 'Riya', phone: '9000000001', employeeNo: '2001' }, issues: [] });
    apiMock.mockImplementation(async (path, o) => {
      if (path.startsWith('/manager/onboarding/imports/b1?')) {
        return { batch: { id: 'b1', status: done ? 'IMPORTED' : 'VALIDATED', headers: ['name'], mapping: {}, options: {}, counts: { withEmployeeNo: 1 } }, byStatus: done ? { IMPORTED: 1 } : { READY: 1 }, rows: [row()], page: 1, pageSize: 25, total: 1 };
      }
      if (path === '/manager/onboarding/imports/b1/import') { done = true; return { done: true, counts: { IMPORTED: 1 } }; }
      return base(path, o);
    });
    await toMapping();
    fireEvent.click(screen.getByRole('button', { name: 'Check the list' }));
    expect(await screen.findByText('Ready to add')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Import 1 member' }));
    expect(await screen.findByText('1 members added')).toBeTruthy();
  });
  it('says the numbers are kept when no terminal is connected', async () => {
    importApi([]);
    await toMapping();
    expect(screen.getByText(/No fingerprint, face or card machine is connected yet/)).toBeTruthy();
  });
});
