/**
 * MULTI-LOCATION -- small shared pieces for the Manager Portal's branch
 * screens and the forms that mention branches.
 *
 * The portal session (GET /api/manager/session) carries the gym's branches
 * and this person's branch scope (null = every branch). These helpers only
 * decide what to SHOW; every rule is checked again by the server.
 * A gym with no branches sees none of this: it stays one location.
 */

/** The gym's open branches, from the portal session. */
export const openBranches = (portal) => (portal?.branches || []).filter((b) => b.status === 'ACTIVE');

/** Does this person's branch scope include the branch? (null scope = all) */
export const inMyScope = (portal, branchId) => portal?.branchScope == null || portal.branchScope.includes(branchId);

/** Open branches this person may act on. */
export const myOpenBranches = (portal) => openBranches(portal).filter((b) => inMyScope(portal, b.id));

const nameOf = (portal, id) => (portal?.branches || []).find((b) => b.id === id)?.name || 'a closed branch';

/**
 * A branch rule in words: a plan's ({ access, branchIds }) or a
 * membership's ({ rule, branchIds }). No rule saved = every branch.
 */
export function ruleText(portal, r) {
  const access = r?.access ?? r?.rule ?? 'ALL';
  if (access === 'HOME') return 'Home branch only';
  if (access === 'SELECTED') {
    const ids = r?.branchIds || [];
    return ids.length ? ids.map((id) => nameOf(portal, id)).join(', ') : 'No branch';
  }
  return 'Every branch';
}

/**
 * The branches a class form may offer, from a /api/classes response
 * (branches + branchScope): a manager limited to some branches gets only
 * theirs, and no "main gym" choice (classes with no branch are whole-gym).
 */
export const classBranches = (data) => ({
  branches: data?.branchScope ? (data.branches || []).filter((b) => data.branchScope.includes(b.id)) : (data?.branches || []),
  wholeGym: !data?.branchScope,
});

/** A home-branch plan sold to someone with no home branch, at a gym with branches. */
export const needsHomeBranch = (portal, plan, currentHomeId) => plan?.branchAccess?.access === 'HOME' && openBranches(portal).length > 0 && !currentHomeId;
