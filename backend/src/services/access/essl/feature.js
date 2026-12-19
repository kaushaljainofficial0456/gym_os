// ============================================================
// ROLLOUT GATES for device providers that have not been verified on real
// hardware yet (docs/integrations/ESSL_TESTING.md, "Rollout";
// docs/integrations/UNIVERSAL_DEVICE_ARCHITECTURE.md).
//
// Each gated provider has two environment variables:
//
//   essl_ebioserver   ESSL_EBIOSERVER_ENABLED   ESSL_PILOT_ORG_IDS
//   hikvision_isapi   HIKVISION_ISAPI_ENABLED   HIKVISION_PILOT_ORG_IDS
//
//   *_ENABLED      'true' turns the provider on. Unset or anything else:
//                  OFF in every deployed environment.
//   *_PILOT_ORG_IDS  optional comma-separated gym ids. When set, ONLY those
//                  gyms may use it -- stage 2 (one authorized test site)
//                  and stage 3 (pilot).
//
// DEFAULT OFF WHEREVER IT COULD MATTER. "Deployed" is production AND
// preview: config.js maps VERCEL_ENV=preview to 'staging', and preview
// deployments share the production DATABASE_URL -- so a default-on in
// preview would switch a provider on for every real gym through any
// preview URL. Only a local development or test process defaults on.
//
// (An earlier version read `config.isProd`, which config.js does not
// export: it was always undefined, so the gate defaulted ON in production.
// isDeployed() below reads the tier config.js actually computes.)
//
// The gate is checked where traffic happens -- connecting, ingress,
// polling, member sync and device commands -- so turning it off stops a
// provider's traffic without deleting anything.
//
// The eSSL terminal path (provider 'essl', ADMS) predates this and is NOT
// gated: switching a new provider off must never take a working
// front-desk terminal down with it.
// ============================================================
import { config } from '../../../config.js';

const truthy = (v) => /^(1|true|yes|on)$/i.test(String(v || '').trim());

export const EBIOSERVER_KEY = 'essl_ebioserver';
export const HIKVISION_KEY = 'hikvision_isapi';

/** Provider key -> [enable variable, pilot list variable]. */
export const GATED_PROVIDERS = Object.freeze({
  [EBIOSERVER_KEY]: ['ESSL_EBIOSERVER_ENABLED', 'ESSL_PILOT_ORG_IDS'],
  [HIKVISION_KEY]: ['HIKVISION_ISAPI_ENABLED', 'HIKVISION_PILOT_ORG_IDS'],
});

/**
 * Is this process serving real traffic (production or a preview), as
 * opposed to a developer's machine or the test suite? Anything on Vercel
 * counts as deployed whatever the tier, as a second line of defence.
 */
export function isDeployed(env = process.env, nodeEnv = config.nodeEnv) {
  if (nodeEnv === 'production' || nodeEnv === 'staging') return true;
  return !!env.VERCEL || !!env.VERCEL_ENV;
}

function pilotList(raw) {
  const list = String(raw || '').split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
  return list.length ? new Set(list) : null;
}

export function isGated(providerKey) {
  return Object.prototype.hasOwnProperty.call(GATED_PROVIDERS, providerKey);
}

/** Is a gated provider switched on at all in this process? Ungated providers: always. */
export function providerGloballyEnabled(providerKey, env = process.env, nodeEnv = config.nodeEnv) {
  const gate = GATED_PROVIDERS[providerKey];
  if (!gate) return true;
  const v = env[gate[0]];
  if (v != null && v !== '') return truthy(v);
  return !isDeployed(env, nodeEnv);
}

/** May THIS gym use this provider right now? */
export function providerEnabledFor(providerKey, orgId, env = process.env, nodeEnv = config.nodeEnv) {
  const gate = GATED_PROVIDERS[providerKey];
  if (!gate) return true;
  if (!providerGloballyEnabled(providerKey, env, nodeEnv)) return false;
  const pilots = pilotList(env[gate[1]]);
  return !pilots || pilots.has(String(orgId));
}

/** Gate for provider rows: true for every ungated provider. */
export function providerTrafficAllowed(providerRow, env = process.env, nodeEnv = config.nodeEnv) {
  if (!providerRow) return false;
  return providerEnabledFor(providerRow.provider_key, providerRow.org_id, env, nodeEnv);
}

/* eBioServer-specific names, kept: the eSSL suites and routes use them. */
export const ebioserverGloballyEnabled = (env = process.env, nodeEnv = config.nodeEnv) => providerGloballyEnabled(EBIOSERVER_KEY, env, nodeEnv);
export const ebioserverEnabledFor = (orgId, env = process.env, nodeEnv = config.nodeEnv) => providerEnabledFor(EBIOSERVER_KEY, orgId, env, nodeEnv);
export const pilotOrgIds = (env = process.env) => pilotList(env.ESSL_PILOT_ORG_IDS);

/**
 * Daily attendance from door entries (ingest.js#markDailyAttendance).
 *
 * Always on for the new, rollout-gated providers. For every OTHER provider,
 * including the eSSL terminal (ADMS) connection that was live in production
 * before this work, writing attendance rows is a behaviour change to the
 * owner dashboard, so it is opt-in in deployed environments:
 * ACCESS_DOOR_ATTENDANCE_ENABLED=true. Locally and in tests it defaults on.
 */
export function doorAttendanceEnabledFor(providerKey, env = process.env, nodeEnv = config.nodeEnv) {
  if (isGated(providerKey)) return true;
  if (env.ACCESS_DOOR_ATTENDANCE_ENABLED != null && env.ACCESS_DOOR_ATTENDANCE_ENABLED !== '') {
    return truthy(env.ACCESS_DOOR_ATTENDANCE_ENABLED);
  }
  return !isDeployed(env, nodeEnv);
}

export default {
  isDeployed, isGated, providerGloballyEnabled, providerEnabledFor, providerTrafficAllowed,
  ebioserverGloballyEnabled, ebioserverEnabledFor, pilotOrgIds, doorAttendanceEnabledFor,
  EBIOSERVER_KEY, HIKVISION_KEY, GATED_PROVIDERS,
};
