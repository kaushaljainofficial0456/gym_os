// ============================================================
// THE EXECUTOR -- runs a plan of registry actions, one step at a time.
//
//   * bounded: at most cfg.maxSteps steps, a timeout on every step and a
//     budget for the whole turn
//   * permission: the registry's keys against the signed-in person's portal
//     access, before anything runs (and every route checks again)
//   * confirmation: a step that needs it stops the turn. The step, and the
//     ones after it, are stored server-side as a pending run; nothing runs
//     until the owner confirms that run (once, within its time limit)
//   * verification: every write reads the stored result back before Jarvis
//     says it worked; a write that saved but cannot be read back is
//     reported as "unverified", never as done
//   * failure: a failed write stops the steps after it (they may depend on
//     it). Money is never moved back automatically.
//   * audit: one jarvis_audit row per step attempted
//   * reads in a row run together (each checked and audited on its own),
//     and a read that hit a server error or timeout is tried once more;
//     writes always run one at a time, in order, and are never retried
//   * stop: the owner can stop a confirmed run between steps (and a bulk
//     send between messages); what already ran stays done and is reported
// ============================================================
import { getAction, permitted, needsConfirm, riskFor } from './registry.js';
import { ActionError } from './errors.js';
import * as store from './store.js';
import { toSpeech, plural, SPOKEN_MAX } from './text.js';
import { navPage, cleanNavParams } from './nav.js';

const RANK = { L1: 1, L2: 2, L3: 3 };
const maxRisk = (a, b) => (RANK[a] >= RANK[b] ? a : b);
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));

function withTimeout(promise, ms, label) {
  let timer;
  const t = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new ActionError(`${label} took too long, so I stopped waiting.`, { status: 504, code: 'jarvis_step_timeout' })), ms);
  });
  return Promise.race([promise, t]).finally(() => clearTimeout(timer));
}

function applyDefaults(action, params) {
  for (const [k, s] of Object.entries(action.slots || {})) {
    if ((params[k] === undefined || params[k] === null) && s.default !== undefined) params[k] = s.default;
  }
  return params;
}

/** The minimum an undo needs, kept with the audit row. An action names
 *  any further params its undo reads in `undo.keep`. */
function undoState(action, params, result) {
  const p = { member: params.member?.id ? { id: params.member.id, name: params.member.name } : undefined, previousTrainerId: params.previousTrainerId, reason: params.reason };
  for (const k of action.undo?.keep || []) if (params[k] !== undefined) p[k] = clone(params[k]);
  return { p, r: { date: result?.date, already: result?.already } };
}

export const LIST_TTL_MS = 30 * 60_000;
const MAX_LISTS = 6;
const slim = (items) => items.slice(0, 200).map((m) => ({ id: m.id, name: m.name }));

/** Named lists older than LIST_TTL_MS are dropped; so is a stale "last list". */
export function pruneContext(c, now = Date.now()) {
  if (c.lists) {
    for (const [k, l] of Object.entries(c.lists)) if (!l?.at || now - l.at > LIST_TTL_MS) delete c.lists[k];
    if (!Object.keys(c.lists).length) delete c.lists;
  }
  if (c.lastList?.at && now - c.lastList.at > LIST_TTL_MS) { delete c.lastList; if (c.lastRef === 'list') delete c.lastRef; }
  if (c.lastIntent?.at && now - c.lastIntent.at > LIST_TTL_MS) delete c.lastIntent;
  if (c.lastChange?.at && now - c.lastChange.at > LIST_TTL_MS) delete c.lastChange;
  if (c.lastLead?.at && now - c.lastLead.at > LIST_TTL_MS) delete c.lastLead;
  if (c.done) { c.done = c.done.filter((d) => now - (d.at || 0) < 2 * LIST_TTL_MS); if (!c.done.length) delete c.done; }
  return c;
}

function rememberResult(conv, sum, actionId) {
  const c = conv.context;
  const at = Date.now();
  if (sum.list) {
    c.lastList = { kind: sum.list.kind, label: String(sum.list.label || '').slice(0, 120), items: slim(sum.list.items), at };
    c.lastRef = 'list';
    if (sum.list.items.length === 1) c.lastMember = { id: sum.list.items[0].id, name: sum.list.items[0].name };
  }
  if (sum.lists) {
    c.lists = c.lists || {};
    for (const [k, l] of Object.entries(sum.lists)) {
      if (!/^[a-z_]{2,30}$/.test(k) || !Array.isArray(l?.items)) continue;
      c.lists[k] = { label: String(l.label || k).slice(0, 120), items: slim(l.items), at };
    }
    const keys = Object.keys(c.lists).sort((a, b) => c.lists[b].at - c.lists[a].at);
    for (const k of keys.slice(MAX_LISTS)) delete c.lists[k];
  }
  if (sum.member) {
    c.lastMember = { id: sum.member.id, name: sum.member.name };
    c.lastRef = 'member';
    c.recent = [{ id: sum.member.id, name: sum.member.name }, ...(c.recent || []).filter((m) => m.id !== sum.member.id)].slice(0, 5);
  }
  if (sum.trainer?.id) c.lastTrainer = { id: sum.trainer.id, name: sum.trainer.name };
  // "he'll come for a trial tomorrow" just after adding Sanjay as an enquiry
  if (sum.lead?.name) c.lastLead = { name: String(sum.lead.name).slice(0, 80), at };
  if (actionId) c.lastAction = actionId;
}

/** The last question asked, so "what about last month?" can ask it again. */
function rememberIntent(conv, action, params) {
  if (action.risk !== 'L1' || ['lists', 'navigation', 'help'].includes(action.module)) return;
  const p = JSON.stringify(params || {});
  if (p.length <= 2000) conv.context.lastIntent = { action: action.id, params: JSON.parse(p), at: Date.now() };
}

/**
 * The last change Jarvis made in this chat: "and Neha too" does it again
 * for someone else, "undo that" undoes it, "what did you just do" says it.
 * The words as first said are kept, not the resolved ids.
 */
function rememberChange(conv, action, step, sum, { auditId, risk, who, whoId }) {
  const c = conv.context;
  const said = step?.said || step?.params || {};
  const p = JSON.stringify(said);
  const at = Date.now();
  c.lastChange = { action: action.id, params: p.length <= 2000 ? JSON.parse(p) : null, auditId, risk, who: who ? String(who).slice(0, 80) : undefined, whoId: whoId || undefined, text: String(sum.text || action.title).slice(0, 240), at };
  c.done = [{ text: String(sum.text || action.title).slice(0, 240), at }, ...(c.done || [])].slice(0, 5);
}

/** A member named in a step is "him/her" for the steps after it. */
function rememberMention(conv, params) {
  if (params?.member?.id) {
    conv.context.lastMember = { id: params.member.id, name: params.member.name };
    conv.context.lastRef = 'member';
  }
}

function navOf(sum) {
  const n = sum?.navigate;
  if (!n || !navPage(n.page)) return null;
  return { page: n.page, params: cleanNavParams(n.page, n.params), now: !!n.now, label: navPage(n.page).label };
}

function errorText(e) {
  if (e instanceof ActionError) return e.message;
  return 'Something went wrong on my side. Nothing more was done.';
}

const usesRef = (params) => /"ref":true|"list":"/.test(JSON.stringify(params || {}));
const transient = (e) => (e?.status >= 500 || e?.code === 'jarvis_step_timeout') && e?.code !== 'jarvis_disabled';

/** Can step `s` run alongside the reads before it? Only a read that leans
 *  on nothing an earlier step produces. */
function parallelRead(s) {
  const a = getAction(s.action);
  return !!a && a.risk === 'L1' && a.module !== 'lists' && !usesRef(s.params);
}

/** Has the owner asked to stop this confirmed run? */
async function stopAsked(env, runId) {
  if (!runId) return false;
  try { return await store.runStopRequested(env.db, { orgId: env.ctx.orgId, runId }); } catch { return false; }
}

/**
 * Run steps from `from`. opts: { runId, turnKey, confirmed (Set of step
 * indexes the owner already confirmed), confirmedRisk (index -> risk) }.
 * Returns { items, ask, pending, navigate }.
 */
export async function runSteps(env, steps, opts = {}) {
  const { db, cfg, ctx, brain } = env;
  const conv = ctx.conv;
  const started = Date.now();
  const items = [];
  let ask = null;
  let pending = null;
  let stopWrites = false;
  const limited = steps.slice(0, cfg.maxSteps);
  if (steps.length > cfg.maxSteps) {
    items.push({ status: 'skipped', actionId: null, title: 'Too many steps', text: `I can do up to ${cfg.maxSteps} things in one go, so I did the first ${cfg.maxSteps}. Ask me for the rest next.` });
  }

  // Reads that sit next to each other start together; each is still
  // permission-checked, audited and reported in order below.
  const early = new Map();
  const readOnce = async (action, params) => {
    const prep = action.prepare ? await withTimeout(action.prepare(ctx, params), cfg.stepTimeoutMs, action.title) : {};
    if (prep.ask) return { prep };
    const result = await withTimeout(action.run(ctx, params), cfg.stepTimeoutMs, action.title);
    return { prep, result };
  };
  const readStep = async (action, params) => {
    try { return await readOnce(action, params); } catch (e) {
      if (!transient(e) || Date.now() - started + cfg.stepTimeoutMs > cfg.turnBudgetMs) throw e;
      return { ...(await readOnce(action, params)), retried: true };
    }
  };
  const startGroup = (i) => {
    for (let j = i; j < limited.length && parallelRead(limited[j]) && (j === i || j - i < 4); j += 1) {
      if (early.has(j)) continue;
      const a = getAction(limited[j].action);
      if (!permitted(a, ctx.portal)) continue;
      const params = applyDefaults(a, clone(limited[j].params) || {});
      const p = readStep(a, params).then((v) => ({ ok: v, params }), (err) => ({ err, params }));
      early.set(j, p);
    }
  };

  for (let i = 0; i < limited.length; i += 1) {
    const step = limited[i];
    const action = getAction(step.action);
    if (opts.runId && action && action.risk !== 'L1' && i > 0 && await stopAsked(env, opts.runId)) {
      for (let k = i; k < limited.length; k += 1) {
        const a = getAction(limited[k].action);
        items.push({ status: 'stopped', actionId: a?.id || limited[k].action, title: a?.title || 'Step', text: `${a?.title || 'Step'}: not done -- you stopped it.` });
      }
      break;
    }
    if (!early.has(i) && parallelRead(step) && i + 1 < limited.length && parallelRead(limited[i + 1])) startGroup(i);
    const key = `${opts.runId || opts.turnKey}:${i}`;
    ctx.idem = (tag) => `jv-${key}-${tag}`.replace(/[^\w:.-]/g, '').slice(0, 80);
    const audit = (row) => store.writeAudit(db, {
      orgId: ctx.orgId, userId: ctx.userId, conversationId: conv.id, runId: opts.runId || null, brain, ...row,
    });

    if (!action) {
      await audit({ actionId: String(step.action || 'unknown').slice(0, 60), risk: 'L1', params: {}, status: 'unsupported' });
      items.push({ status: 'unsupported', actionId: step.action, title: 'Not supported', text: "That isn't something I can do yet." });
      continue;
    }
    if (Date.now() - started > cfg.turnBudgetMs) {
      items.push({ status: 'skipped', actionId: action.id, title: action.title, text: `${action.title}: skipped -- this request ran out of time. Ask again for it.` });
      continue;
    }
    if (stopWrites && action.risk !== 'L1') {
      items.push({ status: 'skipped', actionId: action.id, title: action.title, text: `${action.title}: not done, because an earlier step failed.` });
      continue;
    }
    if (!permitted(action, ctx.portal)) {
      await audit({ actionId: action.id, risk: action.risk, params: step.params, status: 'refused', error: 'missing permission' });
      items.push({ status: 'refused', actionId: action.id, title: action.title, text: `Your account isn't allowed to ${action.title.toLowerCase()}.` });
      if (action.risk !== 'L1') stopWrites = true;
      continue;
    }

    const t0 = Date.now();
    const confirmedHere = opts.confirmed?.has(i);
    if (early.has(i)) {
      const got = await early.get(i);
      const params = got.params;
      try {
        if (got.err) throw got.err;
        const { prep, result, retried } = got.ok;
        if (prep.ask) {
          conv.context.awaiting = { step: { action: action.id, params, said: step.params, guessed: step.guessed || undefined }, slot: prep.ask.slot || null, question: prep.ask.question, rest: limited.slice(i + 1), options: prep.ask.options || [], current: prep.ask.current, at: Date.now() };
          ask = { question: prep.ask.question, options: prep.ask.options || [] };
          items.push({ status: 'ask', actionId: action.id, title: action.title, text: prep.ask.question });
          break;
        }
        rememberMention(conv, params);
        const sum = action.summarize(ctx, params, result) || {};
        const auditId = await audit({ actionId: action.id, risk: action.risk, params, confirmation: 'none', status: 'ok', durationMs: Date.now() - t0 });
        rememberResult(conv, sum, action.id);
        rememberIntent(conv, action, params);
        items.push({ status: 'ok', actionId: action.id, title: action.title, risk: action.risk, text: sum.text, speak: sum.speak, display: sum.display || null, navigate: navOf(sum), auditId, undo: null, verified: true, parallel: true, retried: !!retried, durationMs: Date.now() - t0 });
      } catch (e) {
        if (!(e instanceof ActionError)) env.log?.('jarvis_step_error', action.id, e?.stack || e?.message);
        await audit({ actionId: action.id, risk: action.risk, params, confirmation: 'none', status: 'error', error: e?.message || String(e), durationMs: Date.now() - t0 });
        items.push({ status: 'error', actionId: action.id, title: action.title, text: errorText(e), code: e?.code || 'error' });
      }
      continue;
    }

    const params = applyDefaults(action, clone(step.params) || {});
    try {
      // 1. Resolve and validate. A prepared step from a confirmed run is
      //    used exactly as the owner saw it on the confirmation sheet.
      let prep = {};
      if (!(confirmedHere && step.prepared)) {
        prep = action.prepare ? await withTimeout(action.prepare(ctx, params), cfg.stepTimeoutMs, action.title) : {};
      }
      if (prep.ask) {
        conv.context.awaiting = {
          step: { action: action.id, params, said: step.params, guessed: step.guessed || undefined }, slot: prep.ask.slot || null, question: prep.ask.question,
          rest: limited.slice(i + 1), options: prep.ask.options || [], current: prep.ask.current, at: Date.now(),
        };
        ask = { question: prep.ask.question, options: prep.ask.options || [] };
        items.push({ status: 'ask', actionId: action.id, title: action.title, text: prep.ask.question });
        break;
      }
      rememberMention(conv, params);

      // 2. Confirmation checkpoint.
      const risk = riskFor(action, params);
      const covered = confirmedHere && RANK[risk] <= RANK[opts.confirmedRisk?.get(i) || 'L1'];
      // A write the trained tier proposed is always shown first, even one
      // that would otherwise run at once (a check-in, a note): the owner
      // sees exactly who and what before anything changes.
      if ((needsConfirm(action, params, ctx) || (step.guessed && action.risk !== 'L1')) && !covered) {
        pending = await checkpoint(env, limited, i, { action, params, preview: prep.preview, risk });
        await audit({ actionId: action.id, risk, params, confirmation: 'required', status: 'pending' });
        items.push({ status: 'confirm', actionId: action.id, title: action.title, text: pending.preview.items.length > 1 ? `Here is the plan -- ${plural(pending.preview.items.length, 'step')}. Confirm to go ahead.` : `${prep.preview?.say || pending.preview.title}. Confirm to go ahead.` });
        break;
      }

      // 3. Run, 4. verify, 5. summarise, 6. audit. A read that hit a
      //    server error is tried once more; a write never is.
      ctx.stopRequested = () => stopAsked(env, opts.runId);
      let result;
      try {
        result = await withTimeout(action.run(ctx, params), cfg.stepTimeoutMs, action.title);
      } catch (e) {
        if (action.risk !== 'L1' || !transient(e) || Date.now() - started + cfg.stepTimeoutMs > cfg.turnBudgetMs) throw e;
        result = await withTimeout(action.run(ctx, params), cfg.stepTimeoutMs, action.title);
      }
      let verified = true;
      if (action.risk !== 'L1' && action.verify) {
        try { verified = !!(await withTimeout(action.verify(ctx, params, result), cfg.stepTimeoutMs, 'Checking the result')).ok; } catch { verified = false; }
      }
      const sum = action.summarize(ctx, params, result) || {};
      const status = verified ? 'ok' : 'unverified';
      const canUndo = status === 'ok' && action.undo && (!action.undo.available || action.undo.available(params, result));
      const auditId = await audit({
        actionId: action.id, risk, params, confirmation: confirmedHere ? 'confirmed' : 'none', status,
        result: canUndo ? { undo: undoState(action, params, result) } : null, durationMs: Date.now() - t0,
      });
      rememberResult(conv, sum, action.id);
      if (status === 'ok') rememberIntent(conv, action, params);
      if (status === 'ok' && action.risk !== 'L1') rememberChange(conv, action, step, sum, { auditId: canUndo ? auditId : null, risk, who: params?.member?.name, whoId: params?.member?.id });
      const text = verified ? sum.text : `${sum.text} I could not confirm it saved, so please check ${action.risk === 'L1' ? 'the page' : 'before trying again'}.`;
      items.push({
        status, actionId: action.id, title: action.title, risk, text, speak: sum.speak, display: sum.display || null,
        navigate: navOf(sum), auditId, undo: canUndo ? { auditId, label: action.undo.label } : null, verified, durationMs: Date.now() - t0,
      });
    } catch (e) {
      const msg = errorText(e);
      if (!(e instanceof ActionError)) env.log?.('jarvis_step_error', action.id, e?.stack || e?.message);
      await audit({ actionId: action.id, risk: action.risk, params, confirmation: confirmedHere ? 'confirmed' : 'none', status: 'error', error: e?.message || String(e), durationMs: Date.now() - t0 });
      items.push({ status: 'error', actionId: action.id, title: action.title, text: msg, code: e?.code || 'error' });
      if (action.risk !== 'L1') stopWrites = true;
    }
  }
  return { items, ask, pending };
}

/**
 * Store step i and everything after it as one pending run, with a preview
 * of each write. Later steps that depend on an earlier step's result (a
 * member not yet registered, a list not yet read) are previewed by their
 * description and resolved when they run.
 */
async function checkpoint(env, steps, i, first) {
  const { db, cfg, ctx } = env;
  const batch = [{ action: first.action.id, params: first.params, said: steps[i].params, prepared: true, risk: first.risk, preview: first.preview || { title: first.action.title, lines: [] } }];
  let produces = !!first.action.produces;
  for (let j = i + 1; j < steps.length; j += 1) {
    const s = steps[j];
    const a = getAction(s.action);
    if (!a) { batch.push({ action: s.action, params: s.params, prepared: false, risk: 'L1', preview: { title: 'Not supported', lines: [] } }); continue; }
    const p = applyDefaults(a, clone(s.params) || {});
    if (a.risk === 'L1' || !permitted(a, ctx.portal)) {
      batch.push({ action: a.id, params: p, prepared: false, risk: 'L1', preview: { title: a.title, lines: [], read: a.risk === 'L1' } });
      produces = produces || a.risk === 'L1';
      continue;
    }
    if (produces && usesRef(p)) {
      batch.push({ action: a.id, params: p, prepared: false, risk: a.risk, preview: { title: a.describe ? a.describe(p) : a.title, lines: [], later: true } });
      produces = produces || !!a.produces;
      continue;
    }
    try {
      const pr = a.prepare ? await withTimeout(a.prepare(ctx, p), cfg.stepTimeoutMs, a.title) : {};
      if (pr.ask) batch.push({ action: a.id, params: s.params, prepared: false, risk: a.risk, preview: { title: a.describe ? a.describe(p) : a.title, lines: [], later: true } });
      else { rememberMention(ctx.conv, p); batch.push({ action: a.id, params: p, prepared: true, risk: riskFor(a, p), preview: pr.preview || { title: a.title, lines: [] } }); }
    } catch (e) {
      batch.push({ action: a.id, params: s.params, prepared: false, risk: a.risk, preview: { title: a.describe ? a.describe(p) : a.title, lines: [], warnings: [errorText(e)] } });
    }
    produces = produces || !!a.produces;
  }
  const writes = batch.filter((b) => !b.preview?.read);
  const risk = batch.reduce((r, b) => maxRisk(r, b.risk), 'L1');
  const preview = {
    title: writes.length > 1 ? `${plural(writes.length, 'change')} to confirm` : (batch[0].preview.title || batch[0].action),
    risk,
    items: batch.map((b) => ({ action: b.action, risk: b.risk, title: b.preview.title, lines: b.preview.lines || [], warnings: b.preview.warnings || [], later: !!b.preview.later, read: !!b.preview.read, recipients: b.preview.recipients || undefined })),
  };
  // which tier planned it travels with the run, so the audit after Confirm says so too
  const plan = { steps: batch.map((b, k) => ({ action: b.action, params: b.params, said: k === 0 ? b.said : steps[i + k]?.params, prepared: b.prepared, risk: b.risk })), brain: env.brain || undefined };
  const run = await store.createRun(db, ctx.conv, { plan, preview, ttlMin: cfg.confirmTtlMin });
  ctx.conv.context.pendingRunId = run.id;
  return { runId: run.id, expiresAt: run.expiresAt, preview, voiceConfirm: risk !== 'L3' };
}

/** Confirm or cancel a pending run. Throws ActionError (404/409) when it can't. */
export async function decide(env0, runId, decision) {
  const { db, ctx } = env0;
  const run = await store.getRun(db, { orgId: ctx.orgId, userId: ctx.userId, runId });
  const env = run?.plan?.brain ? { ...env0, brain: run.plan.brain } : env0;
  if (!run || run.conversation_id !== ctx.conv.id) throw new ActionError('That request was not found.', { status: 404, code: 'run_not_found' });
  if (run.status !== 'pending') {
    const word = { confirmed: 'already confirmed', done: 'already done', failed: 'already run', cancelled: 'cancelled', expired: 'expired' }[run.status] || run.status;
    throw new ActionError(`That request was ${word}. Nothing more was done.`, { status: 409, code: 'run_not_pending' });
  }
  if (Date.parse(run.expires_at) <= Date.now()) {
    await store.expireStaleRuns(db, { orgId: ctx.orgId, userId: ctx.userId });
    throw new ActionError('That confirmation expired. Ask me again and I will prepare it fresh.', { status: 409, code: 'run_expired' });
  }
  const won = await store.decideRun(db, run, decision);
  if (!won) throw new ActionError('That request was already handled. Nothing more was done.', { status: 409, code: 'run_not_pending' });
  if (ctx.conv.context.pendingRunId === run.id) delete ctx.conv.context.pendingRunId;

  if (decision !== 'confirm') {
    for (const s of run.plan.steps) {
      const a = getAction(s.action);
      if (a && a.risk !== 'L1') {
        await store.writeAudit(db, { orgId: ctx.orgId, userId: ctx.userId, conversationId: ctx.conv.id, runId: run.id, actionId: a.id, risk: s.risk || a.risk, params: s.params, confirmation: 'cancelled', status: 'refused', error: 'cancelled by the owner', brain: env.brain });
      }
    }
    await store.finishRun(db, run, { status: 'cancelled', result: null });
    return { items: [{ status: 'cancelled', actionId: null, title: 'Cancelled', text: 'Cancelled. Nothing was changed.' }], ask: null, pending: null };
  }

  const confirmed = new Set();
  const confirmedRisk = new Map();
  run.plan.steps.forEach((s, k) => {
    const a = getAction(s.action);
    // What the owner saw is what they approved: a step previewed in full
    // runs at up to the risk shown; a step previewed only by description
    // is covered unless it turns out to be L3, which gets its own sheet.
    if (s.prepared) { confirmed.add(k); confirmedRisk.set(k, s.risk); } else if (a && a.risk !== 'L3') { confirmed.add(k); confirmedRisk.set(k, 'L2'); }
  });
  const out = await runSteps(env, run.plan.steps, { runId: run.id, confirmed, confirmedRisk });
  const failed = out.items.some((x) => x.status === 'error' || x.status === 'unverified');
  await store.finishRun(db, run, { status: failed ? 'failed' : 'done', result: { items: out.items.map((x) => ({ actionId: x.actionId, status: x.status, auditId: x.auditId || null })) } });
  return out;
}

/** Ask a confirmed run to stop between steps. Steps already done stay done. */
export async function requestStop(env, runId) {
  const { db, ctx } = env;
  const run = await store.getRun(db, { orgId: ctx.orgId, userId: ctx.userId, runId });
  if (!run) throw new ActionError('That request was not found.', { status: 404, code: 'run_not_found' });
  if (run.status === 'pending') return decide(env, runId, 'cancel');
  if (run.status !== 'confirmed') throw new ActionError('That request has already finished.', { status: 409, code: 'run_finished' });
  await store.requestRunStop(db, run);
  return { items: [{ status: 'stopped', actionId: null, title: 'Stopping', text: 'Stopping after the current step. Anything already done stays done.' }], ask: null, pending: null };
}

/** Undo a recent step that offered it. */
export async function undo(env, auditId) {
  const { db, cfg, ctx } = env;
  const row = await store.getAudit(db, { orgId: ctx.orgId, auditId });
  if (!row || row.user_id !== ctx.userId) throw new ActionError('That action was not found.', { status: 404, code: 'audit_not_found' });
  if (row.status === 'undone') throw new ActionError('That was already undone.', { status: 409, code: 'already_undone' });
  const action = getAction(row.action_id);
  const state = row.result?.undo;
  if (!action?.undo || !state || row.status !== 'ok') throw new ActionError('That action cannot be undone from here.', { status: 422, code: 'not_undoable' });
  if (Date.now() - Date.parse(row.created_at) > cfg.undoWindowMin * 60_000) throw new ActionError(`Undo is available for ${cfg.undoWindowMin} minutes. Make the change from the page instead.`, { status: 409, code: 'undo_expired' });
  if (!permitted(action, ctx.portal)) throw new ActionError("Your account isn't allowed to change that.", { status: 403, code: 'forbidden' });
  const t0 = Date.now();
  try {
    const text = await withTimeout(action.undo.run(ctx, state.p || {}, state.r || {}), cfg.stepTimeoutMs, 'Undo');
    await store.markAudit(db, { orgId: ctx.orgId, auditId, status: 'undone' });
    await store.writeAudit(db, { orgId: ctx.orgId, userId: ctx.userId, conversationId: ctx.conv?.id || row.conversation_id, actionId: `${action.id}.undo`, risk: 'L2', params: { auditId, member: state.p?.member }, confirmation: 'none', status: 'ok', brain: 'undo', durationMs: Date.now() - t0 });
    return { items: [{ status: 'ok', actionId: `${action.id}.undo`, title: action.undo.label, text }], ask: null, pending: null };
  } catch (e) {
    await store.writeAudit(db, { orgId: ctx.orgId, userId: ctx.userId, conversationId: ctx.conv?.id || row.conversation_id, actionId: `${action.id}.undo`, risk: 'L2', params: { auditId }, confirmation: 'none', status: 'error', error: e?.message, brain: 'undo', durationMs: Date.now() - t0 });
    throw e instanceof ActionError ? e : new ActionError('The undo did not go through. Nothing else was changed.', { status: 422, code: 'undo_failed' });
  }
}

/** One reply from a set of step results. */
export function compose(out, { extra = [], brainNote } = {}) {
  const texts = [...extra, ...out.items.map((x) => x.text)].filter(Boolean);
  if (brainNote) texts.push(brainNote);
  const text = texts.join('\n') || 'Done.';
  const speakParts = out.items.map((x) => x.speak || x.text).filter(Boolean);
  const navigate = out.items.map((x) => x.navigate).find((n) => n?.now) || null;
  return {
    text,
    speak: toSpeech([...extra, ...speakParts].join(' '), { max: SPOKEN_MAX }),
    items: out.items,
    ask: out.ask || null,
    pending: out.pending || null,
    navigate,
  };
}
