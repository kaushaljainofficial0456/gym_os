// ============================================================
// ERROR CENTER + SYSTEM HEALTH (Phase 3c) -- the platform-wide
// counterpart to the existing org-scoped GET /api/admin/errors (see
// admin.js), reusing the SAME events table (no new error-storage
// mechanism) rather than duplicating it.
//
// System health reuses REAL, already-exported config-summary functions
// (paymentConfigSummary, foodAIConfigSummary) instead of re-deriving
// provider state -- and a genuine DB round-trip for the database check,
// never a hardcoded "ok". Nothing here is a synthetic/simulated status.
// ============================================================
import { paymentConfigSummary } from '../payments/paymentProvider.js';
import { foodAIConfigSummary } from '../intelligence/foodAI.js';
import { emailConfigSummary } from '../notifications/emailProvider.js';
import { rateLimitStoreKind, rateLimitStoreErrors, getRateLimitStore, classifyStoreError } from '../../rateLimit.js';
import { upstashEnvConfig } from '../../upstashRateLimitStore.js';
import { config } from '../../config.js';
import { securitySummary } from '../securityEvents.js';
import { accessSecretsConfig, accessSecretsInventory } from '../access/secrets.js';

/** SEC-31: can door-access credentials be saved here, and which key each
 *  stored one is under. Counts and variable names only. */
export async function accessSecretsHealth(db, env = process.env) {
  const cfg = accessSecretsConfig(env);
  const inventory = await accessSecretsInventory(db, env);
  let warning = cfg.problem;
  if (!warning && inventory.byKey.legacy > 0) {
    warning = `${inventory.byKey.legacy} door-access credential(s) are still encrypted with the JWT_SECRET-derived key: run scripts/access-secrets.js --reencrypt (see BARBELL_DEPLOYMENT_CHECKLIST.md) and do not rotate JWT_SECRET before then`;
  }
  if (inventory.byKey.unreadable > 0) {
    warning = `${inventory.byKey.unreadable} door-access credential(s) cannot be opened with any configured key${warning ? `; ${warning}` : ''}`;
  }
  return { ...cfg, stored: inventory.total, byKey: inventory.byKey, available: inventory.available, warning };
}

import { mfaConfig, MFA_ELIGIBLE_ROLES } from '../mfa/mfa.js';

/** Two-step sign-in (A-12): can this server store secrets, which roles
 *  must use it, and how many of those accounts have it on. */
export async function mfaHealth(db, env = process.env) {
  const cfg = mfaConfig(env);
  const adoption = Object.fromEntries(MFA_ELIGIBLE_ROLES.map((r) => [r, { active: 0, enabled: 0 }]));
  try {
    const rows = await db.q(
      `SELECT role, COUNT(*) AS active, SUM(CASE WHEN mfa_enabled_at IS NOT NULL THEN 1 ELSE 0 END) AS enabled
         FROM users WHERE active = 1 AND role IN ('SUPER_ADMIN','GYM_OWNER') GROUP BY role`);
    for (const r of rows) adoption[r.role] = { active: Number(r.active), enabled: Number(r.enabled || 0) };
  } catch { /* before the A-12 migration: no columns yet */ }
  return { ...cfg, adoption, warning: cfg.problem };
}

export const RATE_LIMIT_MEMORY_WARNING =
  'Rate limits and sign-in protection are counted per server instance, so an attacker spread over many instances gets more attempts than the limits say. Connect Upstash (Vercel KV) to share them.';
export const RATE_LIMIT_PROBE_FAILED_WARNING =
  'The shared rate-limit store is not answering, so every rate limit and sign-in guard is failing open (letting requests through). Check the Upstash token (read-write, not read-only), URL and status.';
export const RATE_LIMIT_ERRORS_WARNING =
  'The shared rate-limit store has failed recently; while it fails, rate limits and sign-in guards let requests through.';
export const RATE_LIMIT_SLOW_WARNING =
  'The shared rate-limit store is slow to reach, which adds that delay to rate-limited requests. Put the Upstash database in ap-southeast-1 (Singapore), next to the API (Vercel sin1).';
const RECENT_ERROR_MS = 15 * 60_000;
const SLOW_PROBE_MS = 100;

/** Which store rate limits (and the sign-in brute-force guards) are counted
 *  in, how it is configured, whether it answers, and one warning for the
 *  most serious problem (A-04 / SEC-05, extended in the 2026-12 production
 *  review). Pure, so every warning rule is testable. Never includes a URL
 *  or token: `configuredBy` and `configProblem` name variables only. */
export function rateLimitHealth({
  store = rateLimitStoreKind(),
  env = config.nodeEnv,
  envConfig = upstashEnvConfig(),
  errors = rateLimitStoreErrors(),
  probe = null,
  now = Date.now(),
} = {}) {
  const recentErrors = !!errors?.lastAt && now - errors.lastAt < RECENT_ERROR_MS;
  let warning = null;
  if (store === 'upstash' && probe && !probe.ok) warning = RATE_LIMIT_PROBE_FAILED_WARNING;
  else if (store === 'memory' && env === 'production') {
    warning = envConfig?.problem
      ? `${RATE_LIMIT_MEMORY_WARNING} The configuration present was ignored: ${envConfig.problem}.`
      : RATE_LIMIT_MEMORY_WARNING;
  } else if (store !== 'memory' && recentErrors) warning = RATE_LIMIT_ERRORS_WARNING;
  else if (store === 'upstash' && probe?.ok && probe.latencyMs > SLOW_PROBE_MS) warning = RATE_LIMIT_SLOW_WARNING;
  return {
    rateLimitStore: store,
    shared: store === 'upstash',
    configuredBy: store === 'upstash' ? (envConfig?.source || null) : null,
    configProblem: envConfig?.problem || null,
    probe,
    storeErrors: { count: errors?.count || 0, lastAt: errors?.lastAt ? new Date(errors.lastAt).toISOString() : null, lastReason: errors?.lastReason || null },
    warning,
  };
}

/** A live check of the shared store: two counter increments on one
 *  short-lived key (the second is timed, so a fresh TLS handshake is not
 *  counted as distance). Only for Upstash -- the memory store cannot fail.
 *  Runs when the founder opens System Health, never per request. */
export async function probeRateLimitStore(store = getRateLimitStore(), kind = rateLimitStoreKind()) {
  if (kind !== 'upstash' || typeof store?.increment !== 'function') return null;
  try {
    await store.increment('rl:health-probe', 60_000);
    const t0 = performance.now();
    await store.increment('rl:health-probe', 60_000);
    return { ok: true, latencyMs: Math.round(performance.now() - t0), reason: null };
  } catch (e) {
    return { ok: false, latencyMs: null, reason: classifyStoreError(e) };
  }
}

function safeParseJson(json) {
  try { return JSON.parse(json || '{}'); } catch { return {}; }
}

/** Every server/client error across every org, newest first -- the
 *  cross-tenant view the org-scoped /api/admin/errors route can't
 *  provide (it's deliberately WHERE org_id = req.orgId). */
export async function listPlatformErrors(db, { type = null, limit = 100 } = {}) {
  const conds = [`e.type IN ('server_error', 'client_error')`]; const params = [];
  if (type && ['server_error', 'client_error'].includes(type)) { conds.push('e.type = ?'); params.push(type); }
  const rows = await db.q(
    `SELECT e.id, e.type, e.org_id, e.user_id, e.data_json, e.created_at, o.name AS org_name
       FROM events e LEFT JOIN organizations o ON o.id = e.org_id
      WHERE ${conds.join(' AND ')} ORDER BY e.created_at DESC LIMIT ?`,
    [...params, limit]);
  return rows.map((r) => {
    const data = safeParseJson(r.data_json);
    return { id: r.id, type: r.type, orgId: r.org_id, orgName: r.org_name, userId: r.user_id, createdAt: r.created_at, ...data };
  });
}

async function countErrors(db, sinceIso) {
  const row = await db.q1(`SELECT COUNT(*) AS n FROM events WHERE type IN ('server_error', 'client_error') AND created_at >= ?`, [sinceIso]);
  return Number(row?.n || 0);
}

/** Real health signals only -- a component this pass genuinely cannot
 *  check (no external uptime probe, no queue depth, etc.) is simply
 *  absent rather than faked green. */
export async function getSystemHealth(db) {
  const hourAgo = new Date(Date.now() - 60 * 60_000).toISOString();
  const dayAgo = new Date(Date.now() - 24 * 60 * 60_000).toISOString();

  let dbHealthy = true;
  let dbLatencyMs = null;
  try {
    const t0 = Date.now();
    await db.q1('SELECT 1 AS ok');
    dbLatencyMs = Date.now() - t0;
  } catch {
    dbHealthy = false;
  }

  const [errorsLastHour, errorsLastDay, payment, ai, email, rateLimitProbe, security, accessSecrets, mfa] = await Promise.all([
    countErrors(db, hourAgo),
    countErrors(db, dayAgo),
    Promise.resolve(paymentConfigSummary()),
    foodAIConfigSummary(db),
    Promise.resolve(emailConfigSummary()),
    probeRateLimitStore(),
    securitySummary(db),
    accessSecretsHealth(db),
    mfaHealth(db),
  ]);

  return {
    database: { healthy: dbHealthy, latencyMs: dbLatencyMs },
    errors: { lastHour: errorsLastHour, lastDay: errorsLastDay },
    payments: { provider: payment.provider, liveConfigured: payment.liveConfigured, webhookSecretConfigured: payment.webhookSecretConfigured },
    ai: {
      chain: ai.chain,
      chainAvailability: ai.chainAvailability,
      anyProviderConfigured: Object.values(ai.chainAvailability).some(Boolean),
    },
    email: { provider: email.provider, liveConfigured: email.liveConfigured },
    rateLimits: rateLimitHealth({ probe: rateLimitProbe }),
    // Sign-in failures, slow-downs and password changes over the last 24
    // hours (services/securityEvents.js). Counts and network prefixes only.
    security,
    accessSecrets,
    mfa,
  };
}
