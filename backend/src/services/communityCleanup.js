// What leaving a community takes with it from the "together" tables (cheers,
// planned sessions, duels). Its own file because friendCommunities/core.js
// needs it and communityTogether.js needs core.js.

/**
 * @param {string|null} scopeKey  communityScope.js's scopeKey(), or null for
 *   everywhere: used when the account itself is deleted.
 */
export async function purgeTogether(db, { clientId, scopeKey = null }) {
  const at = scopeKey ? ' AND scope_key = ?' : '';
  const p = scopeKey ? [scopeKey] : [];
  await db.run(`DELETE FROM community_cheers WHERE (client_id = ? OR to_client_id = ?)${at}`, [clientId, clientId, ...p]);
  await db.run(`DELETE FROM community_duels WHERE (client_id = ? OR opponent_id = ?)${at}`, [clientId, clientId, ...p]);
  await db.run(
    `DELETE FROM community_plan_people WHERE client_id = ?${scopeKey ? ' AND plan_id IN (SELECT id FROM community_plans WHERE scope_key = ?)' : ''}`,
    [clientId, ...p]);
  // Their own plans go with everyone's "I'm in" on them (cascade).
  await db.run(`DELETE FROM community_plans WHERE client_id = ?${at}`, [clientId, ...p]);
}
