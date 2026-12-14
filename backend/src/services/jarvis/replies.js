/**
 * Short replies: yes, no and "wait" to a pending Confirm, and "thanks,
 * that's all" when the owner is done.
 *
 * Measured on Schema-Guided Dialogue (Google, CC BY-SA 4.0: used only to
 * test, nothing from it is stored here). Real people's yes and no to an
 * assistant's confirmation: the old bare-word reader got 0.5% of the yeses
 * and 0.1% of the nos ("Yes, please, that would be great", "No, not right
 * now, thanks"), and Jarvis set the request aside instead.
 *
 * The rule that keeps it safe: a reply is a yes only when every word in it
 * is a yes word or filler. Anything that adds something -- a number, a
 * name, "but", "make it", "change", "instead" -- is never a yes, and the
 * caller sets the request aside exactly as before. A yes and a no in the
 * same reply ("no no, go ahead", "of course not") is neither.
 */
import { hasDevanagari, devanagariToLatin } from './hinglish.js';

const words = (s) => s.split(/\s+/).filter(Boolean);
const set = (s) => new Set(words(s));

const YES_WORD = set(`yes yeah yea yep yup ya yah yess yesss sure surely ok okay okey okk k kk alright alrighty allright
  correct right exactly absolutely definitely certainly perfect fine good great cool awesome excellent confirm confirmed
  proceed haan han haa ha haanji ji theek thik theek_hai bilkul sahi chalo done agreed agree accept affirmative indeed`);
const YES_PHRASE = /\b(?:go ahead|go for it|do it|do that|send it|send them|save it|apply it|let'?s do it|lets do it|kar do|kardo|kar dijiye|kar dena|bhej do|bhejo|bhej dijiye|ho jaye|sounds good|sounds great|sounds perfect|looks good|looks right|that works|works for me|fine by me|fine with me|of course|why not)\b/;
const YES_FILL = set(`please pls plz that that's thats this it it's its is was all i i'm im am with me for to the a would will
  be sounds sound looks look works work go ahead do does did send them him her sir madam maam mam thank thanks you so much
  very now then and also just everything everything's details detail info information kar karo kardo karna kariye de dena
  dijiye bhej bhejo hai hain na as well like want wanna let's lets verify oh wow whew hmm um uh umm nice wonderful
  brilliant of course on got think guess believe seems really totally completely fully quite thing by mine away
  immediately asap quickly jaldi abhi ready set save apply continue carry ahead true that'll it'll i'll we we're us
  you can have what needed need exactly everything here give head`);

const NO_WORD = set(`no nope nah naa nahi nahin nai mat cancel cancelled stop abort don't dont never not wrong incorrect negative`);
const NO_PHRASE = /\b(?:never ?mind|forget it|forget that|leave it|rehne do|rehene do|chhodo|chodo|changed my mind|not now|not right now|not yet|not today|maybe later|no need|abhi nahi|mat karo|mat bhejo|nahi chahiye|hold off)\b/;
const NO_FILL = set(`wait said told say saying telling again you thanks thank you that's thats that is it it's its all fine okay ok i don't dont do not need want anything else now
  right for me the help so much very please sir just actually sorry though again a lot your time i'm im good great cancel
  this request send need to any more was last thing on my list agenda nothing maybe later today
  yet mind changed leave forget rehne chhodo chodo mat karo kar nahi chahiye abhi bas hai na think guess don't doesn't
  wanna anymore at moment it's let's lets go ahead with won't will be would have that'll oh um uh hmm well jarvis already`);
// "no problem", "no worries", "don't forget to send it" are not a no
const SIGN_OFF = /\b(?:that'?s all|that is all|that'?ll be all|that will be all|that would be all|that'?s it|that is it|all set|i'?m done|im done|nothing else|for now|i'?m good|i am good|we'?re (?:all )?good|all good|good to go|that will do|that'?ll do|bye|goodbye|see you|talk later|i'?m (?:fine|ok|okay|all done|done|set)|i am (?:fine|ok|okay|done|set)|that'?s okay|that was all|all i need(?:ed)?)\b/;
const NOT_A_NO = /\b(?:no (?:problems?|worries|issues?|doubt)(?: here)?|not a problem|don'?t forget|don'?t worry|never (?:been|better))\b/;

const HOLD_WORD = set('wait ruko ruk hold');
const HOLD_FILL = set('no nahi nope okay ok oh um uh hmm sorry please actually jarvis sir on a sec second minute moment one just jao zara ek na haan ji');
const WAIT = /^(?:(?:oh|um|uh|hmm|okay|ok|sorry|please|haan|ji|actually) )*(?:wait|wait a (?:sec|second|minute|moment)|hold on|hang on|one (?:sec|second|minute|moment)|just a (?:sec|second|minute|moment)|give me a (?:sec|second|minute|moment)|let me think(?: about it)?|let me check|ek (?:minute|min|second|sec)|ruko|ruk jao|ruko zara|ek minute ruko)(?: (?:a |one )?(?:sec|second|minute|moment))?(?: please| na| sir)*$/;

function norm(text) {
  let s = String(text || '');
  if (hasDevanagari(s)) s = devanagariToLatin(s);
  return s.toLowerCase().replace(/[’‘`]/g, "'")
    .replace(/\btheek hai\b|\bthik hai\b/g, 'thik hai')
    .replace(/[^a-z0-9' ]+/g, ' ')
    .replace(/(^| )'+|'+( |$)/g, ' ')
    .replace(/\b(?:hey |ok |okay )?jarvis\b/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

/**
 * What a reply to a pending Confirm means: 'yes', 'no', 'wait', or null
 * (anything else: the caller treats it as a new request, as before).
 * 'ask' is a reply that leans yes but also says thanks or goodbye ("okay
 * thanks, that'll be all"): the request keeps waiting and Jarvis asks yes
 * or no, rather than guess either way. A question is never a reply.
 */
export function confirmReply(text) {
  const s = norm(text);
  if (!s || /\d/.test(s) || /\?/.test(String(text))) return null;
  const w = words(s);
  if (w.length > 16) return null;
  if (WAIT.test(s)) return 'wait';
  // "wait wait", "no wait", "okay wait": hold on. With "don't", "cancel" or
  // "stop" in it ("no don't wait", "wait, don't") it is a no.
  if (w.some((x) => HOLD_WORD.has(x)) && w.every((x) => HOLD_WORD.has(x) || HOLD_FILL.has(x))) return 'wait';
  if (NOT_A_NO.test(s)) return null;
  // "I said don't do it", "don't send it": a go-ahead phrase after "don't" is a no
  const sy = s.replace(/\b(?:don'?t|dont|do not|never|mat)\s+(?:go ahead|do it|do that|send it|send them|save it|apply it|kar do|kardo|bhej do|bhejo)\b/g, ' no ');
  const yesHit = w.some((x) => YES_WORD.has(x)) || YES_PHRASE.test(sy) || /\bthik hai\b/.test(s);
  const noHit = w.some((x) => NO_WORD.has(x)) || NO_PHRASE.test(s);
  // "no, that's fine, thanks" / "nahi, theek hai": a no that is polite about it
  const leadNo = NO_WORD.has(w[w.length > 1 && /^(?:oh|um|uh|well|actually|sorry|hmm)$/.test(w[0]) ? 1 : 0]) || /^(?:never ?mind|forget it|leave it|not now|not right now|maybe later|rehne do|chhodo|abhi nahi)\b/.test(s);
  // "no no, go ahead": a no and a go-ahead together is neither
  if (noHit && YES_PHRASE.test(sy)) return null;
  if (noHit && (!yesHit || leadNo)) {
    const politeYes = new Set(['fine', 'okay', 'ok', 'good', 'great', 'thik', 'alright', 'sure']);
    return w.every((x) => NO_WORD.has(x) || NO_FILL.has(x) || (leadNo && politeYes.has(x))) ? 'no' : null;
  }
  if (yesHit && !noHit) {
    // "perfect, that'll do", "I'm good for now": signing off, not a go-ahead
    if (SIGN_OFF.test(s)) return w.every((x) => YES_WORD.has(x) || YES_FILL.has(x) || CLOSE_FILL.has(x) || THANKS_WORD.has(x)) ? 'ask' : null;
    if (!w.every((x) => YES_WORD.has(x) || YES_FILL.has(x) || THANKS_WORD.has(x))) return null;
    // "okay, thanks!": thanks with only a soft word is a thank-you, maybe
    // not a go-ahead -- ask. "Yes, thank you, that's correct" is a yes.
    const soft = new Set(['ok', 'okay', 'okey', 'okk', 'k', 'kk', 'alright', 'alrighty', 'allright', 'fine', 'good', 'great', 'cool', 'awesome', 'perfect', 'excellent', 'nice']);
    if (w.some((x) => THANKS_WORD.has(x)) && !YES_PHRASE.test(s) && w.every((x) => !YES_WORD.has(x) || soft.has(x))) return 'ask';
    return 'yes';
  }
  // "that's it, thanks" / "that's all": done talking -- ask, don't guess
  if (!noHit && closingKind(text)) return 'ask';
  return null;
}

const THANKS_WORD = set('thank thanks thx ty thankyou appreciate appreciated grateful gratitude obliged helpful shukriya dhanyavad dhanyawad dhanyvaad');
const BYE = /\b(?:bye|goodbye|byee|cya|see you|see ya|talk later|talk to you later|that'?s all|that is all|that'?s it|that is it|that'?ll be all|that will be all|that would be all|all set|i'?m done|im done|nothing else|that'?s everything|that is everything|need to go|have to go|got to go|gotta go|good night|bas itna hi|itna hi|chalo bye|alvida|i'?m good for now|that'?s about it|no more|that should do it|that'?ll do it|that covers it|i'?m all set|enough for now|i (?:don'?t|do not) need anything(?: else| further| more)?)\b/;
const CLOSE_FILL = set(`you so much very a lot ton for your the help helping helped assistance support service me with that it this all is i
  i'm im really truly kind great cool ok okay nice awesome perfect wonderful good excellent amazing again buddy friend my
  sir need needed now today tonight everything that's thats will be would have day evening and but though oh wow whew
  fast quick quickly done was were no nope other else more anything nothing at moment time from which what there in of
  an am just set bye too alright hmm yeah yes sure fine glad happy know to get go got appreciate appreciated hai bas
  itna hi chalo much lots many everyone guys dear sweet super bro boss man jarvis's your's it's can that'll
  further covers covered bunch once attentive required want wanted enough greatly been has are big or look forward news
  should do believe easy see express helpful best info information don't need right than`);

/** "Thank you so much, that's all for today": 'thanks', 'bye', or null. */
export function closingKind(text) {
  const s = norm(text);
  if (!s || /\d/.test(s)) return null;
  const w = words(s);
  if (w.length > 18) return null;
  const bye = BYE.test(s);
  const thanks = w.some((x) => THANKS_WORD.has(x));
  if (!bye && !thanks) return null;
  if (!w.every((x) => THANKS_WORD.has(x) || CLOSE_FILL.has(x) || ['see', 'talk', 'later', 'll', "i'll", 'gotta', 'need', 'have', 'got', 'night', 'alvida', 'byee', 'cya', 'goodbye', 'everything', 'about', 'no', 'more', 'done', 'all', 'set', 'go'].includes(x))) return null;
  return bye ? 'bye' : 'thanks';
}
