// ============================================================
// WHEN JARVIS ASKS THE CLOUD BRAIN, and what becomes of the answer.
//
// `plan()` has already tried everything built in. This looks at how sure
// that was. A clear request, a refusal it can explain, or a "yes" to a card
// never comes here: those stay instant and free. A chat, a general
// question, or a request the rules only half followed does. If the brain
// can't be reached, the built-in reading stands, so Jarvis never goes quiet.
// ============================================================
import { getAction } from './registry.js';
import { brainOn, think, useToday, LIVE } from './brain.js';
import { hasGymWord } from './everyday.js';
import { hintsFrom, likelyFor } from './planner.js';
import { isCompose } from './talk.js';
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

/**
 * The plan, or a better one from the cloud brain.
 * chat: { db, orgId, day, tz, voice, overheard, gym(), owner, notes, figures(), messages() }
 */
export async function consult(p, text, { cfg, env: penv, portal, context = {}, chat, log = () => {} }) {
  if (!chat || !brainOn(cfg)) return p;
  const inTalk = !!context.brainTalk && Date.now() - context.brainTalk < TALK_TTL_MS;
  const how = wantsBrain(p, text, { inTalk });
  if (!how) return p;
  // Heard after a reply, without "Jarvis": only while the two are talking, or
  // it is a question. Other people's words at the desk stay in the room.
  if (chat.overheard && !inTalk && !/\?\s*$|^(?:and |but |so |ok(?:ay)? )?(?:what|who|how|why|when|where|which|can|could|should|is|are|do|does|did|tell me|kya|kaise|kyun|kab|kaun|kitn\w+)\b/i.test(text.trim())) return p;
  const down = (why) => { log('jarvis_brain_unused', why); return { ...p, brainDown: why }; };
  try {
    if (!(await useToday(chat.orgId, chat.day, 'brain', cfg.dailyModelCalls))) return down('daily limit');
    const [people, gym, rows, figures] = await Promise.all([
      gymPeople(chat.db, chat.orgId), chat.gym(), chat.messages(), how === 'chat' ? [] : chat.figures(text).catch(() => []),
    ]);
    // the last row is what was just said
    const { history, shown } = talkHistory(rows.slice(0, -1));
    const r = await think(cfg, {
      say: `${how === 'full' ? shown : ''}${text}`,
      history: how === 'write' ? history.slice(-4) : history.slice(-10),
      mask: masker(people, { gym, owner: chat.owner }),
      portal, hints: hintsFrom(context), penv, when: nowText(chat.tz), tz: chat.tz, voice: chat.voice, write: how === 'write', chat: how === 'chat',
      lang: langOf(text), notes: chat.notes || [], figures, likely: how === 'full' ? likelyFor(text) : null, overheard: !!chat.overheard, log,
      searchAllowed: () => useToday(chat.orgId, chat.day, 'search', cfg.webSearchDaily),
    });
    if (!r) return down('no provider answered');
    const brain = `cloud:${r.provider}`;
    // it couldn't answer without making something up: what the rules made of it, if anything
    if (r.kind === 'misled') return p.steps?.length || p.talk === 'advice' || p.talk === 'guide' || p.chit ? p : { talk: 'answer', answer: { text: r.text, chat: true, options: r.why === 'figure' ? LOOK_UPS : null }, brain: 'talk' };
    if (r.kind === 'ignore') return { unknown: true, overheardOnly: true, brain };
    if (r.kind === 'steps') return { steps: r.steps.map((st) => (isChange(st) ? { ...st, guessed: true } : st)), brain };
    // the words are the model's; the button under them is still ours
    const offer = p.talk === 'advice' ? p.advice?.offer : p.talk === 'guide' ? p.guide?.offer : null;
    return { talk: 'answer', answer: { text: r.text, sources: r.sources || [], web: !!r.web, offer: offer || null, saw: figures.length ? 'totals' : undefined, chat: how === 'chat', draft: how === 'write' }, brain };
  } catch (e) {
    return down(e.message);
  }
}
