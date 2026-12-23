// ============================================================
// JARVIS -- the owner's voice and text assistant. /api/jarvis/*
//
// Owner only. Every action Jarvis takes is a call to an existing route with
// the owner's own credential (services/jarvis/inject.js), so the route's
// permission checks, validation, gym isolation and audit all apply again.
// This file only adds: the owner gate, rate limits, the kill switch, the
// conversation store and the confirmation flow.
//
// Refusals are 403/409/422/429/501/503 -- never 401, which the web app
// treats as "signed out".
// ============================================================
import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth.js';
import { rateLimit } from '../rateLimit.js';
import { validate } from '../validate.js';
import { resolvePortalAccess } from '../services/manager/permissions.js';
import { dayKey } from '../utils/time.js';
import { jarvisConfig, ELEVEN_VOICES, ELEVEN_FAST } from '../services/jarvis/config.js';
import { makeCaller, JARVIS_CALL_HEADER } from '../services/jarvis/inject.js';
import * as store from '../services/jarvis/store.js';
import { plan } from '../services/jarvis/planner.js';
import { runSteps, decide, undo, compose, pruneContext, requestStop } from '../services/jarvis/executor.js';
import { isYes, isNo, parseSlotValue, looksLikeCommand, retryQuestion, KEEP, parsePhone, parseEmail, spokenDigits, spokenEmail, dropTask, LET_ME_FINISH, phoneInPieces, pickOption, parse } from '../services/jarvis/parser.js';
import { catalogue, getAction } from '../services/jarvis/registry.js';
import { llmAvailable } from '../services/jarvis/llm.js';
import { ActionError } from '../services/jarvis/errors.js';
import { isLocalUrl } from '../services/jarvis/llm.js';
import { guideTopic, SPECIFIC } from '../services/jarvis/appGuide.js';
import { confirmReply, closingKind } from '../services/jarvis/replies.js';
import { amendStep, valuesIn } from '../services/jarvis/amend.js';
import { smallTalk, modelTalk, warmModel, figuresFor, needsFigures, offTopic } from '../services/jarvis/talk.js';
import { consult } from '../services/jarvis/consult.js';
import { retire, SAYS_WRONG } from '../services/jarvis/answers.js';
import { activeProviders, canSearch, PROVIDERS, modelOf } from '../services/jarvis/brain.js';
import { gymFigures } from '../services/jarvis/figures.js';
import * as memory from '../services/jarvis/memory.js';
import * as briefing from '../services/jarvis/briefing.js';
import * as fuEngine from '../services/followups/engine.js';

const AWAIT_TTL_MS = 15 * 60_000;
const log = (...a) => console.warn('[jarvis]', ...a);

export const SUGGESTIONS = [
  'Give me a complete overview of my gym today',
  'Who expires this week? Separate the ones who owe money',
  'Which members are at risk of leaving?',
  'Why has attendance fallen this month?',
  'Show pending payments',
  'Compare this month with last month',
];

/** The Jarvis screen's starter commands, grouped. Each one is planned by
 *  the built-in rules alone (tested), so a tap never lands on "I didn't
 *  catch that", with or without a model. */
export const SUGGESTION_GROUPS = [
  { id: 'today', title: 'Today', items: ['Give me a complete overview of my gym today', 'Who checked in today?', 'Show pending payments'] },
  { id: 'members', title: 'Members', items: ['Who expires this week? Separate the ones who owe money', 'Which members are at risk of leaving?', 'Add a new member'] },
  { id: 'money', title: 'Money', items: ["What's this month's revenue?", 'Compare this month with last month', 'Show the collections desk'] },
  { id: 'team', title: 'Team & enquiries', items: ['Which trainers are absent today?', 'Show the leads we haven\'t called back yet', 'Why has attendance fallen this month?'] },
];

const OFFER_TTL_MS = 3 * 60_000;
const TALK_TTL_MS = 10 * 60_000;
const LEARN_TTL_MS = 3 * 60_000;
const quote = (t) => `“${String(t).slice(0, 120)}”`;
// "Renewed Rahul" -> "renewed Rahul"; a name stays as it is
const lower1 = (t) => String(t || '').replace(/^(Renewed|Recorded|Checked|Added|Made|Sent|Assigned|Changed|Updated|Froze|Unfroze|Deactivated|Reactivated|Archived|Extended|Saved|Created|Set|Moved|Cancelled|Refunded|Marked|Send|Renew|Record|Check|Add|Make|Assign|Change|Update|Freeze|Unfreeze|Deactivate|Reactivate|Archive|Extend|Create|Cancel|Refund|Mark)\b/, (w) => w.toLowerCase());
// what to say instead, for a change Jarvis can't take back itself
function noUndo(lc) {
  const first = String(lc.who || lc.params?.member?.name || '').split(/\s+/)[0];
  const them = first || 'them';
  return ({
    'memberships.freeze': `Say "unfreeze ${them}" to reverse it -- the days are added back.`,
    'memberships.unfreeze': `Say "freeze ${them}" to pause it again.`,
    'members.deactivate': `Say "reactivate ${them}" to bring them back.`,
    'messages.remind': "A message that's been sent can't be taken back.",
    'messages.whatsapp': "A message that's been sent can't be taken back.",
    'payments.record': "Money that's recorded is corrected from the member's page, under Payments.",
    'memberships.renew': "A renewal with money recorded is corrected from the member's page, under Payments and Membership.",
    'payments.refund': "A refund can't be reversed from here.",
    'members.note': "Delete the note from the member's page.",
  })[lc.action] || 'Change it from its page instead.';
}
// "undo that", "take it back": the last change Jarvis made, not something it learned
const UNDO_SAY = /^(?:(?:jarvis|please|ok|okay|no|oh|sorry|wait|arre)[,\s]+)*(?:undo(?: (?:that|it|this|the last (?:one|change|thing)|what you (?:just )?did))?|reverse (?:that|it|the last change)|take (?:that|it) back|wapas (?:le lo|karo|kar do)|undo kar do|cancel (?:what you just did|that change|the last change))(?:[,\s]+(?:please|jarvis))*[.!]*$/i;
// "what did you just do", "what have you changed"
const WHAT_DONE = /^(?:(?:jarvis|so|ok|okay|wait)[,\s]+)*(?:what (?:did|have) you (?:just )?(?:do|done|change|changed|make|made)|what (?:changes )?did you (?:just )?make|what just happened|what was (?:just )?done|abhi kya kiya|tumne kya kiya|kya kiya tumne|kya kiya abhi)(?: just now| now| today| so far| for me)?[?.!]*$/i;
const IS_DONE = /^(?:(?:jarvis|so|ok|okay|and|hello|hey)[,\s]+)*(?:is (?:it|that|this) (?:done|finished|complete|completed|saved)|(?:did|has) (?:it|that) (?:work|go through|get done|happen|been done|gone through|worked|saved)|(?:was|has) (?:it|that) (?:been )?(?:done|saved)|done already|all done|(?:kya\s+)?(?:ho gaya|ho gya|hogaya|hua|ho gayi|hogayi)(?:\s+(?:kya|na|ki nahi|hai))?|kaam ho gaya(?:\s+kya)?)[?.!]*$/i;
const UNDO_TTL_MS = 10 * 60_000;
const pendingOf = (run) => ({ runId: run.id, expiresAt: run.expires_at, preview: run.preview, voiceConfirm: run.preview?.risk !== 'L3' });

/**
 * "make it 6 months", "no, not Rahul -- Priya": the waiting card's request
 * with that one thing changed, as fresh steps (each shown again before it
 * runs), or { same } when it already says that, or null.
 */
/** Another question's answer in what was said: { slot: value }, only empty slots. */
function otherSlotsOf(aw, text, penv) {
  const action = getAction(aw.step?.action);
  if (!action) return {};
  const asked = action.slots?.[aw.slot]?.type;
  // the words of a message, a name or a reason are taken as they are
  if (!asked || ['text', 'name'].includes(asked)) return {};
  const got = valuesIn(action.id, text, penv, { only: ['plan', 'method', 'amount', 'days', 'startDate', 'email', 'phone'] });
  const said = aw.step.said || aw.step.params || {};
  for (const k of Object.keys(got)) if (k === aw.slot || (said[k] != null && said[k] !== '')) delete got[k];
  return got;
}
const slotWords = (k, v) => ({ plan: v?.months ? `${v.months === 12 ? '1 year' : `${v.months} month${v.months === 1 ? '' : 's'}`}` : `the ${v?.name} plan`, method: { upi: 'UPI', cash: 'cash', card: 'card', bank: 'bank transfer' }[v] || v, amount: `₹${Number(v).toLocaleString('en-IN')}`, days: `${v} days`, startDate: `starting ${v}`, email: v, phone: v }[k] || String(v));

function cardChange(text, run, penv) {
  const steps = run?.plan?.steps || [];
  if (!steps.length || steps.some((st) => !st.said)) return null;
  for (let k = 0; k < steps.length; k += 1) {
    if (getAction(steps[k].action)?.risk === 'L1') continue;
    const am = amendStep(text, { action: steps[k].action, params: steps[k].said }, penv);
    if (!am) continue;
    if (!am.changed.length) return { same: am.same };
    return { changed: am.changed, steps: steps.map((st, j) => ({ action: st.action, params: j === k ? am.params : st.said, guessed: true })) };
  }
  return null;
}
/** "Did you mean …?" options from the trained tier's closest intents: each sends a request the rules understand. */
const SUGGEST_TEXT = {
  'payments.pending>messages.remind': ['Remind everyone who owes', 'remind everyone who owes money'],
  'members.expiring>messages.remind': ['Remind members expiring this week', 'send renewal reminders to everyone expiring this week'],
};
function suggestions(labels, portal) {
  const out = [];
  for (const l of labels || []) {
    if (SUGGEST_TEXT[l]) { out.push({ label: SUGGEST_TEXT[l][0], value: SUGGEST_TEXT[l][1] }); continue; }
    const a = getAction(l);
    if (!a || a.hidden || !a.examples?.length || !portal?.permissions || !a.permissions.every((x) => portal.permissions.includes(x))) continue;
    // Reads only, and none that needs a name: an example ("renew Rahul…",
    // "show Amit's clients") names someone who may not be in this gym.
    if (a.risk !== 'L1') continue;
    if (Object.values(a.slots || {}).some((s) => s.required && ['member', 'members', 'trainer'].includes(s.type))) continue;
    const ex = a.examples[0];
    out.push({ label: ex[0].toUpperCase() + ex.slice(1), value: ex });
  }
  return out.slice(0, 3);
}
// Not followed: asked again the way a person would, never a list of commands.
const AGAIN = [
  "Sorry, I didn't follow that. Can you say it another way?",
  "I didn't quite get that one. Tell me again, a little differently?",
  "Hmm, I'm not sure what you meant there. Say it once more for me?",
];
const askAgain = (t) => AGAIN[[...String(t)].reduce((a, ch) => a + ch.charCodeAt(0), 0) % AGAIN.length];

function refuse(res, e) {
  const status = [403, 404, 409, 422, 429].includes(e?.status) ? e.status : 422;
  return res.status(status).json({ error: e?.message || 'That could not be done.', code: e?.code || 'refused' });
}

export default function jarvisRoutes(db) {
  const r = Router();

  // Jarvis never calls Jarvis: an inner step that tried would loop.
  r.use((req, res, next) => (req.get(JARVIS_CALL_HEADER)
    ? res.status(403).json({ error: 'Jarvis cannot call itself.', code: 'jarvis_recursion' })
    : next()));
  r.use(requireAuth);
  r.use(async (req, res, next) => {
    try {
      if (req.user.role !== 'GYM_OWNER') return res.status(403).json({ error: 'Jarvis is available to the gym owner.', code: 'jarvis_owner_only' });
      const access = await resolvePortalAccess(db, { userId: req.user.sub, role: req.user.role, orgId: req.user.org });
      if (!access || !req.user.org) return res.status(403).json({ error: 'Jarvis is not available for this account.', code: 'jarvis_forbidden' });
      req.orgId = req.user.org;
      req.portal = access;
      req.jarvisCfg = jarvisConfig();
      next();
    } catch (e) { next(e); }
  });
  const live = (req, res, next) => (req.jarvisCfg.enabled
    ? next()
    : res.status(503).json({ error: 'Jarvis is turned off for now. Everything else works as usual.', code: 'jarvis_disabled' }));

  const COMMAND_START = /^(?:show|open|list|go to|how many|how much|who|which|what|cancel|stop|never ?mind|forget it|renew|record|add|remind|check in|freeze|refund)\b/i;
  const byUser = (req) => req.user?.sub || 'anon';
  const chatLimit = rateLimit({ windowMs: 60_000, max: 30, keyFn: byUser });
  const gymDayLimit = rateLimit({ windowMs: 24 * 60 * 60_000, max: 600, keyFn: (req) => `jarvis-gym:${req.orgId || 'none'}` });
  const confirmLimit = rateLimit({ windowMs: 60_000, max: 30, keyFn: byUser });
  const voiceLimit = rateLimit({ windowMs: 60_000, max: 20, keyFn: byUser });
  // Spoken replies go sentence by sentence, so a reply is a few requests.
  const ttsLimit = rateLimit({ windowMs: 60_000, max: 90, keyFn: byUser });

  // "okay so make a template ... name it Legs C and add front squat..." while
  // Jarvis waited for the template's name: the whole request said again, not
  // the name (the owner's own session, 2026-12-13 -- the sentence became a
  // 100-letter template name). Read by the rules alone: the same action,
  // naming who or what it is for.
  function restatedRequest(text, aw, penv) {
    if (!aw?.step?.action || String(text).trim().split(/\s+/).length < 5) return false;
    if (aw.options?.length && pickOption(aw.options, text)) return false;
    let again;
    try { again = parse(text, penv); } catch { return false; }
    const named = (p) => !!(p?.name || p?.member?.name || p?.members?.names?.length || p?.trainer?.name || p?.lead);
    return !!again?.steps?.some((st) => st.action === aw.step.action && named(st.params));
  }

  function context(req, conv) {
    const cfg = req.jarvisCfg;
    const ctx = {
      call: makeCaller(req, { timeoutMs: cfg.stepTimeoutMs }),
      db, orgId: req.orgId, userId: req.user.sub, tz: req.tz, today: dayKey(new Date(), req.tz), portal: req.portal, conv,
      idem: () => { throw new Error('idem() is set per step'); },
    };
    return { db, cfg, ctx, brain: 'rules', log };
  }

  // "Done, sir.": how the owner asked to be addressed, on a finished change
  async function addressed(req, out) {
    const word = await memory.addressOf(db, { orgId: req.orgId, userId: req.user.sub }).catch(() => null);
    if (!word || !out?.items?.length) return out;
    const LEAD = /^(Done|Ready|Okay|Got it|Noted)([.!,])\s*/;
    let used = false;
    const items = out.items.map((x) => {
      // only a task Jarvis did: not its own replies ("Okay, sir. I'll call you that")
      if (used || x.status !== 'ok' || !x.text || !x.actionId || new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(x.text.slice(0, 40))) return x;
      const a = x.actionId ? getAction(x.actionId) : null;
      const lead = LEAD.exec(x.text);
      const put = (t) => {
        const l = LEAD.exec(t);
        return l ? `${l[1]}, ${word}${l[2] === ',' ? '.' : l[2]} ${t.slice(l[0].length)}`.trim() : `Done, ${word}. ${t}`;
      };
      if (!lead && !(a && a.risk !== 'L1' && x.actionId !== 'messages.whatsapp')) return x;
      used = true;
      return { ...x, text: put(x.text), ...(x.speak ? { speak: put(x.speak) } : {}) };
    });
    return { ...out, items };
  }

  async function finish(req, res, conv, out, opts = {}) {
    out = await addressed(req, out);
    const reply = compose(out, opts);
    if (opts.quiet) reply.quiet = true;
    await store.saveContext(db, conv);
    await store.addMessage(db, conv, { role: 'assistant', text: reply.text, data: { items: reply.items, ask: reply.ask, pending: reply.pending, navigate: reply.navigate, ...(reply.quiet ? { quiet: true } : {}) } });
    res.json({ conversationId: conv.id, reply, brain: opts.brain || 'rules' });
  }

  /* ─────────────── status ─────────────── */
  r.get('/status', (req, res) => {
    const cfg = req.jarvisCfg;
    const cloud = activeProviders(cfg);
    const model = llmAvailable(cfg) || cloud.length > 0;
    const groups = {};
    for (const a of catalogue(req.portal)) (groups[a.module] ||= []).push({ id: a.id, title: a.title, risk: a.risk, example: a.examples[0] || null });
    res.json({
      enabled: cfg.enabled,
      brain: { mode: model ? 'model' : 'rules', provider: model ? cfg.llmProvider : 'rules', model: cloud.length ? modelOf(cloud[0], cfg) : model ? (cfg.llmModel || null) : null, fallback: 'rules', configured: cfg.llmProvider, llmMode: cfg.llmMode,
        // the hosted models answering here, in order; names only, never a key
        ...(cloud.length ? { providers: cloud.map((id) => PROVIDERS[id].label), web: canSearch(cfg), data: cfg.cloudData } : {}) },
      voice: {
        stt: cfg.sttUrl ? 'server' : 'browser',
        tts: cfg.ttsEngine === 'browser' ? 'browser' : 'server',
        engine: cfg.ttsEngine,
        voices: cfg.ttsEngine === 'elevenlabs' ? [
          ...(Object.values(ELEVEN_VOICES).some((v) => v.id === cfg.elevenVoice) ? [] : [{ id: 'default', label: "This gym's voice" }]),
          ...Object.entries(ELEVEN_VOICES).map(([id, v]) => ({ id, label: v.label })),
        ] : [],
      },
      limits: { maxTextChars: cfg.maxTextChars, maxSteps: cfg.maxSteps, confirmTtlMin: cfg.confirmTtlMin, undoWindowMin: cfg.undoWindowMin },
      capabilities: groups,
      suggestions: SUGGESTIONS,
      suggestionGroups: SUGGESTION_GROUPS,
    });
  });

  /* ─────────────── chat ─────────────── */
  r.post('/chat', live, chatLimit, gymDayLimit, validate(z.object({
    text: z.string().trim().min(1, 'Say something').max(600, 'Keep it under 600 characters'),
    conversationId: z.string().max(60).optional().nullable(),
    // wake: said after "Jarvis" with Jarvis mode on
    source: z.enum(['text', 'voice', 'wake', 'suggestion', 'option']).optional().default('text'),
    // What else the speech recogniser thought was said (voice only).
    alts: z.array(z.string().trim().max(600)).max(5).optional(),
    // Jarvis mode: false when said in the few seconds after a reply without
    // "Jarvis" -- possibly not meant for Jarvis, so any change waits for
    // Confirm and a sentence it doesn't understand gets no spoken reply.
    addressed: z.boolean().optional(),
  })), async (req, res, next) => {
    try {
      const { conversationId } = req.body;
      let text = req.body.text;
      let conv = null;
      if (conversationId) {
        conv = await store.getConversation(db, { orgId: req.orgId, userId: req.user.sub, conversationId });
        if (!conv) return res.status(404).json({ error: 'That conversation was not found.', code: 'conversation_not_found' });
      }
      if (!conv) conv = await store.createConversation(db, { orgId: req.orgId, userId: req.user.sub, title: text.slice(0, 60) });
      await store.expireStaleRuns(db, { orgId: req.orgId, userId: req.user.sub });
      await store.addMessage(db, conv, { role: 'user', text, data: { source: req.body.source } });
      const env = context(req, conv);
      const penv = { today: env.ctx.today, tz: req.tz };
      const turnKey = `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const c = pruneContext(conv.context);
      let out = null;
      const extra = [];
      let brainNote;
      let setAside = null;
      let heldRun = null;
      // a question Jarvis asked, kept while the owner checks something first
      let heldAsk = null;
      // "leave this work", "forget it, show pending payments": the owner
      // drops what Jarvis was on; anything after it is a new request.
      const drop = dropTask(text);
      const dropRest = drop?.rest && looksLikeCommand(drop.rest, penv) ? drop.rest : '';
      const dropped = (what) => ({ items: [{ status: 'cancelled', actionId: what || null, title: 'Dropped', text: "Okay, I've dropped that." }] });

      // 1. A pending confirmation: "yes" confirms (not L3 -- that needs the
      //    button), "no" cancels, anything else sets it aside.
      if (c.pendingRunId) {
        const run = await store.getRun(db, { orgId: req.orgId, userId: req.user.sub, runId: c.pendingRunId });
        if (run && run.status === 'pending' && Date.parse(run.expires_at) > Date.now()) {
          if (drop && dropRest) {
            await store.cancelOpenRuns(db, conv);
            delete c.pendingRunId;
            extra.push("Okay, I've dropped that -- nothing was changed.");
            text = dropRest;
          } else if (drop) {
            try { out = await decide(env, run.id, 'cancel'); } catch (e) { if (!(e instanceof ActionError)) throw e; out = { items: [{ status: 'error', text: e.message }] }; }
          } else if (isYes(text)) {
            if (run.preview?.risk === 'L3') {
              out = { items: [{ status: 'ask', actionId: null, title: 'Confirm on screen', text: 'This one moves money, changes access or messages several members, so please tap Confirm on the card.' }], pending: { runId: run.id, expiresAt: run.expires_at, preview: run.preview, voiceConfirm: false } };
            } else {
              try { out = await decide(env, run.id, 'confirm'); } catch (e) { if (!(e instanceof ActionError)) throw e; out = { items: [{ status: 'error', text: e.message }] }; }
            }
          } else if (isNo(text)) {
            try { out = await decide(env, run.id, 'cancel'); } catch (e) { if (!(e instanceof ActionError)) throw e; out = { items: [{ status: 'error', text: e.message }] }; }
          } else if (['wait', 'ask'].includes(confirmReply(text))) {
            // "hold on", "okay thanks, that'll be all": the request keeps
            // waiting, and the owner is asked plainly -- never a guess
            const what = (run.preview?.items || []).filter((x) => !x.read).map((x) => x.title).filter(Boolean)[0] || run.preview?.title || 'this';
            out = { items: [{ status: 'ask', actionId: null, title: 'Still waiting', text: confirmReply(text) === 'wait' ? `Sure, take your time. I'm holding this for you: ${String(what).replace(/^[A-Z]/, (ch) => ch.toLowerCase())}. Say yes or no when you're ready.` : `Just to be sure: should I go ahead with ${String(what).replace(/^[A-Z]/, (ch) => ch.toLowerCase())}? Say yes or no.` }], pending: { runId: run.id, expiresAt: run.expires_at, preview: run.preview, voiceConfirm: run.preview?.risk !== 'L3' } };
          } else if (cardChange(text, run, penv)) {
            const am = cardChange(text, run, penv);
            if (am.same) {
              out = { items: [{ status: 'ask', actionId: null, title: 'Still waiting', text: `It's already ${am.same.join(' and ')}. Say yes to go ahead, or tell me what to change.` }], pending: pendingOf(run) };
            } else {
              // the old card is cancelled (and audited as such); the changed
              // request is checked and shown again, never run from here
              try { await decide(env, run.id, 'cancel'); } catch (e) { if (!(e instanceof ActionError)) throw e; }
              delete c.pendingRunId;
              extra.push(`Okay, I changed ${am.changed.join(' and ')}.`);
              out = await runSteps(env, am.steps, { turnKey });
            }
          } else {
            // decided below: a question leaves the card waiting; anything
            // that would change something sets it aside
            heldRun = run;
            setAside = run;
          }
        } else {
          delete c.pendingRunId;
        }
      }

      // 2. An answer to a question Jarvis asked ("Which plan?").
      if (!out && c.awaiting) {
        const aw = c.awaiting;
        const action0 = getAction(aw.step?.action);
        if (drop && dropRest) {
          delete c.awaiting;
          extra.push("Okay, I've dropped that.");
          text = dropRest;
        } else if (isNo(text) || drop || closingKind(text) === 'bye') {
          delete c.awaiting;
          out = dropped(aw.step?.action);
        } else if (LET_ME_FINISH.test(text)) {
          // "listen completely, then answer": the owner wasn't done
          aw.at = Date.now();
          out = { items: [{ status: 'ask', actionId: aw.step.action, title: action0?.title || 'Question', text: "Sorry. Go ahead, I'm listening." }], ask: { question: aw.question, options: aw.options || [] } };
        } else if (restatedRequest(text, aw, penv) || Date.now() - (aw.at || 0) > AWAIT_TTL_MS || (looksLikeCommand(text, penv)
          // "the one ending in 4521" names one of the choices offered, even
          // though "ending" alone reads like "memberships ending soon"
          && !(aw.options?.length && pickOption(aw.options, text))
          // the words of a message are taken as they are, unless they are
          // plainly a new request ("show pending payments")
          && (getAction(aw.step?.action)?.slots?.[aw.slot]?.type !== 'text' || COMMAND_START.test(text.trim())))) {
          // "what plans do we have?" while asked how Rahul paid: answered,
          // and the question kept (a new change drops it, as before)
          if (!restatedRequest(text, aw, penv) && Date.now() - (aw.at || 0) <= AWAIT_TTL_MS) heldAsk = aw;
          delete c.awaiting;
        } else {
          const action = getAction(aw.step?.action);
          const slotDef = action?.slots?.[aw.slot] || { type: 'text' };
          // "keep it" after Jarvis read a value back; otherwise the answer.
          let value = aw.current !== undefined && KEEP.test(text.trim()) ? aw.current
            : parseSlotValue(slotDef.type, text, penv, { options: aw.options || [], values: slotDef.values || [] });
          // "yes" to "why are you deactivating Kabir?" is not the reason
          if (slotDef.type === 'text' && aw.slot !== 'text' && confirmReply(text) === 'yes') value = undefined;
          // A number said in pieces, with pauses: "98375" … "37 472".
          let piece = null;
          if (slotDef.type === 'phone') {
            if (value === undefined) piece = phoneInPieces(aw.partial, text);
            if (piece?.phone) value = parsePhone(piece.phone) || undefined;
            if (value !== undefined) delete aw.partial;
          }
          if (value === undefined && piece?.partial) {
            aw.at = Date.now();
            aw.partial = piece.partial;
            out = { items: [{ status: 'ask', actionId: aw.step.action, title: action?.title || 'Question', text: `${piece.partial.replace(/(\d{5})(?=\d)/, '$1 ')}… and the rest?` }], ask: { question: aw.question, options: aw.options || [] } };
          } else if (value === undefined && Object.keys(otherSlotsOf(aw, text, penv)).length) {
            // asked how it was paid, told "3 months": that's the plan --
            // kept, and the question asked again (with the right price)
            delete c.awaiting;
            const got = otherSlotsOf(aw, text, penv);
            extra.push(`Got it: ${Object.keys(got).map((k) => slotWords(k, got[k])).join(', ')}.`);
            out = await runSteps(env, [{ action: aw.step.action, params: { ...(aw.step.said || aw.step.params), ...got }, guessed: aw.step.guessed }, ...(aw.rest || [])], { turnKey });
          } else if (value === undefined) {
            aw.at = Date.now();
            aw.tries = (aw.tries || 0) + 1;
            delete aw.partial;
            const again = retryQuestion(slotDef.type, text, aw.question || '', { options: aw.options || [] });
            out = { items: [{ status: 'ask', actionId: aw.step.action, title: action?.title || 'Question', text: aw.tries >= 2 ? `${again} Or say "leave it" to stop.` : again }], ask: { question: aw.question, options: aw.options || [] } };
          } else {
            delete c.awaiting;
            const params = { ...aw.step.params, [aw.slot]: value };
            // "Rahul Sharma, 98765 43210, rahul at gmail dot com" answers
            // more than the one question: keep what else it clearly says.
            if (action?.slots?.phone && aw.slot !== 'phone' && !params.phone) { const ph = parsePhone(spokenDigits(text)); if (ph) params.phone = ph; }
            if (action?.slots?.email && aw.slot !== 'email' && !params.email) { const em = parseEmail(spokenEmail(text)); if (em) params.email = em.toLowerCase(); }
            out = await runSteps(env, [{ action: aw.step.action, params, guessed: aw.step.guessed }, ...(aw.rest || [])], { turnKey });
          }
        }
      }

      // Nothing pending: "leave it, show pending payments" is the request;
      // a bare "leave it" is an okay -- but "forget that" is about what
      // Jarvis learned (memory), so it goes on as before.
      if (!out && drop && !c.awaiting && !c.pendingRunId && text === req.body.text) {
        if (dropRest) text = dropRest;
        else if (!/\bforget\b/i.test(text)) out = { items: [{ status: 'ok', actionId: null, title: 'Okay', text: 'Okay.' }] };
      }

      // 3. "Yes" to something Jarvis offered ("Want to see who owes money?"):
      //    the offered request -- a fixed one Jarvis wrote, never model text.
      if (c.offer) {
        if (!out && isYes(text) && Date.now() - (c.offer.at || 0) < OFFER_TTL_MS) text = c.offer.text;
        delete c.offer;
      }

      // 3a. Memory: "yes" to "should I remember that?", and what the owner
      //     says about what Jarvis learns (teach, note, list, forget, "no, I meant").
      const ids = { orgId: req.orgId, userId: req.user.sub };
      let learnNote = null;
      if (c.teach) {
        const t = c.teach;
        delete c.teach;
        if (!out && isYes(text) && Date.now() - (t.at || 0) < LEARN_TTL_MS) {
          const saved = await memory.learnPhrase(db, { ...ids, heard: t.heard, meaning: t.meaning, source: 'confirmed' });
          if (saved) c.lastLearned = saved.id;
          out = { items: [{ status: 'ok', actionId: null, title: 'Learned', text: `Got it. Next time you say ${quote(t.heard)}, I'll take it as ${quote(t.meaning)}.`, talk: 'built-in' }] };
        }
      }
      if (c.forgetAllAsk) {
        const f = c.forgetAllAsk;
        delete c.forgetAllAsk;
        if (!out && isYes(text) && Date.now() - (f.at || 0) < LEARN_TTL_MS) {
          const n = await memory.forgetAll(db, ids);
          delete c.lastLearned;
          out = { items: [{ status: 'ok', actionId: null, title: 'Forgotten', text: n ? `Done. I've forgotten all ${n} things you taught me.` : 'There was nothing to forget.', talk: 'built-in' }] };
        } else if (!out && isNo(text)) {
          out = { items: [{ status: 'cancelled', actionId: null, title: 'Kept', text: 'Okay, I kept everything.' }] };
        }
      }
      // "Yes" to "undo the renewal?"
      if (c.undoAsk) {
        const u = c.undoAsk;
        delete c.undoAsk;
        if (!out && isYes(text) && Date.now() - (u.at || 0) < LEARN_TTL_MS) {
          try { out = await undo(env, u.auditId); } catch (e) { if (!(e instanceof ActionError)) throw e; out = { items: [{ status: 'error', actionId: null, title: 'Not undone', text: e.message }] }; }
          delete c.lastChange;
        } else if (!out && isNo(text)) out = { items: [{ status: 'cancelled', actionId: null, title: 'Kept', text: 'Okay, I left it as it is.' }] };
      }
      // "undo that": the last change Jarvis made here. A change that moved
      // money or access is asked about first; the rest is undone at once.
      const lc = c.lastChange && Date.now() - (c.lastChange.at || 0) < UNDO_TTL_MS ? c.lastChange : null;
      // "undo that" with no change to undo (and nothing just learned to forget)
      if (!out && !lc && !c.lastLearned && UNDO_SAY.test(text.trim())) {
        out = { items: [{ status: 'ok', actionId: null, title: 'Nothing to undo', talk: 'built-in', text: c.lastChange ? `I only undo a change from the last ${UNDO_TTL_MS / 60_000} minutes by voice. The last one was earlier: ${lower1(c.lastChange.text)}` : "There's nothing to undo -- I haven't changed anything in this chat." }] };
      }
      if (!out && lc && UNDO_SAY.test(text.trim())) {
        if (!lc.auditId) {
          out = { items: [{ status: 'unsupported', actionId: null, title: "Can't undo", text: `I can't undo that one myself. ${noUndo(lc)}` }] };
        } else if (lc.risk === 'L3') {
          c.undoAsk = { auditId: lc.auditId, at: Date.now() };
          const q = `Undo this: ${lower1(lc.text).replace(/[.!]+$/, '')}? Say yes, or tap Undo on it.`;
          out = { items: [{ status: 'ask', actionId: null, title: 'Undo?', text: q }], ask: { question: q, options: [{ label: 'Yes, undo it', value: 'yes' }, { label: 'No, keep it', value: 'no' }] } };
        } else {
          try { out = await undo(env, lc.auditId); } catch (e) { if (!(e instanceof ActionError)) throw e; out = { items: [{ status: 'error', actionId: null, title: 'Not undone', text: e.message }] }; }
          delete c.lastChange;
        }
      }
      // "is it done?", "did it go through?", "ho gaya?": the last change, or
      // that the card is still waiting for a yes
      if (!out && IS_DONE.test(text.trim())) {
        const lc = c.lastChange;
        const ago = lc ? Math.round((Date.now() - (lc.at || 0)) / 60_000) : null;
        out = { items: [{ status: 'ok', actionId: null, title: 'Done?', talk: 'built-in',
          text: heldRun ? 'Not yet -- nothing has changed.'
            : !lc ? "I haven't changed anything in this chat yet. Tell me what you'd like done."
              : ago <= 3 ? `Yes, it's done: ${lower1(lc.text)}` : `The last thing I changed, ${ago} minutes ago: ${lower1(lc.text)}` }] };
      }
      if (!out && WHAT_DONE.test(text.trim())) {
        const done = (c.done || []).filter((d) => Date.now() - (d.at || 0) < 60 * 60_000);
        out = { items: [{ status: 'ok', actionId: null, title: 'What I did', talk: 'built-in',
          text: !done.length ? "I haven't changed anything in this chat yet."
            : done.length === 1 ? `Just now: ${done[0].text}` : `Most recent first: ${done.slice(0, 3).map((d) => d.text.replace(/[.!]+$/, '')).join('; ')}.` }] };
      }
      // The morning briefing: set it up, change it, stop it, send it now
      const bc = !out ? briefing.briefingCommand(text) : null;
      if (bc) out = await briefingReply(req, bc);
      let mc = !out ? memory.memoryCommand(text) : null;
      // "that's wrong", just after an answer that is kept for others: it is
      // taken out for everyone, and the model is asked again with that said
      const lastKept = c.lastKept;
      delete c.lastKept; // only ever about the reply just before
      if (lastKept && Date.now() - (lastKept.at || 0) < LEARN_TTL_MS && (SAYS_WRONG.test(text.trim()) || mc?.kind === 'correct')) {
        await retire(db, lastKept.id).catch((e) => log('jarvis_answers_failed', 'retire', e.message));
      }
      if (mc?.kind === 'correct' && /^[a-z][\w'.-]*(?:\s+[a-z][\w'.-]*){0,2}$/i.test(mc.meaning) && !looksLikeCommand(mc.meaning, penv)) mc = null;
      if (mc && mc.kind !== 'correct') out = await memoryReply(req, c, mc, penv);
      if (mc?.kind === 'correct') {
        const prev = c.lastHeard;
        text = mc.meaning;
        if (prev && Date.now() - (prev.at || 0) < LEARN_TTL_MS && prev.text !== mc.meaning) learnNote = { heard: prev.text, meaning: mc.meaning, source: 'corrected' };
      }
      // Picked from "did you mean…?": that is what the earlier words meant.
      if (!out && req.body.source === 'option' && c.unclear && Date.now() - (c.unclear.at || 0) < LEARN_TTL_MS && c.unclear.text !== text) {
        learnNote = { heard: c.unclear.text, meaning: text, source: 'picked' };
      }

      // 4. A fresh request.
      let brain = 'rules';
      let quiet = false;
      const unaddressed = req.body.addressed === false;
      if (!out) {
        const alts = ['voice', 'wake'].includes(req.body.source) ? (req.body.alts || []) : [];
        const planOf = (t, a) => plan(t, { cfg: env.cfg, env: penv, portal: req.portal, context: c, log, alts: a });
        // What the cloud brain may be told, read only if it is asked at all
        const chat = {
          db, orgId: req.orgId, day: env.ctx.today, tz: req.tz, owner: req.user?.name, overheard: unaddressed,
          voice: ['voice', 'wake'].includes(req.body.source),
          gym: async () => (await db.q1('SELECT name FROM organizations WHERE id = ?', [req.orgId]).catch(() => null))?.name || '',
          messages: () => store.listMessages(db, conv, { limit: 14 }),
          figures: async (t) => (needsFigures(t) ? gymFigures(env.ctx, env.cfg) : []),
          get notes() { return c.notes || []; },
        };
        // Words the owner taught Jarvis come first: their meaning wins over
        // the built-in one. A learned phrase only rewrites the words; a
        // change it leads to always waits for Confirm.
        const mem = await memory.listMemory(db, ids).catch(() => []);
        c.notes = mem.filter((m) => m.kind === 'note').map((m) => m.phrase).slice(0, 12);
        let p = null;
        const learned = !learnNote && !mc ? await memory.recall(db, ids, text, mem).catch(() => null) : null;
        if (learned) {
          const lp = await planOf(learned.meaning, []);
          if (lp.steps?.length) {
            p = { ...lp, heardAs: undefined };
            for (const st of p.steps) if (getAction(st.action)?.risk !== 'L1') st.guessed = true;
            extra.push(`I took that as ${quote(learned.meaning)}, the way you taught me.`);
          }
        }
        if (!p) p = await consult(await planOf(text, alts), text, { cfg: env.cfg, env: penv, portal: req.portal, context: c, chat, log });
        // "send it to all members", after Jarvis wrote something: those words
        if (c.draft && Date.now() - c.draft.at < 30 * 60_000 && /\b(?:send|share|forward|whatsapp|bhej\w*)\b/i.test(text) && /\b(?:it|this|that|the (?:message|text|same)|same|ye|yeh|isko|ise)\b/i.test(text)) {
          for (const st of p.steps || []) if (['messages.whatsapp', 'messages.remind', 'messages.trainer_note'].includes(st.action) && !st.params?.text) st.params = { ...st.params, text: c.draft.text };
        }
        if (p.answer?.draft) c.draft = { text: p.answer.text.slice(0, 900), at: Date.now() };
        // Said without "Jarvis" just after a reply: a change waits for Confirm.
        if (unaddressed) for (const st of p.steps || []) if (getAction(st.action)?.risk !== 'L1') st.guessed = true;
        brain = p.brain;
        env.brain = brain;
        brainNote = p.brainNote;
        // "yes" or "why?" after an answer continues that conversation; after
        // a look-up or a change, it doesn't
        if (p.talk === 'answer') c.brainTalk = Date.now(); else if (p.steps?.length) delete c.brainTalk;
        if (heldAsk && !(p.steps?.length && p.steps.every((st) => getAction(st.action)?.risk === 'L1') && !p.unsupported?.length) && !p.chit && !p.talk) {
          // a new change: the half-asked one is set aside, and said so
          if (p.steps?.length) extra.unshift(`I've left ${lower1(getAction(heldAsk.step.action)?.title || 'the earlier request')} for now -- nothing was changed.`);
          heldAsk = null;
        }
        if (heldRun) {
          // a question, a hello, or words Jarvis didn't follow leave the
          // card waiting; a new change (or "never mind") sets it aside
          // (narrowing the list a reminder was for is a change to that reminder)
          const narrows = p.steps?.length === 1 && p.steps[0].action === 'lists.filter' && heldRun.plan?.steps?.some((st) => st.action === 'messages.remind');
          const reads = !narrows && p.steps?.length && p.steps.every((st) => getAction(st.action)?.risk === 'L1') && !p.unsupported?.length;
          const unread = !p.steps?.length && !p.noted && !p.chit && !p.talk;
          if (!(reads || p.chit || p.talk || unread)) {
            await store.cancelOpenRuns(db, conv);
            delete c.pendingRunId;
            extra.unshift('I set the earlier request aside -- nothing was changed.');
            heldRun = null;
          }
        }
        const understood = !!(p.steps?.length || p.chit || p.talk || p.noted);
        const shaky = !understood || p.brain === 'trained' || !!p.heardAs;
        if (understood && !p.chit && !p.talk && learnNote) {
          const saved = await memory.learnPhrase(db, { ...ids, ...learnNote }).catch(() => null);
          if (saved) { c.lastLearned = saved.id; extra.push(`I'll remember that ${quote(learnNote.heard)} means this. Say "forget that" if I shouldn't.`); }
          delete c.unclear;
        } else if (understood && p.steps?.length && !learned && c.unclear && req.body.source !== 'option'
          && Date.now() - (c.unclear.at || 0) < 90_000 && c.unclear.text !== text) {
          // Rephrased after "I didn't understand": offer to remember it.
          c.teach = { heard: c.unclear.text, meaning: text, at: Date.now() };
          delete c.unclear;
        }
        if (!p.chit && !p.talk && !p.noted) c.lastHeard = { text: String(text).slice(0, 200), at: Date.now(), shaky };
        if (p.noted) {
          // "don't renew Rahul", "yes" with nothing waiting: said plainly, nothing done
          out = { items: [{ status: 'ok', actionId: null, title: 'Noted', text: p.noted }] };
        } else if (p.chit || p.talk) {
          out = await talkReply(req, c, text, p, env);
        } else if (p.steps?.length) {
          // "Exclude those who already paid" while a reminder to that list
          // was waiting: narrow the list, then prepare the reminder again
          // for the narrower list (a fresh confirmation, never the old one).
          const remind = setAside?.plan?.steps?.find((s) => s.action === 'messages.remind');
          if (remind && p.steps.length === 1 && p.steps[0].action === 'lists.filter') {
            p.steps.push({ action: 'messages.remind', params: { members: { ref: true }, kind: remind.params?.kind, text: remind.params?.text } });
            extra.splice(0, extra.length, 'Narrowing the list, then preparing the reminder again for who is left.');
          }
          if (p.heardAs) extra.push(`I took that as “${p.heardAs}”.`);
          if (p.extra?.length) extra.push(...p.extra);
          out = await runSteps(env, p.steps, { turnKey });
          if (p.unsupported?.length) out.items.push(...p.unsupported.map((u) => ({ status: 'unsupported', actionId: null, title: 'Not supported', text: u })));
          if (p.partial) out.items.push({ status: 'unsupported', actionId: null, title: 'Partly understood', text: "I didn't understand all of that -- tell me the rest again if I missed something." });
        } else if (!unaddressed && !p.unsupported && guideTopic(text) && (!p.suggest?.length || SPECIFIC.includes(guideTopic(text).key))) {
          // Nothing could do it, but it's about a part of the app Jarvis
          // knows ("change the logo"): what that part does, and a way there.
          out = await talkReply(req, c, text, { talk: 'guide', guide: guideTopic(text) }, env);
        } else {
          await store.writeAudit(db, { orgId: req.orgId, userId: req.user.sub, conversationId: conv.id, actionId: 'unknown', risk: 'L1', params: {}, status: 'unsupported', brain });
          const options = p.unsupported ? [] : suggestions(p.suggest, req.portal);
          c.unclear = { text: String(text).slice(0, 200), at: Date.now() };
          // Not addressed to Jarvis, and not understood: likely not for Jarvis at all.
          if (unaddressed) quiet = true;
          // not a gym request at all ("who won the match"): answered as talk
          const off = !p.unsupported && !options.length ? offTopic(text, { none: p.none, down: !!p.brainDown }) : null;
          // "make it 6 months" with nothing waiting: say so, don't guess what "it" was
          const nothingToChange = !heldRun && !p.unsupported && /^(?:(?:no|actually|sorry|ok|okay)[,\s]+)*(?:make|change|switch|set)\s+(?:it|that)\s+(?:to\s+)?\S/i.test(text.trim()) && !options.length;
          const msg = nothingToChange ? 'Nothing is waiting for a change right now. Say the whole request -- like "renew Rahul for 6 months".'
            : p.unsupported ? (Array.isArray(p.unsupported) ? p.unsupported[0] : p.unsupported)
            : options.length ? `I'm not sure what you meant. Did you mean ${options.length > 1 ? 'one of these' : 'this'}?`
              : off || askAgain(text);
          out = { items: [off ? { status: 'ok', actionId: null, title: 'Jarvis', text: off, talk: 'built-in' } : { status: options.length ? 'unclear' : 'unsupported', actionId: null, title: options.length ? 'Not sure' : 'Not understood', text: msg }] };
          if (options.length) out.ask = { question: msg, options };
        }
      }
      // the question asked before is still open: asked again, after the answer
      if (heldAsk && out && !out.ask && !out.pending && !c.awaiting && !c.pendingRunId) {
        c.awaiting = { ...heldAsk, at: Date.now() };
        out.items.push({ status: 'ask', actionId: heldAsk.step.action, title: getAction(heldAsk.step.action)?.title || 'Question', text: `Back to ${lower1(getAction(heldAsk.step.action)?.title || 'that')}: ${heldAsk.question}` });
        out.ask = { question: heldAsk.question, options: heldAsk.options || [] };
      }
      // still waiting: said so, with its card
      if (heldRun && out && !out.pending && c.pendingRunId === heldRun.id) {
        const what = (heldRun.preview?.items || []).filter((x) => !x.read).map((x) => x.title).filter(Boolean)[0] || heldRun.preview?.title || 'The earlier request';
        out.items.push({ status: 'ask', actionId: null, title: 'Still waiting', text: `${what} is still waiting -- say yes or no.` });
        out.pending = pendingOf(heldRun);
      } else if (heldRun && c.pendingRunId !== heldRun.id) {
        // a new card took its place: the old one can't be confirmed any more
        try { await decide(env, heldRun.id, 'cancel'); } catch (e) { if (!(e instanceof ActionError)) throw e; }
      }
      if (c.teach && out && !out.ask && !out.pending) {
        out.ask = { question: `Should I remember that ${quote(c.teach.heard)} means this?`, options: [{ label: 'Yes, remember', value: 'yes' }] };
      } else if (c.teach && (out?.ask || out?.pending)) delete c.teach;
      await finish(req, res, conv, out, { extra, brainNote, brain, quiet });
    } catch (e) { next(e); }
  });

  /* What the owner says about Jarvis's memory. */
  async function memoryReply(req, c, mc, penv) {
    const ids = { orgId: req.orgId, userId: req.user.sub };
    const say = (text, title = 'Memory') => ({ items: [{ status: 'ok', actionId: null, title, text, talk: 'built-in' }] });
    if (mc.kind === 'teach') {
      // Only a meaning Jarvis can act on today: it must plan to real steps.
      const p = await plan(mc.meaning, { cfg: req.jarvisCfg, env: penv, portal: req.portal, context: {}, log, alts: [] });
      if (!p.steps?.length) return say(`I can't do ${quote(mc.meaning)} yet, so I can't tie ${quote(mc.phrase)} to it. Say the meaning the way you'd ask me directly, like "show pending payments".`, 'Not learned');
      const saved = await memory.learnPhrase(db, { ...ids, heard: mc.phrase, meaning: mc.meaning, source: 'taught' });
      if (!saved) return say("Those mean the same thing already, so there's nothing to learn.", 'Not learned');
      c.lastLearned = saved.id;
      return say(`Got it. When you say ${quote(mc.phrase)}, I'll take it as ${quote(mc.meaning)}.`, 'Learned');
    }
    if (mc.kind === 'address') {
      const saved = await memory.setAddress(db, { ...ids, word: mc.word });
      if (!saved) return say("Okay, I won't. I'll just get on with it.", 'Noted');
      c.lastLearned = saved.id;
      return say(`Okay, ${saved.word}. I'll call you that from now on.`, 'Noted');
    }
    if (mc.kind === 'note') {
      const saved = await memory.addNote(db, { ...ids, text: mc.text });
      if (saved?.full) return say(`My notes are full (${memory.MAX_NOTES}). Say "what have you learned" and forget a few first.`, 'Not noted');
      if (saved?.id) c.lastLearned = saved.id;
      return say(`Noted: ${quote(mc.text)}. I'll keep it in mind when we talk.`, 'Noted');
    }
    if (mc.kind === 'list') {
      const all = await memory.listMemory(db, ids);
      const phrases = all.filter((m) => m.kind === 'phrase');
      const notes = all.filter((m) => m.kind === 'note');
      if (!all.length) return say('Nothing yet. Teach me with "when I say collection, I mean pending payments", or "remember that we open at 6".');
      const shown = (s) => s.replace(/\{\d+\}/g, '…');
      const lines = [
        ...phrases.slice(0, 8).map((m) => `${quote(shown(m.phrase))} means ${quote(shown(m.meaning))}`),
        ...notes.slice(0, 6).map((m) => `You told me: ${quote(m.phrase)}`),
      ];
      return { items: [{ status: 'ok', actionId: null, title: 'What I have learned', text: `I've learned ${phrases.length} phrase${phrases.length === 1 ? '' : 's'} and ${notes.length} note${notes.length === 1 ? '' : 's'} from you.`, talk: 'built-in', display: { type: 'list', label: 'Taught by you', items: lines.map((l) => ({ title: l })) }, speak: `I've learned ${phrases.length} phrase${phrases.length === 1 ? '' : 's'} and ${notes.length} note${notes.length === 1 ? '' : 's'} from you. They're on your screen.` }] };
    }
    if (mc.kind === 'forget_last') {
      if (!c.lastLearned || !(await memory.forget(db, { ...ids, memoryId: c.lastLearned }))) return say('There\'s nothing I learned just now to forget. Say "what have you learned" to see everything.');
      delete c.lastLearned;
      return say('Forgotten.', 'Forgotten');
    }
    if (mc.kind === 'forget') {
      const all = await memory.listMemory(db, ids);
      const w = mc.what.toLowerCase();
      const hit = all.find((m) => m.phrase.toLowerCase() === w) || all.find((m) => m.phrase.toLowerCase().includes(w) || String(m.meaning || '').toLowerCase().includes(w));
      if (!hit) return say(`I don't have anything about ${quote(mc.what)}.`);
      await memory.forget(db, { ...ids, memoryId: hit.id });
      return say(`Forgotten: ${quote(hit.phrase.replace(/\{\d+\}/g, '…'))}.`, 'Forgotten');
    }
    if (mc.kind === 'forget_all') {
      const all = await memory.listMemory(db, ids);
      if (!all.length) return say("I haven't learned anything from you yet.");
      c.forgetAllAsk = { at: Date.now() };
      const q = `Forget all ${all.length} things you've taught me? That can't be undone.`;
      return { items: [{ status: 'ask', actionId: null, title: 'Forget everything?', text: q }], ask: { question: q, options: [{ label: 'Yes, forget all', value: 'yes' }, { label: 'No, keep them', value: 'no' }] } };
    }
    return null;
  }

  /* ---------------- the morning briefing ---------------- */

  const BRIEF_WHAT = "memberships ending, money due, enquiries to call, members not seen in a week, and yesterday's money and check-ins";
  const LANG = { en: 'English', hi: 'Hindi' };
  const cardDisplay = (card) => ({ type: 'list', label: card.greeting, items: card.rows.map((x) => ({ title: x.title, sub: x.sub || undefined })) });
  const ownerOf = (req) => db.q1('SELECT id, name, phone FROM users WHERE id = ? AND org_id = ?', [req.user.sub, req.orgId]);

  /** Send today's briefing to the owner's WhatsApp now, from the owner's own request. */
  async function briefNow(req, setting) {
    const user = await ownerOf(req);
    const { ctx } = context(req, null);
    const { job } = await briefing.sendBriefing(db, { orgId: req.orgId, user, ctx, setting });
    return job;
  }

  /** What the owner says about the briefing (briefing.briefingCommand). */
  async function briefingReply(req, bc) {
    const ids = { orgId: req.orgId, userId: req.user.sub };
    const address = await memory.addressOf(db, ids).catch(() => null);
    const sir = address ? `, ${address}` : '';
    const say = (text, title, extra = {}) => ({ items: [{ status: 'ok', actionId: null, title, text, talk: 'built-in', ...extra }] });
    const setting = await briefing.briefingSetting(db, ids);
    const user = await ownerOf(req);
    const wa = (s) => fuEngine.ownerWhatsApp(db, req.orgId, { phone: user?.phone, language: s.language });
    const approvalHint = (w) => (w.mode !== 'off' && (!w.template || ['draft', 'rejected'].includes(w.template.status)) && /approval|turned/.test(w.why || '')
      ? ' Say "ask WhatsApp to approve my briefing" and I\'ll send the message for approval.' : '');
    if (bc.kind === 'off') {
      if (!setting.on) return say('The morning briefing is already off.', 'Briefing');
      await briefing.setBriefing(db, { ...ids, on: false });
      return say(`Okay${sir}. No more morning briefings. Say "send me a morning briefing at 8" to start again.`, 'Briefing off');
    }
    if (bc.kind === 'template') {
      const lang = bc.language || setting.language;
      try {
        const t = await fuEngine.requestBriefingTemplate(db, req.orgId, { language: lang });
        // test mode approves at once: say so, never pass it off as WhatsApp's answer
        if (t.status === 'approved' && (await wa(setting)).mode === 'test') return say(`Test mode: WhatsApp's approval of the briefing message (${LANG[t.language]}) was simulated. On the live server WhatsApp reviews it first.`, 'Briefing message');
        if (t.status === 'approved') return say(`WhatsApp has approved the briefing message in ${LANG[t.language]}.${setting.on ? '' : ' Say "send me a morning briefing on WhatsApp at 8" to start it.'}`, 'Briefing message');
        if (t.status === 'rejected') return say(`WhatsApp turned the briefing message down${t.rejection_reason ? `: ${t.rejection_reason}` : ''}.`, 'Briefing message', { status: 'refused' });
        return say(`Done${sir}. I've asked WhatsApp to approve the briefing message, in ${LANG[t.language]}. That takes from a few minutes to a day. The briefing starts going to your WhatsApp once it's approved.`, 'Sent for approval');
      } catch (e) {
        return say(`I couldn't ask WhatsApp: ${e.message}.`, 'Not sent', { status: 'refused' });
      }
    }
    if (bc.kind === 'status') {
      if (!setting.on) return say('The morning briefing is off. Say "send me a morning briefing on WhatsApp at 8" to start it.', 'Briefing');
      if (setting.via === 'app') return say(`Your briefing is ready here in the app every morning from ${briefing.timeText(setting.time)}.`, 'Briefing');
      const w = await wa(setting);
      return say(`Every morning at ${briefing.timeText(setting.time)} on WhatsApp${setting.language !== 'en' ? `, in ${LANG[setting.language]}` : ''}. ${w.canSend ? `It goes to your number ending ${w.to.slice(-4)}.` : `It can't go to your WhatsApp yet: ${w.why}. Until then it's here in the app.${approvalHint(w)}`}`, 'Briefing');
    }
    if (bc.kind === 'set') {
      let s;
      try { s = await briefing.setBriefing(db, { ...ids, on: true, time: bc.time, via: bc.via, language: bc.language }); } catch (e) { return say(`${e.message}.`, 'Briefing', { status: 'refused' }); }
      const when = briefing.timeText(s.time);
      if (s.via === 'app') return say(`Okay${sir}. Every morning from ${when} your briefing is ready here: ${BRIEF_WHAT}.`, 'Briefing on');
      const w = await wa(s);
      const inLang = s.language !== 'en' ? `, in ${LANG[s.language]}` : '';
      if (w.canSend) return say(`Okay${sir}. Every morning at ${when} I'll send you the briefing on WhatsApp${inLang}: ${BRIEF_WHAT}. It uses one WhatsApp message a day from your AI reminders balance.`, 'Briefing on');
      return say(`Okay${sir}. Every morning from ${when} your briefing will be ready here. It can't go to your WhatsApp yet: ${w.why}.${approvalHint(w)}`, 'Briefing on');
    }
    // "send me today's briefing on WhatsApp"
    const w = await wa(setting);
    if (!w.canSend) {
      const { ctx } = context(req, null);
      const card = briefing.briefingCard(await briefing.briefingFacts(ctx), { address, tz: req.tz });
      return say(`I can't send it to your WhatsApp yet: ${w.why}. Here it is.${approvalHint(w)}`, 'Briefing', { display: cardDisplay(card) });
    }
    try {
      const job = await briefNow(req, setting);
      if (['failed', 'skipped'].includes(job.status)) return say(`It didn't go: ${job.error || 'WhatsApp did not take it'}.`, 'Not sent', { status: 'error' });
      return say(job.simulated ? "Test mode: today's briefing to your WhatsApp was simulated, not really sent." : `Done${sir}. Sent today's briefing to your WhatsApp, number ending ${w.to.slice(-4)}.`, 'Briefing sent');
    } catch (e) {
      return say(`I couldn't send it: ${e.message}.`, 'Not sent', { status: 'refused' });
    }
  }

  const briefLimit = rateLimit({ windowMs: 60_000, max: 20, keyFn: (req) => `jarvis-brief:${byUser(req)}` });
  /* Today's briefing for the card at the top of the Jarvis page, and how it is set. */
  r.get('/briefing', live, briefLimit, async (req, res, next) => {
    try {
      const ids = { orgId: req.orgId, userId: req.user.sub };
      const [setting, address, user] = await Promise.all([briefing.briefingSetting(db, ids), memory.addressOf(db, ids).catch(() => null), ownerOf(req)]);
      const { ctx } = context(req, null);
      const card = briefing.briefingCard(await briefing.briefingFacts(ctx), { address, tz: req.tz });
      const w = await fuEngine.ownerWhatsApp(db, req.orgId, { phone: user?.phone, language: setting.language });
      const sent = await db.q1('SELECT status, error, created_at FROM followup_jobs WHERE org_id = ? AND dedupe_key = ?', [req.orgId, `briefing:${req.user.sub}:${ctx.today}`]);
      res.json({
        card, setting,
        whatsapp: { canSend: w.canSend, why: w.why, mode: w.mode, template: w.template, phoneEnd: w.to ? w.to.slice(-4) : null },
        sentToday: sent ? { status: sent.status, error: sent.error || null, at: sent.created_at } : null,
      });
    } catch (e) { next(e); }
  });
  r.put('/briefing/settings', live, briefLimit, validate(z.object({
    on: z.boolean(),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
    via: z.enum(['whatsapp', 'app']).optional(),
    language: z.enum(['en', 'hi']).optional(),
  })), async (req, res, next) => {
    try { res.json({ setting: await briefing.setBriefing(db, { orgId: req.orgId, userId: req.user.sub, ...req.body }) }); } catch (e) { if (e.status) refuse(res, e); else next(e); }
  });
  r.post('/briefing/template', live, briefLimit, validate(z.object({ language: z.enum(['en', 'hi']).optional() })), async (req, res) => {
    try {
      const language = req.body.language || (await briefing.briefingSetting(db, { orgId: req.orgId, userId: req.user.sub })).language;
      const t = await fuEngine.requestBriefingTemplate(db, req.orgId, { language });
      res.json({ template: { id: t.id, status: t.status, language: t.language, reason: t.rejection_reason || null } });
    } catch (e) { refuse(res, e); }
  });
  r.post('/briefing/send', live, briefLimit, async (req, res) => {
    try {
      const job = await briefNow(req, await briefing.briefingSetting(db, { orgId: req.orgId, userId: req.user.sub }));
      res.json({ job: { status: job.status, error: job.error || null, simulated: !!job.simulated } });
    } catch (e) { refuse(res, e); }
  });

  /* What Jarvis has learned, for the settings screen: list and remove. */
  r.get('/memory', async (req, res, next) => {
    try { res.json({ items: await memory.listMemory(db, { orgId: req.orgId, userId: req.user.sub }), limits: { phrases: memory.MAX_PHRASES, notes: memory.MAX_NOTES } }); } catch (e) { next(e); }
  });
  r.delete('/memory/:id', async (req, res, next) => {
    try {
      const ok = await memory.forget(db, { orgId: req.orgId, userId: req.user.sub, memoryId: String(req.params.id).slice(0, 60) });
      if (!ok) return res.status(404).json({ error: 'That was not found.', code: 'memory_not_found' });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });
  r.delete('/memory', async (req, res, next) => {
    try { res.json({ ok: true, removed: await memory.forgetAll(db, { orgId: req.orgId, userId: req.user.sub }) }); } catch (e) { next(e); }
  });

  /* Talk: small talk, built-in advice with an offer, or the local model. */
  async function talkReply(req, c, text, p, env) {
    const cfg = req.jarvisCfg;
    const said = String(text).slice(0, 300);
    const history = (c.talkLog || []).filter((h) => Date.now() - (h.at || 0) < TALK_TTL_MS).map((h) => h.text);
    c.talkLog = [...(c.talkLog || []).filter((h) => Date.now() - (h.at || 0) < TALK_TTL_MS), { text: said, at: Date.now() }].slice(-3);
    let r = null;
    if (p.talk === 'answer') r = { text: p.answer.text, offer: p.answer.offer, model: true, cloud: true, sources: p.answer.sources, web: p.answer.web, webAt: p.answer.webAt, saw: p.answer.saw, chat: p.answer.chat, options: p.answer.options };
    else if (p.chit) r = smallTalk(p.chit, { tz: req.tz, name: req.user?.name, said: text });
    else if (p.talk === 'advice') r = { text: p.advice.text, offer: p.advice.offer };
    else if (p.talk === 'guide') r = { text: p.guide.text, offer: p.guide.offer };
    else if (p.talk === 'model') {
      try {
        const org = await db.q1('SELECT name FROM organizations WHERE id = ?', [req.orgId]).catch(() => null);
        // the gym's totals, so "should I run a discount?" is answered for this gym
        // the gym's totals, read only when the question is about the gym
        const figures = env?.ctx && needsFigures(text) ? await gymFigures(env.ctx, cfg).catch(() => []) : [];
        const answer = await modelTalk(cfg, text, { history, owner: req.user?.name, gym: org?.name, notes: c.notes || [], figures });
        if (answer) r = { text: answer, model: true, saw: figuresFor(text, figures).length ? 'totals' : undefined };
      } catch (e) { log('jarvis_talk_failed', e.message); }
      if (!r) r = { text: "I couldn't reach the AI model just now, so I can't talk that through. Ask me about your members, money or attendance instead." };
    } else r = { text: offTopic(text, { down: !!p.brainDown, talk: true }) };
    const item = { status: 'ok', actionId: null, title: 'Jarvis', text: r.text, talk: r.model ? 'model' : 'built-in', ...(r.saw ? { saw: r.saw } : {}), ...(r.web ? { web: true, ...(r.webAt ? { webAt: r.webAt } : {}) } : {}), ...(r.chat ? { chat: true } : {}), ...(r.sources?.length ? { sources: r.sources } : {}) };
    const out = { items: [item] };
    if (r.options?.length) {
      out.ask = { question: r.text, options: r.options };
    } else if (r.offer && r.cloud) {
      // the model wrote the answer; this button is ours, a fixed request
      out.ask = { question: '', options: [{ label: r.offer.label, value: r.offer.text }] };
    } else if (r.offer) {
      c.offer = { text: r.offer.text, at: Date.now() };
      out.ask = { question: r.text, options: [{ label: r.offer.label, value: r.offer.text }] };
    } else if (r.ask) out.ask = r.ask;
    return out;
  }

  /* Load the local model when Jarvis opens, so the first question is quick. */
  const warmLimit = rateLimit({ windowMs: 60_000, max: 4, keyFn: byUser });
  r.post('/warm', live, warmLimit, (req, res) => {
    const cfg = req.jarvisCfg;
    if (!llmAvailable(cfg)) return res.json({ warming: false });
    warmModel(cfg).catch((e) => log('jarvis_warm_failed', e.message));
    res.status(202).json({ warming: true });
  });

  /* ─────────────── confirm / cancel ─────────────── */
  r.post('/runs/:id/confirm', live, confirmLimit, validate(z.object({ decision: z.enum(['confirm', 'cancel']) })), async (req, res, next) => {
    try {
      const run = await store.getRun(db, { orgId: req.orgId, userId: req.user.sub, runId: req.params.id });
      if (!run) return res.status(404).json({ error: 'That request was not found.', code: 'run_not_found' });
      const conv = await store.getConversation(db, { orgId: req.orgId, userId: req.user.sub, conversationId: run.conversation_id });
      if (!conv) return res.status(404).json({ error: 'That conversation was deleted.', code: 'conversation_not_found' });
      const env = context(req, conv);
      let out;
      try { out = await decide(env, run.id, req.body.decision); } catch (e) { if (e instanceof ActionError) return refuse(res, e); throw e; }
      await store.addMessage(db, conv, { role: 'user', text: req.body.decision === 'confirm' ? 'Confirm' : 'Cancel', data: { source: 'button' } });
      await finish(req, res, conv, out, { brain: 'confirmation' });
    } catch (e) { next(e); }
  });

  /* ─────────────── stop a running request ─────────────── */
  // A confirmed run stops before its next write (a bulk send, before its
  // next message); a still-pending one is simply cancelled.
  r.post('/runs/:id/stop', confirmLimit, async (req, res, next) => {
    try {
      const run = await store.getRun(db, { orgId: req.orgId, userId: req.user.sub, runId: req.params.id });
      if (!run) return res.status(404).json({ error: 'That request was not found.', code: 'run_not_found' });
      const conv = await store.getConversation(db, { orgId: req.orgId, userId: req.user.sub, conversationId: run.conversation_id });
      if (!conv) return res.status(404).json({ error: 'That conversation was deleted.', code: 'conversation_not_found' });
      try {
        const out = await requestStop(context(req, conv), run.id);
        res.json({ ok: true, text: out.items[0]?.text || 'Stopped.' });
      } catch (e) { if (e instanceof ActionError) return refuse(res, e); throw e; }
    } catch (e) { next(e); }
  });

  /* ─────────────── undo ─────────────── */
  r.post('/undo/:auditId', live, confirmLimit, async (req, res, next) => {
    try {
      const row = await store.getAudit(db, { orgId: req.orgId, auditId: req.params.auditId });
      if (!row || row.user_id !== req.user.sub) return res.status(404).json({ error: 'That action was not found.', code: 'audit_not_found' });
      let conv = row.conversation_id ? await store.getConversation(db, { orgId: req.orgId, userId: req.user.sub, conversationId: row.conversation_id }) : null;
      if (!conv) conv = await store.createConversation(db, { orgId: req.orgId, userId: req.user.sub, title: 'Undo' });
      const env = context(req, conv);
      let out;
      try { out = await undo(env, req.params.auditId); } catch (e) { if (e instanceof ActionError) return refuse(res, e); throw e; }
      await store.addMessage(db, conv, { role: 'user', text: 'Undo', data: { source: 'button' } });
      await finish(req, res, conv, out, { brain: 'undo' });
    } catch (e) { next(e); }
  });

  /* ─────────────── history ─────────────── */
  r.get('/conversations', async (req, res) => {
    res.json({ conversations: await store.listConversations(db, { orgId: req.orgId, userId: req.user.sub }) });
  });
  r.get('/conversations/:id', async (req, res) => {
    const conv = await store.getConversation(db, { orgId: req.orgId, userId: req.user.sub, conversationId: req.params.id });
    if (!conv) return res.status(404).json({ error: 'That conversation was not found.', code: 'conversation_not_found' });
    const messages = await store.listMessages(db, conv, { limit: 100 });
    let pending = null;
    if (conv.context?.pendingRunId) {
      const run = await store.getRun(db, { orgId: req.orgId, userId: req.user.sub, runId: conv.context.pendingRunId });
      if (run && run.status === 'pending' && Date.parse(run.expires_at) > Date.now()) pending = { runId: run.id, expiresAt: run.expires_at, preview: run.preview, voiceConfirm: run.preview?.risk !== 'L3' };
    }
    res.json({ conversation: { id: conv.id, title: conv.title, createdAt: conv.created_at, updatedAt: conv.updated_at }, messages, pending });
  });
  r.delete('/conversations/:id', async (req, res) => {
    const ok = await store.deleteConversation(db, { orgId: req.orgId, userId: req.user.sub, conversationId: req.params.id });
    if (!ok) return res.status(404).json({ error: 'That conversation was not found.', code: 'conversation_not_found' });
    res.json({ ok: true });
  });

  /* ─────────────── audit ─────────────── */
  r.get('/audit', async (req, res) => {
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
    res.json({ audit: await store.listAudit(db, { orgId: req.orgId, limit }) });
  });

  /* ─────────────── optional server voice ───────────────
     Off unless the operator points JARVIS_STT_URL / JARVIS_TTS_URL at an
     OpenAI-compatible speech server (whisper.cpp, Speaches, Kokoro-FastAPI).
     The browser's own speech is the default. A hosted, billed endpoint
     (api.openai.com) is refused unless ALLOW_PAID_AI=true. */
  const paidBlocked = (url) => !isLocalUrl(url) && /(^|\.)openai\.com$/i.test((() => { try { return new URL(url).hostname; } catch { return ''; } })()) && process.env.ALLOW_PAID_AI !== 'true';

  r.post('/stt', live, voiceLimit, validate(z.object({ audio: z.string().min(16).max(1_400_000), mime: z.string().max(60).optional().default('audio/webm'), wake: z.boolean().optional() })), async (req, res, next) => {
    try {
      const cfg = req.jarvisCfg;
      if (!cfg.sttUrl) return res.status(501).json({ error: 'Server speech recognition is not set up. Your browser\'s own is used.', code: 'stt_not_configured' });
      if (paidBlocked(cfg.sttUrl)) return res.status(501).json({ error: 'That speech service is billed and paid AI is off.', code: 'stt_paid_blocked' });
      const bytes = Buffer.from(req.body.audio.replace(/^data:[^,]+,/, ''), 'base64');
      if (bytes.length > 1_000_000) return res.status(422).json({ error: 'That recording is too long.', code: 'audio_too_long' });
      const form = new FormData();
      const mime = /^audio\/[\w.+-]+(;.*)?$/.test(req.body.mime) ? req.body.mime : 'audio/webm';
      form.append('file', new Blob([bytes], { type: mime }), `speech.${['mp4', 'ogg', 'wav'].find((x) => mime.includes(x)) || 'webm'}`);
      form.append('model', cfg.sttModel);
      // Heard in Jarvis mode: the name is the word that matters, and it is
      // looked for in English letters.
      if (req.body.wake) { form.append('language', 'en'); form.append('prompt', 'Jarvis, show pending payments. Hey Jarvis, who checked in today?'); }
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 20_000);
      try {
        const out = await fetch(cfg.sttUrl, { method: 'POST', body: form, signal: ctl.signal, headers: cfg.sttKey ? { Authorization: `Bearer ${cfg.sttKey}` } : {} });
        if (!out.ok) return res.status(503).json({ error: 'The speech service did not answer. Type instead, or try again.', code: 'stt_unavailable' });
        const body = await out.json().catch(() => ({}));
        res.json({ text: String(body.text || '').trim().slice(0, 600) });
      } catch {
        res.status(503).json({ error: 'The speech service did not answer. Type instead, or try again.', code: 'stt_unavailable' });
      } finally { clearTimeout(timer); }
    } catch (e) { next(e); }
  });

  r.post('/tts', live, ttsLimit, validate(z.object({
    text: z.string().trim().min(1).max(900),
    voice: z.string().max(40).optional(),
    speed: z.number().min(0.7).max(1.4).optional(),
  })), async (req, res, next) => {
    try {
      const cfg = req.jarvisCfg;
      if (cfg.ttsEngine === 'elevenlabs') return elevenSpeak(req, res);
      if (!cfg.ttsUrl) return res.status(501).json({ error: 'Server voice is not set up. Your browser\'s own voice is used.', code: 'tts_not_configured' });
      if (paidBlocked(cfg.ttsUrl)) return res.status(501).json({ error: 'That voice service is billed and paid AI is off.', code: 'tts_paid_blocked' });
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 20_000);
      try {
        const out = await fetch(cfg.ttsUrl, {
          method: 'POST', signal: ctl.signal,
          headers: { 'Content-Type': 'application/json', ...(cfg.ttsKey ? { Authorization: `Bearer ${cfg.ttsKey}` } : {}) },
          // stream: servers that can (Kokoro-FastAPI) send audio as it is made
          body: JSON.stringify({ model: cfg.ttsModel, voice: cfg.ttsVoice, input: req.body.text, response_format: 'mp3', stream: true, speed: req.body.speed || 1 }),
        });
        if (!out.ok) return res.status(503).json({ error: 'The voice service did not answer.', code: 'tts_unavailable' });
        await pipeAudio(out, res, ctl);
      } catch {
        if (!res.headersSent) res.status(503).json({ error: 'The voice service did not answer.', code: 'tts_unavailable' });
        else res.end();
      } finally { clearTimeout(timer); }
    } catch (e) { next(e); }
  });

  /* Audio goes to the browser as it arrives, so playback starts on the
     first chunk instead of after the whole clip (the difference between
     a reply that starts in a third of a second and one that starts in
     one to two). If the browser goes away, the upstream request stops. */
  async function pipeAudio(out, res, ctl) {
    res.set('Content-Type', 'audio/mpeg');
    res.set('Cache-Control', 'no-store');
    res.set('X-Accel-Buffering', 'no');
    res.on('close', () => { if (!res.writableFinished) ctl.abort(); });
    if (!out.body) { res.send(Buffer.from(await out.arrayBuffer())); return; }
    res.flushHeaders?.();
    for await (const chunk of out.body) {
      if (res.destroyed) break;
      if (!res.write(chunk)) await new Promise((ok) => { res.once('drain', ok); res.once('close', ok); });
    }
    res.end();
  }

  /* ElevenLabs: the operator's key, a stock voice, the low-latency model.
     Any failure (bad key, credits used up, timeout) is a 503 and the
     browser speaks with its own voice instead. A model ElevenLabs refuses
     for streaming (400/404/422) is dropped for this server's life and the
     fast model is used, so a newer model never costs a reply. */
  const spokenToday = new Map(); // `${orgId}:${day}` -> characters (per server instance)
  const refusedModels = new Set();
  const voiceSettings = (model, speed) => (/^eleven_v[3-9]/.test(model)
    // the v3/v4 family: stability is one of 0, 0.5, 1 ("natural" is 0.5)
    ? { stability: 0.5, similarity_boost: 0.8, speed }
    // a little less stable than the default reads more like speech than narration; no style boost (it adds latency)
    : { stability: 0.45, similarity_boost: 0.8, style: 0, use_speaker_boost: true, speed });
  async function elevenSpeak(req, res) {
    const cfg = req.jarvisCfg;
    const text = req.body.text;
    const k = `${req.orgId}:${dayKey(new Date(), req.tz)}`;
    const used = spokenToday.get(k) || 0;
    if (used + text.length > cfg.ttsDailyChars) return res.status(429).json({ error: "Today's allowance for the premium voice is used up; the browser's voice is used until tomorrow.", code: 'tts_daily_cap' });
    if (spokenToday.size > 5000) spokenToday.clear();
    spokenToday.set(k, used + text.length);
    const pick = req.body.voice && ELEVEN_VOICES[req.body.voice] ? ELEVEN_VOICES[req.body.voice].id : cfg.elevenVoice;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 20_000);
    const speed = Math.min(1.2, Math.max(0.7, req.body.speed || 1));
    const models = [cfg.elevenModel, ELEVEN_FAST].filter((m, i, a) => m && a.indexOf(m) === i && !refusedModels.has(m));
    try {
      // The streaming endpoint: the first audio arrives in a few hundred ms.
      let out = null;
      for (const model of models.length ? models : [ELEVEN_FAST]) {
        out = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(pick)}/stream?output_format=mp3_44100_128`, {
          method: 'POST', signal: ctl.signal,
          headers: { 'Content-Type': 'application/json', Accept: 'audio/mpeg', 'xi-api-key': cfg.elevenKey },
          body: JSON.stringify({ text, model_id: model, voice_settings: voiceSettings(model, speed) }),
        });
        if (out.ok || model === ELEVEN_FAST || ![400, 404, 422].includes(out.status)) break;
        refusedModels.add(model);
        log('elevenlabs_model_refused', model, out.status);
      }
      if (!out.ok) {
        spokenToday.set(k, used);
        log('elevenlabs_failed', out.status);
        return res.status(503).json({ error: 'The premium voice did not answer.', code: out.status === 401 ? 'tts_bad_key' : out.status === 429 ? 'tts_quota' : 'tts_unavailable' });
      }
      await pipeAudio(out, res, ctl);
    } catch {
      if (!res.headersSent) {
        spokenToday.set(k, used);
        res.status(503).json({ error: 'The premium voice did not answer.', code: 'tts_unavailable' });
      } else res.end();
    } finally { clearTimeout(timer); }
  }

  return r;
}
