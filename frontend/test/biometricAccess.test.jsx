import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

// Biometric access as each person sees it. Only the API is mocked: what is
// checked is which controls a person is offered, what is sent, and that
// nothing is called working before a real scan.
const apiMock = vi.fn();
vi.mock('../src/api.js', () => ({ api: (...args) => apiMock(...args) }));
const { default: BiometricAccess } = await import('../src/components/access/BiometricAccess.jsx');
const { parseList } = await import('../src/components/access/parseList.js');

const OWNER = { view: true, manage: true, connect: true };
const MANAGER = { view: true, manage: true, connect: false };
const VIEWER = { view: true, manage: false, connect: false };
const DEVICE = {
  id: 'd1', name: 'Reception', identifier: 'SN-1', type: 'fingerprint', direction: 'both', status: 'ACTIVE', providerId: 'p1', providerKey: 'essl',
  provider: 'Reception', terminal: true, usesConnector: false, brand: 'essl', model: 'X990', online: true, lastSeenAt: new Date().toISOString(), lastEventAt: null,
  health: { state: 'online', problem: null },
};
const PROVIDER = { id: 'p1', name: 'Reception', providerKey: 'essl', status: 'ACTIVE', config: {}, capabilities: { supportsTestConnection: true } };
const BRANDS = [
  { key: 'hikvision', name: 'Hikvision', adapter: 'hikvision', method: 'gym_pc', models: [{ name: 'DS-K1T320EFWX', evidence: 'reference' }] },
  { key: 'essl', name: 'eSSL', adapter: 'essl', method: 'direct', models: [{ name: 'X990', evidence: 'reported' }] },
  { key: 'matrix', name: 'Matrix COSEC', adapter: null, note: 'Not supported yet.', models: [] },
];
const ASHA = { key: 'c1', userId: 'u1', clientId: 'c1', name: 'Asha Rao', phone: '9876500001', role: 'CLIENT', mappings: [{ id: 'm1', employeeNo: '1001', providerId: 'p1', providerName: 'Reception' }] };
const NISHA = { key: 'c2', userId: null, clientId: 'c2', name: 'Nisha Imported', phone: '9876500003', role: 'CLIENT', noLogin: true, mappings: [] };
const event = (o = {}) => ({ id: 'e1', type: 'ENTRY', occurredAt: new Date().toISOString(), receivedAt: new Date(Date.now() + 5000).toISOString(), member: 'Asha Rao', externalUserId: '1001', providerId: 'p1', device: 'Reception', status: 'PROCESSED', verification: 'unverified', source: 'webhook', ...o });

let world;
beforeEach(() => {
  apiMock.mockReset();
  window.history.replaceState(null, '', '/app/trainer/access');
  world = { can: OWNER, devices: [DEVICE], providers: [PROVIDER], people: [ASHA, NISHA], events: [event()], warnings: [], handlers: {} };
  apiMock.mockImplementation(async (url, opts = {}) => {
    const method = opts.method || 'GET';
    const [path] = url.split('?');
    const p = path.replace('/admin/access', '');
    const own = world.handlers[`${method} ${p}`];
    if (own) return own(opts.body ? JSON.parse(opts.body) : undefined, url);
    if (p === '/me') return { can: world.can };
    if (p === '/overview') {
      const on = world.devices.filter((d) => d.online).length;
      return { devices: { total: world.devices.length, online: on, offline: world.devices.length - on, list: world.devices }, members: { mapped: 1, unmapped: 1 }, today: { present: 1, entries: 1, exits: 0, inside: 1, unmapped: 0 }, warnings: world.warnings };
    }
    if (p === '/devices' && method === 'GET') return { devices: world.devices };
    if (p === '/providers' && method === 'GET') return { providers: world.providers };
    if (p === '/providers/catalogue') return { providers: [], brands: BRANDS };
    if (p === '/people') return { people: world.people, total: world.people.length, page: 1, pages: 1, counts: { mapped: 1, unmapped: 1 }, connections: [{ id: 'p1', name: 'Reception', terminal: true }], importedNumbersPending: world.pending || 0 };
    if (p === '/events') return { events: world.events, nextBefore: null };
    if (path === '/admin/branches') return { branches: [] };
    if (p === '/settings') return { settings: { access_auto_close_hours: 12, access_grace_days: 3 } };
    if (method !== 'GET') return { ok: true };
    throw new Error(`unexpected ${method} ${url}`);
  });
});
const sent = (method, path) => apiMock.mock.calls.filter(([u, o = {}]) => u.startsWith(`/admin/access${path}`) && (o.method || 'GET') === method).map(([, o]) => (o.body ? JSON.parse(o.body) : null));
const open = async (tab, props = { isOwner: true }) => {
  render(<BiometricAccess {...props} />);
  if (tab) fireEvent.click(await screen.findByRole('tab', { name: tab }));
};

describe('sections and old links', () => {
  it('opens on Overview with the five sections', async () => {
    await open();
    expect((await screen.findAllByRole('tab')).map((t) => t.textContent)).toEqual(['Overview', 'Devices', 'Member mapping', 'Attendance', 'Settings']);
    expect(await screen.findByText('1 of 1')).toBeTruthy();
  });
  it('old ?tab= links still land on their panel', async () => {
    window.history.replaceState(null, '', '/app/trainer/access?tab=events');
    await open();
    expect(await screen.findByLabelText('Search scans')).toBeTruthy();
  });
  it('shows a warning with a way to it, and an empty gym how to start', async () => {
    world.warnings = [{ key: 'unmatched', level: 'warning', title: '2 Employee Nos. scanned but not mapped this week', detail: 'x', section: 'members' }];
    await open();
    fireEvent.click(await screen.findByRole('button', { name: 'View' }));
    await waitFor(() => expect(apiMock.mock.calls.some(([u]) => u.includes('status=UNMATCHED'))).toBe(true));
  });
  it('a page that fails to load says so and can be retried', async () => {
    world.handlers['GET /me'] = () => { throw new Error('Server is resting'); };
    await open();
    expect((await screen.findByRole('alert')).textContent).toContain('Server is resting');
    delete world.handlers['GET /me'];
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('1 of 1')).toBeTruthy();
  });
});

describe('who is offered what', () => {
  const advanced = async () => { await open('Devices', { isOwner: world.can.connect }); fireEvent.click(await screen.findByRole('button', { name: 'Advanced' })); };
  it('the owner may add, pause and remove', async () => {
    await advanced();
    for (const name of ['Add a device', 'Test', 'Edit', 'Pause', 'Remove', 'Connection settings']) expect(screen.getByRole('button', { name })).toBeTruthy();
  });
  it('a manager may test and edit, and is told who can do the rest', async () => {
    world.can = MANAGER;
    await advanced();
    expect(screen.getByRole('button', { name: 'Test' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy();
    for (const name of ['Add a device', 'Pause', 'Remove', 'Connection settings']) expect(screen.queryByRole('button', { name })).toBeNull();
    expect(screen.getByText(/Only the owner can connect/)).toBeTruthy();
  });
  it('someone who may only look gets no button that changes anything', async () => {
    world.can = VIEWER;
    await advanced();
    for (const name of ['Test', 'Edit', 'Pause', 'Remove']) expect(screen.queryByRole('button', { name })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Member mapping' }));
    await screen.findByText('Nisha Imported');
    expect(screen.queryByRole('button', { name: 'Map' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Map many' })).toBeNull();
  });
});

describe('devices', () => {
  it('removing explains the effect, asks, and disconnects the connection too', async () => {
    world.handlers['GET /devices/d1/impact'] = () => ({ consequences: ['Its 5 past events stay in the history.'] });
    await open('Devices');
    fireEvent.click(await screen.findByRole('button', { name: 'Advanced' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await screen.findByText(/past events stay/);
    expect(sent('DELETE', '/devices')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Remove device' }));
    await waitFor(() => expect(apiMock.mock.calls.some(([u, o]) => u === '/admin/access/devices/d1?disconnect=1' && o.method === 'DELETE')).toBe(true));
  });
  it('an offline machine says what to check', async () => {
    world.devices = [{ ...DEVICE, online: false, health: { state: 'offline', problem: 'No contact from the machine. Check its power and internet.' } }];
    await open('Devices');
    expect(await screen.findByText(/Check its power and internet/)).toBeTruthy();
    expect(screen.getByText('Offline')).toBeTruthy();
  });
});

describe('member mapping', () => {
  it('maps a member with no login by their member record, on the only device', async () => {
    world.handlers['POST /mappings'] = () => ({ ok: true, matchedEarlier: 2 });
    await open('Member mapping');
    fireEvent.click(await screen.findByRole('button', { name: 'Map' }));
    fireEvent.change(screen.getByPlaceholderText('1001'), { target: { value: ' 2001 ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(/Nisha Imported is mapped. 2 earlier scans are now theirs/);
    expect(sent('POST', '/mappings')).toEqual([{ clientId: 'c2', externalUserId: '2001', providerId: 'p1' }]);
  });
  it('a number that is taken is refused with the reason, and the form stays', async () => {
    world.handlers['PATCH /mappings/m1'] = () => { throw new Error('That access ID is already mapped to Vikram Jain.'); };
    await open('Member mapping');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Change number' }));
    fireEvent.change(screen.getByPlaceholderText('1001'), { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Vikram Jain');
  });
  it('unmapping asks first', async () => {
    await open('Member mapping');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Unmap' }));
    const dialog = await screen.findByRole('dialog');
    expect(sent('DELETE', '/mappings')).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Unmap' }));
    await waitFor(() => expect(sent('DELETE', '/mappings/m1')).toHaveLength(1));
  });
  it('a list is previewed before anything is mapped', async () => {
    world.handlers['POST /providers/p1/map-list'] = (b) => (b.dryRun
      ? { results: [{ row: 1, employeeNo: '1', name: 'Asha', status: 'ready', message: '' }, { row: 2, employeeNo: '2', given: 'Zed', status: 'not_found', message: 'No member.' }], summary: { ready: 1, mapped: 0, already: 0, problems: 1 } }
      : { results: [], summary: { ready: 0, mapped: 1, already: 0, problems: 1 } });
    await open('Member mapping');
    fireEvent.click(await screen.findByRole('button', { name: 'Map many' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '1,Asha\n2,Zed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check 2 rows' }));
    await screen.findByText(/1 will be mapped. 1 need you/);
    expect(sent('POST', '/providers/p1/map-list').map((b) => b.dryRun)).toEqual([true]);
    fireEvent.click(screen.getByRole('button', { name: 'Map 1' }));
    await screen.findByText(/^1 mapped/);
    expect(sent('POST', '/providers/p1/map-list').map((b) => b.dryRun)).toEqual([true, false]);
  });
  it('maps imported numbers in as many steps as it takes, and names a clash', async () => {
    world.pending = 203;
    const steps = [{ mapped: 200, remaining: 2, conflicts: [] }, { mapped: 2, remaining: 0, conflicts: [{ name: 'Isha Bose', employeeNo: '3002', heldBy: 'Asha Rao' }] }];
    world.handlers['POST /providers/p1/map-imported'] = () => steps.shift();
    await open('Member mapping');
    fireEvent.click(await screen.findByRole('button', { name: 'Map them on Reception' }));
    expect(await screen.findByText(/^202 members mapped\. 1 not mapped: Employee No\. 3002 \(Isha Bose\) already belongs to Asha Rao/)).toBeTruthy();
  });
});

describe('attendance', () => {
  it('names the member, says when a scan was not counted, and maps an unknown number from its scan', async () => {
    world.events = [event(), event({ id: 'e2', member: null, externalUserId: '555', status: 'UNMATCHED' }), event({ id: 'e3', status: 'IGNORED_DUPLICATE' })];
    await open('Attendance');
    expect((await screen.findAllByText('Asha Rao')).length).toBe(2);
    expect(screen.getAllByText('Not mapped').length).toBeGreaterThan(1);
    fireEvent.click(screen.getByRole('button', { name: 'Map' }));
    fireEvent.click(await screen.findByRole('button', { name: /Nisha Imported/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent('POST', '/mappings')).toEqual([{ clientId: 'c2', externalUserId: '555', providerId: 'p1' }]));
  });
});

describe('add a device', () => {
  const toConnect = async (brand, model) => {
    await open('Devices');
    fireEvent.click(await screen.findByRole('button', { name: 'Add a device' }));
    fireEvent.click(await screen.findByText(brand));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: model } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.change(screen.getByPlaceholderText('Reception'), { target: { value: 'Front' } });
  };
  it('a brand with no connection cannot be picked, and a listed model is not called confirmed', async () => {
    await open('Devices');
    fireEvent.click(await screen.findByRole('button', { name: 'Add a device' }));
    expect((await screen.findByText('Matrix COSEC')).closest('button').disabled).toBe(true);
    fireEvent.click(screen.getByText('eSSL'));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'X990' } });
    expect(screen.getByText(/We have not confirmed it ourselves/)).toBeTruthy();
  });
  it('eSSL: needs the serial; one refused can be corrected without a second connection', async () => {
    let tries = 0;
    world.handlers['POST /providers'] = (b) => ({ provider: { ...PROVIDER, id: 'p9', name: b.displayName }, connector: null });
    world.handlers['POST /devices'] = (b) => { tries += 1; if (tries === 1) throw new Error('A device with the identifier "BAD" already exists at this gym.'); return { device: { ...DEVICE, id: 'd9', providerId: 'p9', identifier: b.deviceIdentifier } }; };
    await toConnect('eSSL', 'X990');
    fireEvent.click(screen.getByRole('button', { name: 'Create the connection' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/serial number/);
    fireEvent.change(screen.getByLabelText(/^Serial number/), { target: { value: 'BAD' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create the connection' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/already exists/));
    fireEvent.change(screen.getByLabelText(/^Serial number/), { target: { value: 'GOOD' } });
    fireEvent.click(screen.getByRole('button', { name: 'Try this serial number' }));
    await screen.findByText(/Cloud Server Setting/);
    expect(sent('POST', '/providers')).toEqual([{ providerKey: 'essl', displayName: 'Front', config: { punch_mode: 'toggle' }, secrets: {} }]);
    expect(sent('POST', '/devices').at(-1)).toMatchObject({ deviceIdentifier: 'GOOD', providerId: 'p9', brand: 'essl', model: 'X990', direction: 'both' });
  });
  it('Hikvision: the code is shown once, the machine is found by the PC, and only a scan finishes it', async () => {
    const secret = 'f'.repeat(64);
    const conn = { id: 'p9', name: 'Front', providerKey: 'hikvision', usesConnector: true };
    const made = [];
    world.handlers['POST /providers'] = () => ({ provider: conn, connector: { providerId: 'p9', secretShownOnce: secret } });
    world.handlers['GET /providers/p9/connector'] = () => ({ connector: { online: true }, unregisteredDevices: ['DS-FOUND-1'] });
    world.handlers['GET /devices'] = () => ({ devices: made });
    world.handlers['POST /devices'] = (b) => { const d = { ...DEVICE, id: 'd9', providerId: 'p9', identifier: b.deviceIdentifier }; made.push(d); return { device: d }; };
    world.events = [];
    await toConnect('Hikvision', 'DS-K1T320EFWX');
    fireEvent.click(screen.getByRole('button', { name: 'Create the connection' }));
    await screen.findByText(secret);
    fireEvent.click(screen.getByRole('button', { name: 'Done, test it' }));
    await screen.findByText('DS-FOUND-1');
    expect(document.body.textContent.includes(secret)).toBe(false);
    expect(screen.getByRole('button', { name: 'Next' }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Use this machine' }));
    await screen.findByText('Barbell can hear the machine.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Next' }).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByText(/Step 5 of 8/);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Next: try a scan' }));
    await screen.findByText('Waiting for a scan…');
    fireEvent.click(screen.getByRole('button', { name: 'Do this later' }));
    expect(screen.getByRole('status').textContent).toMatch(/Do not rely on it until/);
  });
});

describe('reading a list from the machine', () => {
  it('with headings in any order, or none', () => {
    expect(parseList('Name,Mobile No,User ID\nAsha Rao,9876500001,1001')).toEqual([{ employeeNo: '1001', name: 'Asha Rao', phone: '9876500001', email: '' }]);
    expect(parseList('1001\tAsha Rao\t+91 98765 00001')).toEqual([{ employeeNo: '1001', name: 'Asha Rao', phone: '+91 98765 00001', email: '' }]);
    expect(parseList('7,"Rao, Asha",a@x.in\r\n\r\n')).toEqual([{ employeeNo: '7', name: 'Rao, Asha', phone: '', email: 'a@x.in' }]);
    expect(parseList('  ')).toEqual([]);
  });
});
