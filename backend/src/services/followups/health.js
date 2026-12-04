// ============================================================
// AI COMMUNICATION -- PROVIDER HEALTH, SHARED BY EVERY GYM.
//
// Every gym's calls and messages go out through the platform's own provider
// accounts, so a provider that is down, rate-limiting us or refusing our
// credentials is down for ALL gyms. The first failure opens a breaker for
// that provider SERVICE platform-wide ("exotel:call", "elevenlabs:agent",
// "sarvam:speech" ...); other gyms' queues then wait instead of each sending
// a request -- and using up a member's attempt -- into the same failure.
//
//   outage  timeout, network failure, 5xx or 429. Open for a cooldown that
//           doubles with each failed trial (1, 2, 4 ... at most 30 minutes),
//           then ONE trial request is let through (half_open): success
//           closes the breaker, failure opens it again.
//   auth    401 / 403. Every service of that provider opens and STAYS open --
//           no request is ever sent with credentials known to be refused --
//           until the founder resumes it, or the configured key changes
//           (the new key is tried once).
//
// Services are independent: an SMS outage does not hold calls. Nothing a
// gym sets can override an open breaker, or the founder's platform pause.
// Only a short one-way hash of the configured key is kept, never the key.
// ============================================================
import crypto from 'node:crypto';

/** Every service a provider runs for us. A credentials failure opens all of them. */
export const SERVICES = Object.freeze({
  exotel: ['call', 'sms', 'whatsapp'],
  elevenlabs: ['agent', 'speech'],
  sarvam: ['speech'],
  http: ['agent', 'speech'],
  test: ['call', 'sms', 'whatsapp', 'agent', 'speech'],
});
const KEY_ENVS = {
  exotel: ['EXOTEL_SID', 'EXOTEL_API_KEY', 'EXOTEL_API_TOKEN'],
  elevenlabs: ['ELEVENLABS_API_KEY'],
  sarvam: ['SARVAM_API_KEY'],
  http: ['FOLLOWUP_HTTP_TOKEN'],
};

export const serviceKey = (provider, service) => `${provider}:${service}`;
const providerOf = (service) => String(service).split(':')[0];

/** A short one-way hash of the provider's configured credentials (never the credentials). */
export function keyHash(provider) {
  const vars = KEY_ENVS[provider];
  if (!vars) return null;
  const material = vars.map((k) => String(process.env[k] || '').trim()).join('|');
  return crypto.createHash('sha256').update(`barbell-provider-health:${material}`).digest('hex').slice(0, 16);
}

const OUTAGE_BASE_MS = 60_000;
const OUTAGE_MAX_MS = 30 * 60_000;
const PROBE_STALE_MS = 10 * 60_000;
/** How long an outage keeps a service closed after its n-th consecutive failure. */
export const cooldownMs = (failures) => Math.min(OUTAGE_MAX_MS, OUTAGE_BASE_MS * 2 ** Math.max(0, Number(failures) - 1));

const iso = (ms) => new Date(ms).toISOString();
const isUnique = (e) => /UNIQUE|duplicate|PRIMARY/i.test(String(e?.message || ''));

const row = (db, service) => db.q1('SELECT * FROM followup_provider_health WHERE service = ?', [service]);

async function write(db, service, fields, atMs) {
  const keys = Object.keys(fields);
  const set = keys.map((k) => `${k} = ?`).join(', ');
  const r = await db.run(`UPDATE followup_provider_health SET ${set}, updated_at = ? WHERE service = ?`, [...keys.map((k) => fields[k]), iso(atMs), service]);
  if (r.changes) return;
  try {
    await db.run(`INSERT INTO followup_provider_health (service, provider, ${keys.join(', ')}, updated_at) VALUES (?, ?, ${keys.map(() => '?').join(', ')}, ?)`,
      [service, providerOf(service), ...keys.map((k) => fields[k]), iso(atMs)]);
  } catch (e) {
    if (!isUnique(e)) throw e;
    await db.run(`UPDATE followup_provider_health SET ${set}, updated_at = ? WHERE service = ?`, [...keys.map((k) => fields[k]), iso(atMs), service]);
  }
}

/**
 * A provider request failed in a way that is not this one contact's fault.
 * `reason` 'auth' opens every service of the provider until resumed;
 * 'outage' opens this service for a cooldown.
 */
export async function tripProvider(db, { service, reason, error = null, orgId = null, atMs = Date.now() }) {
  const provider = providerOf(service);
  const msg = error ? String(error).slice(0, 300) : null;
  if (reason === 'auth') {
    const all = SERVICES[provider] ? SERVICES[provider].map((s) => serviceKey(provider, s)) : [service];
    if (!all.includes(service)) all.push(service);
    for (const s of all) {
      const cur = await row(db, s);
      await write(db, s, {
        state: 'open', reason: 'auth', failures: Number(cur?.failures || 0) + (s === service ? 1 : 0),
        opened_at: cur?.state === 'open' && cur?.opened_at ? cur.opened_at : iso(atMs), retry_at: null, probe_at: null,
        key_hash: keyHash(provider), last_error: msg, last_org_id: orgId,
      }, atMs);
    }
    return;
  }
  const cur = await row(db, service);
  if (cur?.state !== 'healthy' && cur?.reason === 'auth') {
    // Credentials are still refused; an outage on top changes nothing.
    await write(db, service, { state: 'open', probe_at: null, last_error: msg, last_org_id: orgId }, atMs);
    return;
  }
  const failures = cur && cur.state !== 'healthy' ? Number(cur.failures || 0) + 1 : 1;
  await write(db, service, {
    state: 'open', reason: 'outage', failures,
    opened_at: cur && cur.state !== 'healthy' && cur.opened_at ? cur.opened_at : iso(atMs),
    retry_at: iso(atMs + cooldownMs(failures)), probe_at: null, key_hash: null, last_error: msg, last_org_id: orgId,
  }, atMs);
}

/**
 * May a request go to this service now? 'ok', 'blocked', or 'probe' (one
 * trial request may go; claim it with claimProbe first). Read-only.
 */
export async function peekService(db, service, atMs = Date.now()) {
  const r = await row(db, service);
  if (!r || r.state === 'healthy') return 'ok';
  if (r.state === 'half_open') return r.probe_at && atMs - Date.parse(r.probe_at) > PROBE_STALE_MS ? 'probe' : 'blocked';
  if (r.reason === 'auth') {
    const k = keyHash(r.provider || providerOf(service));
    return k && r.key_hash && k !== r.key_hash ? 'probe' : 'blocked';
  }
  return r.retry_at && atMs >= Date.parse(r.retry_at) ? 'probe' : 'blocked';
}

/** Claim the one trial request. True for exactly one caller, however many race. */
export async function claimProbe(db, service, atMs = Date.now()) {
  const r = await row(db, service);
  if (!r || r.state === 'healthy') return true;
  if ((await peekService(db, service, atMs)) !== 'probe') return false;
  const res = await db.run(
    `UPDATE followup_provider_health SET state = 'half_open', probe_at = ?, updated_at = ? WHERE service = ? AND state = ? AND updated_at = ?`,
    [iso(atMs), iso(atMs), service, r.state, r.updated_at]);
  return res.changes === 1;
}

/** The trial never reached the provider (the contact was skipped): let the next one try. */
export async function releaseProbe(db, service, atMs = Date.now()) {
  await db.run(`UPDATE followup_provider_health SET state = 'open', probe_at = NULL, updated_at = ? WHERE service = ? AND state = 'half_open'`, [iso(atMs), service]);
}

/** The provider answered: close the breaker (for an auth failure, every service of that provider). */
export async function recordSuccess(db, service, atMs = Date.now()) {
  const r = await row(db, service);
  if (!r || r.state === 'healthy') return;
  const clear = { state: 'healthy', reason: null, failures: 0, retry_at: null, probe_at: null, key_hash: null, last_error: null };
  if (r.reason === 'auth') {
    for (const s of (SERVICES[r.provider] || []).map((x) => serviceKey(r.provider, x))) {
      const cur = await row(db, s);
      if (cur && cur.state !== 'healthy' && cur.reason === 'auth') await write(db, s, clear, atMs);
    }
  }
  await write(db, service, clear, atMs);
}

/** The founder resumes a service, or every service of a provider. */
export async function resetProvider(db, target, { by = null, atMs = Date.now() } = {}) {
  const list = target.includes(':') ? [target] : (SERVICES[target] || []).map((s) => serviceKey(target, s));
  for (const s of list) {
    if (await row(db, s)) await write(db, s, { state: 'healthy', reason: null, failures: 0, retry_at: null, probe_at: null, key_hash: null, last_error: null, updated_by: by }, atMs);
  }
  return list;
}

/** For the founder's console: every service that is or was unhealthy. No secrets. */
export async function listHealth(db) {
  const rows = await db.q('SELECT service, provider, state, reason, failures, opened_at, retry_at, probe_at, last_error, last_org_id, updated_by, updated_at FROM followup_provider_health ORDER BY service');
  return rows.map((r) => ({ ...r, failures: Number(r.failures || 0) }));
}

/**
 * The dispatcher's question for one contact: may every service it needs be
 * used now? `cache` remembers, for one dispatch run, services already found
 * closed (and ones with a trial in flight) so each is read once per run.
 * Returns { ok, probes }: the services this contact is the trial request for.
 */
export async function admit(db, services, cache, atMs = Date.now()) {
  for (const s of services) if (cache.has(s)) return { ok: false, service: s };
  const states = [];
  for (const s of services) {
    const st = await peekService(db, s, atMs);
    if (st === 'blocked') { cache.set(s, 'blocked'); return { ok: false, service: s }; }
    states.push([s, st]);
  }
  const probes = [];
  for (const [s, st] of states) {
    if (st !== 'probe') continue;
    if (await claimProbe(db, s, atMs)) { probes.push(s); cache.set(s, 'probing'); continue; }
    for (const p of probes) { await releaseProbe(db, p, atMs); cache.delete(p); }
    cache.set(s, 'blocked');
    return { ok: false, service: s };
  }
  return { ok: true, probes };
}
