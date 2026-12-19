// ============================================================
// STRUCTURED LOGS — JSON lines, rotated by size, redacted.
//
// Never logged: the device password, the connector secret, Authorization
// headers, person names, pictures, FaceRect. Every field passes through
// redact() and keys that look sensitive are replaced.
// ============================================================
import fs from 'node:fs';
import path from 'node:path';

const SENSITIVE = /(pass(word)?|secret|token|authorization|signature|cookie|facerect|face_?data|picture|image|template|fingerprint|^name$|^personname$|employeename)/i;
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

export function redact(v, depth = 0) {
  if (v == null || depth > 4) return v;
  if (v instanceof Error) return { message: v.message, code: v.code };
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => redact(x, depth + 1));
  if (typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = SENSITIVE.test(k) ? '[redacted]' : redact(x, depth + 1);
    return out;
  }
  if (typeof v === 'string' && v.length > 500) return `${v.slice(0, 500)}…`;
  return v;
}

export function createLogger({ dir = null, level = 'info', maxBytes = 5 * 1024 * 1024, keep = 5, stdout = true } = {}) {
  const min = LEVELS[level] ?? 20;
  let file = null;
  if (dir) {
    fs.mkdirSync(dir, { recursive: true });
    file = path.join(dir, 'connector.log');
  }
  const rotate = () => {
    try {
      if (!file || !fs.existsSync(file) || fs.statSync(file).size < maxBytes) return;
      for (let i = keep - 1; i >= 1; i -= 1) {
        const a = `${file}.${i}`;
        if (fs.existsSync(a)) fs.renameSync(a, `${file}.${i + 1}`);
      }
      fs.renameSync(file, `${file}.1`);
    } catch { /* logging must never crash the service */ }
  };
  const write = (lvl, msg, fields) => {
    if ((LEVELS[lvl] ?? 20) < min) return;
    const line = JSON.stringify({ t: new Date().toISOString(), level: lvl, msg, ...redact(fields || {}) });
    if (stdout) (lvl === 'error' || lvl === 'warn' ? process.stderr : process.stdout).write(`${line}\n`);
    if (file) {
      try { rotate(); fs.appendFileSync(file, `${line}\n`); } catch { /* ignore */ }
    }
  };
  return {
    debug: (m, f) => write('debug', m, f),
    info: (m, f) => write('info', m, f),
    warn: (m, f) => write('warn', m, f),
    error: (m, f) => write('error', m, f),
  };
}

export const silentLogger = { debug() {}, info() {}, warn() {}, error() {} };
