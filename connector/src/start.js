// ============================================================
// GUIDED START — what RUN-CONNECTOR.cmd runs. For a first test on a gym PC:
// no installation, no administrator rights, no file to edit.
//
//   1. asks for what it needs (saved next to the program, readable only by
//      the Windows user who typed it);
//   2. proves Barbell accepts this connector, over HTTPS;
//   3. proves the terminal answers, and pins its serial number;
//   4. runs the ordinary ConnectorService and says in plain words what
//      Barbell did with each scan.
//
// A wrong answer is asked for again; nothing has to be started over. The
// terminal password is tried ONCE per typed answer: Hikvision locks the
// account after repeated failures.
// ============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { normalizeConfig, EMPLOYEE_NO } from './config.js';
import { CloudClient } from './cloud.js';
import { getDeviceInfo, getClockOffsetMs } from './isapi.js';
import { ConnectorService, VERSION } from './service.js';
import { createLogger } from './log.js';

/** Terminal prompts. Secrets are not echoed; `count` says how long a pasted code was. */
export function consolePrompt({ input = process.stdin, output = process.stdout } = {}) {
  return (question, { secret = false, count = false } = {}) => new Promise((resolve, reject) => {
    output.write(`${question}: `);
    let buf = '';
    const raw = input.isTTY && typeof input.setRawMode === 'function';
    if (raw) input.setRawMode(true);
    input.setEncoding('utf8');
    const finish = (err) => {
      input.off('data', onData);
      input.off('end', onEnd);
      if (raw) input.setRawMode(false);
      input.pause();
      output.write(secret ? `${count ? ` (${buf.trim().length} characters)` : ' (entered)'}\n` : raw ? '\n' : '');
      if (err) reject(err); else resolve(secret ? buf : buf.trim());
    };
    const onEnd = () => finish(new Error('input closed'));
    function onData(chunk) {
      // Arrow keys and paste markers are not part of an answer.
      // eslint-disable-next-line no-control-regex
      const text = chunk.replace(/\u001b\[[0-9;]*[A-Za-z~]/g, '');
      for (let i = 0; i < text.length; i += 1) {
        const c = text[i];
        if (c === '\u0003') return finish(Object.assign(new Error('stopped'), { code: 'stopped' }));
        if (c === '\r' || c === '\n') {
          const rest = text.slice(i + 1).replace(/^\n/, '');
          if (rest) input.unshift(rest);
          return finish();
        }
        if (c === '\u007f' || c === '\b') {
          if (buf) { buf = buf.slice(0, -1); if (raw && !secret) output.write('\b \b'); }
        } else if (c >= ' ') { buf += c; if (raw && !secret) output.write(c); }
      }
      return undefined;
    }
    input.on('data', onData);
    input.on('end', onEnd);
    input.resume();
  });
}

/** Only this Windows user may open the file. Throws when Windows refuses. */
export function lockFile(file, { platform = process.platform, env = process.env, exec = execFileSync } = {}) {
  if (platform !== 'win32') { fs.chmodSync(file, 0o600); return; }
  const who = env.USERDOMAIN ? `${env.USERDOMAIN}\\${env.USERNAME}` : env.USERNAME;
  exec('icacls', [file, '/inheritance:r', '/grant:r', `${who}:F`], { stdio: 'ignore' });
}

/** Locked while still empty, so the secrets are never readable by others. */
export function saveConfig(file, raw, lock = lockFile) {
  if (!fs.existsSync(file)) fs.writeFileSync(file, '', { mode: 0o600 });
  try { lock(file); } catch (e) { fs.rmSync(file, { force: true }); throw e; }
  fs.writeFileSync(file, JSON.stringify(raw, null, 2));
}

const TLS_ERRORS = /CERT|SELF_SIGNED|UNABLE_TO|ERR_TLS|ALTNAME/i;

/** What went wrong with Barbell -> what to do, and what to ask again. */
export function explainCloud(e) {
  const m = e?.message || '';
  if (e?.code === 'auth' && /timestamp/i.test(m)) return { ask: null, text: 'This PC\'s clock is wrong. Turn on "Set time automatically" in Windows Date & time, then press Enter.' };
  if (e?.code === 'auth') return { ask: 'secret', text: 'Barbell did not accept the connector code. Copy it again, or make a new one in Barbell.' };
  if (e?.code === 'not_found') return { ask: 'connectionId', text: 'Barbell does not know this Connection ID (or that connection was disconnected).' };
  if (e?.code === 'network' && TLS_ERRORS.test(m)) return { ask: null, text: 'This network opens and re-signs secure traffic, so the connection was refused. Use another internet connection, or ask the network administrator to exempt the Barbell address, then press Enter.' };
  if (e?.code === 'network') return { ask: null, text: 'Barbell could not be reached. Open the Barbell address in this PC\'s browser to check the internet, then press Enter.' };
  return { ask: null, text: 'Barbell answered with an error. Wait a minute, then press Enter to try again.' };
}

/** Same for the terminal. */
export function explainDevice(e) {
  if (e?.code === 'auth_failed') return { ask: 'password', text: 'The terminal refused the username or password. Check it before trying again: several wrong tries lock the account for a while.' };
  if (e?.code === 'http_error') return { ask: 'host', text: 'Something answered at this address, but not a Hikvision terminal with ISAPI turned on.' };
  if (e?.code === 'wrong_serial') return { ask: 'host', text: 'A different terminal answered at this address.' };
  return { ask: 'host', text: 'No terminal answered at this address. Check that the PC is on the same network and that the IP address is right.' };
}

const OUTCOMES = {
  entered: 'ENTRY recorded. Attendance is on the dashboard.',
  exited: 'EXIT recorded. The visit is closed.',
  duplicate_entry: 'Repeat scan. Already inside, nothing added.',
  duplicate_exit: 'Repeat scan. Already left, nothing added.',
  unmatched: 'Received, but this Employee No. is not mapped to a member yet. No attendance.',
  denied: 'Not counted as a visit (refused by the terminal or by your membership rule).',
};
/** One scan's answer from Barbell, in words. */
export function describeResult(r) {
  if (r.status === 'accepted') return OUTCOMES[r.outcome] || `Received (${r.outcome || 'no change'}).`;
  if (r.status === 'duplicate') return 'Already received earlier. Nothing added.';
  if (r.reason === 'device_not_registered') return 'Waiting: this terminal is not added in Barbell yet. It will be sent again by itself.';
  if (r.status === 'ignored') return `Not an attendance scan (${r.reason}).`;
  if (r.reason === 'historical_replay') return 'Old scan, not counted. Check the terminal\'s date and time if it was made just now.';
  return `Not counted (${r.reason || r.status}).`;
}

const emptyRaw = (defaults) => ({
  barbell: { url: defaults.url || '', connectionId: '', connectorSecret: '' },
  devices: [{ name: 'Reception terminal', host: '', port: 80, https: false, username: 'admin', password: '', expectedSerial: null }],
  events: { onlyEmployeeNos: null },
  heartbeatSeconds: 20, dataDir: 'data', logDir: 'logs', logLevel: 'info',
});

/**
 * @returns the running ConnectorService, once both ends answered.
 */
export async function guidedStart({ file, defaults = {}, fresh = false, ask, print = console.log, fetchImpl, lock = lockFile, serviceOptions = {} }) {
  const baseDir = path.dirname(path.resolve(file));
  let raw = null;
  if (!fresh && fs.existsSync(file)) {
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { raw = null; }
  }
  const known = !!raw?.barbell && Array.isArray(raw.devices) && !!raw.devices[0];
  if (!known) raw = emptyRaw(defaults);
  const cloud = raw.barbell;
  const dev = raw.devices[0];
  const again = async (label, value) => (await ask(value ? `${label} [${value}]` : label)) || value || '';

  const questions = {
    async url() {
      for (;;) {
        const v = (await again('Barbell address', cloud.url)).replace(/\/+$/, '');
        let ok = false;
        try { ok = new URL(v).protocol === 'https:'; } catch { ok = false; }
        if (ok) { cloud.url = new URL(v).origin; return; }
        print('  The address must start with https://');
      }
    },
    async connectionId() {
      for (;;) {
        cloud.connectionId = await again('Connection ID (from Barbell)', cloud.connectionId);
        if (/^[A-Za-z0-9-]{8,64}$/.test(cloud.connectionId)) return;
        cloud.connectionId = '';
        print('  That is not a Connection ID. Use the Copy button in Barbell.');
      }
    },
    async secret() {
      for (;;) {
        const v = (await ask('Connector code (right-click to paste; it stays hidden)', { secret: true, count: true })).trim();
        if (/^[0-9a-f]{64}$/i.test(v)) { cloud.connectorSecret = v; return; }
        print('  The connector code has 64 characters. Use the Copy button in Barbell.');
      }
    },
    async host() { do { dev.host = await again('Terminal IP address', dev.host); } while (!dev.host); },
    async password() {
      dev.username = await again('Terminal username', dev.username);
      do { dev.password = await ask('Terminal password (stays hidden)', { secret: true }); } while (!dev.password);
    },
    async only() {
      for (;;) {
        const v = await ask('For a test, send only these Employee Nos. (e.g. 5), or press Enter for everyone');
        const list = v.split(/[\s,]+/).filter(Boolean);
        if (list.every((x) => EMPLOYEE_NO.test(x))) { raw.events = { ...raw.events, onlyEmployeeNos: list.length ? list : null }; return; }
        print('  Use the numbers exactly as the terminal shows them, separated by commas.');
      }
    },
  };

  print(`Barbell Connector ${VERSION}. It only reads from the terminal and changes nothing on it.\n`);
  if (known) print('Using the saved settings. To answer the questions again, run NEW-SETTINGS.cmd.');
  else {
    print('From Barbell: Biometric access > Devices > Add device.');
    await questions.url(); await questions.connectionId(); await questions.secret();
    print('\nThe terminal:');
    await questions.host(); await questions.password();
    print('');
    await questions.only();
  }

  const config = () => {
    const { config: cfg, errors } = normalizeConfig(raw, { env: {}, baseDir });
    if (errors.length) throw new Error(`Settings problem: ${errors.join('; ')}`);
    return cfg;
  };
  const retry = async (fix) => {
    print(`  ${fix.text}`);
    if (fix.ask) await questions[fix.ask](); else await ask('Press Enter to try again');
  };

  print('\n[1/2] Barbell');
  for (;;) {
    const c = config().barbell;
    try {
      await new CloudClient({ baseUrl: c.url, providerId: c.connectionId, secret: c.secret, allowInsecureHttp: c.allowInsecureHttp, timeoutMs: c.timeoutMs, fetchImpl })
        .heartbeat({ version: VERSION, hostname: os.hostname(), startedAt: new Date().toISOString(), devices: [], queue: { pending: 0, failed: 0 } });
      print(`  OK  ${c.url} accepted this connector.`);
      break;
    } catch (e) { print(`  FAILED  ${e.message}`); await retry(explainCloud(e)); }
  }

  print('\n[2/2] Terminal');
  for (;;) {
    const d = config().devices[0];
    try {
      const info = await getDeviceInfo(d);
      if (dev.expectedSerial && dev.expectedSerial !== info.serialNumber) {
        dev.expectedSerial = null;     // an address typed after this is a new choice
        throw Object.assign(new Error(`serial ${info.serialNumber} is not the terminal used before`), { code: 'wrong_serial' });
      }
      dev.expectedSerial = info.serialNumber;
      print(`  OK  ${info.model}, serial ${info.serialNumber}, firmware ${info.firmwareVersion}`);
      const off = await getClockOffsetMs(d);
      if (off != null && Math.abs(off) > 120_000) print(`  NOTE  The terminal's clock differs from this PC by ${Math.round(Math.abs(off) / 60_000)} minutes.`);
      break;
    } catch (e) { print(`  FAILED  ${e.message}`); await retry(explainDevice(e)); }
  }

  try { saveConfig(file, raw, lock); print('  Settings saved, readable only by this Windows user.'); }
  catch { print('  NOTE  The settings could not be saved safely, so they are asked again next time.'); }

  const cfg = config();
  const only = cfg.events.onlyEmployeeNos;
  print(`\nRunning. Leave this window open; press Ctrl+C to stop.\n${only
    ? `TEST FILTER ON: only Employee No. ${only.join(', ')} is sent. Everyone else's scans stay on the terminal.`
    : 'Every verified scan on this terminal is sent.'}\n`);

  let registered = null;
  let reachable = true;
  const time = () => new Date().toLocaleTimeString();
  const svc = new ConnectorService(cfg, {
    log: createLogger({ dir: cfg.logDir, level: cfg.logLevel, stdout: false }),
    fetchImpl,
    ...serviceOptions,
    notify(type, data) {
      if (type === 'result') {
        print(`${time()}  Employee No. ${data.event.employeeNo}: ${describeResult(data.result)}`);
      } else if (type === 'heartbeat') {
        if (!reachable) { reachable = true; print(`${time()}  Barbell is reachable again.`); }
        // Before the first contact with the terminal its serial is not known, so silence means nothing.
        if (!data.devices.some((d) => d.streamConnected)) return;
        const now = !data.unregistered.length;
        if (now !== registered) {
          registered = now;
          print(now ? `${time()}  READY. Scan a finger now.`
            : `${time()}  In Barbell, press "Done, test it", then "Use this machine" for ${data.unregistered.join(', ')}.`);
        }
      } else if (type === 'unreachable' && reachable) {
        reachable = false;
        print(`${time()}  Barbell cannot be reached (${data.error}). Scans are kept on this PC and sent later.`);
      }
    },
  });
  let up = true;
  for (const w of svc.workers) {
    w.on?.('state', (s) => {
      if (s.connected === up) return;
      up = s.connected;
      print(up ? `${time()}  Terminal connected again.` : `${time()}  Terminal connection lost (${s.error}). Reconnecting by itself.`);
    });
  }
  await svc.start();
  return svc;
}
