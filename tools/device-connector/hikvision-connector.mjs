#!/usr/bin/env node
// ============================================================
// BARBELL LAN CONNECTOR — Hikvision access terminals over ISAPI.
//
// Runs on a computer INSIDE the gym's (or school's) network, next to the
// terminal. Reads punches from the terminal and sends them to Barbell over
// https, signed. Nothing is opened to the internet and the terminal's
// password never leaves this computer.
//
// READ-ONLY TOWARDS THE DEVICE. The only requests it can make are:
//   GET  /ISAPI/System/deviceInfo
//   GET  /ISAPI/AccessControl/AcsEvent/capabilities?format=json
//   POST /ISAPI/AccessControl/AcsEvent?format=json     (a SEARCH, changes nothing)
// The request function refuses anything else, so a bug cannot reconfigure,
// reboot or clear a device.
//
// SAFE WITH SOMEONE ELSE'S DEVICE. A wrong password stops the connector at
// the FIRST refusal -- Hikvision devices lock an account after repeated
// failures, and a school's terminal must not be locked by a test.
//
// NOTHING GUESSED. Which ISAPI event codes mean "face / fingerprint / card
// verified" is in Hikvision's SDK documentation, not public. So events are
// sent as kind 'unknown' (stored by Barbell, never counted as attendance)
// until the codes seen on THIS device during a supervised test are given
// with --pass-minors / --deny-minors. `events` prints them for that purpose.
//
// Needs Node 18+. No dependencies. Usage: see README.md beside this file.
// ============================================================
import http from 'node:http';
import https from 'node:https';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';

export const VERSION = '0.1.0';

/* ── HTTP Digest (RFC 7616 / 2617): what ISAPI uses ───────────────── */

export function parseAuthenticate(header) {
  const h = String(header || '');
  const m = /^\s*(\w+)\s+(.*)$/s.exec(h);
  if (!m) return null;
  const out = { scheme: m[1].toLowerCase() };
  for (const p of m[2].matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]*))/g)) out[p[1].toLowerCase()] = p[2] ?? p[3];
  return out;
}

const hashOf = (algorithm) => (String(algorithm || 'MD5').toUpperCase().startsWith('SHA-256') ? 'sha256' : 'md5');
const H = (alg, s) => createHash(alg).update(s).digest('hex');

/** The Authorization header for one request, given the server's challenge. */
export function digestHeader({ method, uri, user, password, challenge, nc, cnonce }) {
  const alg = hashOf(challenge.algorithm);
  const sess = /-sess$/i.test(String(challenge.algorithm || ''));
  let ha1 = H(alg, `${user}:${challenge.realm}:${password}`);
  if (sess) ha1 = H(alg, `${ha1}:${challenge.nonce}:${cnonce}`);
  const ha2 = H(alg, `${method}:${uri}`);
  const qop = String(challenge.qop || '').split(',').map((x) => x.trim()).includes('auth') ? 'auth' : null;
  const ncHex = nc.toString(16).padStart(8, '0');
  const response = qop
    ? H(alg, `${ha1}:${challenge.nonce}:${ncHex}:${cnonce}:${qop}:${ha2}`)
    : H(alg, `${ha1}:${challenge.nonce}:${ha2}`);
  const parts = [
    `username="${user}"`, `realm="${challenge.realm}"`, `nonce="${challenge.nonce}"`, `uri="${uri}"`,
    `response="${response}"`,
  ];
  if (challenge.algorithm) parts.push(`algorithm=${challenge.algorithm}`);
  if (challenge.opaque) parts.push(`opaque="${challenge.opaque}"`);
  if (qop) parts.push(`qop=${qop}`, `nc=${ncHex}`, `cnonce="${cnonce}"`);
  return `Digest ${parts.join(', ')}`;
}

/* ── the read-only ISAPI client ───────────────────────────────────── */

const ALLOWED = [
  { method: 'GET', path: /^\/ISAPI\/System\/deviceInfo$/ },
  { method: 'GET', path: /^\/ISAPI\/AccessControl\/AcsEvent\/capabilities\?format=json$/ },
  { method: 'POST', path: /^\/ISAPI\/AccessControl\/AcsEvent\?format=json$/ },
];

export class AuthFailedError extends Error {
  constructor() {
    super('The terminal refused the user name or password. Stopped after one attempt so the account is not locked.');
    this.code = 'AUTH_FAILED';
  }
}

function rawRequest({ url, method, headers, body, ca, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, {
      method, headers, timeout: timeoutMs,
      // A device's own certificate is trusted only when given explicitly:
      // there is no switch that turns verification off.
      ...(u.protocol === 'https:' && ca ? { ca } : {}),
    }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => { size += c.length; if (size > 5_000_000) req.destroy(new Error('response too large')); else chunks.push(c); });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('the terminal did not answer in time'), { code: 'TIMEOUT' })));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

export function createIsapiClient({ baseUrl, user, password, ca = null, timeoutMs = 10_000, request = rawRequest }) {
  const base = new URL(baseUrl);
  if (!/^https?:$/.test(base.protocol)) throw new Error('The terminal address must start with http:// or https://');
  let challenge = null;
  let nc = 0;
  let authFailed = false;
  const stats = { requests: 0, authAttempts: 0 };

  async function call(method, path, body = null) {
    if (authFailed) throw new AuthFailedError();
    if (!ALLOWED.some((a) => a.method === method && a.path.test(path))) {
      throw new Error(`Refused: ${method} ${path} is not one of the connector's read-only requests.`);
    }
    const url = new URL(path, base).toString();
    const uri = path;
    const headers = { Accept: 'application/json, application/xml, text/xml', ...(body ? { 'Content-Type': 'application/json' } : {}) };
    const send = (auth) => {
      stats.requests += 1;
      return request({ url, method, headers: { ...headers, ...(auth ? { Authorization: auth } : {}) }, body, ca, timeoutMs });
    };
    let res;
    if (challenge) {
      nc += 1;
      stats.authAttempts += 1;
      res = await send(digestHeader({ method, uri, user, password, challenge, nc, cnonce: randomBytes(8).toString('hex') }));
      if (res.status !== 401) return res;
      const fresh = parseAuthenticate(res.headers['www-authenticate']);
      // A stale nonce is not a wrong password: one retry with the new nonce.
      if (!fresh || !/^true$/i.test(String(fresh.stale || ''))) { authFailed = true; throw new AuthFailedError(); }
      challenge = fresh; nc = 0;
    } else {
      res = await send(null);
      if (res.status !== 401) return res;
      challenge = parseAuthenticate(res.headers['www-authenticate']);
      if (!challenge || challenge.scheme !== 'digest') {
        authFailed = true;
        throw new Error('The terminal did not offer Digest authentication; this connector only uses Digest.');
      }
    }
    nc += 1;
    stats.authAttempts += 1;
    res = await send(digestHeader({ method, uri, user, password, challenge, nc, cnonce: randomBytes(8).toString('hex') }));
    if (res.status === 401) { authFailed = true; throw new AuthFailedError(); }
    return res;
  }
  return {
    stats,
    get: (path) => call('GET', path),
    postJson: (path, obj) => call('POST', path, JSON.stringify(obj)),
  };
}

/* ── device information ───────────────────────────────────────────── */

const tag = (xml, name) => {
  const m = new RegExp(`<${name}>([^<]*)</${name}>`).exec(String(xml || ''));
  return m ? m[1].trim() : null;
};

/** /ISAPI/System/deviceInfo (XML) -> the fields the connector needs. MAC and IP are not kept. */
export function parseDeviceInfo(xml) {
  return {
    deviceName: tag(xml, 'deviceName'),
    model: tag(xml, 'model'),
    serialNumber: tag(xml, 'serialNumber'),
    firmwareVersion: tag(xml, 'firmwareVersion'),
    firmwareReleasedDate: tag(xml, 'firmwareReleasedDate'),
    deviceType: tag(xml, 'deviceType'),
  };
}

/** The largest page the device says it accepts (any `maxResults` with a max), else `fallback`. */
export function maxResultsFrom(capabilities, fallback = 10) {
  let found = null;
  const walk = (o) => {
    if (!o || typeof o !== 'object' || found != null) return;
    for (const [k, v] of Object.entries(o)) {
      if (k === 'maxResults' && v && typeof v === 'object') {
        const max = Number(v['@max'] ?? v.max);
        if (Number.isInteger(max) && max > 0) { found = max; return; }
      }
      walk(v);
    }
  };
  walk(capabilities);
  return Math.max(1, Math.min(found ?? fallback, 100));
}

/* ── event search ─────────────────────────────────────────────────── */

const pad = (n) => String(n).padStart(2, '0');

/** A Date as the device's local time with offset: 2026-11-16T09:30:00+05:30. */
export function isapiTime(date, offsetMinutes) {
  const local = new Date(date.getTime() + offsetMinutes * 60_000);
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const off = Math.abs(offsetMinutes);
  return `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}T`
    + `${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}:${pad(local.getUTCSeconds())}${sign}${pad(Math.floor(off / 60))}:${pad(off % 60)}`;
}

export function parseOffset(s) {
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(String(s || '').trim());
  if (!m) return null;
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
}

/**
 * Every access event between start and end, page by page. The device says
 * "MORE" while there are more; the position advances by what it returned.
 */
export async function searchEvents(client, { start, end, offsetMinutes, maxResults = 10, major = 0, minor = 0, maxPages = 1000 }) {
  const searchID = String(Date.now());
  let position = 0;
  const events = [];
  let total = null;
  for (let page = 0; page < maxPages; page += 1) {
    const res = await client.postJson('/ISAPI/AccessControl/AcsEvent?format=json', {
      AcsEventCond: {
        searchID,
        searchResultPosition: position,
        maxResults,
        major,
        minor,
        startTime: isapiTime(start, offsetMinutes),
        endTime: isapiTime(end, offsetMinutes),
      },
    });
    let json = null;
    try { json = JSON.parse(res.text); } catch { /* below */ }
    if (res.status !== 200 || !json?.AcsEvent) {
      const detail = json?.subStatusCode || json?.statusString || `HTTP ${res.status}`;
      throw Object.assign(new Error(`The terminal refused the event search (${detail}).`), { code: 'SEARCH_FAILED', status: res.status, body: json });
    }
    const a = json.AcsEvent;
    const list = Array.isArray(a.InfoList) ? a.InfoList : [];
    events.push(...list);
    total = a.totalMatches ?? total;
    const got = Number(a.numOfMatches ?? list.length) || 0;
    position += got;
    if (String(a.responseStatusStrg || '').toUpperCase() !== 'MORE' || got === 0) break;
  }
  return { events, totalMatches: total };
}

/* ── ISAPI event -> Barbell canonical event ───────────────────────── */

const AUTH_METHODS = new Set(['face', 'fingerprint', 'card', 'pin', 'password', 'qr', 'palm', 'vein', 'combined', 'other']);

export function parseCodeList(s) {
  return new Set(String(s || '').split(/[\s,]+/).filter(Boolean).map((x) => Number(x)).filter(Number.isInteger));
}
export function parseAuthMap(s) {
  const m = new Map();
  for (const pair of String(s || '').split(/[\s,]+/).filter(Boolean)) {
    const [code, method] = pair.split(':');
    if (Number.isInteger(Number(code)) && AUTH_METHODS.has(method)) m.set(Number(code), method);
  }
  return m;
}

/**
 * One InfoList item -> canonical. Names, card numbers and pictures are NOT
 * carried. Returns null for an event that identifies no person (door
 * contact, tamper ...): there is nothing to attribute.
 */
export function toCanonical(info, { serial, passMinors = new Set(), denyMinors = new Set(), authByMinor = new Map() }) {
  const user = info.employeeNoString ?? (info.employeeNo != null ? String(info.employeeNo) : null);
  if (!user || !/^[A-Za-z0-9._\-/]{1,64}$/.test(String(user))) return null;
  const minor = Number(info.minor);
  const kind = passMinors.has(minor) ? 'granted' : denyMinors.has(minor) ? 'denied' : 'unknown';
  const status = String(info.attendanceStatus || '');
  const direction = status === 'checkIn' ? 'in' : status === 'checkOut' ? 'out' : null;
  const time = String(info.time || '');
  // The instant, not the text: the same punch reported with a different
  // offset spelling must still be the same event.
  const ms = Date.parse(time);
  const idTime = Number.isFinite(ms) ? String(Math.floor(ms / 1000)) : time.replace(/[^0-9A-Za-z]/g, '');
  return {
    providerEventId: `hik:${serial}:${info.serialNo ?? 'na'}:${idTime}:${user}`.slice(0, 200),
    providerDeviceId: serial,
    deviceUserId: String(user),
    eventTimestamp: time,
    kind,
    direction,
    authMethod: authByMinor.get(minor) ?? null,
    raw: {
      major: Number(info.major), minor, serialNo: info.serialNo ?? null,
      attendanceStatus: status || null, currentVerifyMode: info.currentVerifyMode ?? null,
      doorNo: info.doorNo ?? null, cardReaderNo: info.cardReaderNo ?? null,
    },
  };
}

/* ── sending to Barbell ───────────────────────────────────────────── */

export function signBody(secret, timestamp, body) {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

export function assertBarbellUrl(raw) {
  const u = new URL(raw);
  const local = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) {
    throw new Error('The Barbell address must be https (plain http only for localhost testing).');
  }
  return u.origin;
}

export async function postBatch({ barbellUrl, connectionId, secret, payload, fetchImpl = fetch }) {
  const body = JSON.stringify(payload);
  const ts = String(Math.floor(Date.now() / 1000));
  const res = await fetchImpl(`${assertBarbellUrl(barbellUrl)}/api/access/connector/${encodeURIComponent(connectionId)}/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-barbell-timestamp': ts, 'x-barbell-signature': signBody(secret, ts, body) },
    body,
  });
  let json = null;
  try { json = await res.json(); } catch { /* not json */ }
  return { status: res.status, json };
}

/* ── state: where we got to, so a restart neither loses nor resends ── */

export function loadState(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { lastEventTime: null, sentIds: [] }; }
}
export function saveState(file, state) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, file);
}

/**
 * One cycle: read the device, send what Barbell has not acknowledged,
 * advance the state ONLY after Barbell accepted the batch (at-least-once;
 * Barbell drops repeats by event id).
 */
export async function runOnce(cfg, { client, now = new Date(), fetchImpl = fetch, log = () => {} } = {}) {
  const state = cfg.stateFile ? loadState(cfg.stateFile) : (cfg.state || { lastEventTime: null, sentIds: [] });
  const info = parseDeviceInfo((await client.get('/ISAPI/System/deviceInfo')).text);
  if (!info.serialNumber) throw new Error('The terminal did not report a serial number.');
  const overlapMs = 5 * 60_000;
  const start = state.lastEventTime ? new Date(Date.parse(state.lastEventTime) - overlapMs) : new Date(now.getTime() - (cfg.initialLookbackMs ?? 3600_000));
  const { events } = await searchEvents(client, {
    start, end: now, offsetMinutes: cfg.offsetMinutes, maxResults: cfg.maxResults, major: cfg.major ?? 0, minor: cfg.minor ?? 0,
  });
  const sent = new Set(state.sentIds || []);
  const canonical = events
    .map((e) => toCanonical(e, { serial: info.serialNumber, passMinors: cfg.passMinors, denyMinors: cfg.denyMinors, authByMinor: cfg.authByMinor }))
    .filter(Boolean)
    .filter((e) => !sent.has(e.providerEventId));
  const device = { serial: info.serialNumber, model: info.model, firmware: info.firmwareVersion };
  const batches = [];
  for (let i = 0; i < canonical.length; i += 200) batches.push(canonical.slice(i, i + 200));
  if (!batches.length) batches.push([]);   // heartbeat
  let accepted = 0;
  for (const batch of batches) {
    const r = await postBatch({
      barbellUrl: cfg.barbellUrl, connectionId: cfg.connectionId, secret: cfg.secret, fetchImpl,
      payload: { connector: { name: 'barbell-hikvision-connector', version: VERSION }, device, events: batch },
    });
    if (r.status !== 200) {
      throw Object.assign(new Error(`Barbell answered ${r.status}${r.json?.error ? `: ${r.json.error}` : ''}`), { code: r.status === 401 ? 'BARBELL_AUTH' : 'BARBELL_ERROR', status: r.status });
    }
    accepted += batch.length;
    for (const e of batch) sent.add(e.providerEventId);
    const newestMs = batch.reduce((m, e) => Math.max(m, Date.parse(e.eventTimestamp) || 0),
      state.lastEventTime ? Date.parse(state.lastEventTime) || 0 : 0);
    if (newestMs) state.lastEventTime = new Date(newestMs).toISOString();
    state.sentIds = [...sent].slice(-2000);
    if (cfg.stateFile) saveState(cfg.stateFile, state);
    log(`sent ${batch.length} event(s); Barbell: ${JSON.stringify(r.json)}`);
  }
  if (!cfg.stateFile) cfg.state = state;
  return { device, read: events.length, forwarded: accepted, unknownKind: canonical.filter((e) => e.kind === 'unknown').length };
}

/* ── command line ─────────────────────────────────────────────────── */

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      out[k] = v ?? (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true);
    } else out._.push(a);
  }
  return out;
}

function askHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.includes(question)) process.stdout.write(s); };
    rl.question(question, (answer) => { rl.close(); process.stdout.write('\n'); resolve(answer); });
  });
}

const machineOffset = () => -new Date().getTimezoneOffset();

async function main(argv) {
  const a = args(argv);
  const cmd = a._[0];
  if (!cmd || a.help) {
    console.log('Usage: node hikvision-connector.mjs <probe|events|run> --device http://<terminal-ip> --user <name> [options]\nSee README.md.');
    return 0;
  }
  const password = process.env.HIK_DEVICE_PASSWORD || await askHidden('Terminal password (not shown, not stored): ');
  const ca = a['device-ca'] ? fs.readFileSync(a['device-ca']) : null;
  const client = createIsapiClient({ baseUrl: a.device, user: a.user || 'admin', password, ca });
  const offsetMinutes = a['tz-offset'] ? parseOffset(a['tz-offset']) : machineOffset();
  if (offsetMinutes == null) throw new Error('--tz-offset must look like +05:30');

  if (cmd === 'probe') {
    const info = parseDeviceInfo((await client.get('/ISAPI/System/deviceInfo')).text);
    console.log('Terminal:', JSON.stringify(info, null, 2));
    const capRes = await client.get('/ISAPI/AccessControl/AcsEvent/capabilities?format=json');
    let caps = null;
    try { caps = JSON.parse(capRes.text); } catch { /* shown raw below */ }
    console.log(`Event search capabilities: HTTP ${capRes.status}; page size the terminal accepts: ${caps ? maxResultsFrom(caps) : 'unknown'}`);
    if (a['save-capabilities']) { fs.writeFileSync(a['save-capabilities'], capRes.text); console.log(`Saved raw capabilities to ${a['save-capabilities']}`); }
    console.log('Register this serial under Barbell -> Access control -> Devices:', info.serialNumber);
    return 0;
  }
  if (cmd === 'events') {
    const info = parseDeviceInfo((await client.get('/ISAPI/System/deviceInfo')).text);
    const end = a.until ? new Date(a.until) : new Date();
    const start = a.since ? new Date(a.since) : new Date(end.getTime() - 3600_000);
    const { events, totalMatches } = await searchEvents(client, { start, end, offsetMinutes, maxResults: Number(a['max-results']) || 10, major: Number(a.major) || 0, minor: Number(a.minor) || 0 });
    console.log(`${events.length} event(s) between ${start.toISOString()} and ${end.toISOString()} (device total ${totalMatches ?? 'n/a'}).`);
    console.log('time | major | minor | user | attendanceStatus | verifyMode   (names and card numbers are not printed)');
    for (const e of events) {
      const user = e.employeeNoString ?? e.employeeNo ?? '-';
      console.log(`${e.time} | ${e.major} | ${e.minor} | ${user} | ${e.attendanceStatus ?? '-'} | ${e.currentVerifyMode ?? '-'}`);
    }
    console.log(`Serial: ${info.serialNumber}. Note which minor codes your own test punches produced, for --pass-minors.`);
    return 0;
  }
  if (cmd === 'run') {
    const secret = process.env.BARBELL_CONNECTOR_SECRET || (a['secret-file'] ? fs.readFileSync(a['secret-file'], 'utf8').trim() : null);
    if (!secret) throw new Error('Set BARBELL_CONNECTOR_SECRET or --secret-file (the secret shown once when you connected).');
    const cfg = {
      barbellUrl: a.barbell, connectionId: a.connection, secret, offsetMinutes,
      maxResults: Number(a['max-results']) || 10, major: Number(a.major) || 0, minor: Number(a.minor) || 0,
      passMinors: parseCodeList(a['pass-minors']), denyMinors: parseCodeList(a['deny-minors']), authByMinor: parseAuthMap(a['auth-map']),
      stateFile: a.state || 'hikvision-connector-state.json',
    };
    assertBarbellUrl(cfg.barbellUrl);
    if (!cfg.passMinors.size) console.log('No --pass-minors given: events are sent as "unknown" and will not count as attendance until you set them.');
    const interval = Math.max(10, Number(a.interval) || 30) * 1000;
    let backoff = interval;
    for (;;) {
      try {
        const r = await runOnce(cfg, { client, log: (s) => console.log(new Date().toISOString(), s) });
        console.log(new Date().toISOString(), `read ${r.read}, forwarded ${r.forwarded} (${r.unknownKind} unclassified)`);
        backoff = interval;
      } catch (e) {
        if (e.code === 'AUTH_FAILED' || e.code === 'BARBELL_AUTH') { console.error(e.message); return 2; }
        console.error(new Date().toISOString(), `cycle failed: ${e.message}; retrying in ${Math.round(backoff / 1000)} s`);
        backoff = Math.min(backoff * 2, 15 * 60_000);
      }
      if (a.once) return 0;
      await new Promise((r) => setTimeout(r, backoff));
    }
  }
  console.error(`Unknown command "${cmd}".`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then((code) => process.exit(code ?? 0)).catch((e) => { console.error(e.message); process.exit(1); });
}
