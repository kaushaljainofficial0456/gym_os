#!/usr/bin/env node
// ============================================================
// Build the Windows package: dist/BarbellConnector-<version>-win-x64.zip
//
//   BarbellConnector/
//     node/node.exe              Node.js (pinned, SHA-256 verified)
//     app/src/*.js, package.json the connector (no third-party deps)
//     RUN-CONNECTOR.cmd, NEW-SETTINGS.cmd, defaults.json   guided start, no installation
//     BarbellConnector.exe       WinSW v2 service wrapper (SHA-256 verified)
//     BarbellConnector.xml       service definition
//     install.ps1, uninstall.ps1, config.example.json, README.txt
//
// Runs on any OS with Node 22 and network access to nodejs.org and
// github.com. The gym PC needs nothing installed.
//
//   node scripts/build-windows.mjs [--node v22.23.5] [--out dist]
// ============================================================
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
// The connector's test suite runs on this exact Node version.
const NODE_VERSION = arg('node', 'v22.23.5');
const WINSW_VERSION = 'v2.12.0';
const WINSW_URL = `https://github.com/winsw/winsw/releases/download/${WINSW_VERSION}/WinSW-x64.exe`;
// Pinned after first download; set WINSW_SHA256= to override deliberately.
const WINSW_SHA256 = process.env.WINSW_SHA256 || fs.readFileSync(path.join(root, 'scripts', 'winsw.sha256'), 'utf8').trim();
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const outDir = path.resolve(root, arg('out', 'dist'));
const cache = path.join(outDir, '.cache');
const stage = path.join(outDir, 'BarbellConnector');

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

async function download(url, file) {
  if (fs.existsSync(file)) return fs.readFileSync(file);
  console.log(`downloading ${url}`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  return buf;
}

async function main() {
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(path.join(stage, 'node'), { recursive: true });
  fs.mkdirSync(cache, { recursive: true });

  // Node.js for Windows, verified against the official SHASUMS256.txt.
  const zipName = `node-${NODE_VERSION}-win-x64.zip`;
  const sums = (await download(`https://nodejs.org/dist/${NODE_VERSION}/SHASUMS256.txt`, path.join(cache, `SHASUMS256-${NODE_VERSION}.txt`))).toString();
  const expected = sums.split('\n').find((l) => l.endsWith(`  ${zipName}`))?.split(/\s+/)[0];
  if (!expected) throw new Error(`no checksum for ${zipName}`);
  const nodeZip = await download(`https://nodejs.org/dist/${NODE_VERSION}/${zipName}`, path.join(cache, zipName));
  if (sha256(nodeZip) !== expected) throw new Error(`${zipName} checksum mismatch`);
  const unz = path.join(cache, `node-${NODE_VERSION}`);
  if (!fs.existsSync(unz)) execFileSync('unzip', ['-q', path.join(cache, zipName), '-d', unz]);
  const inner = path.join(unz, `node-${NODE_VERSION}-win-x64`);
  fs.copyFileSync(path.join(inner, 'node.exe'), path.join(stage, 'node', 'node.exe'));
  fs.copyFileSync(path.join(inner, 'LICENSE'), path.join(stage, 'node', 'LICENSE'));

  // WinSW service wrapper, verified against the pinned hash.
  const winsw = await download(WINSW_URL, path.join(cache, `WinSW-x64-${WINSW_VERSION}.exe`));
  if (sha256(winsw) !== WINSW_SHA256) throw new Error(`WinSW checksum mismatch: got ${sha256(winsw)}`);
  fs.writeFileSync(path.join(stage, 'BarbellConnector.exe'), winsw);

  // The connector itself.
  fs.cpSync(path.join(root, 'src'), path.join(stage, 'app', 'src'), { recursive: true });
  fs.copyFileSync(path.join(root, 'package.json'), path.join(stage, 'app', 'package.json'));
  for (const f of ['RUN-CONNECTOR.cmd', 'NEW-SETTINGS.cmd', 'defaults.json', 'BarbellConnector.xml', 'install.ps1', 'uninstall.ps1', 'config.example.json', 'README.txt']) {
    let text = fs.readFileSync(path.join(root, 'windows', f), 'utf8');
    if (/\.(ps1|txt|xml|cmd)$/.test(f)) text = text.replace(/\r?\n/g, '\r\n');   // Windows line endings
    fs.writeFileSync(path.join(stage, f), text);
  }
  // No real config ever goes into the package.
  if (fs.existsSync(path.join(stage, 'config.json'))) throw new Error('refusing to package a config.json');

  const zip = path.join(outDir, `BarbellConnector-${pkg.version}-win-x64.zip`);
  fs.rmSync(zip, { force: true });
  execFileSync('zip', ['-qr', zip, 'BarbellConnector'], { cwd: outDir });
  const digest = sha256(fs.readFileSync(zip));
  fs.writeFileSync(`${zip}.sha256`, `${digest}  ${path.basename(zip)}\n`);
  console.log(`built ${zip}\nsha256 ${digest}`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
