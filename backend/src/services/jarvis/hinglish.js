// ============================================================
// HINGLISH AND SHORTHAND -> PLAIN ENGLISH, before planning.
//
// Owners in India say "kitne log aaye aaj", "rahul ka plan renew karo 3
// mahine", and type "hw many ppl r active rn". This rewrites the common
// Hindi (in Latin script) and texting words into the English the planner
// knows. It only ever adds a second reading: the planner tries the
// original first, so an English sentence is never changed under it.
//
// Words that are also English ("do", "me", "log", "band") are rewritten
// only inside phrases that make the Hindi meaning certain.
// ============================================================

/* ── Hindi in Devanagari -> the Latin spelling owners type ──
   A recogniser set to Hindi writes "आज कितने लोग आए". Letters map to the
   usual Hinglish spelling (aa, ee -> i, ph -> f), and the silent "a" Hindi
   drops in speech is dropped here too (कितने -> kitne, not kitane). */
const V_INDEP = { 'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'i', 'उ': 'u', 'ऊ': 'u', 'ऋ': 'ri', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au', 'ऑ': 'o', 'ऍ': 'e' };
const V_SIGN = { 'ा': 'aa', 'ि': 'i', 'ी': 'i', 'ु': 'u', 'ू': 'u', 'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o', 'ॅ': 'e' };
const CONS = {
  'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'n', 'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'n',
  'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n', 'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
  'प': 'p', 'फ': 'f', 'ब': 'b', 'भ': 'bh', 'म': 'm', 'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v', 'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h',
  'क़': 'k', 'ख़': 'kh', 'ग़': 'g', 'ज़': 'z', 'ड़': 'r', 'ढ़': 'rh', 'फ़': 'f', 'य़': 'y',
};
const NUKTA = { 'क': 'क़', 'ख': 'ख़', 'ग': 'ग़', 'ज': 'ज़', 'ड': 'ड़', 'ढ': 'ढ़', 'फ': 'फ़', 'य': 'य़' };
const DIGIT = '०१२३४५६७८९';
// English words heard in Hindi and written in Devanagari, as spelt back
const LOANS = {
  plaan: 'plan', plaanon: 'plans', rinyu: 'renew', rinyoo: 'renew', rinyuu: 'renew', menbar: 'member', membar: 'member', menbars: 'members', menbaron: 'members', membaron: 'members',
  menbarship: 'membership', membarship: 'membership', pement: 'payment', pemant: 'payment', pements: 'payments', kaish: 'cash', kesh: 'cash', yupiaai: 'upi', yupiai: 'upi',
  trenar: 'trainer', treinar: 'trainer', trenaron: 'trainers', riport: 'report', chek: 'check', chaik: 'check', atendens: 'attendance', aitendens: 'attendance',
  friz: 'freeze', frij: 'freeze', rifand: 'refund', rifaind: 'refund', kalekshan: 'collection', rivinyu: 'revenue', revenyu: 'revenue', limt: 'limit', jim: 'gym', aid: 'add', aiд: 'add',
  kalaint: 'client', klaint: 'client', kalainṭ: 'client', inkvaayari: 'enquiry', inkvaari: 'enquiry', lid: 'lead', lids: 'leads', sheyar: 'share', mesej: 'message', mainejar: 'manager',
};

export const hasDevanagari = (t) => /[\u0900-\u097F]/.test(String(t || ''));

function wordToLatin(w) {
  // units: { c: consonant latin, v: vowel latin | '' (virama) | null (inherent a) } or { v } for a lone vowel
  const units = [];
  const chars = [...w.replace(/[\u200c\u200d]/g, '')];
  for (let i = 0; i < chars.length; i += 1) {
    let ch = chars[i];
    if (chars[i + 1] === '\u093C' && NUKTA[ch]) { ch = NUKTA[ch]; i += 1; }
    if (CONS[ch]) { units.push({ c: CONS[ch], v: null }); continue; }
    const last = units[units.length - 1];
    if (V_SIGN[ch] && last?.c !== undefined && last.v === null) { last.v = V_SIGN[ch]; continue; }
    if (ch === '्' && last?.c !== undefined) { last.v = ''; continue; }
    if (ch === 'ं' || ch === 'ँ') { if (last) last.nasal = true; continue; }
    if (ch === 'ः') { if (last) last.tail = 'h'; continue; }
    if (V_INDEP[ch]) {
      // ए after a vowel is written "ye": दिए -> diye, आए -> aaye
      const prevVowel = last && (last.c === undefined || last.v !== '');
      units.push({ v: ch === 'ए' && prevVowel && units.length ? 'ye' : V_INDEP[ch] });
      continue;
    }
    if (DIGIT.includes(ch)) { units.push({ raw: String(DIGIT.indexOf(ch)) }); continue; }
    units.push({ raw: ch === '।' ? '.' : ch });
  }
  const hasVowel = (u) => u && (u.c === undefined ? !!u.v : u.v !== '');
  // the silent "a": at the end of a word of more than one letter...
  const last = units[units.length - 1];
  if (units.length > 1 && last?.c !== undefined && last.v === null && !last.nasal) last.v = '';
  // ...and between a vowel and a consonant with its own vowel (कितने -> kitne)
  for (let i = units.length - 2; i >= 1; i -= 1) {
    const u = units[i];
    if (u.c === undefined || u.v !== null || u.nasal) continue;
    if (hasVowel(units[i - 1]) && units[i + 1]?.c !== undefined && hasVowel(units[i + 1])) u.v = '';
  }
  let out = units.map((u) => (u.raw !== undefined ? u.raw : `${u.c || ''}${u.v === null ? 'a' : u.v}${u.nasal ? 'n' : ''}${u.tail || ''}`)).join('');
  // a final long "aa" is typed "a": का -> ka, कितना -> kitna
  if (out.length > 2) out = out.replace(/([^a])aa$/, '$1a');
  return LOANS[out] || out;
}

/** "आज कितने लोग आए" -> "aaj kitne log aaye"; other text is left as it is. */
export function devanagariToLatin(text) {
  return String(text || '').replace(/[\u0900-\u097F\u200c\u200d]+/g, (w) => wordToLatin(w));
}

/* ── Hindi numbers: "do hazaar" -> 2000, "dedh hazaar" -> 1500 ── */
const HNUM = {
  ek: 1, do: 2, teen: 3, tin: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, chhah: 6, che: 6, saat: 7, aath: 8, nau: 9, das: 10,
  gyarah: 11, barah: 12, terah: 13, chaudah: 14, pandrah: 15, solah: 16, satrah: 17, atharah: 18, unnis: 19, bees: 20, pachees: 25, pachchis: 25,
  tees: 30, chalis: 40, chaalis: 40, pachaas: 50, pachas: 50, sattar: 70, assi: 80,
  sava: 1.25, savaa: 1.25, dedh: 1.5, derh: 1.5, dhai: 2.5, dhaai: 2.5, adhai: 2.5, dhaee: 2.5,
};
const MULT = { sau: 100, so: 100, hazaar: 1000, hazar: 1000, hajar: 1000, hajaar: 1000, hazaar: 1000, lakh: 100000, lac: 100000, lakh: 100000 };
const NUMW = `(?:${Object.keys(HNUM).join('|')}|\\d+(?:\\.\\d+)?)`;
const AMOUNT_RE = new RegExp(`\\b(?:(saadhe|sadhe|saade|paune)\\s+)?(${NUMW})\\s+(sau|hazaar|hazar|hajar|hajaar|lakh|lac)\\b(?:\\s+(?:aur\\s+)?(${NUMW})\\s+sau\\b)?`, 'g');
function hindiAmount(m, pre, n, mult, n2) {
  let v = Number(HNUM[n] ?? n);
  if (pre && /^sa/.test(pre)) v += 0.5;
  if (pre === 'paune') v -= 0.25;
  let total = v * MULT[mult];
  if (n2) total += Number(HNUM[n2] ?? n2) * 100;
  return String(Math.round(total));
}

const METHOD_W = '(?:cash|nakad|nakd|naqad|upi|gpay|google pay|phonepe|phone pe|paytm|card|online|bank transfer|cheque)';
const PAID_V = '(?:diye|diya|de diye|de diya|dediye|dediya|jama kiye|jama kiya|jama kar diye|jama kar diya|bhare|bhara|pay kiye|pay kiya|pay kar diye|pay kar diya)';
const GOT_V = '(?:mila|mile|mil gaye|mil gaya|mil gayi|liye|liya|le liye|le liya|aaye|aaya|aa gaye|aa gaya|aa gayi|aaya hai|aa chuka)';
const methodOf = (s) => { const m = String(s || '').match(new RegExp(`\\b${METHOD_W}\\b`)); return m ? m[0].replace(/^(nakad|nakd|naqad)$/, 'cash') : ''; };
const amountOf = (s) => { const m = String(s || '').match(/\b\d[\d,]*(?:\.\d+)?\b/); return m ? m[0] : ''; };
const NAMEW = "([a-z][a-z'-]*(?:\\s+[a-z][a-z'-]*)?)";
const MFIELD = 'phone number|phone|number|mobile number|mobile|contact number|email id|email|e-mail|plan|trainer|coach|address|birthday|dues|balance|attendance|joining date|expiry date|expiry|end date|last visit|emergency contact|emergency number';
const NOT_NAME = /^(?:aaj|kal|maine|mujhe|humne|hum|main|unhone|usne|sab|sabhi|kisne|kaun|kon)$/;
// what an owner asks done to one member, said in English inside Hindi
const KO_VERB = 'remind|renew|freeze|unfreeze|extend|cancel|check in|checkin|check-in|deactivate|inactive|activate|reactivate|invite|message|msg|whatsapp|unpause|pause|resume|block|unblock';

// WhatsApp in Hindi -> the English the parser reads. What it is about
// (plan ending, payment, missed visits, welcome) becomes the reminder's
// purpose; anything else after "ki" is the owner's own words, kept in
// quotes so the word list below leaves them as said.
const WA_W = '(?:whats ?app|watsapp|whatsap|watsap)';
const LANG_W = '(hindi|english|angrezi|marathi|gujarati|tamil|telugu|kannada|bengali|bangla|punjabi|malayalam)';
const WA_WHO = { us: 'him', is: 'him', un: 'them', unko: 'them', unhe: 'them', unhein: 'them', in: 'them', inko: 'them', inhe: 'them', sab: 'everyone', sabko: 'everyone', sabhi: 'everyone', 'sab members': 'everyone', 'sabhi members': 'everyone', use: 'him', usko: 'him', ise: 'him', isko: 'him' };
function waHindi(m, who, lang1, rest, lang2) {
  const w = WA_WHO[who] || (NOT_NAME.test(who) ? null : who);
  if (!w) return m;
  const langName = lang1 || lang2;
  const lang = langName ? ` in ${langName === 'angrezi' ? 'english' : langName}` : '';
  const r = String(rest || '').trim();
  const topic = /\b(?:plan|membership|package|validity)\b.*\b(?:khatam|khtm|khatm|expire\w*|end\w*|over)\b|\b(?:expiry|renew\w*|khatam hone)\b/.test(r) ? 'plan expiry'
    : /\b(?:fees?|payment|paise|paisa|baaki|baki|bakaya|due|dues|udhaar|udhar)\b/.test(r) ? 'payment'
      : /\b(?:nahi aa (?:raha|rahi|rahe)|nahi aaya|nahi aayi|nahi aaye|aa nahi|miss\w*|gayab)\b/.test(r) ? 'missing the gym'
        : /\b(?:welcome|swagat)\b/.test(r) ? 'welcome' : null;
  if (topic) return `remind ${w} about ${topic} on whatsapp${lang}`;
  const own = r.match(/\bki\s+(.{3,300})$/);
  if (own) return `whatsapp ${w}${lang} saying "${own[1].replace(/["“”]/g, '').trim()}"`;
  return `remind ${w} on whatsapp${lang}`;
}

// Phrases first (order matters: longer before shorter).
const PHRASES = [
  // "unko whatsapp karo" -> "un ko whatsapp karo", read just below
  [new RegExp(`^(un|in|us|is|sab)ko\\s+(?=(?:${LANG_W}\\s+(?:mein|me|main)\\s+)?(?:.{2,60}?\\s+(?:ka|ki|ke)\\s+)?${WA_W})`), '$1 ko '],
  // "rahul ko whatsapp pe plan khatam hone ka reminder bhejo", "priya ko
  // whatsapp karo ki fees baaki hai", "rahul ko hindi mein whatsapp bhejo",
  // "unko whatsapp pe yaad dila do"
  [new RegExp(`^(?:kya\\s+)?(?:(?:aap|ap|tum|jarvis)\\s+)?${NAMEW}\\s+ko\\s+(?:${LANG_W}\\s+(?:mein|me|main)\\s+)?${WA_W}\\s*(?:pe|par|pr|se|mein|me)?\\s+(.*?)(?:\\s+${LANG_W}\\s+(?:mein|me|main))?[?.!]*$`), waHindi],
  [new RegExp(`^(?:kya\\s+)?${NAMEW}\\s+ko\\s+(?:${LANG_W}\\s+(?:mein|me|main)\\s+)?(.{2,60}?\\s+(?:ka|ki|ke)\\s+)${WA_W}\\s+(?:bhejo|bhej do|bhejdo|bhej dena|bhejna|kar do|karo|send karo)(?:\\s+(?:${LANG_W}\\s+(?:mein|me|main)))?[?.!]*$`), (m, who, l1, topic, l2) => waHindi(m, who, l1, topic, l2)],
  // "rahul ko ek message bhejo ki hum uski membership block kar rahe hain",
  // "sab ko message bhejo ki kal gym band hai": the words after "ki" are the
  // owner's own and go as said (the owner's session, 2026-12-13: Jarvis
  // looked for a member called "send ham uski")
  [new RegExp(`^(?:kya\\s+)?(?:(?:aap|ap|tum|jarvis)\\s+)?${NAMEW}\\s+ko\\s+(?:ek\\s+|1\\s+|ye\\s+|yeh\\s+)?(?:message|msg|sandesh|text|note)\\s+(?:bhejo|bhej do|bhejdo|bhej dena|bhejna hai|bhejna|bhejiye|bhej dijiye|send karo|send kar do|send kardo|karo|kar do|kardo)\\s+(?:ki|that|ke)\\s+(.{3,300}?)[.!]*$`), (m, who, words) => {
    const w = /^(?:sab|sabhi|saare|sare|sab members|sabhi members)$/.test(who) ? 'everyone' : WA_WHO[who] || (NOT_NAME.test(who) ? null : who);
    return w ? `message ${w} saying "${words.trim().replace(/["“”]/g, '').replace(/^./, (x) => x.toUpperCase())}"` : m;
  }],
  // "Amit aa gaya hai, attendance laga do", "neha pahunch gayi": the owner at
  // the desk checking someone in ("rahul aaya tha" is the past: left alone)
  [new RegExp(`^(?:(?:jarvis|acha|achha|accha|arre|bhai|sir|dekho|suno)\\s+)*${NAMEW}\\s+(?:aa gaya|aa gayi|aa gaye|aa chuka|aa chuki|aaya hai|aayi hai|aaye hain|pahunch gaya|pahunch gayi|pohoch gaya|pohoch gayi)(?:\\s+(?:hai|hain|he|h))?(?:[,\\s]+(?:(?:uski|uska|iski|iska|unki|unka)\\s+)?(?:attendance|haaziri|hazri|hajri)\\s+(?:laga do|lagao|lagado|laga dena|laga dijiye|lagaiye|mark kar do|mark karo|mark kardo|kar do|daal do|dal do))?[?.!]*$`), (m, who) => (NOT_NAME.test(who) || /\b(?:koi|kya|message|msg|payment|paisa|paise|fees?|sab|log)\b/.test(who) ? m : `${who} is here`)],
  // "Anjali ki attendance laga do" -> "put attendance of anjali"
  [new RegExp(`^${NAMEW}\\s+(?:ki|ka|ke)\\s+(?:attendance|haaziri|hazri|hajri)\\s+(?:laga do|lagao|lagado|laga dena|laga dijiye|lagaiye|mark kar do|mark karo|mark kardo|kar do|daal do|dal do)[?.!]*$`), (m, who) => (NOT_NAME.test(who) || /^(?:aaj|sab|sabhi|in sab|un sab)\b/.test(who) ? m : `put attendance of ${who}`)],
  // "koi message aaya kya", "kisi ka message aaya hai" -> "any new messages"
  [/^(?:kya\s+)?(?:koi|kisi ka|kisi ne|koi naya|naya|koi new|kisi member ka)\s+(?:message|msg|messages|chat|sandesh)\s+(?:aaya|aaye|aayi|bheja|kiya|hai)(?:\s+(?:hai|hain))?(?:\s+kya)?[?.!]*$/, () => 'any new messages'],
  // "jinke paise baaki hai sabko yaad dilao" -> "remind everyone who owes"
  [/^(?:jinke|jinka|jinki|jin logon ke|jin members ke|jin ke)\s+(?:paise|paisa|fees?|payment|dues?)\s+(?:baaki|baki|pending|bacha|bache)(?:\s+(?:hai|hain|he))?\s*,?\s*(?:un\s*(?:sab\s*)?ko|sab\s*ko|sabko|unko|un sabko|sabhi ko)\s+(?:yaad (?:dilao|dila do|dilado|dila dena)|remind (?:karo|kar do|kardo)|reminder (?:bhejo|bhej do)|message (?:bhejo|bhej do))[?.!]*$/, () => 'remind everyone who owes'],
  // "Pooja ne kitna pay kiya hai ab tak" -> "how much has pooja paid"
  [new RegExp(`^${NAMEW}\\s+ne\\s+(?:ab tak\\s+|abhi tak\\s+)?kitna\\s+(?:pay|payment|paisa|paise|fees?)\\s+(?:kiya|diya|diye|kari|bhara|bhari|jama kiya)(?:\\s+(?:hai|h|he))?(?:\\s+(?:ab tak|abhi tak))?[?.!]*$`), (m, who) => (NOT_NAME.test(who) ? m : `how much has ${who} paid`)],
  // "gym mein zyada log kaise laaye" -> "how to bring more people to the gym"
  [/^(?:(?:apne\s+)?gym\s+(?:mein|me|main)\s+)?(?:zyada|jyada|zyaada|aur|more|naye)\s+(?:log|logon ko|members?|clients?|customers?)\s+(?:kaise|kese|kaise kaise)\s+(?:laaye|laayein|laaun|laye|layein|laun|laaen|badhaye|badhayein|badhaun|laaye jaaye|laa sakte hain)(?:\s+(?:gym\s+(?:mein|me|main)))?[?.!]*$/, () => 'how to bring more people to the gym'],
  // "kitne leads join hue" -> "how many leads joined"; "saare leads" -> "all leads"
  // ("rohit ne join kiya hai kya" asks about rohit: left to the rules below)
  [/\bjoin\s+(?:hue|huye|hui|ho gaye|ho gayi|ho gaya)\b/g, () => 'joined'],
  [/\b(?:saare|sare|saari|sari)\s+(?=(?:leads?|enquir\w*|members?|payments?|plans?|trainers?|staff|clients?)\b)/g, () => 'all '],
  [/\b(?:unka|unki|unke)\s+(?=(?:price|prices|rate|rates|daam|fees?|number|numbers|plan|plans)\b)/g, () => 'their '],
  // "kisne pay nahi kiya is mahine", "kaun kaun fees nahi diya" -> "who has not paid (this month)"
  [/^(?:kisne|kis kis ne|kaun kaun|kaun|kon)\s+(?:ne\s+)?(?:abhi tak\s+)?(?:pay|payment|fees?|paise|paisa)\s+nahi\s+(?:kiya|kiye|ki|diya|diye|di|bhara|bhari|bhare|jama kiya)\b(?:\s+(?:hai|hain))?((?:\s+(?:is|iss|es)\s+(?:mahine|month))?)\s*[?.!]*$/, (m, mo) => `who has not paid${mo ? ' this month' : ''}`],
  // "trainers kholo", "payments page khol do" -> "open trainers"
  [/^(.{2,40}?)\s+(?:kholo|khol do|kholdo|kholiye|khol)[?.!]*$/g, (m, what) => `open ${what}`],
  // "rahul ne 2000 cash diye" -> "rahul paid 2000 cash"
  // "rahul ne 2000 diye kya" -> "did rahul pay 2000" (a question: nothing recorded)
  [new RegExp(`^(kya\\s+)?${NAMEW}\\s+ne\\s+(?:rs\\.?\\s*|₹\\s*)?(\\d[\\d,]*)\\s*(?:rs|rupaye|rupees|rupay)?\\s*(?:ka\\s+|ki\\s+)?(?:payment|fees?|paise|paisa)?\\s*(?:kara|kari|kiya|kiye|kar diya|kar di|de diya|de di|diya|diye|bhara|bhari|bhar diya|jama kiya|jama kar diya)(?:\\s+(?:hai|h|he|tha))?(\\s+(?:kya|ki nahi|ya nahi))?\\s*\\??$`), (m, lead, who, amt, tail) => (NOT_NAME.test(who) || (!lead && !tail) ? m : `did ${who} pay ${amt}`)],
  [new RegExp(`\\b${NAMEW}\\s+ne\\s+(.{1,40}?)\\s+${PAID_V}\\b`, 'g'), (m, who, mid) => (NOT_NAME.test(who) || !amountOf(mid) ? m : `${who} paid ${amountOf(mid)} ${methodOf(mid)}`.trim())],
  // "priya se 1500 upi mein mila" / "1500 cash priya se mila" -> "received 1500 upi from priya"
  [new RegExp(`\\b${NAMEW}\\s+se\\s+(.{1,40}?)\\s+${GOT_V}\\b`, 'g'), (m, who, mid) => (NOT_NAME.test(who) || !amountOf(mid) ? m : `received ${amountOf(mid)} ${methodOf(mid)} from ${who}`.replace(/\s+/g, ' '))],
  [new RegExp(`\\b(\\d[\\d,]*(?:\\.\\d+)?)\\s+((?:${METHOD_W}\\s+(?:mein\\s+|me\\s+)?)?)${NAMEW}\\s+se\\s+${GOT_V}\\b`, 'g'), (m, amt, meth, who) => (NOT_NAME.test(who) ? m : `received ${amt} ${methodOf(meth)} from ${who}`.replace(/\s+/g, ' '))],
  // "kabir ko 500 wapas karo" -> "refund 500 to kabir"
  [new RegExp(`\\b${NAMEW}\\s+ko\\s+(.{1,30}?)\\s+(?:wapas|vapas|vaapas|refund)\\s+(?:karo|kar do|kardo|kar dijiye|do|de do|dedo|kar)\\b`, 'g'), (m, who, mid) => (NOT_NAME.test(who) || !amountOf(mid) ? m : `refund ${amountOf(mid)} to ${who}`)],
  // "sab ko remind karo", "sabhi members ko reminder bhejo" -> "remind everyone"
  [/^(?:sab|sabhi|saare|sare|sab ke sab)\s*(?:members?\s+|log\s+|logon\s+)?ko\s+(?:(payment|renewal|fees?)\s+(?:ka\s+|ki\s+)?)?(?:remind (?:karo|kar do|kardo|kar dijiye|kar dena)|(?:reminder|message|msg|whatsapp) (?:bhejo|bhej do|bhejdo|bhej dena|send karo|send kar do)|yaad (?:dilao|dila do))\b[?.!]*$/, (m, kind) => `remind everyone${kind ? ` about ${kind.replace(/s$/, '')}` : ''}`],
  // Hindi puts the member first: "rahul ko remind karo" -> "remind rahul",
  // "priya ko 5 din extend kar do" -> "extend priya 5 din", "kya aap aman
  // ko freeze kar sakte ho" -> "freeze aman". Read word by word, "rahul to
  // remind" names nobody.
  [new RegExp(`^(?:kya\\s+)?(?:(?:aap|ap|tum|tu)\\s+)?${NAMEW}\\s+ko\\s+((?:\\S+\\s+){0,4}?)(${KO_VERB})\\s+(?:kar do|kardo|karo|kar dijiye|kariye|kar dena|karna hai|karna|kar (?:sakte|sakti|sakta) (?:ho|hain|hai)|kar sakoge|kar)\\b(?:\\s+kya)?(.*)$`), (m, who, mid, verb, tail) => (NOT_NAME.test(who) || /^(?:sab|sabko|sabhi|un|in|jin)\\b/.test(who) ? m : `${verb} ${who} ${mid}${tail}`.replace(/\s+/g, ' ').trim())],
  // "rahul ko payment reminder bhejo" -> "send payment reminder to rahul";
  // "neha ko app ka link bhej do" -> "send app link to neha"
  [new RegExp(`^(?:kya\\s+)?(?:(?:aap|ap|tum|tu)\\s+)?${NAMEW}\\s+ko\\s+((?:payment|renewal|fees?|due|dues|birthday|app)\\s+(?:ka\\s+|ki\\s+|ke\\s+)?)?(reminder|message|msg|whatsapp|sms|text|invite|link)\\s+(?:bhejo|bhej do|bhejdo|bhej dena|bhejna hai|bhejna|bhejiye|send karo|send kar do|send kardo|de do|dedo|do)(?:\\s+(?:kar sakte ho|do))?\\b(?:\\s+kya)?[?.!]*$`), (m, who, kind, what) => (NOT_NAME.test(who) || /^(?:sab|sabko|sabhi|un|in|jin)\\b/.test(who) ? m : `send ${kind ? `${kind.trim().split(/\s+/)[0]} ` : ''}${what} to ${who}`)],
  // "rahul ko rohan ke under assign karo", "aman ko neha ke paas do" -> "assign rahul to rohan"
  [new RegExp(`^${NAMEW}\\s+ko\\s+([a-z][a-z'-]*)\\s+(?:ke|ki)\\s+(?:paas|pas|under|saath|sath|andar)\\s+(?:assign karo|assign kar do|assign kardo|assign|daal do|dal do|daalo|do|de do|dedo|bhej do)\\b[?.!]*$`), (m, who, trainer) => (NOT_NAME.test(who) || NOT_NAME.test(trainer) ? m : `assign ${who} to ${trainer}`)],
  // "usko yaad dila do", "unko payment yaad dilao": the one just talked about
  [/^(?:usko|isko|unko|inko|unhe|inhe|use|ise|us ko|is ko|un ko|in ko)\s+(?:(payment|renewal|fees?|dues?)\s+(?:ke baare mein\s+|ka\s+|ki\s+|ke\s+)?)?(?:yaad\s+(?:dilao|dila do|dilado|dilana|dilaiye|dila dena)|remind (?:karo|kar do|kardo)|reminder (?:bhejo|bhej do|bhejdo))\b[?.!]*$/, (m, kind) => `remind ${/^(?:unko|inko|unhe|inhe|un ko|in ko)$/.test(m.split(/\s+/)[0]) || /^(?:un|in) ko/.test(m) ? 'them' : 'him'}${kind ? ` about ${kind.replace(/s$/, '').replace(/^fee$/, 'payment').replace(/^due$/, 'payment')}` : ''}`],
  // "rahul ko payment yaad dilao" -> "send payment reminder to rahul"
  [new RegExp(`^${NAMEW}\\s+ko\\s+(?:(payment|renewal|fees?|dues?)\\s+(?:ke baare mein\\s+|ka\\s+|ki\\s+|ke\\s+)?)?yaad\\s+(?:dilao|dila do|diladona|dilana|dilaiye|dila dena)\\b[?.!]*$`), (m, who, kind) => (NOT_NAME.test(who) || /^(?:sab|sabko|sabhi|un|in|jin)\\b/.test(who) ? m : `send ${kind ? `${kind.replace(/s$/, '').replace(/^fee$/, 'payment').replace(/^due$/, 'payment')} ` : ''}reminder to ${who}`)],
  // (the fields a member question can be about, for the rule just below)
  // A question about one member. "rahul ka number kya hai", "priya ka plan
  // batao" -> "what is rahul's number"; "rahul ka plan kab khatam hoga" ->
  // "when does rahul's membership end"; "aman ne pay kiya?" -> "did aman pay";
  // "rahul ke kitne baaki hai" -> "how much does rahul owe"; "kabir kab aaya
  // tha" -> "when did kabir last come"; "rahul ka trainer kaun hai".
  [new RegExp(`^(?:kya\\s+)?${NAMEW}\\s+(?:ka|ki|ke)\\s+(?:plan|membership|package)\\s+kab\\s+(?:khatam|khtm|khatm|end|expire|over)\\b.*$`), (m, who) => (NOT_NAME.test(who) ? m : `when does ${who}'s membership end`)],
  [new RegExp(`^${NAMEW}\\s+(?:ka|ki|ke)\\s+(trainer|coach)\\s+(?:kaun|kon)\\b.*$`), (m, who, f) => (NOT_NAME.test(who) ? m : `who is ${who}'s ${f}`)],
  // "Kavya ka email aur phone de do", "Kamal ka emergency contact kya hai",
  // "Neetu ke last visit aur birthday kya hai": the first thing asked leads
  [new RegExp(`^(?:batao,?\\s+)?${NAMEW}\\s+(?:ka|ki|ke)\\s+(${MFIELD})(?:\\s*(?:,|aur|and|or|ya)\\s*(?:${MFIELD}))*\\s*(?:kya hai|kya he|kya h|kya|batao|bata do|bata|bataiye|dikhao|dikha do|de do|do|dena|bhejo|chahiye|kab hai|kab tha|kab thi|bolo)?(?:\\s+(?:hai|tha|thi|kya hai))?[?.!]*$`), (m, who, f) => (NOT_NAME.test(who) ? m : /^last visit$/.test(f) ? `when did ${who} last come` : /^(?:end date|expiry date|expiry)$/.test(f) ? `when does ${who}'s membership end` : `what is ${who}'s ${f}`)],
  // "Ravi ke dues paid hai ya nahi?": what he owes
  [new RegExp(`^(?:kya\\s+)?${NAMEW}\\s+(?:ka|ke|ki)\\s+(?:dues|fees|fee|payment|balance)\\s+(?:paid|clear|jama|bhar)\\s*(?:hai|hua|ho gaya|ho gayi|kiya)?(?:\\s+(?:ya nahi|kya|ki nahi|na))*[?.!]*$`), (m, who) => (NOT_NAME.test(who) ? m : `how much does ${who} owe`)],
  [new RegExp(`^${NAMEW}\\s+(?:ka|ki|ke)\\s+(phone number|phone|number|mobile number|mobile|contact number|email id|email|e-mail|plan|trainer|coach|address|birthday|dues|balance|attendance|joining date|expiry date|expiry)\\s*(?:kya hai|kya he|kya h|kya|batao|bata do|bata|bataiye|dikhao|dikha do|do|dena|bhejo|send karo|chahiye)?[?.!]*$`), (m, who, f) => (NOT_NAME.test(who) ? m : `what is ${who}'s ${f}`)],
  [new RegExp(`^(?:kya\\s+)?${NAMEW}\\s+ne\\s+(?:pay|payment|fees?|fee|paise|paisa)\\s+(?:kiya|kiye|kar diya|kar diye|de diya|de diye|diya|diye|bhara|bhari|bhar diya|jama kiya|jama kar diya)((?:\\s+(?:kya|hai|ki nahi|ya nahi))*)((?:\\s+(?:is|iss|es)\\s+(?:mahine|month))?)(?:\\s+(?:kya|hai|ki nahi|ya nahi))*[?.!]*$`), (m, who, q, mo) => (NOT_NAME.test(who) ? m : `did ${who} pay${mo ? ' this month' : ''}`)],
  [new RegExp(`^(?:kya\\s+)?${NAMEW}\\s+ne\\s+(?:is|iss|es)\\s+(?:mahine|month)\\s+(?:pay|payment|fees?|fee|paise|paisa)\\s+(?:kiya|kiye|kar diya|de diya|diya|diye|bhara|bhari|bhar diya|jama kiya)\\b.*$`), (m, who) => (NOT_NAME.test(who) ? m : `did ${who} pay this month`)],
  [new RegExp(`^${NAMEW}\\s+(?:ka|ki|ke)\\s+(?:kitna|kitne|kitni)\\s+(?:paise\\s+|paisa\\s+|rupaye\\s+)?(?:baaki|baki|pending|bacha|bache|due|udhaar|udhar)\\b.*$`), (m, who) => (NOT_NAME.test(who) ? m : `how much does ${who} owe`)],
  [new RegExp(`^${NAMEW}\\s+(?:last\\s+)?kab\\s+(?:last\\s+)?(?:aaya|aayi|aaye|aya|ayi|aye)\\b.*$`), (m, who) => (NOT_NAME.test(who) ? m : `when did ${who} last come`)],
  [new RegExp(`^${NAMEW}\\s+(?:ne\\s+)?kab\\s+(?:join|joined)\\b.*$`), (m, who) => (NOT_NAME.test(who) ? m : `when did ${who} join`)],
  // "rohit ne join kiya hai kya" -> "did rohit join"; "aman aaj aaya kya" -> "did aman come today"
  [new RegExp(`^(?:kya\\s+)?${NAMEW}\\s+ne\\s+(?:join|gym join)\\s+(?:kiya|kar liya|kar li|kiya tha)(?:\\s+(?:hai|tha|kya|ki nahi|ya nahi))*[?.!]*$`), (m, who) => (NOT_NAME.test(who) ? m : `did ${who} join`)],
  [new RegExp(`^(?:kya\\s+)?${NAMEW}\\s+(aaj|kal)\\s+(?:aaya|aayi|aaye|aya|ayi|aye)(?:\\s+(?:tha|thi|hai|kya|ki nahi|ya nahi))*[?.!]*$`), (m, who, d) => (NOT_NAME.test(who) ? m : `did ${who} come ${d === 'aaj' ? 'today' : 'yesterday'}`)],
  // "Kiran Rao ne 1800 payment kara hai UPI se", "aman ne 2000 cash mein
  // jama kiya" -> "received 1800 upi from kiran rao" (a question ends in kya: not here)
  [new RegExp(`^${NAMEW}\\s+ne\\s+(?:rs\\.?\\s*|₹\\s*)?(\\d[\\d,]*)\\s*(?:rs|rupaye|rupees|rupay)?\\s*(?:(${METHOD_W})\\s+(?:se|mein|me)\\s+)?(?:ka\\s+|ki\\s+)?(?:payment|fees?|paise|paisa)?\\s*(?:kara|kari|kiya|kiye|kar diya|kar di|de diya|de di|diya|diye|bhara|bhari|bhar diya|jama kiya|jama kar diya)(?:\\s+(?:hai|h|he|tha))?(?:\\s+(${METHOD_W})\\s+(?:se|mein|me))?\\s*[.!]*$`), (m, who, amt, m1, m2) => (NOT_NAME.test(who) ? m : `received ${amt} ${methodOf(m1 || m2 || '')} from ${who}`.replace(/\s+/g, ' '))],
  // "sneha ko kitni balance hai" -> "how much does sneha owe"
  [new RegExp(`^${NAMEW}\\s+(?:ka|ki|ke|ko|pe|par)\\s+(?:kitna|kitne|kitni)\\s+(?:balance|baaki|baki|due|dues|pending|udhaar|udhar)\\b.*$`), (m, who) => (NOT_NAME.test(who) ? m : `how much does ${who} owe`)],
  // "neha ka last visit kya tha" -> "when did neha last come"
  [new RegExp(`^${NAMEW}\\s+(?:ka|ki|ke)\\s+(?:last|aakhri|akhri)\\s+(?:visit|attendance|check-?in|entry)\\s*(?:kya|kab)?\\s*(?:tha|thi|hai|hua)?\\s*(?:batao|bata do)?[?.!]*$`), (m, who) => (NOT_NAME.test(who) ? m : `when did ${who} last come`)],
  // "aman ka end date kya hai" -> "when does aman's membership end"
  [new RegExp(`^${NAMEW}\\s+(?:ka|ki|ke)\\s+(?:end date|end|last date|renewal date|khatam hone ki date|expiry date)\\s*(?:kya|kab)?\\s*(?:hai|he|h)?\\s*(?:batao|bata do)?[?.!]*$`), (m, who) => (NOT_NAME.test(who) ? m : `when does ${who}'s membership end`)],
  // "sneha par ek note dal do ki woh morning me aaye", "neha ke liye note: ..." -> "add a note to sneha: ..."
  [new RegExp(`^${NAMEW}\\s+(?:par|pe|ke liye|ke profile (?:par|pe|mein|me))\\s+(?:ek\\s+)?note\\s*(?:dal do|daal do|dalo|daalo|likh do|likho|add karo|add kar do|bana do|kar do|daal)?\\s*(?:ki|ke|:|-)\\s*(.+)$`), (m, who, text) => (NOT_NAME.test(who) ? m : `add a note to ${who}: ${text}`)],
  // "aaj kisne payment nahi kiya" -> "who has not paid today"
  [/\b(?:kisne|kis ne|kaun|kon|kin logo ne|kinhone|kin ne)\s+(?:abhi tak\s+|ab tak\s+)?(?:payment|fees?|fee|paise)\s+nahi\s+(?:kiya|kiye|di|diya|diye|bhara|bhari|jama kiya|kari)\b/g, () => 'who has not paid'],
  // "koi new member aaj aaya hai?", "is hafte kitne naye log jude" -> "new members today"
  [/^(?:kya\s+)?(aaj|is hafte|iss hafte|is mahine|iss mahine)?\s*(?:koi\s+|kitne\s+)?(?:new|naya|naye|nayi)\s+(?:members?|log|admissions?|joinee|joinees)\s+(aaj|is hafte|iss hafte|is mahine|iss mahine)?\s*(?:aaya|aaye|aayi|aaye hain|jude|juda|judi|joined|join kiye|join kiya|hue|hua)\b.*$/, (m, a, b) => `new members ${({ aaj: 'today', 'is hafte': 'this week', 'iss hafte': 'this week', 'is mahine': 'this month', 'iss mahine': 'this month' })[a || b] || 'this month'}`],
  // "priya ka phone number badal ke 98765... kar do" -> "change priya phone number to 98765..."
  [/\b(.+?)\s+(?:badal|badlo|change)\s*(?:ke|kar|karke|kar ke|karkе)\s+(\S+)\s+(?:kar do|karo|kardo|kar dijiye|kar)\b/g, (m, what, to) => `change ${what} to ${to}`],
  [/\b(?:aaj|aj)\s+(?:ka|ke)\s+(?:kaam|kam|kaam kaaj|tasks?)\b/g, () => "today's tasks"],
  // "2 hafte se nahi aaye" -> "have not visited in 2 weeks"
  // "2 hafte se nahi aaye" -> "have not visited in 2 weeks"
  [/\b(\d+|ek|do|teen|char|paanch|das|pandrah|bees|tees)\s+(din|dino|hafte|hafton|hafta|mahine|mahina|mahino)\s+se\s+nahi\s+(?:aaye|aaya|aayi|aa rahe|aa raha|aa rahi|aate|aata|aati|aaye hai|aaye hain)\b/g, (m, n, u) => `have not visited in ${num(n)} ${unit(u)}`],
  [/\bnahi\s+(?:aaye|aaya|aayi|aa rahe|aate)\b/g, () => 'have not visited'],
  [/\bdo\s+(?=(?:din|dino|hafte|hafta|mahine|mahina|saal|days?|weeks?|months?|years?)\b)/g, () => '2 '],
  [/\b(?:iss|is|es|isi)\s+(?:mahine|mahina)\b/g, () => 'this month'],
  [/\b(?:iss|is|es|isi)\s+(?:hafte|hafta)\b/g, () => 'this week'],
  [/\b(?:pichle|pichhle|picchle|last)\s+(?:mahine|mahina)\b/g, () => 'last month'],
  [/\b(?:pichle|pichhle|picchle|last)\s+(?:hafte|hafta)\b/g, () => 'last week'],
  [/\b(?:agle|next)\s+(?:hafte|hafta)\b/g, () => 'next week'],
  // "paise kitne atke hue hain", "kitna paisa fansa hai": money stuck in dues
  [/^.*\b(?:paise?|paisa|paison|fees?|payment)\b.*\b(?:atk\w*|fans\w*|phans\w*|ruk[ae]? hu[ae]|baaki pad\w*)\b.*$/g, () => 'how much money is stuck in dues'],
  // "kaun log aana kam kar rahe hain", "kaun kam aa raha hai"
  [/^.*\bkaun\b.*\b(?:aana kam|kam aa (?:raha|rahe|rahi)|kam aate|aana band|aana chhod)\w*\b.*$/g, () => 'which members are coming less than before'],
  // "aaj ka pura haal batao", "aaj ki report do"
  [/^(?:jarvis\s+)?aaj\s+(?:ka|ki)\s+(?:pura\s+|poora\s+|sara\s+|saara\s+)?(?:haal|hal|report|update|status|scene)\b.*$/g, () => 'give me a full rundown of today'],
  // "kis trainer ke paas sabse zyada clients hain" -> "... the most clients"
  [/\bsabse\s+(?:zyada|jyada|zyaada|jada|zada|adhik|jaada)\b/g, () => 'the most'],
  [/\bsabse\s+(?:kam|kum)\b/g, () => 'the fewest'],
  [/\b(?:kitne|kitni|kitna)\s+log\b/g, () => 'how many people'],
  [/\bsab\s+log\b/g, () => 'everyone'],
  [/\b(?:kitna|kitni|kitne)\s+(?:paisa|paise|kamai|kamaai|collection|revenue)\b/g, () => 'how much revenue'],
  [/\b(?:kamai|kamaai|collection)\s+(?:kitni|kitna|kitne)\b/g, () => 'how much revenue'],
  [/\b(?:paise|paisa|fees?|payment)\s+(?:baaki|baki|pending|bacha|bache)\b|\b(?:baaki|baki)\s+(?:paise|paisa|payment|fees?)\b|\budhaar\b|\budhar\b/g, () => 'pending payments'],
  [/\b(?:kal)\s+(?:kitne|kaun|kon|kisne)?\s*(?:aaye|aaya|aayi|aate)\b/g, (m) => m.replace(/\bkal\b/, 'yesterday')],
  [/\bkal\s+(?:hua|hui|tha|thi|the|gaya|gaye)\b/g, (m) => m.replace(/\bkal\b/, 'yesterday')],
  [/\b(?:band|bandh)\s+(?:kar do|kardo|karo|kar dijiye|karna)\b/g, () => 'cancel'],
  [/\b(?:add|renew|freeze|cancel|check in|record|refund|extend|assign|update|change|remind|send|delete|remove)\s+(?:kar do|kardo|karo|kar dijiye|kariye|karna|kar)\b/g, (m) => m.split(/\s+(?:kar|karo|kardo)/)[0]],
  [/\b(?:report|list|summary|details|update)\s+(?:do|dedo|de do|dikhao|batao|bhejo)\b/g, (m) => `show ${m.split(/\s+/)[0]}`],
  [/\b(?:badal do|badlo|change karo|badal dijiye)\b/g, () => 'change'],
  [/\b(?:ke liye|ki liye)\b/g, () => 'for'],
  [/\bse\s+(?:mila|mile|aaya|aaye|liya|liye)\b/g, () => 'received from'],
  [/\b(?:kya|kia)\s+(?:haal|hal)\b/g, () => 'how is'],
  [/\b(?:kaun|kon)\s+(?:kaun|kon)\b/g, () => 'who'],
];

export const WORDS = {
  // questions and people
  kitne: 'how many', kitni: 'how many', kitna: 'how much', kaun: 'who', kon: 'who', kisne: 'who', kiske: 'whose', kiska: 'whose', kiski: 'whose',
  jinka: 'whose', jinki: 'whose', jinke: 'whose', jo: 'who', kab: 'when', kya: 'what', kyun: 'why', kyon: 'why', kaise: 'how', kahan: 'where',
  sab: 'all', sabhi: 'all', sabko: 'everyone', log: null, logo: 'people', logon: 'people', sadasya: 'members', grahak: 'members',
  // time
  aaj: 'today', aj: 'today', mujhe: 'me', humein: 'us', hume: 'us', kaam: 'tasks', nakad: 'cash', nakd: 'cash', naqad: 'cash', aae: 'came', aaen: 'came', khatm: 'ending', parso: 'day after tomorrow', abhi: 'now', subah: 'morning', shaam: 'evening', raat: 'night',
  hafte: 'week', hafta: 'week', hafton: 'weeks', mahine: 'months', mahina: 'month', mahino: 'months', saal: 'year', din: 'days', dino: 'days',
  // things
  paisa: 'money', paise: 'money', kamai: 'revenue', kamaai: 'revenue', baaki: 'pending', baki: 'pending', bakaya: 'dues',
  naya: 'new', naye: 'new', nayi: 'new', purana: 'old', purane: 'old',
  // verbs
  dikhao: 'show', dikha: 'show', dikhado: 'show', batao: 'tell me', bata: 'tell me', bhejo: 'send', bhej: 'send', bhejdo: 'send',
  jama: 'paid', diya: 'paid', diye: 'paid', aaye: 'came', aaya: 'came', aayi: 'came', aate: 'come', gaye: 'went', gaya: 'went',
  khatam: 'ending', khtm: 'ending', roko: 'freeze', rok: 'freeze', chalu: 'resume', shuru: 'start', wapas: 'back', vapas: 'back',
  hatao: 'remove', kholo: 'open', jodo: 'add', daalo: 'add', dalo: 'add', badhao: 'extend', badha: 'extend', badlo: 'change',
  // fillers: dropped
  hai: '', hain: '', ho: '', tha: '', thi: '', ka: '', ki: '', ke: '', ko: 'to', mein: 'in', mai: '', main: null, ne: '', se: '', aur: 'and', liye: 'for', chahiye: '', hu: '', hoon: '',
  karo: '', kardo: '', karte: '', karta: '', karti: '', hota: '', hote: '', hoga: '', hogi: '', honge: '', hua: '', hui: '', raha: '', rahe: '', rahi: '', iss: 'this', pichle: 'last', agle: 'next', kijiye: '', kariye: '', karna: '', karni: '', karne: '', zara: '', jara: '', bhai: '', ji: '', yaar: '', na: '', toh: '',
  wala: '', wale: '', wali: '',
  // numbers
  ek: '1', teen: '3', char: '4', chaar: '4', paanch: '5', panch: '5', chhe: '6', saat: '7', aath: '8', nau: '9', das: '10', pandrah: '15', bees: '20', tees: '30',
  // texting shorthand
  hw: 'how', r: 'are', u: 'you', ur: 'your', ppl: 'people', pls: 'please', plz: 'please', rn: 'right now', wat: 'what', wht: 'what',
  whos: 'who is', thx: 'thanks', msg: 'message', msgs: 'messages', mem: 'members', mems: 'members', membrs: 'members', pymt: 'payment', pmt: 'payment',
  amt: 'amount', yday: 'yesterday', tmrw: 'tomorrow', tmr: 'tomorrow', tomo: 'tomorrow', '2day': 'today', wk: 'week', mnth: 'month', b4: 'before',
  gonna: 'going to', wanna: 'want to', gimme: 'give me', lemme: 'let me',
};

const num = (n) => ({ ek: '1', do: '2', teen: '3', char: '4', paanch: '5', das: '10', pandrah: '15', bees: '20', tees: '30' }[n] || n);
const unit = (u) => (/^(din|dino)$/.test(u) ? 'days' : /^haft/.test(u) ? 'weeks' : 'months');

/** A second, plain-English reading of a Hinglish or texted request (or the same text). */
export function normalizeHinglish(text) {
  let t = devanagariToLatin(String(text || '')).toLowerCase().replace(/[’‘]/g, "'");
  t = t.replace(AMOUNT_RE, hindiAmount);
  // WhatsApp, reminder and message as Devanagari spells them
  t = t.replace(/\b[vw]h?(?:aa|a|o|au)ts[aeiy]{0,4}p\b/g, 'whatsapp').replace(/\bri?maa?i?nd\b/g, 'remind').replace(/\bri?maa?i?ndar\b/g, 'reminder').replace(/\bmai?s(?:e|ej|ij)\b/g, 'message');
  // The owner's own words for a message (in quotes) stay as they said them:
  // set aside as soon as a phrase quotes them, so no later phrase or word
  // rewrites them ("uski fees baaki hai" must not become "pending payments")
  const kept = [];
  const keep = () => { t = t.replace(/ saying "([^"\u0000][^"]*)"/g, (m, words) => { kept.push(words); return ` saying "\u0000${kept.length - 1}"`; }); };
  for (const [re, fn] of PHRASES) { t = t.replace(re, fn); keep(); }
  // "Rahul ka membership ek mahine ke liye extend kar do": Hindi puts the
  // verb last. Only with these verbs is "X ka membership" reordered to
  // "extend X's membership ..." ("X ki attendance laga do" stays as it was)
  t = t.replace(/^(?:please\s+)?([a-z][\w'-]*(?: [a-z][\w'-]*)?) (?:ka|ki|ke) (membership|plan|package|subscription)\s+(.*?)\s*\b(extend|renew|freeze|unfreeze|cancel|pause|resume)\b(?:\s+(?:kar|karo|kardo|kar do|karna|kar dena|kijiye|karein))?(?:\s+(?:do|dena|na|please|yaar))*[.!]?\s*$/,
    (m, who, what, rest, verb) => (/^(?:sab|sabhi|in|un|is|us|mera|meri|mere|apna|apni|gym|kis|kaun|kon|kya)$/.test(who) ? m : `${verb} ${who}'s ${what}${rest ? ` ${rest}` : ''}`));
  keep();
  // "usko 3 mahine ke liye renew kar do": the same, for him or them
  t = t.replace(/^(?:please\s+)?(usko|isko|unko|inko|unhe|inhe|ise|usse|isse)\s+(.*?)\s*\b(renew|extend|freeze|unfreeze|check in|checkin|deactivate|activate|remind|message|whatsapp)\b(?:\s+(?:kar|karo|kardo|kar do|karna|kar dena|kijiye|karein))?(?:\s+(?:do|dena|na|please|yaar))*[.!]?\s*$/,
    (m, who, rest, verb) => `${verb === 'checkin' ? 'check in' : verb} ${/^(?:un|in)/.test(who) ? 'them' : 'him'}${rest ? ` ${rest.replace(/^(\S+)\s+(mahine|mahina|mahino|din|dino|hafte|hafta|saal)\s+(?:ke|ki)\s+liye$/, 'for $1 $2')}` : ''}`);
  keep();
  // "kal" alone: tomorrow, unless the sentence is in the past
  t = t.replace(/\bkal\b/g, () => (/\b(aaye|aaya|aayi|hua|hui|tha|thi|gaya|gaye|kiya|diya|mila)\b/.test(t) ? 'yesterday' : 'tomorrow'));
  t = t.split(/\s+/).map((w) => {
    const bare = w.replace(/[.,!?]+$/, '');
    const tail = w.slice(bare.length);
    if (!Object.prototype.hasOwnProperty.call(WORDS, bare)) return w;
    const to = WORDS[bare];
    if (to === null) return w;
    return to ? to + tail : tail;
  }).join(' ');
  t = t.replace(/"\u0000(\d+)"/g, (m, k) => `"${kept[Number(k)]}"`);
  return t.replace(/\s+([.,!?])/g, '$1').replace(/\s+/g, ' ').trim();
}

/** Does this read as Hinglish or texting shorthand at all? (cheap pre-check) */
export function looksHinglish(text) {
  if (hasDevanagari(text)) return true;
  const t = String(text || '').toLowerCase();
  AMOUNT_RE.lastIndex = 0;
  if (AMOUNT_RE.test(t)) return true;
  let hits = 0;
  for (const w of t.split(/[^a-z0-9']+/)) if (w && Object.prototype.hasOwnProperty.call(WORDS, w) && WORDS[w] !== null) hits += 1;
  return hits > 0 || PHRASES.some(([re]) => { re.lastIndex = 0; return re.test(t); });
}
