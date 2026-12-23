// ============================================================
// IS THIS DEVICE WORKING? -- one answer, used by every screen.
//
// A terminal that talks to us by itself (eSSL / ZKTeco polls every few
// seconds, the Hikvision connector reports every minute) is offline when it
// has been silent for ONLINE_MS. A webhook or REST system speaks only when
// someone scans, so silence there means "nobody came", not "broken".
//
// Each state comes with what the owner can do about it, in plain words.
// ============================================================
import { getProvider } from './providers/index.js';

export const ONLINE_MS = 5 * 60_000;
export const QUIET_MS = 30 * 60_000;

const safeParse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
const within = (iso, ms, now) => !!iso && now - Date.parse(iso) < ms;

/** Has it been heard from recently enough to call it online? */
export function isDeviceOnline(lastSeenAt, providerKey, now = Date.now()) {
  return within(lastSeenAt, getProvider(providerKey)?.terminal ? ONLINE_MS : QUIET_MS, now);
}

/**
 * state: online | offline | waiting (never heard from) | quiet (only speaks
 * on a scan) | paused | disconnected
 */
export function deviceHealth(device, { provider = null, connector = null } = {}, now = Date.now()) {
  const viaPc = !!getProvider(provider?.provider_key)?.connectorSecret;
  const terminal = !!getProvider(provider?.provider_key)?.terminal;
  if (device.status === 'DISABLED') return { state: 'paused', problem: 'Paused. Its scans are not accepted until you turn it back on.' };
  if (!provider || provider.status === 'DISABLED') {
    return { state: 'disconnected', problem: 'Not connected. Add the device again with the same serial number; its history is kept.' };
  }
  if (isDeviceOnline(device.last_seen_at, provider.provider_key, now)) return { state: 'online', problem: null };
  if (viaPc) {
    if (!connector?.last_heartbeat_at) return { state: 'waiting', problem: 'The Barbell Connector on the gym PC has not reported yet.' };
    if (!within(connector.last_heartbeat_at, ONLINE_MS, now)) {
      return { state: 'offline', problem: 'The gym PC is not reporting. Check that it is switched on and has internet.' };
    }
    const seen = (safeParse(connector.devices_json) || []).find((d) => d.serial === device.device_identifier);
    return {
      state: device.last_seen_at ? 'offline' : 'waiting',
      problem: seen ? 'The gym PC is working but cannot reach the machine. Check its power and network cable.'
        : 'The gym PC is working but does not see a machine with this serial number.',
    };
  }
  if (!device.last_seen_at) {
    return { state: 'waiting', problem: terminal ? 'The machine has not made contact yet. Check its server address, port and internet connection.' : 'No scan received yet.' };
  }
  return terminal
    ? { state: 'offline', problem: 'No contact from the machine. Check its power and internet.' }
    : { state: 'quiet', problem: 'No scan received recently.' };
}
