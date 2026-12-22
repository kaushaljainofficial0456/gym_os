import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

// The Hikvision connection inside the real Connections panel. Only the API is
// mocked: what is checked is which controls the panel offers for a connector
// connection, and what it sends.
const apiMock = vi.fn();
vi.mock('../src/api.js', () => ({ api: (...args) => apiMock(...args) }));
const { default: ConnectionsPanel } = await import('../src/components/access/ConnectionsPanel.jsx');
const { normalizeConfig } = await import('../../connector/src/config.js');

const PID = '11111111-1111-4111-8111-111111111111';
const SECRET = 'f'.repeat(64);
const HIK_CATALOGUE = {
  key: 'hikvision', name: 'Hikvision terminal (beta, via Barbell Connector)', implemented: true, usesConnector: true,
  description: 'Face / fingerprint terminals read by the Barbell Connector on a gym PC.',
  capabilities: { supportsTestConnection: true, supportsDeviceStatus: true },
  requiredFields: [
    { key: 'direction_mode', label: 'How members scan', optional: true, options: [['toggle', 'In and out'], ['attendance_status', 'Check-in / Check-out']] },
    { key: 'ineligible_policy', label: 'Lapsed or blocked members', optional: true, options: [['record', 'Record and alert'], ['deny', 'Do not count']] },
  ],
};
const HIK_PROVIDER = {
  id: PID, name: 'Front desk', providerKey: 'hikvision', status: 'ACTIVE', config: { direction_mode: 'toggle' },
  capabilities: { supportsTestConnection: true, supportsDeviceStatus: true }, secrets: [{ kind: 'hmac_secret', masked: '••••ffff' }],
};
const STATUS = {
  unregisteredDevices: [],
  providerId: PID, endpointPath: `/api/access/connector/${PID}`, secret: { kind: 'hmac_secret', masked: '••••ffff' },
  connector: {
    online: true, version: '1.0.0', hostname: 'FRONTDESK-PC', lastHeartbeatAt: new Date().toISOString(),
    lastDeliveryAt: null, lastEventAt: null, queuePending: 3, queueFailed: 0, eventsIgnored: 12, reconnectCount: 1,
    devices: [{ serial: 'DS-K1T320EFWX20240101V035200ENFV1234567', model: 'DS-K1T320EFWX', firmware: 'V3.5.2', online: true, streamConnected: true }],
    diagnostics: {},
  },
  last24h: { events: 5, processed: 4, unmatched: 1, rejected: 0, duplicates: 0, authFailures: 0 },
  recentAuthFailures: [],
};

function routeApi({ providers = [HIK_PROVIDER], status = STATUS } = {}) {
  apiMock.mockImplementation(async (path, opts = {}) => {
    const method = opts.method || 'GET';
    if (path === '/admin/access/providers/catalogue') return { providers: [HIK_CATALOGUE] };
    if (path === '/admin/access/providers' && method === 'GET') return { providers };
    if (path === '/admin/access/providers' && method === 'POST') {
      return { provider: { ...HIK_PROVIDER, status: 'CONFIGURED' }, connector: { providerId: PID, endpointPath: `/api/access/connector/${PID}`, secretShownOnce: SECRET } };
    }
    if (path === '/admin/access/health') return { providers: [] };
    if (path === '/admin/branches') return { branches: [] };
    if (path === `/admin/access/providers/${PID}/connector`) return status;
    if (path === `/admin/access/providers/${PID}` && method === 'PATCH') return { provider: HIK_PROVIDER };
    if (path === `/admin/access/providers/${PID}/rotate-secret`) return { ok: true, shownOnce: 'e'.repeat(64) };
    throw new Error(`unexpected ${method} ${path}`);
  });
}
const calls = (path, method) => apiMock.mock.calls.filter(([p, o = {}]) => p === path && (o.method || 'GET') === method);

describe('Hikvision in the Connections panel', () => {
  beforeEach(() => { apiMock.mockReset(); });

  it('connecting shows the address, connection id and secret once, with the install steps', async () => {
    routeApi({ providers: [] });
    render(<ConnectionsPanel onToast={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect a door' }));
    fireEvent.click(await screen.findByText(HIK_CATALOGUE.name));
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));

    await screen.findByText('Connected — now install the Barbell Connector');
    const body = JSON.parse(calls('/admin/access/providers', 'POST')[0][1].body);
    expect(body.providerKey).toBe('hikvision');
    expect(body.secrets).toEqual({});   // the server generates the secret; the owner never supplies one
    expect(body.config).toEqual({ direction_mode: 'toggle', ineligible_policy: 'record' });
    expect(screen.getByText(PID)).toBeTruthy();
    expect(screen.getByText(SECRET)).toBeTruthy();
    expect(screen.getByText(window.location.origin)).toBeTruthy();
    expect(screen.getByText(/serial number/)).toBeTruthy();
  });

  it('the config block it shows is one the Windows connector accepts', async () => {
    routeApi({ providers: [] });
    render(<ConnectionsPanel onToast={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect a door' }));
    fireEvent.click(await screen.findByText(HIK_CATALOGUE.name));
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    const block = (await screen.findByText(/^"barbell": \{/)).textContent;
    const pasted = JSON.parse(`{ ${block}, "devices": [{ "host": "192.0.2.10", "password": "x" }] }`);
    // The page's test address is http; a real one is https and needs no override.
    const { config, errors } = normalizeConfig({ ...pasted, barbell: { ...pasted.barbell, allowInsecureHttp: true } }, { env: {} });
    expect(errors).toEqual([]);
    expect(config.barbell.url).toBe(window.location.origin);
    expect(config.barbell.connectionId).toBe(PID);
    expect(config.barbell.secret === SECRET).toBe(true);
    expect(screen.getByText(`${window.location.origin}/api/access/connector/${PID}`)).toBeTruthy();
  });

  it('while Hikvision is "coming soon" in the catalogue it cannot be picked; a webhook is a different provider', async () => {
    routeApi({ providers: [] });
    const base = apiMock.getMockImplementation();
    apiMock.mockImplementation(async (path, opts) => (path === '/admin/access/providers/catalogue'
      ? { providers: [{ ...HIK_CATALOGUE, implemented: false }] } : base(path, opts)));
    render(<ConnectionsPanel onToast={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect a door' }));
    expect((await screen.findByText(HIK_CATALOGUE.name)).closest('button')).toBeNull();
  });

  it('the card shows the last heartbeat, and says when there has been none', async () => {
    routeApi({ providers: [{ ...HIK_PROVIDER, connector: STATUS.connector }, { ...HIK_PROVIDER, id: 'p2', name: 'Back door', connector: null }] });
    render(<ConnectionsPanel onToast={() => {}} />);
    expect(await screen.findByText(/Connector online · last heartbeat/)).toBeTruthy();
    expect(screen.getByText('Connector has not reported yet.')).toBeTruthy();
  });

  it('an unregistered terminal is called out with its serial; the secret is never in the sheet', async () => {
    const serial = STATUS.connector.devices[0].serial;
    routeApi({ status: { ...STATUS, unregisteredDevices: [serial] } });
    render(<ConnectionsPanel onToast={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Connector' }));
    expect((await screen.findByRole('alert')).textContent).toContain(serial);
    expect(screen.getByText(`${window.location.origin}/api/access/connector/${PID}`)).toBeTruthy();
    expect(document.body.textContent.includes(SECRET)).toBe(false);
  });

  it('disconnecting asks first', async () => {
    routeApi();
    const base = apiMock.getMockImplementation();
    apiMock.mockImplementation(async (path, opts = {}) => (opts.method === 'DELETE' ? { ok: true } : base(path, opts)));
    render(<ConnectionsPanel onToast={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    const dialog = await screen.findByRole('dialog');
    expect(calls(`/admin/access/providers/${PID}`, 'DELETE')).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(calls(`/admin/access/providers/${PID}`, 'DELETE')).toHaveLength(1));
  });

  it('a Hikvision card offers Connector and Rotate secret, not the webhook field mapper', async () => {
    routeApi();
    render(<ConnectionsPanel onToast={() => {}} />);
    await screen.findByText('Front desk');
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.getByRole('button', { name: 'Connector' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Rotate secret' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Test it' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Configure' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Webhook' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Set up machine' })).toBeNull();
  });

  it('the Connector sheet shows live status and saves the two settings', async () => {
    routeApi();
    const toast = vi.fn();
    render(<ConnectionsPanel onToast={toast} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Connector' }));
    await screen.findByText('Connector online');
    expect(screen.getByText(/FRONTDESK-PC/)).toBeTruthy();
    expect(screen.getByText('Streaming')).toBeTruthy();
    expect(screen.getByText(STATUS.connector.devices[0].serial)).toBeTruthy();

    const [mode, policy] = screen.getAllByRole('combobox');
    fireEvent.change(mode, { target: { value: 'attendance_status' } });
    fireEvent.change(policy, { target: { value: 'deny' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Connector settings saved.'));
    const patch = JSON.parse(calls(`/admin/access/providers/${PID}`, 'PATCH')[0][1].body);
    expect(patch).toEqual({ config: { direction_mode: 'attendance_status', ineligible_policy: 'deny' } });
  });

  it('rotating asks first, requests a new connector (hmac) secret and shows it once', async () => {
    routeApi();
    render(<ConnectionsPanel onToast={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('button', { name: 'Rotate secret' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rotate secret' }));
    await screen.findByText('New connector secret');
    const rot = calls(`/admin/access/providers/${PID}/rotate-secret`, 'POST');
    expect(JSON.parse(rot[0][1].body)).toEqual({ kind: 'hmac_secret' });
    expect(screen.getByText('e'.repeat(64))).toBeTruthy();
  });
});
