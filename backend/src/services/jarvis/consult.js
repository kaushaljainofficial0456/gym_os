// ============================================================
// WHEN JARVIS ASKS THE CLOUD BRAIN, and what becomes of the answer.
//
// `plan()` has already tried everything built in. This looks at how sure
// that was. A clear request, a refusal it can explain, or a "yes" to a card
// never comes here: those stay instant and free. A chat, a general
// question, or a request the rules only half followed does. If the brain
// can't be reached, the built-in reading stands, so Jarvis never goes quiet.
//
// A general question is answered once and kept for every gym (answers.js):
// it is looked for there first, and asked with nothing of this gym in it.
// ============================================================
import { allActions, getAction } from './registry.js';
import { brainOn, think, useToday, writtenAnswer, handbook, LIVE } from './brain.js';
import * as kept from './answers.js';
import { hasGymWord } from './everyday.js';
import { hintsFrom, likelyFor } from './planner.js';
import { knowFor } from './knowledge.js';
import { validatePlan } from './llm.js';
import { isCompose, needsFigures, spokenAnswer } from './talk.js';
import { looksHinglish } from './hinglish.js';
import { gymPeople, masker } from './mask.js';

// small talk with something to say back; "thanks", "bye", the time and a
// plain hello are answered at once
const CHATTY = new Set(['how_are_you', 'joke', 'tired', 'love', 'upset', 'feeling', 'about_you', 'banter']);
// how-to answers written for one job in the app, from the page itself. The
// broader ones ("diet", "workouts", "revenue") often match a question that
// isn't about the app at all.
const SURE_GUIDE = new Set(['jarvis_learning', 'jarvis_mode', 'jarvis_voice', 'add_member', 'import_members', 'renew', 'freeze', 'record_payment', 'refund', 'today_page', 'checkin', 'managers', 'activation', 'trainer_add', 'trainer_assign', 'staff_attendance', 'access', 'qr', 'app_invite', 'branding', 'online_pay', 'billing', 'ai_comm', 'deactivate', 'edit_member', 'manager_portal', 'settings', 'security', 'health', 'concerns', 'on_app', 'setup']);
const ASKS_TO_KNOW = /^(?:(?:please|so|ok(?:ay)?|jarvis|can you|could you)[,\s]+)*(?:explain|what(?:'s| is| are| does)|tell me (?:about|what)|teach me|define|why|how (?:does|do) .+ work|(?:what(?:'s| is) the )?difference between|(?:mujhe )?samjhao)\b(?! my\b)/i;
const WRITES = /^(?:(?:please|can you|could you|jarvis|help me)[,\s]+)*(?:write|draft|compose|make|create|give me)\s+(?:me\s+)?(?:an?\s+|the\s+|some\s+)?(?:[\w-]+\s+){0,3}(?:messages?|msg|texts?|reply|replies|e?mails?|invites?|invitations?|notices?)\b/i;
// offered when a model kept guessing at what is in the gym's own records
export const LOOK_UPS = [
  { label: 'Who stopped coming', value: "who hasn't visited in 2 weeks" },
  { label: 'Who owes money', value: 'show pending payments' },
  { label: 'Ending soon', value: 'who expires this month' },
];
const TALK_TTL_MS = 10 * 60_000;
const isChange = (st) => { const a = getAction(st.action); return !!a && a.risk !== 'L1'; };

/** 'chat' | 'write' | 'full' when the cloud brain should take this turn, else null. */
export function wantsBrain(p, text, { inTalk = false } = {}) {
  if (!p) return null;
  if (p.chit) return CHATTY.has(p.chit) ? 'chat' : null;
  // "yes", "no", "wait" with nothing waiting: part of the conversation if there is one
  if (p.noted) return p.bare && inTalk ? 'full' : null;
  // "I can't file taxes" answers "file my GST", not "explain GST to me"
  if (p.unsupported && !p.steps?.length) return ASKS_TO_KNOW.test(text.trim()) ? 'full' : null;
  if (p.talk === 'guide') return p.guide?.strong && SURE_GUIDE.has(p.guide.key) ? null : 'full';
  const words = isCompose(text) || WRITES.test(text.trim()) ? 'write' : 'full';
  if (p.talk) return words;
  if (p.steps?.length) {
    // "write a WhatsApp message inviting old members back": the words are
    // what's wanted, not a send -- nobody was named to send it to
    if ((isCompose(text) || WRITES.test(text.trim())) && p.steps.every((st) => /^messages\./.test(st.action) && !st.params?.member && !Object.keys(st.params?.members || {}).length) && !/\b(?:saying|that says|telling them)\b|:/i.test(text)) return 'write';
    // "what's the gold price today" is not the Gold plan's price
    if (LIVE.test(text) && !hasGymWord(text) && !p.steps.some(isChange)) return 'full';
    // the statistical guess, half a request, or a question read as a change
    return p.brain === 'trained' || p.partial || p.vague || (p.asked && p.steps.some(isChange)) ? 'full' : null;
  }
  return p.unknown || p.partial || p.vague ? words : null;
}

/** The talk so far, both sides, oldest first. What the app showed is only named, never quoted: results stay here. */
export function talkHistory(messages, { limit = 12 } = {}) {
  const out = [];
  let said = null; // the owner's line still waiting for its reply
  let shown = '';
  for (const m of messages.slice(-limit)) {
    if (m.role === 'user') { said = m.text; continue; }
    const items = m.data?.items || [];
    // Jarvis's own fixed words and the model's: a turn like any other
    if (items.length && items.every((x) => !x.actionId && (x.talk || x.status === 'unsupported'))) {
      if (said) out.push({ role: 'user', text: `${shown}${said}` });
      out.push({ role: 'assistant', text: items.map((x) => x.text).join('\n') });
      shown = '';
    } else {
      // the app did it: told as something settled, or the model answers it again
      const what = [...new Set(items.map((x) => getAction(x.actionId)?.title).filter(Boolean))].slice(0, 3).join(', ');
      if (said) shown = `(Earlier they asked: "${String(said).slice(0, 160)}". The app has already dealt with it${what ? `: ${what}` : ''}.)\n`;
    }
    said = null;
  }
  return { history: out, shown };
}

const nowText = (tz) => { try { return new Intl.DateTimeFormat('en-IN', { timeZone: tz || 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date()); } catch { return new Date().toISOString(); } };
export const langOf = (t) => (/[ऀ-ॿ]/.test(t) ? 'hindi' : looksHinglish(t) ? 'hinglish' : 'en');

/** "tell me about creatine", read as a member of that name, when nobody here has it: it's a question. */
async function strangersName(p, chat) { // -> the name, or null
  const st = p.steps?.length === 1 ? p.steps[0] : null;
  const name = st?.action === 'members.profile' && !st.params.focus && st.params.member?.name;
  if (!name || p.unsupported?.length) return null;
  const people = await gymPeople(chat.db, chat.orgId).catch(() => null);
  if (!people) return null;
  const of = (s) => String(s).toLowerCase().split(/[^\p{L}\p{M}]+/u).filter((w) => w.length > 1);
  const here = new Set(people.flatMap((x) => of(x.name)));
  // near enough counts: a name that was misheard is still a member's
  const near = (w) => here.has(w) || (w.length > 3 && [...here].some((h) => h[0] === w[0] && Math.abs(h.length - w.length) <= 2 && (h.startsWith(w.slice(0, 4)) || h.slice(-3) === w.slice(-3))));
  return of(name).some(near) ? null : name;
}

const appNow = () => kept.appVersion(() => `${handbook()}\n${allActions().map((a) => `${a.id} ${a.description}`).join('\n')}`);
const REPLAYS = 12;

/** What is kept for this turn, and how to give it. Never throws: without the table Jarvis just asks the model. */
function keeper(p, text, { cfg, penv, portal, context, chat, log, how, inTalk }) {
  if (!cfg.keepAnswers) return null;
  const q = kept.questionOf(text, { how, chit: p.chit || null, lang: langOf(text), voice: chat.voice, inTalk, live: LIVE.test(text) });
  // with the gym's totals in it, an answer is this gym's own
  if (cfg.cloudData === 'totals' && needsFigures(text)) q.general = false;
  if (!q.general && !q.live && !q.alone) return null;
  const versions = [appNow(), `web:${chat.day}`];
  const safely = async (what, run) => { try { return await run(); } catch (e) { log('jarvis_answers_failed', what, e.message); return null; } };
  const said = () => context.saidKept || [];
  const remember = (id) => { context.lastKept = { id, at: Date.now() }; context.saidKept = [...said().filter((x) => x !== id), id].slice(-REPLAYS); };
  let found = null;
  const give = async (row, { free = true } = {}) => {
    let out;
    if (row.kind === 'plan') {
      // planned and permission-checked again for whoever is asking now
      const steps = validatePlan({ steps: row.body.steps || [] }, penv, { maxSteps: cfg.maxSteps, portal });
      if (!steps.length || steps.some(isChange)) return null;
      out = { steps, brain: 'kept' };
    } else {
      // [gym name] and [owner name] are this owner's
      const words = masker([], { gym: await chat.gym(), owner: chat.owner }).show(row.body.text);
      const answer = chat.voice && how !== 'write' ? spokenAnswer(words) : writtenAnswer(words);
      if (!answer) return null;
      const offer = p.talk === 'advice' ? p.advice?.offer : p.talk === 'guide' ? p.guide?.offer : null;
      out = { talk: 'answer', answer: { text: answer, sources: row.body.sources || [], web: !!row.body.web, webAt: row.body.web ? row.body.at : undefined, offer: offer || null, chat: how === 'chat', draft: how === 'write' }, brain: 'kept' };
    }
    remember(row.id);
    // the model was asked (briefly) to match a new wording: not a call saved
    if (free) await safely('count', () => kept.used(chat.db, row.id));
    log('jarvis_answer_reused', row.kind);
    return out;
  };
  return {
    q, give,
    /** A kept answer to give without asking the model. */
    async ready() {
      found = await safely('find', () => kept.find(chat.db, q, versions));
      const row = found && kept.choose(q, found, said());
      return row ? give(row) : null;
    },
    /** The model can't be reached: any of them will do. */
    async spare() {
      const row = found && !found.blocked && q.general && found.rows.find((r) => r.kind !== 'plan');
      return row ? give(row) : null;
    },
    /** Asked so that the answer can be shared; the questions it might be another wording of. */
    async asking() {
      if (!found || found.blocked || !(q.general || q.live)) return null;
      const others = q.kind === 'answer' && q.general ? await safely('close', () => kept.close(chat.db, q, versions)) || [] : [];
      return { timeless: q.general, others: others.map((o) => o.question), rows: others, told: q.pool > 1 ? found.rows.slice(0, 8).map((r) => String(r.body.text || '').slice(0, 140)) : [] };
    },
    async same(row) {
      const id = await safely('keep', () => kept.keep(chat.db, q, { body: row.body, version: row.version, sameAs: row.root }));
      return give({ ...row, kind: 'answer', id: id || row.id }, { free: false });
    },
    async add(r) {
      if (!found || found.blocked) return;
      let row = null;
      if (r.kind === 'steps') {
        const steps = q.alone && kept.plainSteps(r.steps);
        if (steps) row = { kind: 'plan', body: { steps }, version: appNow() };
      } else if (r.kind === 'answer' && !r.once && (q.general || q.live) && kept.keepable(r.raw, q)) {
        const web = !!r.web;
        if (q.live && !web) return; // only what was really looked up
        // no need for the same joke twice
        if (q.pool > 1 && found.rows.some((x) => String(x.body.text).toLowerCase() === String(r.raw).trim().toLowerCase())) return;
        row = { body: { text: String(r.raw).trim(), ...(web ? { web: true, at: new Date().toISOString(), sources: r.sources || [] } : {}) }, version: web ? `web:${chat.day}` : kept.aboutApp(text, r.raw) ? appNow() : '', ...(web ? { ttl: kept.TTL.web } : {}) };
      }
      if (!row) return;
      const id = await safely('keep', () => kept.keep(chat.db, q, { ...row, provider: r.provider }));
      if (id) remember(id);
    },
  };
}

/**
 * The plan, or a better one from the cloud brain.
 * chat: { db, orgId, day, tz, voice, overheard, gym(), owner, notes, figures(), messages() }
 */
export async function consult(p, text, { cfg, env: penv, portal, context = {}, chat, log = () => {} }) {
  if (!chat) return p;
  const stranger = await strangersName(p, chat);
  // what Jarvis can say about it by itself, with or without a model
  if (stranger && knowFor(text)) p = { talk: 'none', brain: 'talk' };
  if (!brainOn(cfg)) return p;
  const inTalk = !!context.brainTalk && Date.now() - context.brainTalk < TALK_TTL_MS;
  const how = stranger ? 'full' : wantsBrain(p, text, { inTalk });
  if (!how) return p;
  // Heard after a reply, without "Jarvis": only while the two are talking, or
  // it is a question. Other people's words at the desk stay in the room.
  const question = /\?\s*$|^(?:and |but |so |ok(?:ay)? )?(?:what|who|how|why|when|where|which|can|could|should|is|are|do|does|did|tell me|kya|kaise|kyun|kab|kaun|kitn\w+)\b/i.test(text.trim());
  if (chat.overheard && !inTalk && !question) return p;
  const keep = keeper(p, text, { cfg, penv, portal, context, chat, log, how, inTalk });
  // overheard words that aren't a question: only the model can tell who they were for
  const ready = keep && (!chat.overheard || question) ? await keep.ready() : null;
  if (ready) return ready;
  const down = async (why) => { log('jarvis_brain_unused', why); return (await keep?.spare()) || { ...p, brainDown: why }; };
  try {
    if (!(await useToday(chat.orgId, chat.day, 'brain', cfg.dailyModelCalls))) return await down('daily limit');
    const [people, gym] = await Promise.all([gymPeople(chat.db, chat.orgId), chat.gym()]);
    const mask = masker(people, { gym, owner: chat.owner });
    // someone or something of this gym in the words: this gym's own question.
    // Read as a name nobody here has: it may be given a kept answer, but it
    // could be a person, so it is never kept itself.
    const nobody = !stranger && mask.hide(text) === text;
    let share = nobody && keep ? await keep.asking() : null;
    const ask = async () => {
      const [rows, figures] = share ? [[], []] : await Promise.all([chat.messages(), how === 'chat' ? [] : chat.figures(text).catch(() => [])]);
      // the last row is what was just said
      const { history, shown } = share ? { history: [], shown: '' } : talkHistory(rows.slice(0, -1));
      const r = await think(cfg, {
        say: `${how === 'full' ? shown : ''}${text}`,
        history: how === 'write' ? history.slice(-4) : history.slice(-10),
        mask, portal, hints: share ? {} : hintsFrom(context), penv, when: nowText(chat.tz), tz: chat.tz, voice: chat.voice, write: how === 'write', chat: how === 'chat',
        lang: langOf(text), notes: share ? [] : chat.notes || [], figures, likely: how === 'full' ? likelyFor(text) : null, overheard: !!chat.overheard, share, log,
        searchAllowed: () => useToday(chat.orgId, chat.day, 'search', cfg.webSearchDaily),
      });
      return { r, figures };
    };
    let { r, figures } = await ask();
    // it hangs on who is asking or on what was said before: asked again with that
    if (r?.once && share && (inTalk || chat.notes?.length) && (await useToday(chat.orgId, chat.day, 'brain', cfg.dailyModelCalls))) {
      share = null;
      const again = await ask();
      if (again.r) ({ r, figures } = again);
    }
    if (!r) return await down('no provider answered');
    const brain = `cloud:${r.provider}`;
    if (r.kind === 'same') { const was = await keep.same(share.rows[r.index]); return was || await down('nothing kept'); }
    // it couldn't answer without making something up: what the rules made of it, if anything
    if (r.kind === 'misled') return p.steps?.length || p.talk === 'advice' || p.talk === 'guide' || p.chit ? p : { talk: 'answer', answer: { text: r.text, chat: true, options: r.why === 'figure' ? LOOK_UPS : null }, brain: 'talk' };
    if (r.kind === 'ignore') return { unknown: true, overheardOnly: true, brain };
    if (nobody && (share || r.kind === 'steps')) await keep?.add(r);
    if (r.kind === 'steps') return { steps: r.steps.map((st) => (isChange(st) ? { ...st, guessed: true } : st)), brain };
    // the words are the model's; the button under them is still ours
    const offer = p.talk === 'advice' ? p.advice?.offer : p.talk === 'guide' ? p.guide?.offer : null;
    return { talk: 'answer', answer: { text: r.text, sources: r.sources || [], web: !!r.web, offer: offer || null, saw: figures.length ? 'totals' : undefined, chat: how === 'chat', draft: how === 'write' }, brain };
  } catch (e) {
    return down(e.message);
  }
}
