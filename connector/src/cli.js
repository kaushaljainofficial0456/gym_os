#!/usr/bin/env node
// ============================================================
// barbell-connector <command> [--config path]
//
//   start          guided: ask, check both ends, run, and say what happened
//                  to each scan (what RUN-CONNECTOR.cmd runs; --new asks again)
//   run            start the service (what the Windows service runs)
//   check-config   validate the config file; prints it with secrets masked
//   test-device    log in to each terminal, read deviceInfo + time, and
//                  watch the event stream for --seconds (default 20).
//                  Read-only; nothing is queued or sent.
//   test-cloud     send one signed heartbeat to Barbell
//   status         print the last status the running service wrote
//   version
//
// Config: --config <file>, else BARBELL_CONNECTOR_CONFIG, else
// ./config.json in the current directory.
// ============================================================
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, describeConfig } from './config.js';
import { createLogger } from './log.js';
import { ConnectorService, VERSION } from './service.js';
import { CloudClient } from './cloud.js';
import { getDeviceInfo, getClockOffsetMs, openAlertStream } from './isapi.js';
import { MultipartParser, boundaryFrom } from './multipart.js';
import { parsePartJson, toCandidate, classify } from './events.js';
import { EventQueue } from './queue.js';
import { guidedStart, consolePrompt } from './start.js';

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function configPath() {
  return path.resolve(arg('config') || process.env.BARBELL_CONNECTOR_CONFIG || 'config.json');
}

function load() {
  const file = configPath();
  if (!fs.existsSync(file)) {
    console.error(`Config file not found: ${file}\nCopy config.example.json to config.json and fill it in.`);
    process.exit(2);
  }
  let out;
  try { out = loadConfig(file); } catch (e) {
    console.error(`Config file ${file} is not valid JSON: ${e.message}`);
    process.exit(2);
  }
  if (out.errors.length) {
    console.error(`Config problems in ${file}:\n  - ${out.errors.join('\n  - ')}`);
    process.exit(2);
  }
  return out.config;
}

async function run() {
  const cfg = load();
  const log = createLogger({ dir: cfg.logDir, level: cfg.logLevel });
  const svc = new ConnectorService(cfg, { log });
  let stopping = false;
  const shutdown = async (why) => {
    if (stopping) return;
    stopping = true;
    log.info('shutdown requested', { signal: why });
    await svc.stop();
    process.exit(0);
  };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) process.on(sig, () => shutdown(sig));
  process.on('uncaughtException', async (e) => {
    log.error('unexpected error; exiting so the service manager restarts the connector', { error: e?.message, stack: e?.stack?.split('\n').slice(0, 5).join(' | ') });
    try { await svc.stop({ timeoutMs: 5_000 }); } finally { process.exit(1); }
  });
  process.on('unhandledRejection', (e) => log.error('unhandled rejection', { error: e?.message || String(e) }));
  await svc.start();
}

async function start() {
  const file = configPath();
  const defaultsFile = path.join(path.dirname(file), 'defaults.json');
  const defaults = fs.existsSync(defaultsFile) ? JSON.parse(fs.readFileSync(defaultsFile, 'utf8').replace(/^\uFEFF/, '')) : {};
  let svc;
  try {
    svc = await guidedStart({ file, defaults, fresh: process.argv.includes('--new'), ask: consolePrompt() });
  } catch (e) {
    console.error(e.code === 'stopped' ? 'Stopped.' : `Could not start: ${e.message}`);
    process.exit(1);
  }
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    console.log('Stopping...');
    await svc.stop({ timeoutMs: 5_000 });
    console.log('Stopped. Scans made from now on are not sent.');
    process.exit(0);
  };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) process.on(sig, shutdown);
}

async function testDevice() {
  const cfg = load();
  const seconds = Number(arg('seconds', 20));
  let failed = false;
  for (const d of cfg.devices) {
    console.log(`\n== ${d.name} (${d.host}:${d.port}) ==`);
    try {
      const info = await getDeviceInfo(d);
      console.log(`  OK  deviceInfo: model ${info.model}, serial ${info.serialNumber}, firmware ${info.firmwareVersion}`);
      console.log(`      -> In Barbell, add a device with identifier: ${info.serialNumber}`);
      if (d.expectedSerial && d.expectedSerial !== info.serialNumber) {
        console.log(`  FAIL serial differs from expectedSerial ${d.expectedSerial}`);
        failed = true;
        continue;
      }
      const off = await getClockOffsetMs(d);
      console.log(off == null ? '  --  device time: not available (/ISAPI/System/time)' : `  OK  device clock differs from this PC by ${Math.round(off / 1000)} s`);
      const res = await openAlertStream(d);
      const boundary = boundaryFrom(res.headers['content-type']);
      console.log(`  OK  alertStream open (${res.headers['content-type']}); watching for ${seconds} s -- verify a member at the terminal now`);
      const tally = {};
      const parser = new MultipartParser(boundary, {
        onPart: (_h, body) => {
          const p = parsePartJson(body);
          if (!p.ok) { tally[p.reason] = (tally[p.reason] || 0) + 1; return; }
          const c = toCandidate(p.envelope, { deviceSerial: info.serialNumber, receivedAt: new Date().toISOString(), clockOffsetMs: off });
          if (c.ignore) { tally[c.ignore] = (tally[c.ignore] || 0) + 1; return; }
          const k = classify(c.event, cfg.events);
          const key = `${k.kind}:${k.reason}`;
          tally[key] = (tally[key] || 0) + 1;
          // Codes only: no name, no picture, no face coordinates.
          console.log(`      event major=${c.event.majorEventType} minor=${c.event.subEventType} serialNo=${c.event.serialNo} `
            + `employeeNo=${c.event.employeeNo ?? '-'} verifyMode=${c.event.currentVerifyMode ?? '-'} -> ${k.kind} (${k.reason})`);
        },
        onDiagnostic: (code) => { tally[code] = (tally[code] || 0) + 1; },
      });
      res.on('data', (ch) => parser.push(ch));
      await new Promise((r) => setTimeout(r, seconds * 1000));
      res.destroy();
      console.log(`  summary: ${JSON.stringify(tally)}`);
    } catch (e) {
      failed = true;
      console.log(`  FAIL ${e.message}`);
      if (e.code === 'auth_failed') console.log('       Check the username/password. Repeated failures can lock the device account -- wait before retrying.');
    }
  }
  process.exit(failed ? 1 : 0);
}

async function testCloud() {
  const cfg = load();
  const cloud = new CloudClient({
    baseUrl: cfg.barbell.url, providerId: cfg.barbell.connectionId, secret: cfg.barbell.secret,
    allowInsecureHttp: cfg.barbell.allowInsecureHttp,
  });
  try {
    const r = await cloud.heartbeat({ version: VERSION, hostname: (await import('node:os')).hostname(), startedAt: new Date().toISOString(), devices: [], queue: { pending: 0, failed: 0 } });
    console.log(`OK  Barbell accepted the signed heartbeat (server time ${r.serverTime}).`);
    process.exit(0);
  } catch (e) {
    console.log(`FAIL ${e.message}`);
    process.exit(1);
  }
}

function status() {
  const cfg = load();
  const file = path.join(cfg.dataDir, 'status.json');
  if (fs.existsSync(file)) console.log(fs.readFileSync(file, 'utf8'));
  else console.log('No status yet: the service has not written one (is it running?).');
  const q = new EventQueue(path.join(cfg.dataDir, 'queue.sqlite'));
  console.log(`queue: ${JSON.stringify(q.stats())}`);
  q.close();
}

const cmd = process.argv[2];
switch (cmd) {
  case 'start': await start(); break;
  case 'run': await run(); break;
  case 'check-config': console.log(JSON.stringify(describeConfig(load()), null, 2)); break;
  case 'test-device': await testDevice(); break;
  case 'test-cloud': await testCloud(); break;
  case 'status': status(); break;
  case 'version': case '--version': console.log(VERSION); break;
  default:
    console.log('Usage: barbell-connector <start|run|check-config|test-device|test-cloud|status|version> [--config path]');
    process.exit(cmd ? 2 : 0);
}
