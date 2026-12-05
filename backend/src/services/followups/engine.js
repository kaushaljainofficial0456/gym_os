// ============================================================
// AI COMMUNICATION ENGINE -- who to contact, when, how; and what happened.
//
//   tickOrg()      sweep stale jobs -> plan who is due -> dispatch
//   planOrg()      for every active campaign and member: is a step due
//                  (schedule.js)? which channel of its sequence is next? do
//                  consent, caps, budget and content allow it? -> a queued job
//   dispatchOrg()  claim queued jobs, re-check consent, hold or charge
//                  capacity, make the audio, place the call / send the
//                  message (or simulate it in test mode)
//   apply*()       outcomes from providers' webhooks (or the simulator)
//
// A campaign step is one contact DAY. On it the campaign's channel SEQUENCE
// runs in order -- e.g. WhatsApp, then (if no reply after 4 hours) a call --
// stopping at the first response. A step is never revisited on a later day;
// when steps were missed, the latest one due is used, so a member never gets
// a burst of catch-ups.
//
// Every gate is checked when planning AND again at dispatch:
//   platform not paused; feature on; campaign active and not past its end
//   date; inside calling hours (09:00-21:00 at most) on an allowed day
//   consent.evaluate() for the member and channel (permission, opt-outs,
//   human-only, pauses, wrong number, pending callback, their own preferred
//   time, daily and weekly caps -- across ALL campaigns)
//   content in a language the member chose (else held for review), and no
//   detail the message needs is missing (never a blank)
//   capacity in the right product; the campaign's budget; the owner's
//   monthly spending cap
// ============================================================
import { id, now } from '../../ids.js';
import { config as appConfig } from '../../config.js';
import { dayKey, getOrgTzCached, shiftDayKey } from '../../utils/time.js';
import { setupStatus, jobToken } from './config.js';
import * as providers from './providers/index.js';
import { dueStep, normalizeConfig, situationKey } from './schedule.js';
import { quickRepliesFor, spokenLines, isLanguage, LANGUAGE_CODES } from './languages.js';
import { normalizePhone, firstName, buildVoiceMessage, buildText, formatVariables, missingDetails, smsSegments, fill, toMetaBody } from './render.js';
import { evaluate, recordConsent, consentKey, REASONS } from './consent.js';
import { getWallet, holdUnits, settleJob, settleLate, chargeAdjustment, chargeMessage, refundJob, attachProviderRef, unitCosts, getPriceBook, spentSince, tierOf } from './wallet.js';
import { lineFor } from './numbers.js';
import { ensureAudio } from './audio.js';
import { pickVariant, agentPrompt, agentHash, openCallback } from './studio.js';
import { queueDueCallbacks, syncCallbackFromJob } from './callbacks.js';
import { agentTools, closeConversation, ensureConversation, pruneTranscripts, reopenLostConversation, DATA_COLLECTION } from './conversations.js';
import { reconConfig, billableDuration, backoffMs, itemFor, openItem, noteItem, resolveItem } from './reconcile.js';
import { admit, tripProvider, recordSuccess, releaseProbe, serviceKey } from './health.js';
import { simulateConversation } from './simulator.js';
import { callAudio } from './recordings.js';

const HARD_START = 9 * 60;
const HARD_END = 21 * 60;
export const AGENT_MAX_MIN = 3;                    // default AI call length limit (and its minute hold)
/** An agent's own length limit, 1-5 minutes; the hold placed for its calls. */
export const agentMinutes = (agent) => Math.min(5, Math.max(1, Math.round(Number(agent?.max_minutes) || AGENT_MAX_MIN)));
/** The longest a voice-message call can run: the time limit the call is placed with (providers/plivo.js time_limit). */
export const CALL_TIME_LIMIT_SECS = 120;
/** The authorised maximum a contact may be billed for (jobs placed before max_secs existed: the hard limits). */
const jobMaxSecs = (j) => (Number(j?.max_secs) > 0 ? Number(j.max_secs) : j?.channel === 'agent' ? 5 * 60 : CALL_TIME_LIMIT_SECS);
const POSITIVE = new Set(['on_it', 'coming_back', 'renewing', 'will_pay']);
const FINAL = new Set(['completed', 'no_answer', 'busy', 'failed', 'skipped', 'sent', 'delivered', 'read']);
const CALLISH = new Set(['call', 'agent']);
/** The balance a channel spends, for this campaign's tier. */
export const unitFor = (channel, rule) => (channel === 'call' ? `voice:${rule?.voice_tier || 'standard'}` : channel === 'agent' ? `agent:${rule?.agent_tier || 'advanced'}` : channel);
const productOf = (unit) => String(unit).split(':')[0];
const CHANNEL_LANG_KEY = { call: 'voice', agent: 'agent', sms: 'sms', whatsapp: 'whatsapp' };

const err = (msg, status = 422) => Object.assign(new Error(msg), { status });
const parse = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };

/* ---------------- settings, clock, platform switches ---------------- */

const hhmm = (s, dflt) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || ''));
  return m ? Math.min(24 * 60, Number(m[1]) * 60 + Number(m[2])) : dflt;
};

export async function getSettings(db, orgId) {
  let s = await db.q1('SELECT * FROM followup_settings WHERE org_id = ?', [orgId]);
  if (!s) {
    try { await db.run('INSERT INTO followup_settings (org_id, updated_at) VALUES (?, ?)', [orgId, now()]); } catch (e) { if (!/UNIQUE|duplicate/i.test(String(e.message))) throw e; }
    s = await db.q1('SELECT * FROM followup_settings WHERE org_id = ?', [orgId]);
  }
  const language = isLanguage(s.language) ? s.language : 'en';
  const langs = parse(s.languages_json, {});
  const enabled = {};
  for (const ch of ['voice', 'agent', 'sms', 'whatsapp']) {
    const list = Array.isArray(langs[ch]) ? langs[ch].filter(isLanguage) : [];
    enabled[ch] = list.length ? list : [language];
  }
  return {
    ...s,
    enabled: !!Number(s.enabled),
    language,
    languages: enabled,
    voices: parse(s.voices_json, {}),
    lines: parse(s.lines_json, null),
    compliance: parse(s.compliance_json, {}),
    max_per_day: Math.min(3, Math.max(1, Number(s.max_per_day) || 2)),
    max_per_week: Math.min(21, Math.max(1, Number(s.max_per_week) || 6)),
  };
}

export function callingWindow(settings) {
  const start = Math.max(HARD_START, hhmm(settings.window_start, 10 * 60));
  const end = Math.min(HARD_END, hhmm(settings.window_end, 19 * 60 + 30));
  return { start, end: Math.max(start, end) };
}

export function localClock(tz, at = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false }).formatToParts(at);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  const wd = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(get('weekday'));
  return { minutes: (Number(get('hour')) % 24) * 60 + Number(get('minute')), weekday: wd < 0 ? 0 : wd };
}

export function inCallingHours(settings, tz, at = new Date()) {
  const { start, end } = callingWindow(settings);
  const { minutes, weekday } = localClock(tz, at);
  return String(settings.days_mask || '1111110').padEnd(7, '0')[weekday] === '1' && minutes >= start && minutes < end;
}

export async function platformSwitches(db) {
  const row = await db.q1(`SELECT * FROM followup_platform WHERE id = 'current'`);
  return { paused: !!Number(row?.paused), channels: new Set(parse(row?.paused_channels, [])), promo: !!Number(row?.promo_enabled) };
}

async function gymDetails(db, orgId, settings) {
  const org = await db.q1('SELECT name FROM organizations WHERE id = ?', [orgId]);
  const owner = await db.q1(`SELECT name FROM users WHERE org_id = ? AND role = 'GYM_OWNER' ORDER BY created_at LIMIT 1`, [orgId]);
  const primary = await db.q1(`SELECT number FROM followup_numbers WHERE org_id = ? AND status = 'active' ORDER BY is_primary DESC, created_at LIMIT 1`, [orgId]);
  return { gym: settings?.gym_display_name || org?.name || 'your gym', owner: firstName(owner?.name), primaryNumber: primary?.number || null };
}

/* ---------------- members ---------------- */

/**
 * Members with the facts their schedules run on. `clientIds` narrows it to a
 * few members (dispatch re-checks only the ones it is about to contact).
 */
export async function loadMembers(db, orgId, tz, { clientIds = null } = {}) {
  const ids = clientIds ? [...new Set(clientIds.filter(Boolean))] : null;
  if (ids && !ids.length) return [];
  const only = (col) => (ids ? ` AND ${col} IN (${ids.map(() => '?').join(',')})` : '');
  const p = (...head) => (ids ? [...head, ...ids] : head);
  const members = await db.q(
    `SELECT c.id, c.created_at, c.trainer_id, u.name, u.phone, gm.branch_id, b.name AS branch_name, b.phone AS branch_phone, t.name AS trainer_name
       FROM clients c
       JOIN users u ON u.id = c.user_id
       LEFT JOIN gym_memberships gm ON gm.user_id = u.id AND gm.org_id = c.org_id
       LEFT JOIN branches b ON b.id = gm.branch_id
       LEFT JOIN users t ON t.id = c.trainer_id
      WHERE c.org_id = ? AND u.active = 1${only('c.id')}`, p(orgId));
  const subs = await db.q(`SELECT id, client_id, plan_name, start_date, end_date, status, payment_status, amount FROM subscriptions WHERE org_id = ? AND status != 'cancelled'${only('client_id')}`, p(orgId));
  const paid = await db.q(`SELECT subscription_id, SUM(amount) AS paid FROM payments WHERE org_id = ? AND status = 'paid' AND subscription_id IS NOT NULL${only('client_id')} GROUP BY subscription_id`, p(orgId));
  const visits = await db.q(`SELECT client_id, MAX(date) AS last FROM attendance WHERE org_id = ? AND present = 1${only('client_id')} GROUP BY client_id`, p(orgId));
  const entries = await db.q(`SELECT client_id, MAX(ts) AS last FROM attendance_events WHERE org_id = ? AND direction = 'entry'${only('client_id')} GROUP BY client_id`, p(orgId));
  const prefs = await db.q(`SELECT * FROM followup_member_prefs WHERE org_id = ?${only('client_id')}`, p(orgId));

  const paidBy = new Map(paid.map((p) => [p.subscription_id, Number(p.paid) || 0]));
  const lastVisit = new Map(visits.map((v) => [v.client_id, String(v.last).slice(0, 10)]));
  for (const e of entries) {
    const k = dayKey(new Date(e.last), tz);
    if (!lastVisit.has(e.client_id) || k > lastVisit.get(e.client_id)) lastVisit.set(e.client_id, k);
  }
  const subsBy = new Map();
  for (const s of subs) { if (!subsBy.has(s.client_id)) subsBy.set(s.client_id, []); subsBy.get(s.client_id).push(s); }
  const prefBy = new Map(prefs.map((p) => [p.client_id, p]));

  return members.map((m) => {
    const list = (subsBy.get(m.id) || []).sort((a, b) => String(b.end_date).localeCompare(String(a.end_date)));
    const cur = list[0] || null;
    const unpaid = list.find((s) => ['pending', 'overdue'].includes(s.payment_status) && Number(s.amount) - (paidBy.get(s.id) || 0) > 0);
    return {
      id: m.id, name: m.name, trainerId: m.trainer_id, trainerName: m.trainer_name, branchId: m.branch_id, branchName: m.branch_name, branchPhone: m.branch_phone,
      phone: normalizePhone(m.phone),
      prefs: prefBy.get(m.id) || null,
      plan: cur?.plan_name || null,
      facts: {
        lastVisitKey: lastVisit.get(m.id) || null,
        joinedKey: String(cur?.start_date || m.created_at || '').slice(0, 10) || null,
        membership: cur ? { id: cur.id, startKey: String(cur.start_date).slice(0, 10), endKey: String(cur.end_date).slice(0, 10), status: cur.status } : null,
        payment: unpaid ? { subscriptionId: unpaid.id, sinceKey: String(unpaid.start_date).slice(0, 10), amountDue: Number(unpaid.amount) - (paidBy.get(unpaid.id) || 0) } : null,
      },
    };
  });
}

function memberVariables(member, gymInfo, stepVars) {
  return {
    name: firstName(member.name), gym: gymInfo.gym, branch: member.branchName || null, plan: member.plan || null,
    trainer: firstName(member.trainerName) || null, owner: gymInfo.owner || null,
    gym_phone: member.branchPhone || gymInfo.primaryNumber || null,
    app_link: `${(appConfig.frontendUrl || '').replace(/\/+$/, '')}/app/client`,
    ...stepVars,
  };
}

/* ---------------- campaigns & content ---------------- */

export function parseRule(r) {
  const seq = parse(r.sequence_json, []);
  const sequence = (Array.isArray(seq) ? seq : []).filter((s) => ['call', 'agent', 'sms', 'whatsapp'].includes(s?.channel)).slice(0, 4)
    .map((s, i) => ({ channel: s.channel, after_hours: i === 0 ? 0 : Math.min(12, Math.max(0, Math.round(Number(s.after_hours) || 0))) }));
  return {
    ...r,
    active: r.status === 'active',
    config: normalizeConfig(r.kind, parse(r.config_json, {})),
    sequence: sequence.length ? sequence : [{ channel: 'call', after_hours: 0 }],
    per_day: Math.min(3, Math.max(1, Number(r.per_day) || 1)),
    gap_hours: Math.min(12, Math.max(1, Number(r.gap_hours) || 3)),
    budget: parse(r.budget_json, {}),
  };
}

export const loadRules = async (db, orgId) => (await db.q('SELECT * FROM followup_rules WHERE org_id = ? ORDER BY created_at', [orgId])).map(parseRule);

/** Approved content the campaigns may use, grouped. */
async function loadContent(db, orgId) {
  const scripts = await db.q('SELECT * FROM followup_scripts WHERE org_id = ?', [orgId]);
  const sms = await db.q(`SELECT * FROM followup_sms_templates WHERE org_id = ? AND status = 'active'`, [orgId]);
  const wa = await db.q(`SELECT * FROM followup_templates WHERE org_id = ?`, [orgId]);
  const agents = await db.q(`SELECT * FROM followup_agents WHERE org_id = ? AND status = 'active'`, [orgId]);
  const recordings = await db.q(`SELECT id, name, language, duration_secs FROM followup_recordings WHERE org_id = ? AND status = 'active'`, [orgId]);
  const group = (rows) => { const m = new Map(); for (const r of rows) { if (!m.has(r.group_id)) m.set(r.group_id, []); m.get(r.group_id).push(r); } return m; };
  return {
    scripts: group(scripts),
    sms: group(sms.map((t) => ({ ...t, approved_at: t.dlt_template_id || setupStatus().mode !== 'live' ? t.updated_at : null }))),
    wa: group(wa.map((t) => ({ ...t, approved_at: t.status === 'approved' ? t.updated_at : null }))),
    agents: new Map(agents.map((a) => [a.id, a])),
    recordings: new Map(recordings.map((r) => [r.id, r])),
  };
}

/** The gym's own plans (packages), for an agent allowed to quote them. */
export async function gymPlans(db, orgId) {
  return (await db.q('SELECT name, amount, currency, period_days, features FROM packages WHERE org_id = ? ORDER BY amount', [orgId]))
    .map((p) => ({ name: p.name, amount: Number(p.amount) || 0, currency: p.currency || 'INR', period_days: Number(p.period_days) || null, features: p.features || null }));
}

/**
 * The content for one channel, in the member's language if they chose one
 * the gym enabled for that channel, else the campaign's fallback.
 * { language, body, ref } or { missing: reason }.
 */
export function contentFor({ channel, rule, member, settings, content }) {
  const enabled = settings.languages[CHANNEL_LANG_KEY[channel]] || [settings.language];
  const wanted = member.prefs?.language && enabled.includes(member.prefs.language) ? member.prefs.language : null;
  const fallback = enabled.includes(rule.language) ? rule.language : settings.language;
  if (channel === 'agent') {
    const agent = rule.agent_id ? content.agents.get(rule.agent_id) : null;
    if (!agent) return { missing: 'no_agent' };
    if (wanted && wanted !== agent.language) return { missing: 'no_language' };
    return { language: agent.language, agent };
  }
  if (channel === 'call' && rule.recording_id) {
    // A prerecorded message: one language, the one it was recorded in.
    const rec = content.recordings?.get(rule.recording_id);
    if (!rec) return { missing: 'no_message' };
    if (wanted && wanted !== rec.language) return { missing: 'no_language' };
    return { language: rec.language, recording: rec, body: '' };
  }
  const groupId = channel === 'call' ? rule.script_group_id : channel === 'sms' ? rule.sms_group_id : rule.template_group_id;
  const map = channel === 'call' ? content.scripts : channel === 'sms' ? content.sms : content.wa;
  const variants = groupId ? map.get(groupId) : null;
  if (!variants?.length) return { missing: channel === 'whatsapp' ? 'template_not_approved' : 'no_message' };
  const v = pickVariant(variants, { memberLanguage: wanted, fallback });
  if (!v) return { missing: channel === 'whatsapp' && variants.some((x) => x.status === 'pending') ? 'template_pending' : 'no_language' };
  return { language: v.language, body: v.body, ref: v };
}

/* ---------------- planning ---------------- */

async function loadHistory(db, orgId, todayKey) {
  const since = shiftDayKey(todayKey, -120);
  const rows = await db.q(
    `SELECT id, rule_id, client_id, channel, cycle_key, step_key, seq_index, day_key, status, outcome, to_number, attempt, created_at, ended_at
       FROM followup_jobs WHERE org_id = ? AND day_key >= ? AND client_id IS NOT NULL AND is_test = 0`, [orgId, since]);
  const callbacks = await db.q(`SELECT client_id FROM followup_callbacks WHERE org_id = ? AND status IN ('new','assigned','in_progress')`, [orgId]);
  // An automated call back is booked: campaigns wait for it, so the member is
  // not called on Saturday after asking for Monday.
  const booked = await db.q(`SELECT client_id FROM followup_callbacks WHERE org_id = ? AND mode != 'human' AND status IN ('scheduled','processing')`, [orgId]);
  const spentByRule = await db.q(`SELECT rule_id, unit, SUM(-delta) AS n FROM followup_ledger WHERE org_id = ? AND reason = 'usage' AND rule_id IS NOT NULL GROUP BY rule_id, unit`, [orgId]);
  const budgetUsed = new Map();
  for (const r of spentByRule) {
    const k = `${r.rule_id}:${productOf(r.unit)}`;
    budgetUsed.set(k, (budgetUsed.get(k) || 0) + (Number(r.n) || 0));
  }
  // Contacts whose outcome is still unknown (reconcile.js): the member may
  // already have been called. They count as in flight, so no automatic
  // retry is planned until the outcome is known.
  const unsure = await db.q(`SELECT job_id FROM followup_reconciliations WHERE org_id = ? AND status = 'open' AND kind IN ('unknown_outcome','result_missing','lookup_failed')`, [orgId]);
  return { rows, callbacks: new Set(callbacks.map((c) => c.client_id)), booked: new Set(booked.map((c) => c.client_id)), budgetUsed, weekStart: shiftDayKey(todayKey, -6), unresolved: new Set(unsure.map((u) => u.job_id)) };
}

/** Promotional campaigns need the member's own, separate permission for offers. */
export const promoAllowed = (prefs) => prefs?.promo_consent === 'granted' && !prefs?.promo_opted_out_at;

const responded = (j) => (CALLISH.has(j.channel) ? ['answered', 'completed'].includes(j.status) && (j.channel === 'call' || j.outcome) : !!j.outcome);

/**
 * What to do now for one campaign and member. Pure over its inputs.
 * { skip: reason, step? } or { channel, seqIndex, attempt, step }.
 */
export function decide({ rule, member, settings, todayKey, history, nowMs, localMinutes, inHours }) {
  const step = dueStep(rule.kind, rule.config, member.facts, todayKey);
  if (!step) return { skip: 'not_due' };
  if (rule.ends_on && todayKey > rule.ends_on) return { skip: 'campaign_ended', step };
  if (rule.purpose === 'promotional' && !promoAllowed(member.prefs)) return { skip: 'no_promo_permission', step };
  if (history.booked?.has(member.id)) return { skip: 'callback_scheduled', step };

  const mine = history.rows.filter((j) => j.client_id === member.id);
  const wrongNumber = mine.some((j) => j.outcome === 'wrong_number' && j.to_number === member.phone);
  if (mine.some((j) => j.rule_id === rule.id && j.cycle_key === step.cycleKey && j.outcome === 'not_interested')) return { skip: 'not_interested', step };
  const snoozeCutoff = new Date(nowMs - rule.config.snooze_days * 86_400_000).toISOString();
  if (mine.some((j) => j.rule_id === rule.id && POSITIVE.has(j.outcome) && j.created_at >= snoozeCutoff)) return { skip: 'snoozed', step };

  const stepJobs = mine.filter((j) => j.rule_id === rule.id && j.cycle_key === step.cycleKey && j.step_key === step.stepKey);
  if (stepJobs.some((j) => j.day_key < todayKey)) return { skip: 'step_done', step };
  if (stepJobs.some(responded)) return { skip: 'responded', step };

  const today = mine.filter((j) => j.day_key === todayKey);
  const week = mine.filter((j) => j.day_key >= history.weekStart);
  const counts = {
    callsToday: today.filter((j) => CALLISH.has(j.channel)).length,
    messagesToday: 0,
    contactsThisWeek: week.length,
  };
  const caps = { perCall: Math.min(settings.max_per_day, member.prefs?.max_per_day ? Number(member.prefs.max_per_day) : 3), perWeek: settings.max_per_week };

  // Walk the sequence: the first channel not finished is the one to work on.
  for (let i = 0; i < rule.sequence.length; i++) {
    const { channel, after_hours: afterHours } = rule.sequence[i];
    const jobs = stepJobs.filter((j) => j.seq_index === i);
    const callLike = CALLISH.has(channel);
    const inFlight = jobs.some((j) => !FINAL.has(j.status) || history.unresolved?.has(j.id));
    if (inFlight) return { skip: 'in_progress', step };
    const finished = callLike ? jobs.length >= rule.per_day || jobs.some((j) => j.status === 'skipped') : jobs.length > 0;
    if (finished) continue;
    // Escalation delay: wait after the previous channel's first contact.
    // (A channel skipped because the member can't be reached on it has no
    // jobs, so there is nothing to wait after.)
    if (i > 0) {
      const prev = stepJobs.filter((j) => j.seq_index === i - 1);
      if (prev.length) {
        const first = prev.reduce((m, j) => Math.min(m, Date.parse(j.created_at) || nowMs), nowMs);
        if (nowMs - first < afterHours * 3600_000) return { skip: 'waiting_to_escalate', step };
      }
    }
    if (callLike && jobs.length) {
      const lastEnd = jobs.reduce((m, j) => Math.max(m, Date.parse(j.ended_at || j.created_at) || 0), 0);
      if (nowMs - lastEnd < rule.gap_hours * 3600_000) return { skip: 'waiting_gap', step };
    }
    counts.messagesToday = today.filter((j) => j.channel === channel && !callLike).length;
    const verdict = evaluate({
      prefs: member.prefs, phone: member.phone, channel, todayKey, localMinutes, inGymHours: inHours,
      ...counts, caps, wrongNumber, callbackPending: history.callbacks.has(member.id),
    });
    if (verdict.decision !== 'ALLOW') {
      // A channel the member can't be reached on is skipped over, not waited on.
      if (verdict.decision === 'DENY' && i < rule.sequence.length - 1) continue;
      return { skip: verdict.reason, decision: verdict.decision, step };
    }
    return { channel, seqIndex: i, attempt: jobs.length + 1, step };
  }
  return { skip: 'sequence_done', step };
}

export async function planOrg(db, orgId, { at = new Date() } = {}) {
  const status = setupStatus();
  const settings = await getSettings(db, orgId);
  const out = { queued: 0, skipped: {} };
  const platform = await platformSwitches(db);
  if (platform.paused) return { ...out, reason: 'platform_paused' };
  if (!settings.enabled || status.mode === 'off') return { ...out, reason: settings.enabled ? 'not_live' : 'disabled' };
  const tz = await getOrgTzCached(db, orgId);
  const inHours = inCallingHours(settings, tz, at);
  if (!inHours) return { ...out, reason: 'outside_hours' };
  const todayKey = dayKey(at, tz);
  const rules = (await loadRules(db, orgId)).filter((r) => r.active);
  if (!rules.length) return { ...out, reason: 'no_campaigns' };
  if (settings.monthly_cap_inr) {
    const spent = await spentSince(db, orgId, `${todayKey.slice(0, 8)}01T00:00:00.000Z`);
    if (spent >= Number(settings.monthly_cap_inr)) return { ...out, reason: 'spend_cap' };
  }
  const members = await loadMembers(db, orgId, tz);
  const history = await loadHistory(db, orgId, todayKey);
  const content = await loadContent(db, orgId);
  const book = await getPriceBook(db);
  const balance = await getWallet(db, orgId, book);
  const gymInfo = await gymDetails(db, orgId, settings);
  const { minutes: localMinutes } = localClock(tz, at);
  const nowMs = at.getTime();
  const bump = (k) => { out.skipped[k] = (out.skipped[k] || 0) + 1; };

  for (const member of members) {
    for (const rule of rules) {
      if (rule.branch_id && member.branchId !== rule.branch_id) continue;
      if (rule.purpose === 'promotional' && !platform.promo) continue;
      const d = decide({ rule, member, settings, todayKey, history, nowMs, localMinutes, inHours });
      if (d.skip) { if (d.skip !== 'not_due') bump(d.skip); continue; }
      if (platform.channels.has(d.channel)) { bump('channel_paused'); continue; }
      if (!providers.channelAvailable(d.channel)) { bump('channel_unavailable'); continue; }   // no live provider (SMS for now)
      const unit = unitFor(d.channel, rule);
      if (CALLISH.has(d.channel) && !providers.tierAvailable(productOf(unit), tierOf(book, productOf(unit), unit.split(':')[1]))) { bump('tier_unavailable'); continue; }
      const c = contentFor({ channel: d.channel, rule, member, settings, content });
      if (c.missing) { bump(c.missing); continue; }
      const need = d.channel === 'agent' ? agentMinutes(c.agent) : 1;
      if ((balance[unit] || 0) < need) { bump('no_capacity'); continue; }
      const product = productOf(unit);
      if (rule.budget?.[product] && (history.budgetUsed.get(`${rule.id}:${product}`) || 0) >= Number(rule.budget[product])) { bump('budget_reached'); continue; }
      const vars = memberVariables(member, gymInfo, d.step.variables);
      const textForCheck = d.channel === 'agent' ? '' : c.body;
      const missing = missingDetails(textForCheck, vars);
      if (missing.length) { bump('missing_details'); continue; }
      const dedupe = `${rule.id}:${member.id}:${d.step.cycleKey}:${d.step.stepKey}:${d.seqIndex}:${todayKey}:${d.attempt}`;
      const ts = now();
      try {
        await db.run(
          `INSERT INTO followup_jobs (id, org_id, branch_id, rule_id, client_id, channel, dedupe_key, cycle_key, step_key, seq_index, day_key, attempt, language, status, to_number, unit, variables_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?)`,
          [id('fj'), orgId, member.branchId || null, rule.id, member.id, d.channel, dedupe, d.step.cycleKey, d.step.stepKey, d.seqIndex, todayKey, d.attempt, c.language, member.phone, unit, JSON.stringify(vars), ts, ts]);
        balance[unit] -= need;
        history.rows.push({ rule_id: rule.id, client_id: member.id, channel: d.channel, cycle_key: d.step.cycleKey, step_key: d.step.stepKey, seq_index: d.seqIndex, day_key: todayKey, status: 'queued', created_at: ts, to_number: member.phone });
        out.queued += 1;
      } catch (e) {
        if (!/UNIQUE|duplicate/i.test(String(e.message))) throw e;
      }
    }
  }
  return out;
}

/* ---------------- dispatch ---------------- */

async function patchJob(db, jobId, patch) {
  const keys = Object.keys(patch);
  if (!keys.length) return;
  await db.run(`UPDATE followup_jobs SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, [...keys.map((k) => patch[k]), now(), jobId]);
  // A scheduled call back moves on (completed, retry, failed...) when its job ends.
  if (patch.status && FINAL.has(patch.status)) await syncCallbackFromJob(db, jobId);
}

/**
 * Give back whatever a contact that never went out still holds: a call's
 * hold, a message's charge. A job sent back to the queue (provider down)
 * keeps its money, so a job skipped from the queue may have some.
 */
async function giveBack(db, jobId, note) {
  const j = await fresh(db, jobId);
  if (!j) return;
  if (Number(j.units_held) > 0) await settleJob(db, j, { used: 0 });
  else if (!CALLISH.has(j.channel) && Number(j.units) > 0) await refundJob(db, j, note);
}

async function skipJob(db, jobId, reason) {
  await giveBack(db, jobId, 'Not sent');
  await patchJob(db, jobId, { status: 'skipped', error: reason, ended_at: now() });
}

/** Build (or rebuild, when the agent changed) the agent on its provider. */
async function ensureProviderAgent(db, agent, kind, settings, gymName, conv, plans = []) {
  const extra = { plans: Number(agent.answer_plans ?? 1) ? plans : [], gymName };
  const hash = agentHash(agent, kind, extra);
  if (agent.provider_agent_id && agent.provider === conv.id && agent.provider_hash === hash) return agent.provider_agent_id;
  const lines = spokenLines(agent.language, kind, settings.lines);
  const greeting = (agent.greeting || lines.agentIntro).replace(/\{name\}/g, '{{member_name}}').replace(/\{gym\}/g, '{{gym_name}}');
  // A voice belongs to one speech engine; an agent provider can only use its own.
  const ref = agent.voice_id || settings.voices?.[agent.language] || null;
  const v = ref ? providers.parseVoiceRef(ref) : null;
  const voiceId = !v ? null : conv.id === 'http' ? ref : (v.providerId === conv.id ? v.voiceId : null);
  const providerId = await conv.upsertAgent({
    agentId: agent.provider === conv.id ? agent.provider_agent_id : null, name: `${gymName} · ${agent.name}`, prompt: agentPrompt(agent, kind, extra),
    firstMessage: greeting, language: agent.language, voiceId, maxSecs: agentMinutes(agent) * 60,
    tools: agentTools(agent), dataCollection: DATA_COLLECTION,
  });
  await db.run('UPDATE followup_agents SET provider = ?, provider_agent_id = ?, provider_hash = ?, updated_at = ? WHERE id = ?', [conv.id, providerId, hash, now(), agent.id]);
  return providerId;
}

/**
 * Place one claimed job through the provider interfaces. Every failure is
 * recorded honestly and its capacity given back. A `simulated` result (test
 * mode) is applied exactly like the provider's webhook would be.
 */
async function placeJob(db, job, ctx) {
  const { settings, rules, mode, book, gymInfo, content } = ctx;
  const rule = job.rule_id ? rules.get(job.rule_id) : ctx.testRule;
  const vars = parse(job.variables_json, {});
  const costs = unitCosts(book);
  const live = mode === 'live';
  const member = { prefs: job.client_id ? await db.q1('SELECT * FROM followup_member_prefs WHERE client_id = ?', [job.client_id]) : null, phone: job.to_number };

  // A channel with no live provider (SMS for now): nothing is charged, nothing is sent.
  if (live && !providers.channelAvailable(job.channel)) return skipJob(db, job.id, job.channel === 'sms' ? 'SMS is not available yet' : 'This channel is not available yet');

  if (!job.is_test) {
    // Consent can be withdrawn between planning and now.
    const k = consentKey(job.channel);
    const p = member.prefs || {};
    if (p[`${k}_consent`] !== 'granted' || p[`${k}_opted_out_at`] || Number(p.human_only)) return skipJob(db, job.id, 'The member is no longer reachable on this channel');
    // A call back the member asked for still happens if its campaign was
    // paused or deleted since; a campaign contact does not.
    if (!job.callback_id && !rule) return skipJob(db, job.id, 'The campaign was deleted');
    if (!job.callback_id && !rule.active) return skipJob(db, job.id, 'The campaign is paused');
  }

  const c = job.is_test ? ctx.testContent
    : job.callback_id ? await callbackContent(db, job, rule, ctx)
      : contentFor({ channel: job.channel, rule, member: { prefs: { ...member.prefs, language: job.language } }, settings, content });
  if (!c || c.missing) return skipJob(db, job.id, job.callback_id ? 'The AI agent or recording for this call back is no longer available' : 'The message for this language is no longer available');

  // Every request below goes to one provider service ("plivo:call",
  // "sarvam:speech" ...). A failure is told apart by WHERE it happened:
  //   prepare  before anything was sent (making audio, building the agent):
  //            nothing was placed;
  //   request  the place-call / send request itself: a timeout or a 5xx may
  //            have been placed anyway (an UNKNOWN outcome), a 4xx was
  //            refused (this contact), a 401/403 is our credentials;
  //   after    the provider took it and only our record-keeping failed: the
  //            contact is NOT failed (that would give back a call that happened).
  // See onFailure().
  const at = ctx.atMs || Date.now();

  /* ---- WhatsApp ---- */
  if (job.channel === 'whatsapp') {
    const wa = ctx.whatsapp;
    const service = serviceKey(wa.id, 'whatsapp');
    const text = buildText(c.body, c.language, vars);
    if (!(await chargeMessage(db, job, 'whatsapp', 1, { cost: costs.whatsapp, provider: wa.id, pricingVersion: book.version }))) return skipJob(db, job.id, 'No WhatsApp capacity left');
    let stage = 'prepare';
    let from = null;
    try {
      from = settings.whatsapp_from || wa.defaultFrom?.() || (live ? null : 'test');
      if (!from) throw err('No WhatsApp sender is set up for this gym', 503);
      const f = formatVariables(vars, c.language);
      const params = toMetaBody(c.body).order.map((k) => f[k] || '');
      stage = 'request';
      const r = await wa.sendTemplate({ from, to: job.to_number, templateName: c.ref.provider_name, language: c.language, params, token: jobToken(job.id), seed: job.id });
      stage = 'after';
      const status = r.simulated ? r.simulated.status : 'sent';
      await patchJob(db, job.id, { status, provider: wa.id, provider_ref: r.ref, from_number: from, message_text: text, ...(r.simulated ? { ended_at: now() } : {}) });
      await attachProviderRef(db, job.id, r.ref);
      if (status === 'failed') await refundJob(db, job, 'Not delivered');
      return { reached: [service] };
    } catch (e) {
      return onFailure(db, { ...job, provider: wa.id }, e, { stage, service, at, lookup: { to: job.to_number, from } });
    }
  }

  /* ---- SMS ---- */
  if (job.channel === 'sms') {
    const sms = ctx.sms;
    const service = serviceKey(sms.id, 'sms');
    const text = buildText(c.body, c.language, vars);
    const seg = smsSegments(text).segments;
    if (!(await chargeMessage(db, job, 'sms', seg, { cost: seg * costs.sms, provider: sms.id, pricingVersion: book.version }))) return skipJob(db, job.id, 'No SMS capacity left');
    let stage = 'prepare';
    try {
      if (live && (!settings.sms_header || !settings.dlt_entity_id || !c.ref?.dlt_template_id)) throw err('SMS needs a DLT header, entity id and template id', 503);
      stage = 'request';
      const r = await sms.send({
        from: settings.sms_header, to: job.to_number, body: text, dltEntityId: settings.dlt_entity_id, dltTemplateId: c.ref?.dlt_template_id,
        smsType: c.ref?.sms_type, token: jobToken(job.id), seed: job.id,
      });
      stage = 'after';
      const status = r.simulated ? r.simulated.status : 'sent';
      await patchJob(db, job.id, { status, provider: sms.id, provider_ref: r.ref, from_number: settings.sms_header || null, message_text: text, segments: r.segments || seg, ...(r.simulated ? { ended_at: now() } : {}) });
      await attachProviderRef(db, job.id, r.ref);
      if (status === 'failed') await refundJob(db, job, 'Not delivered');
      return { reached: [service] };
    } catch (e) {
      return onFailure(db, { ...job, provider: sms.id }, e, { stage, service, at, lookup: { to: job.to_number, from: settings.sms_header || null } });
    }
  }

  /* ---- calls (voice message or AI conversation) ---- */
  const line = await lineFor(db, job.org_id, { clientId: job.client_id, branchId: job.branch_id, test: !live });
  if (!line) return skipJob(db, job.id, 'No caller line is set up');
  const unit = job.unit || unitFor(job.channel, rule);
  const tier = tierOf(book, productOf(unit), unit.split(':')[1]);
  if (live && !providers.tierAvailable(productOf(unit), tier)) return skipJob(db, job.id, 'This call quality is not available right now');
  const hold = job.channel === 'agent' ? agentMinutes(c.agent) : 1;
  if (!(await holdUnits(db, job.org_id, unit, hold, { jobId: job.id, ruleId: job.rule_id }))) {
    return skipJob(db, job.id, job.channel === 'agent' ? 'Not enough AI conversation minutes left' : 'No voice minutes left');
  }
  // The most this contact may ever be billed for: the length the provider is
  // told to stop at. A reported length beyond it is rejected, never charged.
  const maxSecs = job.channel === 'agent' ? agentMinutes(c.agent) * 60 : CALL_TIME_LIMIT_SECS;
  await patchJob(db, job.id, { max_secs: maxSecs });
  const held = { ...job, unit, units_held: hold, max_secs: maxSecs };
  const kind = rule?.kind || null;

  if (job.channel === 'agent') {
    let service = serviceKey(live ? tier?.provider || 'none' : 'test', 'agent');
    let stage = 'prepare';
    let agentId = null;
    try {
      const conv = providers.conversationProvider(live ? tier.provider : 'test');
      service = serviceKey(conv.id, 'agent');
      const plans = Number(c.agent.answer_plans ?? 1) ? await gymPlans(db, job.org_id) : [];
      agentId = await ensureProviderAgent(db, c.agent, kind, settings, gymInfo.gym, conv, plans);
      const f = formatVariables(vars, c.language);
      const clock = new Date();
      stage = 'request';
      const r = await conv.startCall({
        agentId, lineRef: line.agentPhoneId, to: job.to_number, seed: job.id, kind,
        variables: {
          member_name: f.name || '', gym_name: f.gym || gymInfo.gym, days_absent: f.days_absent || '', end_date: f.end_date || '', amount_due: f.amount_due || '',
          gym_phone: f.gym_phone || '', callback_context: vars.callback_context || '',
          today: new Intl.DateTimeFormat('en-IN', { timeZone: ctx.tz, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(clock),
          time_now: new Intl.DateTimeFormat('en-IN', { timeZone: ctx.tz, hour: 'numeric', minute: '2-digit', hour12: true }).format(clock),
          followup_job: jobToken(job.id),
        },
      });
      stage = 'after';
      await patchJob(db, job.id, { provider: conv.id, provider_ref: r.ref, from_number: line.number });
      await ensureConversation(db, { ...job, provider: conv.id, provider_ref: r.ref }, { agentId: c.agent.id, provider: conv.id, providerRef: r.ref, simulated: !!r.simulate });
      if (r.simulate) await applyAgentResult(db, { ...held, provider: conv.id, provider_ref: r.ref }, await simulateConversation(db, job, { kind, plans }));
      return { reached: [service] };
    } catch (e) {
      return onFailure(db, { ...held, provider: service.split(':')[0] }, e, { stage, service, at, lookup: { to: job.to_number, from: line.number, agent_id: agentId } });
    }
  }

  const tel = ctx.telephony;
  const speech = serviceKey(live ? tier?.provider || 'none' : 'test', 'speech');
  const callService = serviceKey(tel.id, 'call');
  let service = speech;
  let stage = 'prepare';
  try {
    const msg = buildVoiceMessage({ script: c.body, language: c.language, kind: kind || 'missed_visits', overrides: settings.lines, vars });
    let audio = null;
    if (live) {
      // The provider asks for the audio while the member is on the line:
      // make all of it first.
      // The voice must belong to this tier's speech engine.
      const voiceId = [rule?.voice_id, settings.voices?.[`${tier.id}:${c.language}`], settings.voices?.[c.language]]
        .find((ref) => ref && providers.parseVoiceRef(ref).providerId === tier.provider);
      if (!voiceId) throw err(`Pick a ${tier.name} voice for ${c.language} first`);
      const say = (text) => ensureAudio(db, job.org_id, { voiceId, language: c.language, text }).then((a) => a.id);
      // A recording plays between the fixed notice and the keypad menu, as one file.
      const main = c.recording
        ? await callAudio(db, job.org_id, { recordingId: c.recording.id, voiceId, language: c.language, notice: msg.notice, menu: msg.menu })
        : await say(msg.full);
      audio = { main, menu: await say(msg.menu), after: {} };
      for (const k of ['1', '2', '9']) audio.after[k] = await say(msg.after[k]);
    }
    stage = 'request';
    service = callService;
    const r = await tel.placeMessageCall({ to: job.to_number, callerId: line.number, token: jobToken(job.id), seed: job.id, timeLimit: CALL_TIME_LIMIT_SECS });
    stage = 'after';
    const spoken = c.recording ? `${msg.notice} [Recording: ${c.recording.name}, ${Math.round(Number(c.recording.duration_secs) || 0)}s] ${msg.menu}` : msg.full;
    await patchJob(db, job.id, { provider: tel.id, provider_ref: r.ref, from_number: line.number, audio_json: audio ? JSON.stringify(audio) : null, message_text: spoken });
    if (r.simulated) {
      await applyCallStatus(db, held, { status: r.simulated.status, duration: r.simulated.duration });
      if (r.simulated.digits) await applyKeypress(db, held, r.simulated.digits);
    }
    return { reached: live ? [speech, callService] : [callService] };
  } catch (e) {
    return onFailure(db, { ...held, provider: service.split(':')[0] }, e, {
      stage, service, at, lookup: { to: job.to_number, from: line.number }, reached: stage === 'prepare' || !live ? [] : [speech],
    });
  }
}

/**
 * A provider that is down or overloaded, as opposed to a problem with this
 * one contact or with configuration: a timeout or network error (no status),
 * or the provider itself answering 5xx or 429 (`upstream`, set by the
 * adapters). A provider's 4xx (a bad number, a rejected template, a revoked
 * key) is not an outage, and 503 without `upstream` is how adapters say
 * "not configured".
 */
export function isProviderOutage(e) {
  if (!e) return false;
  if (e.name === 'TimeoutError' || e.name === 'AbortError') return true;
  const up = Number(e.upstream);
  if (up) return up === 429 || up >= 500;
  return !Number(e.status);   // a network failure (fetch threw before any response)
}

/** Network errors raised before a request could leave this server: nothing was sent. */
const NOT_SENT = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);

/**
 * What a failed provider step means for the contact and its money:
 *   'auth'     our credentials were refused (401/403): nothing was placed;
 *              every gym stops using the provider (health.js)
 *   'outage'   the provider is down or rate-limiting, and nothing was placed
 *              (a failure while preparing, a 429, a connection that never
 *              opened): the contact waits in the queue
 *   'unknown'  the request may have gone through (a timeout or a 5xx after
 *              sending, a network error mid-request, accepted without a
 *              reference): kept as an unknown outcome, never retried blindly
 *   'failed'   this contact only (a provider 4xx such as a bad number, or
 *              our own validation): failed, money given back
 */
export function classifyFailure(e, stage = 'request') {
  const up = Number(e?.upstream) || 0;
  if (up === 401 || up === 403) return 'auth';
  if (stage === 'prepare') return isProviderOutage(e) ? 'outage' : 'failed';
  if (e?.ambiguous) return 'unknown';
  if (up === 429) return 'outage';
  if (up >= 400 && up < 500) return 'failed';
  if (up >= 500) return 'unknown';
  const code = e?.cause?.code || e?.code;
  if (code && NOT_SENT.has(code)) return 'outage';
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return 'unknown';
  if (!Number(e?.status)) return 'unknown';
  return 'failed';
}

export const UNKNOWN_OUTCOME_NOTE = 'Not confirmed whether the provider placed this (pending reconciliation)';

/** Open (or reopen) the item for a contact whose placement outcome is unknown. Its money stays as it is. */
async function openUnknown(db, job, msg, lookup, at) {
  await patchJob(db, job.id, { provider: job.provider || null, error: `${UNKNOWN_OUTCOME_NOTE}: ${msg}`.slice(0, 300) });
  await openItem(db, job, {
    kind: 'unknown_outcome', error: msg, at, reopen: true, est: await estimate(db, job),
    lookup: { ...lookup, provider: job.provider || null, placed_at: new Date(at).toISOString() }, event: { type: 'placement_unknown', detail: String(msg).slice(0, 200) },
  });
}

/**
 * One failed placement, handled as classifyFailure() says. Returns what the
 * dispatcher needs: { outage, service } when the provider is the problem,
 * `reached` for the services that did answer (a breaker's trial request).
 */
async function onFailure(db, job, e, { stage, service, at, lookup = {}, reached = [] }) {
  const msg = String(e?.message || e).slice(0, 300);
  const answered = Number(e?.upstream) > 0;
  if (stage === 'after') {
    const j = await fresh(db, job.id);
    if (!j?.provider_ref) await openUnknown(db, job, `Placed, but not recorded: ${msg}`, lookup, at);
    return { reached: [...reached, service] };
  }
  const what = classifyFailure(e, stage);
  if (what === 'auth' || what === 'outage') {
    await tripProvider(db, { service, reason: what, error: msg, orgId: job.org_id, atMs: at });
    if (!Number(job.is_test)) {
      // Nothing was placed: back in the queue until the provider is healthy
      // again, its hold or charge kept -- placing it again takes nothing twice,
      // and dropping it (sweep, skip) gives it back.
      await db.run(`UPDATE followup_jobs SET status = 'queued', dialed_at = NULL, error = ?, updated_at = ? WHERE id = ? AND status = 'dialing'`,
        [`Waiting for ${service.split(':')[0]}: ${msg}`.slice(0, 300), now(), job.id]);
      return { outage: true, service, requeued: true, reached };
    }
  }
  if (what === 'unknown') {
    const outage = isProviderOutage(e);
    if (outage) await tripProvider(db, { service, reason: 'outage', error: msg, orgId: job.org_id, atMs: at });
    await openUnknown(db, job, msg, lookup, at);
    return { outage, service, reached: answered && !outage ? [...reached, service] : reached };
  }
  // This contact only (a bad number, a rejected template, our validation),
  // or the owner's own test contact during an outage: failed, money given back.
  await giveBack(db, job.id, 'Send failed');
  await patchJob(db, job.id, { status: 'failed', error: msg, ended_at: now() });
  if (job.channel === 'agent' && await db.q1('SELECT id FROM followup_conversations WHERE job_id = ?', [job.id])) await closeConversation(db, job, { status: 'failed', duration: 0, error: msg.slice(0, 200) }, {});
  const outage = what === 'auth' || what === 'outage';
  return outage ? { outage, service, reached } : { reached: answered ? [...reached, service] : reached };
}

/**
 * The most a contact may ever be charged, in units: a call's authorised
 * length in minutes (its own max_secs, else the channel's limit), or a
 * message's segments. The founder's manual charge is capped at this.
 */
export function authorisedUnits(j, usedUnits = 0) {
  if (CALLISH.has(j.channel)) return Math.max(1, Math.ceil(jobMaxSecs(j) / 60));
  return Math.max(1, Number(j.segments) || 0, Number(usedUnits) || 0);
}

/** What an open item may be owed: the contact's authorised maximum, at the value it was held at. */
async function estimate(db, job) {
  const j = (await fresh(db, job.id)) || job;
  const unit = j.unit || job.unit;
  const book = await getPriceBook(db);
  const charged = Number(j.units) || 0;
  const most = CALLISH.has(j.channel) ? Math.max(1, Math.ceil(jobMaxSecs(j) / 60)) : Math.max(1, charged || Number(j.segments) || 1);
  const units = CALLISH.has(j.channel) ? Math.max(0, most - charged) : most;
  const paid = await db.q1(`SELECT SUM(-delta) AS n, SUM(charge_inr) AS v FROM followup_ledger WHERE job_id = ? AND reason IN ('hold','usage') AND delta < 0`, [j.id]);
  let perUnit = Number(paid?.n) > 0 ? Number(paid.v) / Number(paid.n) : null;
  if (perUnit === null) {
    const w = await db.q1('SELECT balance, value FROM followup_balances WHERE org_id = ? AND unit = ?', [j.org_id, unit]);
    perUnit = Number(w?.balance) > 0 ? Number(w.value) / Number(w.balance) : 0;
  }
  const r2 = (v) => Math.round(v * 100) / 100;
  return { units, charge: r2(units * perUnit), cost: r2(units * (unitCosts(book)[unit] || 0)) };
}

/**
 * What a call back plays or who speaks: its own agent / recording / voice
 * message, else its campaign's. In the language it was booked in.
 */
async function callbackContent(db, job, rule, ctx) {
  const cb = await db.q1('SELECT * FROM followup_callbacks WHERE id = ? AND org_id = ?', [job.callback_id, job.org_id]);
  if (!cb) return null;
  if (job.channel === 'agent') {
    const agent = ctx.content.agents.get(cb.agent_id || rule?.agent_id);
    return agent ? { language: agent.language, agent } : null;
  }
  const recId = cb.recording_id || (!cb.script_group_id ? rule?.recording_id : null);
  if (recId) {
    const rec = ctx.content.recordings.get(recId);
    return rec ? { language: rec.language, recording: rec, body: '' } : null;
  }
  const variants = ctx.content.scripts.get(cb.script_group_id || rule?.script_group_id);
  const v = variants ? pickVariant(variants, { memberLanguage: job.language, fallback: rule?.language || ctx.settings.language }) : null;
  return v ? { language: v.language, body: v.body, ref: v } : null;
}

async function dispatchContext(db, orgId, mode) {
  const settings = await getSettings(db, orgId);
  return {
    settings, mode, tz: await getOrgTzCached(db, orgId),
    rules: new Map((await loadRules(db, orgId)).map((r) => [r.id, r])),
    book: await getPriceBook(db),
    gymInfo: await gymDetails(db, orgId, settings),
    content: await loadContent(db, orgId),
    telephony: providers.telephony(),
    sms: providers.sms(),
    whatsapp: providers.whatsapp(),
  };
}

/**
 * The member-level gates again, at the moment of sending. A job can sit in
 * the queue for several ticks (dispatch places `max` per tick), and in that
 * time the member may have been paused, pressed 1 on another call, or moved
 * outside their own preferred time. Returns null (send), { skip } or { defer }.
 */
async function sendGate(db, job, { todayKey, localMinutes, callbacks, rules, members }) {
  if (job.day_key !== todayKey) return { skip: 'Not placed on the day it was due' };
  // Still due? A visit, a renewal or a payment since planning ends it NOW,
  // not after the queue drains (docs/FOLLOWUPS.md, "Smart stops").
  const rule = job.rule_id ? rules.get(job.rule_id) : null;
  if (rule) {
    const m = members.get(job.client_id);
    if (!m) return { skip: 'The member is no longer active at this gym' };
    if (job.callback_id) {
      // A call back is still wanted while its situation is the same one it
      // was booked about (schedule.situationKey), even between campaign steps.
      if (job.cycle_key && !job.cycle_key.startsWith('cb:') && situationKey(rule.kind, rule.config, m.facts, todayKey) !== job.cycle_key) {
        return { skip: 'No longer due: the member visited, renewed or paid since asking' };
      }
    } else {
      const step = dueStep(rule.kind, rule.config, m.facts, todayKey);
      if (!step || step.cycleKey !== job.cycle_key) return { skip: 'No longer due: the member visited, renewed or paid' };
    }
    if (m.phone !== job.to_number) return { skip: "The member's number changed since planning" };
    if (!job.callback_id && rule.purpose === 'promotional' && !promoAllowed(m.prefs)) return { skip: 'The member has not agreed to offers and promotions' };
  } else if (job.callback_id && !members.has(job.client_id)) return { skip: 'The member is no longer active at this gym' };
  const prefs = job.client_id ? await db.q1('SELECT * FROM followup_member_prefs WHERE client_id = ?', [job.client_id]) : null;
  // A call back is at the time the MEMBER chose: their general preferred
  // window and the staff call-back pause do not apply to it.
  const v = evaluate({
    prefs, phone: job.to_number, channel: job.channel, todayKey, localMinutes: job.callback_id ? undefined : localMinutes,
    inGymHours: true, callbackPending: job.callback_id ? false : callbacks.has(job.client_id),
  });
  if (v.decision === 'ALLOW') return null;
  if (v.decision === 'DEFER' && v.reason === 'outside_member_window') return { defer: true };   // later today, inside their window
  return { skip: REASONS[v.reason] || 'The member can no longer be reached on this channel' };
}

export async function dispatchOrg(db, orgId, { max = 25, budgetMs = 20_000, at = new Date() } = {}) {
  const started = Date.now();
  const mode = setupStatus().mode;
  if (mode === 'off') return { placed: 0 };
  const platform = await platformSwitches(db);
  if (platform.paused) return { placed: 0 };
  // Calling hours and the gym's own switch are checked again here, not only
  // when planning: a queue longer than one tick, or one left over from a
  // platform pause, must never be placed after the gym's hours (21:00 at
  // the latest) or once the owner has switched automations off. Jobs left
  // queued are placed when hours resume the same day, else swept.
  const settings = await getSettings(db, orgId);
  if (!settings.enabled) return { placed: 0, reason: 'disabled' };
  const tz = await getOrgTzCached(db, orgId);
  if (!inCallingHours(settings, tz, at)) return { placed: 0, reason: 'outside_hours' };
  const queued = await db.q(`SELECT * FROM followup_jobs WHERE org_id = ? AND status = 'queued' ORDER BY created_at LIMIT ?`, [orgId, max]);
  if (!queued.length) return { placed: 0 };
  const ctx = await dispatchContext(db, orgId, mode);
  ctx.atMs = at.getTime();
  const gate = {
    todayKey: dayKey(at, tz),
    localMinutes: localClock(tz, at).minutes,
    callbacks: new Set((await db.q(`SELECT client_id FROM followup_callbacks WHERE org_id = ? AND status IN ('new','assigned','in_progress')`, [orgId])).map((c) => c.client_id)),
    rules: ctx.rules,
    members: new Map((await loadMembers(db, orgId, tz, { clientIds: queued.map((j) => j.client_id) })).map((m) => [m.id, m])),
  };
  let placed = 0;
  // PROVIDER HEALTH IS PLATFORM-WIDE (health.js). A provider that is down, or
  // refusing our credentials, for one gym is down for every gym: before a
  // contact is claimed, every provider service it needs must be open. If one
  // is closed the contact stays queued, untouched, for a later tick (never
  // sent late: the sweep drops anything queued for over 6 hours and gives its
  // money back). After a cooldown exactly one contact, from whichever gym gets
  // there first, is the trial request. Nothing a gym sets overrides this.
  const closed = new Map();
  const down = new Set();
  let held = 0;
  for (const job of queued) {
    if (Date.now() - started > budgetMs) break;
    if (platform.channels.has(job.channel)) { await skipJob(db, job.id, 'This channel is paused by the platform'); continue; }
    if (!platform.promo && !job.callback_id && gate.rules.get(job.rule_id)?.purpose === 'promotional') { await skipJob(db, job.id, 'Promotional contact is not switched on by Barbell yet'); continue; }
    const g = await sendGate(db, job, gate);
    if (g?.defer) continue;
    if (g?.skip) { await skipJob(db, job.id, g.skip); continue; }
    const ok = await admit(db, servicesFor(job, ctx), closed, ctx.atMs);
    if (!ok.ok) { held += 1; down.add(job.channel); continue; }
    const claimed = await db.run(`UPDATE followup_jobs SET status = 'dialing', dialed_at = ?, updated_at = ? WHERE id = ? AND status = 'queued'`, [now(), now(), job.id]);
    if (claimed.changes !== 1) {
      for (const s of ok.probes) { await releaseProbe(db, s, ctx.atMs); closed.delete(s); }
      continue;
    }
    const r = await placeJob(db, { ...job, status: 'dialing' }, ctx);
    placed += 1;
    if (r?.outage) { down.add(job.channel); if (r.service) closed.set(r.service, 'blocked'); }
    // A trial request: the provider answered -> healthy again for everyone;
    // the contact never reached it (skipped) -> the next contact may try.
    for (const s of ok.probes) {
      if (r?.outage && r.service === s) continue;
      if (r?.reached?.includes(s)) await recordSuccess(db, s, ctx.atMs);
      else await releaseProbe(db, s, ctx.atMs);
      closed.delete(s);
    }
  }
  return down.size ? { placed, held_for_outage: held, outage_channels: [...down] } : { placed };
}

/** The provider services a contact needs, e.g. ["plivo:call", "sarvam:speech"]. */
function servicesFor(job, ctx) {
  const live = ctx.mode === 'live';
  if (job.channel === 'sms') return [serviceKey(ctx.sms.id, 'sms')];
  if (job.channel === 'whatsapp') return [serviceKey(ctx.whatsapp.id, 'whatsapp')];
  const rule = job.rule_id ? ctx.rules.get(job.rule_id) : null;
  const unit = job.unit || unitFor(job.channel, rule);
  const tier = tierOf(ctx.book, productOf(unit), unit.split(':')[1]);
  if (job.channel === 'agent') return [serviceKey(live ? tier?.provider || 'none' : 'test', 'agent')];
  return [serviceKey(ctx.telephony.id, 'call'), ...(live ? [serviceKey(tier?.provider || 'none', 'speech')] : [])];
}

/**
 * Close out contacts the providers never closed, and stale queue.
 *
 * Provider callbacks can be late, lost or incomplete (the providers' own
 * docs say so and point to their call records as the fallback), and a
 * look-up can fail too. NOTHING HERE TREATS "COULD NOT FIND OUT" AS "DID NOT HAPPEN":
 *   - a contact still holding units is asked about again on a bounded
 *     backoff (reconcile.js), its hold KEPT, and gets a reconciliation item
 *     the founder can see the moment it cannot be settled;
 *   - a provider error while looking it up is retried, never written off;
 *   - "not found" counts only after the consistency window and twice in a
 *     row -- and even then a call with a reference is not called "never
 *     happened", only a placement whose outcome was unknown is re-queued;
 *   - a voice call that connected but whose length never came is charged the
 *     1-minute minimum after an hour (it certainly cost that), labelled, with
 *     an item for the rest;
 *   - after the reconciliation window the hold is given back and the item
 *     stays OPEN: a late result is still settled, exactly once;
 *   - anything still queued after 6 hours is skipped (never sent late), and
 *     any money it held is given back.
 */
export async function sweep(db, orgId, { telephony = providers.telephony(), conversation = (pid) => providers.conversationProvider(pid), at = Date.now() } = {}) {
  const iso = (ms) => new Date(ms).toISOString();
  const ctx = { telephony, conversation, at, cfg: reconConfig() };
  let closed = 0;
  const pending = await db.q(
    `SELECT * FROM followup_jobs WHERE org_id = ? AND (
        (status IN ('dialing','answered') AND dialed_at < ?)
     OR (status = 'completed' AND units_held > 0 AND ended_at < ?))
      ORDER BY COALESCE(dialed_at, created_at) LIMIT 100`, [orgId, iso(at - 30 * 60_000), iso(at - 3 * 60_000)]);   // the oldest first; the rest next tick
  const seen = new Set();
  for (const j of pending) {
    seen.add(j.id);
    if ((await reconcileJob(db, j, ctx)) === 'closed') closed += 1;
  }
  // Contacts whose hold already went back unsettled: keep asking, on the
  // backoff, until a late result settles them or look-ups stop (the founder).
  const due = await db.q(
    `SELECT job_id FROM followup_reconciliations WHERE org_id = ? AND status = 'open' AND hold_released_at IS NOT NULL
        AND next_check_at IS NOT NULL AND next_check_at <= ? ORDER BY next_check_at LIMIT 50`, [orgId, iso(at)]);
  for (const { job_id: jobId } of due) {
    if (seen.has(jobId)) continue;
    const j = await fresh(db, jobId);
    if (j) await recheckReleased(db, j, ctx);
  }
  const old = await db.q(`SELECT id FROM followup_jobs WHERE org_id = ? AND status = 'queued' AND created_at < ? ORDER BY created_at LIMIT 200`, [orgId, iso(at - 6 * 3600_000)]);
  for (const { id: jobId } of old) if (await dropQueued(db, jobId, 'Not placed in time')) closed += 1;
  return closed;
}

export const UNKNOWN_DURATION_NOTE = 'The provider never reported how long this call lasted; charged the 1-minute minimum';
export const CALL_LOST_NOTE = 'No result from the provider (pending reconciliation)';
export const AGENT_LOST_NOTE = 'The provider never reported how the call went (pending reconciliation)';
export const LATE_NOTE = 'Late result reconciled';

const rejectNote = (raw, max) => `The provider reported ${raw} s; this call was allowed at most ${max} s. Not charged automatically.`;

/** A queued contact dropped by the sweep: skipped, and any money it still holds given back. */
async function dropQueued(db, jobId, reason) {
  const r = await db.run(`UPDATE followup_jobs SET status = 'skipped', error = ?, ended_at = ?, updated_at = ? WHERE id = ? AND status = 'queued'`, [reason, now(), now(), jobId]);
  if (r.changes !== 1) return false;
  await giveBack(db, jobId, 'Not sent');
  await syncCallbackFromJob(db, jobId);
  return true;
}

/** One contact still holding its reservation. 'closed' when it no longer does. */
async function reconcileJob(db, j, ctx) {
  const { at, cfg } = ctx;
  const item = await itemFor(db, j.id);
  const since = Date.parse(j.dialed_at || j.created_at) || at;
  const pastWindow = at - since >= cfg.windowMs;
  const due = !item || item.status !== 'open' || !item.next_check_at || Date.parse(item.next_check_at) <= at;
  let r = 'waiting';
  if (!CALLISH.has(j.channel)) {
    // A message claimed but never confirmed sent: there is nothing to look up
    // without a reference. Its charge stays until its delivery report, or
    // the window.
    if (!item) await openItem(db, j, { kind: 'unknown_outcome', error: 'The provider never confirmed this message was sent', at, nextCheckAt: null, est: await estimate(db, j) });
  } else if (due) {
    if (!j.provider_ref) {
      r = await findPlacement(db, j, item, ctx);
      if (r === 'found') r = await lookupHeld(db, await fresh(db, j.id), ctx);
    } else {
      r = await lookupHeld(db, j, ctx);
    }
  }
  if (r === 'settled' || r === 'requeued') return 'closed';
  if (pastWindow) { await releaseUnsettled(db, await fresh(db, j.id), ctx); return 'closed'; }
  return 'waiting';
}

const lookupHeld = (db, j, ctx) => (j.channel === 'call' ? lookupCall(db, j, ctx) : lookupAgent(db, j, ctx));

/** A voice call still holding units, asked about at the provider. */
async function lookupCall(db, j, { telephony, at }) {
  if (typeof telephony?.fetchCall !== 'function') {
    await openItem(db, j, { kind: 'result_missing', error: 'This provider cannot be asked for a call\'s result', at, look: true, est: await estimate(db, j) });
    return 'waiting';
  }
  let record;
  try { record = await telephony.fetchCall(j.provider_ref); } catch (e) {
    await openItem(db, j, { kind: 'lookup_failed', error: `Looking the call up failed: ${e.message}`, at, look: true, est: await estimate(db, j) });
    return 'waiting';                                                // asked again on the backoff; the hold stays
  }
  if (record?.ref && record.ref !== j.provider_ref) {
    await openItem(db, j, { kind: 'mismatch', error: `Asked for call ${j.provider_ref}, the provider answered about ${record.ref}`, at, look: true, est: await estimate(db, j) });
    return 'waiting';
  }
  const item = await itemFor(db, j.id);
  if (record?.status && FINAL.has(record.status) && (record.status !== 'completed' || record.duration !== null)) {
    const r = await applyCallStatus(db, j, { status: record.status, duration: record.duration });
    if (r !== 'settled') await openItem(db, j, { kind: (await itemFor(db, j.id))?.kind || 'result_missing', at, look: true });
    return r === 'settled' ? 'settled' : 'waiting';
  }
  const ended = Date.parse(j.ended_at || j.dialed_at || j.created_at) || at;
  if (j.status === 'completed' || record?.status === 'completed') {
    if (item?.status === 'open' && item.kind === 'duration_rejected') { await openItem(db, j, { kind: 'duration_rejected', at, look: true }); return 'waiting'; }
    if (at - ended < 60 * 60_000) {                                  // details arrive late; look again
      await openItem(db, j, { kind: 'duration_missing', error: 'Connected; the provider has not reported how long yet', at, look: true, est: await estimate(db, j) });
      return 'waiting';
    }
    // It connected, so it cost at least the 1-minute pulse: charge that,
    // labelled. Anything more stays open for a late duration or the founder.
    const book = await getPriceBook(db);
    const fj = await fresh(db, j.id);
    await settleJob(db, fj, { used: 1, cost: unitCosts(book)[fj.unit] || 0, provider: fj.provider, providerRef: fj.provider_ref, pricingVersion: book.version });
    await patchJob(db, j.id, { status: 'completed', error: UNKNOWN_DURATION_NOTE, ended_at: j.ended_at || now() });
    await openItem(db, fj, { kind: 'duration_missing', error: UNKNOWN_DURATION_NOTE, at, look: true, est: await estimate(db, fj) });
    await noteItem(db, j.id, { type: 'minimum_charged', units: 1 }, { at, patch: { hold_released_at: new Date(at).toISOString() } });
    return 'settled';
  }
  if (record === null) {
    await openItem(db, j, { kind: 'result_missing', error: 'The provider has no record of this call yet', at, look: true, miss: true, est: await estimate(db, j) });
    return 'waiting';
  }
  await openItem(db, j, { kind: 'result_missing', error: record?.status === 'answered' ? 'The provider says the call is still on' : 'The provider has no final status for this call yet', at, look: true, est: await estimate(db, j) });
  return 'waiting';
}

/**
 * An AI call still holding units, whose result webhook never arrived: the
 * result is read back (adapter fetchResult) and applied exactly as the
 * webhook would have been -- minutes charged, transcript and summary kept.
 */
async function lookupAgent(db, j, { conversation, at }) {
  let conv = null;
  try { conv = conversation(j.provider); } catch { conv = null; }
  if (typeof conv?.fetchResult !== 'function') {
    await openItem(db, j, { kind: 'result_missing', error: 'This provider cannot be asked for a call\'s result', at, look: true, est: await estimate(db, j) });
    return 'waiting';
  }
  let looked;
  try { looked = await conv.fetchResult(j.provider_ref); } catch (e) {
    await openItem(db, j, { kind: 'lookup_failed', error: `Looking the AI call up failed: ${e.message}`, at, look: true, est: await estimate(db, j) });
    return 'waiting';
  }
  if (looked?.final && looked.result) {
    const r = await applyAgentResult(db, j, looked.result);
    if (r === 'settled' || r === 'late') return 'settled';
    await openItem(db, j, { kind: (await itemFor(db, j.id))?.kind || 'result_missing', at, look: true });
    return 'waiting';
  }
  if (looked === null) {
    await openItem(db, j, { kind: 'result_missing', error: 'The provider has no record of this call yet', at, look: true, miss: true, est: await estimate(db, j) });
    return 'waiting';
  }
  await openItem(db, j, { kind: 'result_missing', error: 'The provider says the call is still running', at, look: true, est: await estimate(db, j) });
  return 'waiting';
}

/**
 * A contact claimed for placement with no provider reference: the request
 * timed out, the provider accepted it without an id, or the process stopped
 * mid-way. It is searched for at the provider (adapter findCall). Found once
 * -> adopted and reconciled like any call. Several matches -> a person
 * decides. Re-queued ONLY on evidence it was never placed: a complete search
 * that finds nothing, twice in a row, after the consistency window.
 */
async function findPlacement(db, j, item, { telephony, conversation, at, cfg }) {
  const it = item && item.status === 'open' ? item
    : await openItem(db, j, { kind: 'unknown_outcome', error: 'Claimed for placement, but no provider reference was recorded', at, reopen: !!item, est: await estimate(db, j) });
  const lookup = parse(it.lookup_json, {});
  let adapter = null;
  if (j.channel === 'call') adapter = telephony;
  else { try { adapter = conversation(j.provider || lookup.provider || null); } catch { adapter = null; } }
  const since = Date.parse(lookup.placed_at || j.dialed_at || j.created_at) || at;
  const token = jobToken(j.id);
  let found = null;
  if (typeof adapter?.findCall === 'function') {
    try {
      found = await adapter.findCall({ to: j.to_number, callerId: lookup.from || j.from_number || null, agentId: lookup.agent_id || null, token, afterMs: since - 2 * 60_000, beforeMs: since + 20 * 60_000 });
    } catch (e) {
      await openItem(db, j, { kind: 'unknown_outcome', error: `Searching the provider failed: ${e.message}`, at, look: true });
      return 'waiting';
    }
  }
  if (!found) {
    await openItem(db, j, { kind: 'unknown_outcome', error: 'This provider cannot be searched for the call; it waits for the provider\'s own callback or a person', at, look: true });
    return 'waiting';
  }
  const candidates = [];
  for (const c of found.calls || []) {
    if (!c?.ref) continue;
    if (c.token && c.token !== token) continue;                                        // another contact's call
    if (await db.q1('SELECT id FROM followup_jobs WHERE provider_ref = ? AND id != ?', [String(c.ref), j.id])) continue;   // already another job's
    candidates.push(c);
  }
  if (candidates.length === 1) {
    const ref = String(candidates[0].ref).slice(0, 200);
    await db.run('UPDATE followup_jobs SET provider_ref = ?, updated_at = ? WHERE id = ? AND provider_ref IS NULL', [ref, now(), j.id]);
    await openItem(db, { ...j, provider_ref: ref }, { kind: 'unknown_outcome', at, look: true, providerRef: ref, event: { type: 'call_found', ref, verified_by_token: !!candidates[0].token } });
    return 'found';
  }
  if (candidates.length > 1) {
    await openItem(db, j, { kind: 'unknown_outcome', error: `${candidates.length} calls at the provider match this contact; a person must decide which, if any, it was`, at, look: true, nextCheckAt: null });
    return 'waiting';
  }
  if (!found.complete) {
    await openItem(db, j, { kind: 'unknown_outcome', error: 'The provider search could not cover every call; not taken as evidence', at, look: true });
    return 'waiting';
  }
  const misses = Number(it.misses || 0) + 1;
  if (at - since >= cfg.consistencyMs && misses >= cfg.notFoundChecks) {
    const holds = CALLISH.has(j.channel) ? Number(j.units_held) > 0 : true;
    if (!it.hold_released_at && holds && ['dialing', 'answered'].includes(j.status)) {
      const r = await db.run(`UPDATE followup_jobs SET status = 'queued', dialed_at = NULL, provider_ref = NULL, error = ?, updated_at = ? WHERE id = ? AND status IN ('dialing','answered') AND provider_ref IS NULL`,
        ['The provider confirmed it was never placed; queued again', now(), j.id]);
      if (r.changes === 1) {
        await resolveItem(db, j.id, { resolution: 'auto:not_placed', at, event: { type: 'requeued', detail: 'No call at the provider after the consistency window, twice: queued again with its hold' } });
        return 'requeued';
      }
      return 'waiting';
    }
    await resolveItem(db, j.id, { resolution: 'auto:not_placed', at, event: { type: 'not_placed', detail: 'No call at the provider after the consistency window, twice: nothing is owed' } });
    return 'waiting';
  }
  await openItem(db, j, { kind: 'unknown_outcome', error: 'No matching call at the provider yet', at, look: true, miss: true });
  return 'waiting';
}

/**
 * The reconciliation window passed with the result still unknown: the hold
 * goes back to the gym -- RELEASED, not settled -- and the contact is closed
 * as "pending reconciliation". Its item stays open and keeps being looked
 * up, so a late result is still settled (settleLate), exactly once.
 */
async function releaseUnsettled(db, j, { at, cfg }) {
  if (!j) return;
  const iso = (ms) => new Date(ms).toISOString();
  let item = await itemFor(db, j.id);
  if (!item || item.status !== 'open') {
    item = await openItem(db, j, { kind: j.provider_ref ? 'result_missing' : 'unknown_outcome', error: 'No result from the provider', at, reopen: !!item, est: await estimate(db, j) });
  }
  if (CALLISH.has(j.channel)) await settleJob(db, j, { used: 0 });
  else await refundJob(db, j, 'Not confirmed by the provider (pending reconciliation)');
  const note = item.kind === 'unknown_outcome' ? UNKNOWN_OUTCOME_NOTE : j.channel === 'agent' ? AGENT_LOST_NOTE : CALL_LOST_NOTE;
  const keepCompleted = j.status === 'completed';
  const since = Date.parse(j.dialed_at || j.created_at) || at;
  const keepLooking = CALLISH.has(j.channel) && at - since < cfg.maxMs && item.next_check_at !== null;
  // Before the status change, so a call back's sync sees the open item.
  await noteItem(db, j.id, { type: 'hold_released', detail: 'Reconciliation window passed: the reservation went back to the gym; the item stays open for a late result or Barbell' },
    { at, patch: { hold_released_at: iso(at), next_check_at: keepLooking ? iso(at + backoffMs(Number(item.attempts || 0) + 1)) : null } });
  await patchJob(db, j.id, { status: keepCompleted ? 'completed' : 'failed', error: keepCompleted ? (j.error || note) : note, ended_at: j.ended_at || now() });
  if (j.channel === 'agent' && !keepCompleted && await db.q1('SELECT id FROM followup_conversations WHERE job_id = ?', [j.id])) {
    await closeConversation(db, j, { status: 'failed', duration: 0, error: 'The provider never reported how the call went' });
  }
}

/** A contact whose hold already went back, still unsettled: one more look on the backoff. */
async function recheckReleased(db, j, ctx) {
  const { at, cfg, telephony } = ctx;
  const item = await itemFor(db, j.id);
  if (!item || item.status !== 'open') return;
  const since = Date.parse(j.dialed_at || j.created_at || item.opened_at) || at;
  if (!CALLISH.has(j.channel) || at - since >= cfg.maxMs) {
    await noteItem(db, j.id, { type: 'lookups_stopped', detail: 'Automatic look-ups stopped: waiting for Barbell to charge or write it off' }, { at, patch: { next_check_at: null } });
    return;
  }
  if (!j.provider_ref) {
    if ((await findPlacement(db, j, item, ctx)) !== 'found') return;
    j = await fresh(db, j.id);
  }
  if (j.channel === 'agent') { await lookupAgent(db, j, ctx); return; }
  if (typeof telephony?.fetchCall !== 'function') { await openItem(db, j, { kind: item.kind, at, look: true }); return; }
  let record;
  try { record = await telephony.fetchCall(j.provider_ref); } catch (e) {
    await openItem(db, j, { kind: item.kind, error: `Looking the call up failed: ${e.message}`, at, look: true });
    return;
  }
  if (record?.ref && record.ref !== j.provider_ref) {
    await openItem(db, j, { kind: 'mismatch', error: `Asked for call ${j.provider_ref}, the provider answered about ${record.ref}`, at, look: true });
    return;
  }
  if (record?.status && FINAL.has(record.status) && (record.status !== 'completed' || record.duration !== null)) {
    const r = await applyCallStatus(db, j, { status: record.status, duration: record.duration });
    if (r === 'late') return;
  }
  await openItem(db, j, { kind: (await itemFor(db, j.id))?.kind || item.kind, at, look: true, miss: record === null });
}

export async function tickOrg(db, orgId, opts = {}) {
  await db.run('UPDATE followup_settings SET last_tick_at = ? WHERE org_id = ?', [now(), orgId]);
  const at = opts.at || new Date();
  const swept = await sweep(db, orgId);
  // Call backs first: they are at a time the member chose, and while one is
  // booked campaigns leave that member alone (decide()).
  const platform = await platformSwitches(db);
  const callbacks = platform.paused || setupStatus().mode === 'off'
    ? { expired: 0, queued: 0 }
    : await queueDueCallbacks(db, orgId, { at });
  const plan = await planOrg(db, orgId, opts);
  const sent = await dispatchOrg(db, orgId, opts);
  await pruneTranscripts(db, orgId, at);
  return { swept, callbacks, ...plan, ...sent };
}

export async function maybeTick(db, orgId) {
  const s = await db.q1('SELECT enabled, last_tick_at FROM followup_settings WHERE org_id = ?', [orgId]);
  if (!s || !Number(s.enabled)) return null;
  if (s.last_tick_at && Date.now() - Date.parse(s.last_tick_at) < 3 * 60_000) return null;
  const r = await db.run('UPDATE followup_settings SET last_tick_at = ? WHERE org_id = ? AND (last_tick_at IS NULL OR last_tick_at = ?)', [now(), orgId, s.last_tick_at]);
  if (r.changes !== 1) return null;
  return tickOrg(db, orgId, { max: 8, budgetMs: 8_000 });
}

const envInt = (k, dflt, lo, hi) => { const n = Math.round(Number(process.env[k])); return Number.isFinite(n) && n > 0 ? Math.min(hi, Math.max(lo, n)) : dflt; };

/**
 * The scheduler tick for every gym that is switched on.
 *
 * FAIR: gyms are visited longest-waiting first (by last_tick_at), and each
 * gets at most its share of the time, so one large gym can no longer use up
 * the whole tick while later gyms never run. BOUNDED: the total budget must
 * stay below the hosting function's time limit (on Vercel, maxDuration) --
 * a tick cut off mid-call leaves jobs for the sweep to reconcile.
 *   FOLLOWUP_TICK_BUDGET_MS   whole tick       (default 50000)
 *   FOLLOWUP_TICK_GYM_MS      one gym's share  (default 15000)
 *   FOLLOWUP_DISPATCH_PER_TICK contacts placed per gym per tick (default 25)
 */
export async function runAll(db, { budgetMs = envInt('FOLLOWUP_TICK_BUDGET_MS', 50_000, 5_000, 800_000) } = {}) {
  const started = Date.now();
  const gymMs = envInt('FOLLOWUP_TICK_GYM_MS', 15_000, 2_000, 300_000);
  const max = envInt('FOLLOWUP_DISPATCH_PER_TICK', 25, 1, 500);
  const orgs = await db.q(`SELECT org_id FROM followup_settings WHERE enabled = 1 ORDER BY COALESCE(last_tick_at, ''), org_id`);
  const results = {};
  for (const { org_id: orgId } of orgs) {
    const left = budgetMs - (Date.now() - started);
    if (left < 1_000) break;
    try { results[orgId] = await tickOrg(db, orgId, { max, budgetMs: Math.min(gymMs, left) }); } catch (e) { results[orgId] = { error: String(e.message).slice(0, 200) }; }
  }
  const ran = Object.keys(results).length;
  return { gyms: ran, waiting: orgs.length - ran, results };
}

/* ---------------- outcomes ---------------- */

const fresh = (db, jobId) => db.q1('SELECT * FROM followup_jobs WHERE id = ?', [jobId]);

async function requestCallback(db, job, channel, reason) {
  if (!job.client_id) return;
  await openCallback(db, { orgId: job.org_id, clientId: job.client_id, branchId: job.branch_id, phone: job.to_number, ruleId: job.rule_id, jobId: job.id, channel, reason, priority: 'high' });
}

async function stopChannel(db, job, channel, source, evidence) {
  if (!job.client_id) return;
  await recordConsent(db, { orgId: job.org_id, clientId: job.client_id, channels: [channel], action: 'opted_out', source, evidence });
}

/**
 * Is this provider result really this job's? The signed job token is the
 * proof when the provider echoes it; otherwise the provider's own reference
 * must be the one recorded at placement. A result that names another call is
 * never billed (it becomes a "mismatch" item). Simulated results are the
 * engine's own.
 */
export function verifyResult(job, result) {
  if (result?.simulated) return { ok: true };
  const tok = result?.token ? String(result.token).replace(/^"+|"+$/g, '').trim() : null;
  if (tok && tok !== jobToken(job.id)) return { ok: false, why: 'The result carries another call\'s job token' };
  const ref = result?.ref ? String(result.ref).slice(0, 200) : null;
  // A provider may have given us one id at placement and name another in
  // the result: with this job's own token that is fine.
  if (ref && job.provider_ref && ref !== job.provider_ref && !tok) return { ok: false, why: `The result is for call ${ref}; this contact was placed as ${job.provider_ref}` };
  return { ok: true, adoptRef: !job.provider_ref && ref ? ref : null };
}

/**
 * A provider that names a call by its REQUEST at placement and by its own
 * call id afterwards (Plivo: request_uuid, then CallUUID; only the call id
 * can be looked up later). When a callback for THIS job carries both and
 * the job still holds the request id, the call id replaces it -- on the job
 * and on its open reconciliation item -- so the sweep's look-ups can find
 * the call. Returns the job as it now is.
 */
export async function adoptCallRef(db, job, { requestRef = null, callRef = null } = {}) {
  if (!callRef || !requestRef || callRef === requestRef || job.provider_ref !== requestRef) return job;
  const ref = String(callRef).slice(0, 200);
  const r = await db.run('UPDATE followup_jobs SET provider_ref = ?, updated_at = ? WHERE id = ? AND provider_ref = ?', [ref, now(), job.id, requestRef]);
  if (r.changes === 1) await noteItem(db, job.id, { type: 'reference_found', ref, source: 'the provider\'s callback (call id for its request id)' }, { patch: { provider_ref: ref } });
  return (await fresh(db, job.id)) || job;
}

/** A provider callback that names another call than its job's: recorded, never applied. */
export async function recordMismatch(db, job, { ref = null, detail = null } = {}) {
  const j = await fresh(db, job.id);
  if (!j) return;
  await openItem(db, j, { kind: 'mismatch', error: detail || `A provider callback for call ${ref} arrived on contact ${j.provider_ref || '(no reference yet)'}`, est: await estimate(db, j), event: { type: 'mismatch', ref: ref ? String(ref).slice(0, 200) : null } });
}

/**
 * A voice-message call's status. Settles the hold on the final status.
 * Returns 'settled', 'waiting', 'rejected', 'late' or 'ignored'.
 *
 * `duration` null means the provider did not say how long the call was. A
 * "completed" call with no duration is NOT settled at zero (that would give
 * every answered call away): it is marked completed, keeps its hold, and is
 * settled later from the provider's record (sweep). A length longer than the
 * call was allowed to run (CALL_TIME_LIMIT_SECS + a small grace) is
 * rejected: nothing charged automatically, a duration_rejected item opened.
 * Within the limit the billable length is capped at it. `ref` is the
 * provider's call id from its own callback: it names a call whose placement
 * timed out before the provider's reply. Out of order and duplicate statuses
 * change nothing once the call is settled; a status for a call whose hold
 * already went back unsettled is a late result (settled once, lateCallStatus).
 */
export async function applyCallStatus(db, job, { status, duration = null, ref = null }) {
  if (!status) return 'ignored';
  let j = await fresh(db, job.id);
  if (!j) return 'ignored';
  if (ref && !j.provider_ref) {
    await db.run('UPDATE followup_jobs SET provider_ref = ?, updated_at = ? WHERE id = ? AND provider_ref IS NULL', [String(ref).slice(0, 200), now(), j.id]);
    await noteItem(db, j.id, { type: 'reference_found', ref: String(ref).slice(0, 200), source: 'the provider\'s status callback' });
    j = await fresh(db, j.id);
  }
  const awaitingDuration = j.status === 'completed' && Number(j.units_held) > 0;
  if (FINAL.has(j.status) && !awaitingDuration) return lateCallStatus(db, j, { status, duration });
  if (awaitingDuration && status !== 'completed') return 'ignored';                 // only its duration is still to come
  if (!FINAL.has(status)) { await patchJob(db, j.id, { status }); return 'waiting'; }
  const known = duration !== null && duration !== undefined && duration !== '' && Number.isFinite(Number(duration));
  if (status === 'completed' && !known) {
    if (!awaitingDuration) await patchJob(db, j.id, { status: 'completed', ended_at: now() });
    return 'waiting';
  }
  const raw = known ? Math.max(0, Math.round(Number(duration))) : null;
  let billable = null;
  let minutes = 0;
  if (status === 'completed' && raw > 0) {
    const max = jobMaxSecs(j);
    const b = billableDuration(raw, max);
    if (!b.ok) {
      await patchJob(db, j.id, { status: 'completed', duration_secs: raw, ended_at: j.ended_at || now() });
      await openItem(db, j, { kind: 'duration_rejected', error: rejectNote(raw, max), rawSecs: raw, est: await estimate(db, j), event: { type: 'duration_rejected', raw, max } });
      return 'rejected';
    }
    billable = b.billable;
    minutes = Math.max(1, Math.ceil(billable / 60));
  }
  const book = await getPriceBook(db);
  await settleJob(db, j, { used: minutes, cost: minutes * (unitCosts(book)[j.unit] || 0), provider: j.provider, providerRef: j.provider_ref, pricingVersion: book.version });
  await patchJob(db, j.id, { status, duration_secs: raw, billable_secs: status === 'completed' ? billable : null, ended_at: j.ended_at || now() });
  await resolveItem(db, j.id, { resolution: 'auto:result', event: { type: 'settled', status, minutes, raw, billable } });
  return 'settled';
}

/**
 * A voice call's status AFTER its hold went back unsettled (or after it was
 * charged the 1-minute minimum for a missing length). Applied only while its
 * reconciliation item is open: charged once (settleLate; or, on top of a
 * minimum already charged, one adjustment for the difference), never above
 * the call's limit. Anything else is a duplicate or contradicting status.
 */
async function lateCallStatus(db, j, { status, duration }) {
  const item = await itemFor(db, j.id);
  if (!item || item.status !== 'open' || !item.hold_released_at || !FINAL.has(status)) return 'ignored';
  const known = duration !== null && duration !== undefined && duration !== '' && Number.isFinite(Number(duration));
  const charged = Number(j.units) || 0;
  if (status !== 'completed' || (known && Math.round(Number(duration)) === 0)) {
    if (charged > 0) return 'ignored';                                    // it connected (a minimum was charged): a contradiction is left to a person
    if (await resolveItem(db, j.id, { resolution: 'auto:not_connected', event: { type: 'late_result', status } })) await patchJob(db, j.id, { status: status === 'completed' ? 'failed' : status, error: null });
    return 'late';
  }
  if (!known) return 'ignored';
  const max = jobMaxSecs(j);
  const b = billableDuration(duration, max);
  if (!b.ok) {
    await openItem(db, j, { kind: 'duration_rejected', error: rejectNote(b.raw, max), rawSecs: b.raw, event: { type: 'late_result_rejected', raw: b.raw, max } });
    return 'rejected';
  }
  const minutes = Math.max(1, Math.ceil(b.billable / 60));
  const book = await getPriceBook(db);
  const unitCost = unitCosts(book)[j.unit] || 0;
  let got;
  if (charged > 0) {
    const extra = Math.max(0, minutes - charged);
    got = extra > 0 ? await chargeAdjustment(db, j, extra, { note: `Late duration reconciled: ${b.raw} s`, cost: extra * unitCost, pricingVersion: book.version }) : 0;
  } else {
    got = await settleLate(db, j, { used: minutes, cost: minutes * unitCost, provider: j.provider, providerRef: j.provider_ref, pricingVersion: book.version, note: LATE_NOTE });
  }
  if (got === null) return 'ignored';
  if (!(await resolveItem(db, j.id, { resolution: 'auto:late_result', event: { type: 'late_result', status, raw: b.raw, billable: b.billable, minutes, charged: got } }))) return 'ignored';
  await patchJob(db, j.id, { status: 'completed', duration_secs: b.raw, billable_secs: b.billable, error: null });
  return 'late';
}

/** The key a member pressed: 1 = a person, 2 = I'm on it, 9 = stop calls. */
export async function applyKeypress(db, job, digit) {
  const j = await fresh(db, job.id);
  if (!j || j.digits) return;
  const outcome = digit === '1' ? 'callback' : digit === '2' ? 'on_it' : digit === '9' ? 'opted_out' : null;
  await patchJob(db, j.id, { digits: digit, ...(outcome ? { outcome } : {}) });
  if (outcome === 'callback') await requestCallback(db, j, 'call', 'Pressed 1 on a follow-up call to talk to someone.');
  if (outcome === 'opted_out') await stopChannel(db, j, 'call', 'keypad', `Pressed 9 on call ${j.id}`);
}

/** A conversation's outcome as the job records it (what campaigns plan on). */
const JOB_OUTCOME = {
  callback_scheduled: 'callback_scheduled', person_requested: 'callback', declined: 'not_interested', question_open: 'question',
  opted_out: 'opted_out', wrong_number: 'wrong_number', renewing: 'renewing', will_pay: 'will_pay', coming_back: 'coming_back', other: 'other',
  not_understood: null, incomplete: null,
};

async function recordOutcome(db, j, conv) {
  const outcome = conv?.outcome ? JOB_OUTCOME[conv.outcome] ?? null : null;
  await db.run('UPDATE followup_jobs SET outcome = COALESCE(outcome, ?), summary = ?, updated_at = ? WHERE id = ?', [outcome, conv?.summary || null, now(), j.id]);
  if (conv?.outcome === 'opted_out') await stopChannel(db, j, 'call', 'agent', `Asked the AI to stop calls (${j.id})`);
}

/**
 * An AI conversation's result. Settles to the minutes actually talked --
 * never more than the agent's own limit (a longer reported length is
 * rejected, not charged) -- then closes its conversation record
 * (conversations.js), whose outcome and summary the job carries. Facts the
 * agent's tools recorded DURING the call (a booked call back, a stop, a
 * wrong number) win over the after-call analysis.
 *
 * Returns 'settled', 'late', 'rejected', 'mismatch' or 'ignored':
 *   - a result for another call (token or reference) is never applied;
 *   - a duplicate changes nothing (one usage row per job);
 *   - a completed call with NO length keeps its hold (duration_missing):
 *     never settled at zero; the conversation is still recorded;
 *   - a result arriving after the hold went back unsettled is settled late,
 *     once, on the same conversation record (reopened, never duplicated).
 */
export async function applyAgentResult(db, job, result) {
  let j = await fresh(db, job.id);
  if (!j) return 'ignored';
  const v = verifyResult(j, result);
  if (!v.ok) {
    await openItem(db, j, { kind: 'mismatch', error: v.why, est: await estimate(db, j), event: { type: 'mismatch', ref: result?.ref ? String(result.ref).slice(0, 200) : null } });
    return 'mismatch';
  }
  if (v.adoptRef) {
    await db.run('UPDATE followup_jobs SET provider_ref = ?, updated_at = ? WHERE id = ? AND provider_ref IS NULL', [v.adoptRef, now(), j.id]);
    await noteItem(db, j.id, { type: 'reference_found', ref: v.adoptRef, source: 'the provider\'s result' });
    j = await fresh(db, j.id);
  }
  if (await db.q1(`SELECT id FROM followup_ledger WHERE job_id = ? AND reason = 'usage' LIMIT 1`, [j.id])) return 'ignored';   // a duplicate
  const released = !(Number(j.units_held) > 0) && !!(await db.q1(`SELECT id FROM followup_ledger WHERE job_id = ? AND reason = 'release' LIMIT 1`, [j.id]));
  if (released) {
    const item = await itemFor(db, j.id);
    if (!item || item.status !== 'open' || !item.hold_released_at) return 'ignored';   // settled already: a duplicate or contradicting result
  }
  // Whatever a provider (or a self-hosted agent server) calls it, a job holds
  // one of these -- an unknown status must not fail every retry on a CHECK.
  const status = ['completed', 'no_answer', 'busy', 'failed'].includes(result?.status) ? result.status : 'failed';
  const rule = j.rule_id ? await db.q1('SELECT kind FROM followup_rules WHERE id = ?', [j.rule_id]) : null;
  const meta = { kind: rule?.kind || null };
  const max = jobMaxSecs(j);
  let raw = Math.max(0, Math.round(Number(result?.duration) || 0));
  let billable = null;
  let minutes = 0;
  if (status === 'completed') {
    const b = billableDuration(result?.duration, max);
    if (!b.ok) {
      // It connected, but how long is missing or impossible: the conversation
      // is recorded, the charge waits (hold kept; an item for the founder).
      const missing = b.reason === 'missing';
      await openItem(db, j, {
        kind: missing ? 'duration_missing' : 'duration_rejected', rawSecs: missing ? null : b.raw, est: await estimate(db, j),
        error: missing ? 'The provider reported the AI call completed, but not how long it lasted' : rejectNote(b.raw, max),
        event: { type: missing ? 'duration_missing' : 'duration_rejected', raw: b.raw, max },
      });
      if (!released) await patchJob(db, j.id, { status: 'completed', duration_secs: missing ? null : b.raw, ended_at: j.ended_at || now() });
      const open = await db.q1('SELECT status FROM followup_conversations WHERE job_id = ?', [j.id]);
      if (!open || open.status === 'in_progress' || (released && open.status === 'failed')) {
        if (released) await reopenLostConversation(db, j.id);
        await recordOutcome(db, j, await closeConversation(db, j, { ...result, status: 'completed', duration: 0, connected: true }, meta));
      }
      return 'rejected';
    }
    raw = b.raw;
    billable = b.billable;
    minutes = billable > 0 ? Math.ceil(billable / 60) : 0;
  }
  const book = await getPriceBook(db);
  const money = { cost: minutes * (unitCosts(book)[j.unit] || 0), provider: j.provider, providerRef: j.provider_ref, pricingVersion: book.version };
  if (released) {
    const got = await settleLate(db, j, { used: minutes, ...money, note: LATE_NOTE });
    if (got === null) return 'ignored';
    if (!(await resolveItem(db, j.id, { resolution: 'auto:late_result', event: { type: 'late_result', status, raw, billable, minutes, charged: got } }))) return 'ignored';
    await reopenLostConversation(db, j.id);
  } else {
    await settleJob(db, j, { used: minutes, ...money });
    await resolveItem(db, j.id, { resolution: 'auto:result', event: { type: 'settled', status, raw, billable, minutes } });
  }
  await patchJob(db, j.id, {
    status, duration_secs: raw || null, billable_secs: status === 'completed' ? billable : null, ended_at: released ? j.ended_at || now() : now(),
    ...(released ? { error: null } : {}),
  });
  await recordOutcome(db, j, await closeConversation(db, j, { ...result, status, duration: billable ?? raw }, meta));
  return released ? 'late' : 'settled';
}

/** Delivery reports for SMS and WhatsApp. Failures are refunded once. */
export async function applyMessageStatus(db, job, status) {
  const order = { sent: 1, delivered: 2, read: 3 };
  const j = await fresh(db, job.id);
  if (!j) return;
  if (status === 'failed') {
    if (j.status !== 'failed') {
      await patchJob(db, j.id, { status: 'failed', ended_at: now() });
      await refundJob(db, j, 'Provider reported it was not delivered');
      await resolveItem(db, j.id, { resolution: 'auto:not_delivered', event: { type: 'delivery_report', status } });
    }
    return;
  }
  if (!order[status] || order[status] <= (order[j.status] || 0)) return;
  if (j.status === 'failed') {
    // A delivery report for a message whose charge went back at the end of
    // the reconciliation window: it WAS sent. Charged again once (one
    // adjustment per job), never twice.
    const item = await itemFor(db, j.id);
    if (item?.status === 'open' && item.hold_released_at) {
      const used = await db.q1(`SELECT SUM(-delta) AS n FROM followup_ledger WHERE job_id = ? AND reason = 'usage'`, [j.id]);
      const got = Number(used?.n) > 0 ? await chargeAdjustment(db, j, Number(used.n), { note: 'Late delivery report reconciled' }) : 0;
      if (got !== null && await resolveItem(db, j.id, { resolution: 'auto:late_result', event: { type: 'delivery_report', status, charged: got } })) await patchJob(db, j.id, { status, error: null, ended_at: now() });
      return;
    }
  }
  await patchJob(db, j.id, { status, ended_at: now() });
  await resolveItem(db, j.id, { resolution: 'auto:result', event: { type: 'delivery_report', status } });
}

const norm = (s) => String(s || '').trim().toLowerCase();
const STOP_WORDS = new Set(['stop', 'unsubscribe', 'stop messages', 'रोकें', 'बंद', 'बंद करें']);

/**
 * A member's WhatsApp reply: a quick-reply button or STOP.
 *
 * `to` is the business number they replied to. A person can belong to two
 * gyms; when each gym has its own sender, the reply belongs to the gym whose
 * number it was sent to, never to whichever gym happened to message last.
 * Without `to` (or on the platform's shared sender) the latest message to
 * that member is the one they are answering.
 */
export async function applyWhatsAppReply(db, { from, to = null, text }) {
  const phone = normalizePhone(from);
  if (!phone) return { matched: false };
  const sender = to ? (normalizePhone(to) || String(to).replace(/[^\d+]/g, '')) : null;
  const latest = (extra, params) => db.q1(`SELECT * FROM followup_jobs WHERE to_number = ? AND channel = 'whatsapp' AND is_test = 0${extra} ORDER BY created_at DESC LIMIT 1`, [phone, ...params]);
  const j = (sender ? await latest(' AND from_number = ?', [sender]) : null) || await latest('', []);
  if (!j) return { matched: false };
  const t = norm(text);
  let outcome = STOP_WORDS.has(t) ? 'opted_out' : null;
  for (const code of LANGUAGE_CODES) {
    for (const kind of ['missed_visits', 'membership_ending', 'payment_due', 'onboarding']) {
      const q = quickRepliesFor(code, kind);
      if (t === norm(q.stop)) outcome = 'opted_out';
      else if (!outcome && t === norm(q.callMe)) outcome = 'callback';
      else if (!outcome && t === norm(q.onIt)) outcome = 'on_it';
    }
  }
  if (!outcome) return { matched: false };
  await patchJob(db, j.id, { outcome });
  if (outcome === 'callback') await requestCallback(db, j, 'whatsapp', 'Tapped "Call me" on a follow-up WhatsApp.');
  if (outcome === 'opted_out') await stopChannel(db, j, 'whatsapp', 'whatsapp', `Replied "${String(text).slice(0, 40)}" to ${j.id}`);
  return { matched: true, outcome };
}

/* ---------------- previews and tests ---------------- */

/** Who a campaign would contact today, and who not and why. No side effects. */
export async function previewRule(db, orgId, rawRule, { at = new Date(), limit = 60 } = {}) {
  const rule = parseRule({ id: rawRule.id || 'preview', status: 'active', per_day: 1, gap_hours: 3, ...rawRule, config_json: JSON.stringify(rawRule.config || {}), sequence_json: JSON.stringify(rawRule.sequence || []) });
  const settings = await getSettings(db, orgId);
  const tz = await getOrgTzCached(db, orgId);
  const todayKey = dayKey(at, tz);
  const members = await loadMembers(db, orgId, tz);
  const history = await loadHistory(db, orgId, todayKey);
  const due = [];
  const held = {};
  for (const m of members) {
    if (rule.branch_id && m.branchId !== rule.branch_id) continue;
    const step = dueStep(rule.kind, rule.config, m.facts, todayKey);
    if (!step) continue;
    const d = decide({ rule, member: m, settings, todayKey, history, nowMs: at.getTime(), localMinutes: 12 * 60, inHours: true });
    if (d.skip) { held[d.skip] = (held[d.skip] || 0) + 1; continue; }
    due.push({ client_id: m.id, name: m.name, channel: d.channel, step: step.stepKey, variables: step.variables });
  }
  return { count: due.length, members: due.slice(0, limit), held };
}

/** A sample to the requesting owner's OWN phone -- never anyone else's. */
export async function testContact(db, orgId, { phone, channel, rule, body, agent, language }) {
  const mode = setupStatus().mode;
  if (mode === 'off') throw err('AI Communication is not live on this server yet', 409);
  const to = normalizePhone(phone);
  if (!to) throw err('Add your mobile number to your profile first');
  const settings = await getSettings(db, orgId);
  const tz = await getOrgTzCached(db, orgId);
  const todayKey = dayKey(new Date(), tz);
  const gymInfo = await gymDetails(db, orgId, settings);
  const lang = isLanguage(language) ? language : settings.language;
  const vars = { name: 'Rahul', gym: gymInfo.gym, branch: 'Main', plan: 'Quarterly', trainer: 'Asha', owner: gymInfo.owner || 'Owner', gym_phone: gymInfo.primaryNumber || '+91 98765 43210', app_link: `${appConfig.frontendUrl}/app/client`, days_absent: 7, days_since_joining: 3, end_date: shiftDayKey(todayKey, 3), days_left: 3, amount_due: 1500 };
  const jobId = id('fj');
  const ts = now();
  await db.run(
    `INSERT INTO followup_jobs (id, org_id, rule_id, client_id, channel, is_test, dedupe_key, day_key, attempt, language, status, to_number, unit, variables_json, created_at, updated_at)
     VALUES (?, ?, NULL, NULL, ?, 1, ?, ?, 1, ?, 'dialing', ?, ?, ?, ?, ?)`,
    [jobId, orgId, channel, `test:${jobId}`, todayKey, lang, to, unitFor(channel, rule), JSON.stringify(vars), ts, ts]);
  const ctx = await dispatchContext(db, orgId, mode);
  ctx.testRule = rule || { kind: 'missed_visits', voice_id: null };
  ctx.testContent = channel === 'agent' ? { language: agent?.language || lang, agent } : { language: lang, body, ref: { provider_name: rule?.provider_name, dlt_template_id: rule?.dlt_template_id, sms_type: 'transactional' } };
  await placeJob(db, await fresh(db, jobId), ctx);
  return fresh(db, jobId);
}

/** What a member hears or reads, as text, for the editors' live preview. */
export function previewText({ channel, body, language, kind, settings, gym }) {
  const vars = { name: 'Rahul', gym, branch: 'Main', plan: 'Quarterly', trainer: 'Asha', owner: 'Owner', gym_phone: '+91 98765 43210', app_link: 'https://…/app/client', days_absent: 7, days_since_joining: 3, end_date: new Date().toISOString().slice(0, 10), days_left: 3, amount_due: 1500 };
  if (channel === 'call') return { text: buildVoiceMessage({ script: body, language, kind, overrides: settings.lines, vars }).full };
  const text = buildText(body, language, vars);
  return { text, ...(channel === 'sms' ? smsSegments(text) : {}) };
}

export const _test = { fill };
