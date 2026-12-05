// ============================================================
// F-08 — UPSTASH REDIS RATE-LIMIT STORE
//
// Talks to Upstash's REST API directly via fetch() (no @upstash/redis
// SDK dependency -- matches this codebase's existing preference for
// plain fetch() over vendor SDKs, e.g. emailProvider.js/paymentProvider.js),
// so adding this required zero new npm dependencies.
//
// Configured by UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN, or by
// KV_REST_API_URL / KV_REST_API_TOKEN -- the names Vercel's Upstash
// integration (formerly Vercel KV) injects; see upstashEnvConfig() below.
// Enabling it in production is connecting an Upstash Redis database to the
// Vercel project, not a code change.
//
// ATOMICITY: increment(key, ttlMs) is the one method rateLimit.js's
// middleware actually needs for correctness under real concurrent
// requests (see that file's own comment on why get-then-set is unsafe).
// Implemented as a single Upstash PIPELINE call --
//   [["INCR", key], ["PEXPIRE", key, ttlMs, "NX"]]
// -- one HTTP round trip, two Redis commands. INCR is atomic on its own
// (Redis's per-command guarantee); PEXPIRE ... NX only ever applies the
// TTL if the key doesn't already have one, which is true precisely on
// the request that just created the key (INCR result === 1) and false
// on every subsequent increment within the same window -- so the window
// boundary is set exactly once per key, never pushed forward by later
// requests, matching this module's own fixed-window semantics (the
// SAME semantics the in-memory MemoryStore already has, since its key
// itself embeds the window via `Math.floor(now / windowMs)` in
// rateLimit.js -- PEXPIRE here is purely a memory-cleanup TTL on an
// already-unique-per-window key, not what defines the window).
//
// `resetAt` returned is an approximation (start of the current fixed
// window, derived the same way the key itself is), not read back from
// Redis -- Upstash's PEXPIRE NX doesn't report the remaining TTL, and a
// second round trip just to fetch it would double this store's latency
// for a value the caller only uses to compute a Retry-After header.
// ============================================================

const DEFAULT_TIMEOUT_MS = 2000;

export class UpstashRedisStore {
  constructor({ url, token, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    if (!url || !token) throw new Error('UpstashRedisStore requires both url and token');
    this.url = url.replace(/\/+$/, '');
    this.token = token;
    this.timeoutMs = timeoutMs;
  }

  async _pipeline(commands) {
    const res = await fetch(`${this.url}/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(commands),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`Upstash pipeline ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return res.json();
  }

  /** Atomic fixed-window increment -- see module header for the exact
   *  INCR + PEXPIRE-NX shape and why it's safe under concurrency.
   *  `ttlMs` is the calling limiter's own windowMs (rateLimit.js always
   *  passes its windowMs here, the same value the key itself already
   *  embeds via Math.floor(now / windowMs)). */
  async increment(key, ttlMs) {
    const now = Date.now();
    const results = await this._pipeline([
      ['INCR', key],
      ['PEXPIRE', key, String(Math.max(1, Math.ceil(ttlMs))), 'NX'],
    ]);
    // INCR's own failure (e.g. NOPERM) is an error. A PEXPIRE failure is
    // left alone, as before: the count is still right, because the key
    // itself names the window.
    commandError(results?.slice?.(0, 1));
    const count = Number(results?.[0]?.result);
    if (!Number.isFinite(count)) throw new Error(`Upstash INCR returned a non-numeric result: ${JSON.stringify(results)}`);
    // resetAt is derived, not read from Redis -- see module header.
    const resetAt = Math.floor(now / ttlMs) * ttlMs;
    return { count, resetAt };
  }

  // {get,set,delete} kept for interface completeness / test-double
  // compatibility with the generic get-then-set fallback path in
  // rateLimit.js -- production code always takes the increment() path
  // above once this store is wired in, since typeof store.increment ===
  // 'function' is true for every instance of this class.
  //
  // A pipeline answers HTTP 200 even when a command inside it fails: the
  // failure is an {error} entry in place of {result} (a read-only token's
  // NOPERM, for one). These three used to ignore it, so with a read-only
  // token the login lockout's set() silently stored nothing. They now
  // throw, and every caller's existing fail-open catch logs and counts it
  // (rateLimit.js noteRateLimitStoreError). Only the leading error code is
  // kept in the message, never the rest of the reply.
  async get(key) {
    const results = await this._pipeline([['GET', key]]);
    commandError(results);
    const raw = results?.[0]?.result;
    return raw ? JSON.parse(raw) : null;
  }

  async set(key, value, ttlMs) {
    commandError(await this._pipeline([['SET', key, JSON.stringify(value), 'PX', String(Math.max(1, Math.ceil(ttlMs)))]]));
  }

  async delete(key) {
    commandError(await this._pipeline([['DEL', key]]));
  }
}

function commandError(results) {
  const failed = Array.isArray(results) ? results.find((r) => r && r.error) : null;
  if (!failed) return;
  const code = String(failed.error).match(/^[A-Z][A-Z_]+/)?.[0] || 'ERR';
  throw new Error(`Upstash command error ${code}`);
}

// ---- Which environment variables configure it (2026-12 production review) ----
// Upstash's own names come first. Vercel's Upstash integration (the
// Marketplace successor of Vercel KV) injects KV_REST_API_URL /
// KV_REST_API_TOKEN instead, for compatibility with the old Vercel KV; the
// official SDK's Redis.fromEnv() accepts either pair in this same order.
// Reading only the first pair meant "connect Upstash in the Vercel
// dashboard" could leave production silently on the per-instance memory
// store. A pair is never mixed (one name from each), and the read-only
// token (KV_REST_API_READ_ONLY_TOKEN) is never used: every limiter writes.
const ENV_PAIRS = [
  ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN'],
  ['KV_REST_API_URL', 'KV_REST_API_TOKEN'],
];

/**
 * Reads the store's configuration from the environment.
 *   { url, token, source, problem }
 * source  -- 'UPSTASH_REDIS_REST_URL/UPSTASH_REDIS_REST_TOKEN' or
 *            'KV_REST_API_URL/KV_REST_API_TOKEN' when a usable pair is set
 * problem -- why a half-set or unusable configuration was ignored. Names
 *            variables only; never contains a value.
 */
export function upstashEnvConfig(env = process.env) {
  const problems = [];
  for (const [urlName, tokenName] of ENV_PAIRS) {
    const url = String(env[urlName] || '').trim();
    const token = String(env[tokenName] || '').trim();
    if (!url && !token) continue;
    if (url && token) {
      // The REST URL is https://. A redis:// or rediss:// URL (KV_URL /
      // REDIS_URL, pasted into the wrong variable) cannot be fetched, and
      // every limiter would fail open on every request.
      if (/^https:\/\//i.test(url)) return { url, token, source: `${urlName}/${tokenName}`, problem: null };
      problems.push(`${urlName} must be the https:// REST URL, not a redis:// connection string`);
      continue;
    }
    if (!token && urlName === 'KV_REST_API_URL' && env.KV_REST_API_READ_ONLY_TOKEN) {
      problems.push('only KV_REST_API_READ_ONLY_TOKEN is set; rate limits need the read-write KV_REST_API_TOKEN');
      continue;
    }
    problems.push(url ? `${urlName} is set without ${tokenName}` : `${tokenName} is set without ${urlName}`);
  }
  return { url: null, token: null, source: null, problem: problems.length ? problems.join('; ') : null };
}

/** Builds an UpstashRedisStore from the first usable pair above; returns
 *  null otherwise (caller falls back to MemoryStore -- see index.js's own
 *  call site). Never throws on missing config -- an unconfigured
 *  deployment must boot exactly as it did before this feature existed. */
export function upstashStoreFromEnv(env = process.env) {
  const { url, token } = upstashEnvConfig(env);
  if (!url || !token) return null;
  return new UpstashRedisStore({ url, token });
}
