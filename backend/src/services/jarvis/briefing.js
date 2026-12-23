// ============================================================
// THE MORNING BRIEFING -- Jarvis tells the owner first.
//
// Every morning at the time the owner picked, one WhatsApp to the owner's
// own number with what needs them today. The same briefing is the card at
// the top of the Jarvis page, any time of day.
//
//  * The numbers come from Jarvis's own registered reads, each permission
//    checked, through the same routes the owner's screens call. Nothing
//    here counts members or money itself.
//  * The card uses the owner's own request. The scheduled send runs while
//    the owner is away, as the owner, through a caller that can only read
//    (GET), with a token that lives two minutes and never leaves this
//    process. requireAuth re-checks the account and the gym, and every
//    route re-checks permissions, as for a tap on the screen.
//  * It goes to WhatsApp only through AI Communication
//    (engine.sendOwnerWhatsApp): an approved template, the gym's sender,
//    capacity charged, once a day. When it can't go, the card says why.
//  * A briefing is never sent with a number it could not read.
//  * The setting is the owner's own: a jarvis_memory note (source
//    'briefing'). It shows in "what Jarvis has learned"; forgetting it
//    turns the briefing off.
// ============================================================
import { getAction, permitted } from './registry.js';
import { makeTokenCaller } from './inject.js';
import { jarvisConfig } from './config.js';
import { plural, inr, nameList, firstName } from './text.js';
import { addressOf } from './memory.js';
import { signServerSession } from '../../auth.js';
import { resolvePortalAccess } from '../manager/permissions.js';
import { dayKey, getOrgTzCached, shiftDayKey } from '../../utils/time.js';
import { id, now } from '../../ids.js';
import { config as appConfig } from '../../config.js';
import * as engine from '../followups/engine.js';

export const DEFAULT_TIME = '08:00';
const LATE_MIN = 180;      // a "morning" briefing more than 3 hours late is not sent
const NOW_PER_DAY = 3;     // "send it to me now", per owner per day

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const validTime = (t) => { const m = String(t || '').match(TIME_RE); return m ? `${m[1]}:${m[2]}` : null; };
const minutesOf = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const EARLIEST = '04:00';
const LATEST = '12:30';
const morning = (t) => minutesOf(t) >= minutesOf(EARLIEST) && minutesOf(t) <= minutesOf(LATEST);
/** "08:00" -> "8 am", "19:30" -> "7:30 pm" */
export function timeText(t) {
  const h = Number(t.slice(0, 2));
  const m = t.slice(3);
  return `${h % 12 || 12}${m === '00' ? '' : `:${m}`} ${h < 12 ? 'am' : 'pm'}`;
}
const LANG_NAME = { en: 'English', hi: 'Hindi' };
const OFF = { on: false, time: DEFAULT_TIME, via: 'whatsapp', language: 'en' };

function readSetting(meaning) {
  let m = {};
  try { m = JSON.parse(meaning || '{}') || {}; } catch { m = {}; }
  return { on: true, time: validTime(m.time) || DEFAULT_TIME, via: m.via === 'app' ? 'app' : 'whatsapp', language: engine.BRIEFING_LANGS.includes(m.language) ? m.language : 'en' };
}

/* ---------------- the owner's setting ---------------- */

export async function briefingSetting(db, { orgId, userId }) {
  const row = await db.q1("SELECT meaning FROM jarvis_memory WHERE org_id = ? AND user_id = ? AND kind = 'note' AND source = 'briefing' ORDER BY updated_at DESC LIMIT 1", [orgId, userId]);
  return row ? readSetting(row.meaning) : { ...OFF };
}

/** Turn it on (or change it), or off. Unset fields keep their current value. */
export async function setBriefing(db, { orgId, userId, on = true, time, via, language }) {
  // the WhatsApp says "Good morning": it goes out in the morning
  if (on !== false && validTime(time) && !morning(validTime(time))) throw Object.assign(new Error(`The briefing is a morning one: pick a time between ${timeText(EARLIEST)} and ${timeText(LATEST)}`), { status: 422 });
  const was = await briefingSetting(db, { orgId, userId });
  await db.run("DELETE FROM jarvis_memory WHERE org_id = ? AND user_id = ? AND kind = 'note' AND source = 'briefing'", [orgId, userId]);
  if (on === false) return { ...was, on: false };
  const s = {
    on: true,
    time: validTime(time) || was.time,
    via: via === 'app' || via === 'whatsapp' ? via : was.via,
    language: engine.BRIEFING_LANGS.includes(language) ? language : was.language,
  };
  const ts = now();
  await db.run("INSERT INTO jarvis_memory (id, org_id, user_id, kind, phrase, meaning, source, uses, created_at, updated_at) VALUES (?, ?, ?, 'note', ?, ?, 'briefing', 0, ?, ?)",
    [id('jvl'), orgId, userId, `Send me a morning briefing at ${timeText(s.time)} ${s.via === 'whatsapp' ? 'on WhatsApp' : 'here in the app'}${s.language !== 'en' ? `, in ${LANG_NAME[s.language]}` : ''}`,
      JSON.stringify({ time: s.time, via: s.via, language: s.language }), ts, ts]);
  return s;
}

/* ---------------- the facts ---------------- */

/** One registered read, permission checked. A part that can't be read is said, never guessed. */
async function read(ctx, actionId, params) {
  const a = getAction(actionId);
  if (!a) return { missing: actionId };
  if (!permitted(a, ctx.portal)) return { missing: a.title };
  const p = { ...params };
  for (const [k, s] of Object.entries(a.slots || {})) if (p[k] === undefined && s.default !== undefined) p[k] = s.default;
  try { return { r: await a.run(ctx, p) }; } catch { return { missing: a.title }; }
}

export async function briefingFacts(ctx) {
  const yesterday = shiftDayKey(ctx.today, -1);
  const parts = await Promise.all([
    read(ctx, 'members.expiring', { within: 7 }),
    read(ctx, 'payments.pending', {}),
    read(ctx, 'leads.due', {}),
    read(ctx, 'insights.inactive_members', { days: 7 }),
    read(ctx, 'finance.revenue', { range: { from: yesterday, to: yesterday, label: 'yesterday' } }),
    read(ctx, 'attendance.today', { day: yesterday }),
  ]);
  const [ending, owing, leads, inactive, money, visits] = parts;
  const names = (xs) => xs.slice(0, 3).map((x) => x.name).filter(Boolean);
  const f = { today: ctx.today, yesterday, missing: parts.filter((x) => x.missing).map((x) => x.missing) };
  if (ending.r) { const rows = ending.r.rows || []; f.ending = { count: rows.length, today: rows.filter((m) => m.endDate === ctx.today).map((m) => m.name), names: names(rows) }; }
  if (owing.r) {
    const ms = owing.r.members || [];
    f.owing = { count: ms.length, total: Math.round(ms.reduce((s, m) => s + Math.round((Number(m.outstanding) || 0) * 100), 0) / 100), names: names(ms) };
  }
  if (leads.r) { const l = leads.r.leads || []; f.enquiries = { count: l.length, names: names(l) }; }
  if (inactive.r) { const rows = inactive.r.rows || []; f.inactive = { count: rows.length, names: names(rows) }; }
  if (money.r) f.collected = { amount: Math.round(Number(money.r.finance?.collected) || 0), payments: Number(money.r.finance?.payments) || 0 };
  if (visits.r) f.visits = { count: Number(visits.r.count) || 0 };
  return f;
}

const greeting = (tz, at = new Date()) => {
  const h = Math.floor(engine.localClock(tz, at).minutes / 60);
  // the same words as the page's own greeting
  return h < 5 ? 'Working late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
};

/**
 * The briefing as Jarvis says it: one line per thing that needs the owner,
 * each with the request that opens it ("renewal desk").
 */
export function briefingCard(f, { address = null, tz = 'Asia/Kolkata', at = new Date() } = {}) {
  const rows = [];
  if (f.ending) {
    const n = f.ending.count;
    rows.push({ key: 'ending', count: n, title: n ? `${plural(n, 'membership')} ${n === 1 ? 'ends' : 'end'} this week` : 'No membership ends this week',
      sub: f.ending.today.length ? `Today: ${nameList(f.ending.today, 3)}` : n ? nameList(f.ending.names, 3) : null, ask: 'renewal desk' });
  }
  if (f.owing) {
    const n = f.owing.count;
    rows.push({ key: 'owing', count: n, title: n ? `${plural(n, 'member owes', 'members owe')} ${inr(f.owing.total)}` : 'Nobody owes money', sub: n ? nameList(f.owing.names, 3) : null, ask: 'who owes money' });
  }
  if (f.enquiries) {
    const n = f.enquiries.count;
    rows.push({ key: 'enquiries', count: n, title: n ? `${plural(n, 'enquiry', 'enquiries')} to call back` : 'No enquiries to call back', sub: n ? nameList(f.enquiries.names, 3) : null, ask: 'which enquiries need a call' });
  }
  if (f.inactive) {
    const n = f.inactive.count;
    rows.push({ key: 'inactive', count: n, title: n ? `${plural(n, 'member')} not seen in a week` : 'Every member came in this week', sub: n ? nameList(f.inactive.names, 3) : null, ask: "who hasn't come in 7 days" });
  }
  if (f.collected || f.visits) {
    const bits = [f.collected ? `${inr(f.collected.amount)} collected` : null, f.visits ? plural(f.visits.count, 'check-in') : null].filter(Boolean);
    rows.push({ key: 'yesterday', count: null, title: `Yesterday: ${bits.join(', ')}`, sub: null, ask: 'revenue yesterday' });
  }
  const hello = `${greeting(tz, at)}${address ? `, ${address}` : ''}.`;
  const text = rows.length
    ? `${hello} Here's today. ${rows.map((r) => r.title).join('. ')}.${f.missing.length ? ` I couldn't read ${nameList(f.missing, 3)}.` : ''}`
    : `${hello} I couldn't read today's numbers.`;
  return { greeting: hello, rows, text, missing: f.missing };
}

/** The details the WhatsApp template fills. null when any number is missing: never send a guess. */
export function briefingValues(f, { owner, gym, appLink }) {
  if (!f.ending || !f.owing || !f.enquiries || !f.inactive || !f.collected || !f.visits) return null;
  return {
    owner, gym, app_link: appLink,
    ending: String(f.ending.count), owing: String(f.owing.count), dues_total: inr(f.owing.total),
    enquiries: String(f.enquiries.count), inactive: String(f.inactive.count),
    collected: inr(f.collected.amount), visits: String(f.visits.count),
  };
}

const appLink = () => `${String(appConfig.frontendUrl || '').replace(/\/+$/, '')}/app/trainer/jarvis`;

async function gymName(db, orgId) {
  const s = await db.q1('SELECT gym_display_name FROM followup_settings WHERE org_id = ?', [orgId]).catch(() => null);
  const org = await db.q1('SELECT name FROM organizations WHERE id = ?', [orgId]);
  return s?.gym_display_name || org?.name || 'your gym';
}

/* ---------------- acting as the owner while they are away ---------------- */

/**
 * The owner's action context for the scheduled briefing: read-only, two
 * minutes. null when the account is gone, switched off, not the owner any
 * more, or has no portal access -- then nothing is sent.
 */
export async function ownerContext(app, db, { orgId, userId }) {
  const user = await db.q1('SELECT id, role, org_id, name, email, phone, active FROM users WHERE id = ? AND org_id = ?', [userId, orgId]);
  if (!user || user.role !== 'GYM_OWNER' || user.active === 0 || user.active === '0' || user.active === false) return null;
  const portal = await resolvePortalAccess(db, { userId: user.id, role: user.role, orgId });
  if (!portal) return null;
  const tz = await getOrgTzCached(db, orgId);
  const call = makeTokenCaller(app, signServerSession(user, 120), { timeoutMs: 15_000, readOnly: true, serverSession: true });
  return {
    user,
    ctx: { call, db, orgId, userId: user.id, tz, today: dayKey(new Date(), tz), portal, conv: null, idem: () => { throw new Error('The briefing only reads.'); } },
  };
}

/**
 * Read today's numbers and send them to the owner's WhatsApp.
 * `dedupe` makes it once a day; without it, it is a "send it now".
 */
export async function sendBriefing(db, { orgId, user, ctx, setting, dedupe = null }) {
  if (!dedupe) {
    const sent = await db.q1("SELECT COUNT(*) AS n FROM followup_jobs WHERE org_id = ? AND cycle_key = 'briefing' AND day_key = ? AND dedupe_key LIKE 'briefing-now:%' AND variables_json = ?",
      [orgId, ctx.today, JSON.stringify({ briefing_for: user.id })]);
    if (Number(sent?.n) >= NOW_PER_DAY) throw Object.assign(new Error(`That's ${NOW_PER_DAY} briefings sent today already. The next one goes at ${timeText(setting.time)} tomorrow${setting.on ? '' : ' if you turn it on'}.`), { status: 409 });
  }
  const f = await briefingFacts(ctx);
  const address = await addressOf(db, { orgId, userId: user.id }).catch(() => null);
  const values = briefingValues(f, { owner: address || firstName(user.name) || 'there', gym: await gymName(db, orgId), appLink: appLink() });
  if (!values) throw Object.assign(new Error(`I couldn't read ${nameList(f.missing, 3)}, so I didn't send a briefing with gaps in it`), { status: 409 });
  const job = await engine.sendOwnerWhatsApp(db, orgId, { userId: user.id, phone: user.phone, language: setting.language, values, dedupe });
  return { job, facts: f };
}

/**
 * The scheduler's part: every owner whose briefing is due goes out once.
 * Called by the AI Communication tick (every 5 minutes). Bounded by time
 * and count; an owner whose WhatsApp can't take it is skipped (the card
 * in the app says why).
 */
export async function runBriefings(app, db, { at = new Date(), budgetMs = 10_000, max = 40 } = {}) {
  if (!jarvisConfig().enabled) return { skipped: 'jarvis_off' };
  const started = Date.now();
  const rows = await db.q("SELECT org_id, user_id, meaning FROM jarvis_memory WHERE kind = 'note' AND source = 'briefing' ORDER BY updated_at");
  const out = { due: 0, sent: 0, not_ready: 0, failed: 0, waiting: 0 };
  for (const row of rows) {
    const s = readSetting(row.meaning);
    if (s.via !== 'whatsapp') continue;
    const tz = await getOrgTzCached(db, row.org_id);
    const mins = engine.localClock(tz, at).minutes;
    const start = minutesOf(s.time);
    if (mins < start || mins > start + LATE_MIN) continue;
    const key = `briefing:${row.user_id}:${dayKey(at, tz)}`;
    if (await db.q1('SELECT id FROM followup_jobs WHERE dedupe_key = ?', [key])) continue;
    out.due += 1;
    if (Date.now() - started > budgetMs || out.sent + out.failed >= max) { out.waiting += 1; continue; }
    try {
      const oc = await ownerContext(app, db, { orgId: row.org_id, userId: row.user_id });
      if (!oc) { out.not_ready += 1; continue; }
      const ready = await engine.ownerWhatsApp(db, row.org_id, { phone: oc.user.phone, language: s.language });
      if (!ready.canSend) { out.not_ready += 1; continue; }
      const { job } = await sendBriefing(db, { orgId: row.org_id, user: oc.user, ctx: oc.ctx, setting: s, dedupe: key });
      if (['failed', 'skipped'].includes(job.status)) out.failed += 1; else out.sent += 1;
    } catch {
      out.failed += 1;
    }
  }
  return out;
}

/* ---------------- what the owner says ---------------- */

// ("daily report of revenue" is a report, not the briefing)
const IS_BRIEF = /\bmorning (?:briefing|brief|summary|report|update)\b|\bdaily (?:briefing|summary|update)\b|\bbriefing\b|\bsubah (?:ki|ka) (?:briefing|report|update)\b|\bwhat needs (?:my )?attention\b/;
// "every morning" sets it up; "daily" only with a send ("give me the daily
// update" and "subah ki report do" want the briefing now)
const EVERY = /\bevery\s*(?:morning|day)\b|\beach (?:morning|day)\b|\broz(?:ana)?\b|\bhar (?:din|subah|roz)\b|\bfrom tomorrow\b|\bschedule\b/;
const SENDS = /\b(?:send|whatsapp|bhej\w*|message|text)\b/;
const OFF_W = /\b(?:stop|cancel|turn (?:it )?off|switch (?:it )?off|disable|unsubscribe|no more|don'?t send|do not send|band (?:karo|kar do|kardo|kar)|mat bhejo|bhejna band)\b/;

/** "8", "8 am", "7:30", "at 9 pm", "8 baje" -> "HH:MM" (a bare hour is the morning). */
export function readTime(t) {
  const m = t.match(/\b(?:at|by|around|ko|se|to)?\s*(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.|baje|o'?clock|bajkar)?(?=\s|$|[,.!?])/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  if (h > 23 || min > 59) return null;
  const mer = (m[3] || '').replace(/\./g, '');
  if (!m[2] && !mer && !/\b(?:at|by|around|to)\s+\d/.test(t) && !/\bbaje\b/.test(t)) return null;   // "3 members" is not a time
  if (mer === 'pm' && h < 12) h += 12;
  if (mer === 'am' && h === 12) h = 0;
  if (/\b(?:shaam|evening|night|raat)\b/.test(t) && h < 12) h += 12;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

/**
 * The owner's words about the briefing, read by rules only (never the
 * model): set it up, change it, stop it, send it now, ask WhatsApp to
 * approve it, or ask how it is set. null for anything else -- "morning
 * briefing" alone is the briefing itself (workflows.briefing).
 */
export function briefingCommand(raw) {
  const t = String(raw || '').toLowerCase().replace(/[’`]/g, "'").replace(/\s+/g, ' ').trim();
  if (!IS_BRIEF.test(t)) return null;
  if (/\b(?:approv\w*|approval|template)\b/.test(t) && /\b(?:ask|send|get|submit|request|apply|karwa|karao)\b/.test(t)) return { kind: 'template', language: /\bhindi\b/.test(t) ? 'hi' : null };
  if (OFF_W.test(t)) return { kind: 'off' };
  if (/^(?:when|what time|is|are|do|does|how)\b.*\b(?:briefing)\b|\bbriefing\b.*\b(?:on|set|scheduled|kab)\s*\??$/.test(t) && !EVERY.test(t) && !readTime(t)) return { kind: 'status' };
  const time = readTime(t);
  const via = /\b(?:in the app|here|on (?:the )?screen|app (?:me|pe|par))\b/.test(t) && (!/\bwhats\s?app\b/.test(t) || /\b(?:instead of|not on|not|rather than)\s+whats\s?app\b/.test(t)) ? 'app' : /\bwhats\s?app\b/.test(t) ? 'whatsapp' : null;
  const language = /\bin hindi\b|\bhindi (?:me|mein)\b/.test(t) ? 'hi' : /\bin english\b|\benglish (?:me|mein)\b/.test(t) ? 'en' : null;
  const change = /\b(?:change|move|make|set|shift)\b.*\bbriefing\b|\bbriefing\b.*\b(?:time|instead|to \d)/.test(t);
  if (EVERY.test(t) || (/\bdaily\b/.test(t) && SENDS.test(t)) || time || change || language) return { kind: 'set', time, via, language };
  // "send me today's briefing on whatsapp (now)"
  if (/\b(?:send|whatsapp|bhejo|bhej do|text)\b/.test(t) && via === 'whatsapp') return { kind: 'now' };
  return null;
}
