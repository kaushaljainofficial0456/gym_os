// ============================================================
// THE ACTION REGISTRY -- everything Jarvis can do, and the rules for doing
// it. The registry, not a model, decides what is allowed:
//
//   risk          L1 read · L2 reversible write · L3 destructive, financial
//                 or bulk
//   permissions   Manager Portal permission keys the signed-in person must
//                 hold (services/manager/permissions.js); the target route
//                 checks again
//   confirm       whether the owner must confirm on the sheet first. L3 is
//                 ALWAYS confirmed, whatever an action says.
//   slots         the values the action needs, how each is resolved, and
//                 the question to ask when one is missing
//
// Actions live in ./actions/*. Each one calls existing routes through
// ctx.call (inject.js) -- never its own SQL for a write.
// ============================================================
import members from './actions/members.js';
import memberships from './actions/memberships.js';
import payments from './actions/payments.js';
import finance from './actions/finance.js';
import trainers from './actions/trainers.js';
import attendance from './actions/attendance.js';
import messages from './actions/messages.js';
import insights from './actions/insights.js';
import misc from './actions/misc.js';
import analytics from './actions/analytics.js';
import staff from './actions/staff.js';
import leads from './actions/leads.js';
import plans from './actions/plans.js';
import memberEdits from './actions/memberEdits.js';
import notifications from './actions/notifications.js';
import lists from './actions/lists.js';
import workflows from './actions/workflows.js';
import gym from './actions/gym.js';
import workouts from './actions/workouts.js';
import onboarding from './actions/onboarding.js';
import concerns from './actions/concerns.js';
import reminders from './actions/reminders.js';

export const RISKS = ['L1', 'L2', 'L3'];
export const SLOT_TYPES = ['member', 'members', 'trainer', 'plan', 'text', 'name', 'int', 'amount', 'method', 'enum', 'day', 'range', 'phone', 'email', 'page', 'bool', 'campaign', 'colours'];

const ALL = [
  ...members, ...memberships, ...payments, ...finance, ...trainers, ...attendance, ...messages, ...insights, ...misc,
  ...analytics, ...staff, ...leads, ...plans, ...memberEdits, ...notifications, ...lists, ...workflows, ...gym, ...workouts, ...onboarding, ...concerns, ...reminders,
];

function check(a) {
  const where = `jarvis action ${a.id || '(no id)'}`;
  if (!a.id || !/^[a-z_]+\.[a-z_]+$/.test(a.id)) throw new Error(`${where}: bad id`);
  if (!RISKS.includes(a.risk)) throw new Error(`${where}: risk must be L1/L2/L3`);
  if (!Array.isArray(a.permissions)) throw new Error(`${where}: permissions must be an array`);
  if (!a.title || !a.description) throw new Error(`${where}: title and description are required`);
  if (typeof a.run !== 'function') throw new Error(`${where}: run() is required`);
  if (typeof a.summarize !== 'function') throw new Error(`${where}: summarize() is required`);
  if (a.risk !== 'L1' && typeof a.verify !== 'function' && !a.noVerify) throw new Error(`${where}: writes must verify() the stored result`);
  if (a.routes && !Array.isArray(a.routes)) throw new Error(`${where}: routes must be an array`);
  if (a.undo && typeof a.undo.run !== 'function') throw new Error(`${where}: undo needs run()`);
  for (const [k, s] of Object.entries(a.slots || {})) {
    if (!SLOT_TYPES.includes(s.type)) throw new Error(`${where}: slot ${k} has unknown type ${s.type}`);
    if (s.required && !s.ask && s.default === undefined) throw new Error(`${where}: required slot ${k} needs a question`);
  }
  return Object.freeze(a);
}

const REGISTRY = new Map();
for (const a of ALL) {
  if (REGISTRY.has(a.id)) throw new Error(`jarvis action ${a.id} is defined twice`);
  REGISTRY.set(a.id, check(a));
}

/** Actions merged into another: the same list under two names. An old id
 *  (in a saved run, an audit row, a model's plan) still resolves. */
export const MERGED = Object.freeze({
  'workflows.collections': 'payments.pending',
  'workflows.win_back': 'insights.inactive_members',
});
export const canonicalId = (id) => MERGED[id] || id;
export const getAction = (id) => REGISTRY.get(canonicalId(id)) || null;
export const allActions = () => [...REGISTRY.values()];

/** Can this person run this action at all? */
export function permitted(action, portal) {
  if (!portal) return false;
  return action.permissions.every((p) => portal.permissions.includes(p));
}

/** Must the owner confirm first? L3 always; otherwise the action decides. */
export function needsConfirm(action, params, ctx) {
  if (action.risk === 'L3') return true;
  if (action.risk === 'L1') return false;
  if (typeof action.confirm === 'function') return !!action.confirm(params, ctx);
  return action.confirm === true || action.confirm === 'always';
}

/** The effective risk for this call (bulk messages escalate to L3). */
export function riskFor(action, params) {
  if (typeof action.riskFor === 'function') return action.riskFor(params) || action.risk;
  return action.risk;
}

/** What the status endpoint and the optional model planner see. */
export function catalogue(portal) {
  return allActions()
    .filter((a) => !a.hidden && permitted(a, portal))
    .map((a) => ({
      id: a.id, module: a.module, title: a.title, description: a.description, risk: a.risk,
      slots: Object.fromEntries(Object.entries(a.slots || {}).map(([k, s]) => [k, { type: s.type, required: !!s.required, ...(s.values ? { values: s.values } : {}) }])),
      examples: a.examples || [],
    }));
}

/** The full registry with its metadata, for the feature matrix and docs. */
export function describeAll() {
  return allActions().map((a) => ({
    id: a.id, module: a.module, title: a.title, risk: a.risk, riskFor: !!a.riskFor,
    confirm: a.risk === 'L3' ? 'always' : a.risk === 'L1' ? 'never' : (typeof a.confirm === 'function' ? 'depends' : a.confirm ? 'always' : 'never'),
    permissions: a.permissions, routes: a.routes || [], nav: a.nav || null, output: a.output || null,
    slots: Object.keys(a.slots || {}), verify: typeof a.verify === 'function', undo: !!a.undo, hidden: !!a.hidden,
    examples: a.examples || [],
  }));
}
