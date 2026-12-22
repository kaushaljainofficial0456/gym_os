// ============================================================
// Two-step sign-in policy (A-12): who may have it, who must.
//
// Its own module, free of imports, because requireAuth (auth.js) enforces
// MFA_REQUIRED_ROLES on every request and services/mfa/mfa.js imports from
// auth.js: reading the policy from here keeps that a one-way dependency.
// ============================================================

export const MFA_ELIGIBLE_ROLES = Object.freeze(['SUPER_ADMIN', 'GYM_OWNER']);

/** MFA_REQUIRED_ROLES="SUPER_ADMIN,GYM_OWNER" -> the eligible roles named. */
export function mfaRequiredRoles(env = process.env) {
  return String(env.MFA_REQUIRED_ROLES || '').split(',').map((s) => s.trim().toUpperCase())
    .filter((r) => MFA_ELIGIBLE_ROLES.includes(r));
}

export const isMfaRequiredForRole = (role, env = process.env) => mfaRequiredRoles(env).includes(role);
