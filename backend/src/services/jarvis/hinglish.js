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

// Phrases first (order matters: longer before shorter).
const PHRASES = [
  // "2 hafte se nahi aaye" -> "have not visited in 2 weeks"
  [/\b(\d+|ek|do|teen|char|paanch|das|pandrah|bees|tees)\s+(din|dino|hafte|hafton|hafta|mahine|mahina|mahino)\s+se\s+nahi\s+(?:aaye|aaya|aayi|aa rahe|aa raha|aa rahi|aate|aata|aati|aaye hai|aaye hain)\b/g, (m, n, u) => `have not visited in ${num(n)} ${unit(u)}`],
  [/\bnahi\s+(?:aaye|aaya|aayi|aa rahe|aate)\b/g, () => 'have not visited'],
  [/\b(?:iss|is|es|isi)\s+(?:mahine|mahina)\b/g, () => 'this month'],
  [/\b(?:iss|is|es|isi)\s+(?:hafte|hafta)\b/g, () => 'this week'],
  [/\b(?:pichle|pichhle|picchle|last)\s+(?:mahine|mahina)\b/g, () => 'last month'],
  [/\b(?:pichle|pichhle|picchle|last)\s+(?:hafte|hafta)\b/g, () => 'last week'],
  [/\b(?:agle|next)\s+(?:hafte|hafta)\b/g, () => 'next week'],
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

const WORDS = {
  // questions and people
  kitne: 'how many', kitni: 'how many', kitna: 'how much', kaun: 'who', kon: 'who', kisne: 'who', kiske: 'whose', kiska: 'whose', kiski: 'whose',
  jinka: 'whose', jinki: 'whose', jinke: 'whose', jo: 'who', kab: 'when', kya: 'what', kyun: 'why', kyon: 'why', kaise: 'how', kahan: 'where',
  sab: 'all', sabhi: 'all', sabko: 'everyone', log: null, logo: 'people', logon: 'people', sadasya: 'members', grahak: 'members',
  // time
  aaj: 'today', aj: 'today', parso: 'day after tomorrow', abhi: 'now', subah: 'morning', shaam: 'evening', raat: 'night',
  hafte: 'week', hafta: 'week', hafton: 'weeks', mahine: 'months', mahina: 'month', mahino: 'months', saal: 'year', din: 'days', dino: 'days',
  // things
  paisa: 'money', paise: 'money', kamai: 'revenue', kamaai: 'revenue', baaki: 'pending', baki: 'pending', bakaya: 'dues',
  naya: 'new', naye: 'new', nayi: 'new', purana: 'old', purane: 'old',
  // verbs
  dikhao: 'show', dikha: 'show', dikhado: 'show', batao: 'tell me', bata: 'tell me', bhejo: 'send', bhej: 'send', bhejdo: 'send',
  jama: 'paid', diya: 'paid', diye: 'paid', aaye: 'came', aaya: 'came', aayi: 'came', aate: 'come', gaye: 'went', gaya: 'went',
  khatam: 'ending', khtm: 'ending', roko: 'freeze', rok: 'freeze', chalu: 'resume', shuru: 'start', wapas: 'back', vapas: 'back',
  hatao: 'remove', jodo: 'add', daalo: 'add', dalo: 'add', badhao: 'extend', badha: 'extend', badlo: 'change',
  // fillers: dropped
  hai: '', hain: '', ho: '', tha: '', thi: '', ka: '', ki: '', ke: '', ko: 'to', mein: 'in', mai: '', main: null, ne: '', se: '', aur: 'and', liye: 'for', chahiye: '', hu: '', hoon: '',
  karo: '', kardo: '', hua: '', hui: '', raha: '', rahe: '', rahi: '', iss: 'this', pichle: 'last', agle: 'next', kijiye: '', kariye: '', karna: '', karni: '', karne: '', zara: '', jara: '', bhai: '', ji: '', yaar: '', na: '', toh: '',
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
  let t = String(text || '').toLowerCase().replace(/[’‘]/g, "'");
  for (const [re, fn] of PHRASES) t = t.replace(re, fn);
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
  return t.replace(/\s+([.,!?])/g, '$1').replace(/\s+/g, ' ').trim();
}

/** Does this read as Hinglish or texting shorthand at all? (cheap pre-check) */
export function looksHinglish(text) {
  const t = String(text || '').toLowerCase();
  let hits = 0;
  for (const w of t.split(/[^a-z0-9']+/)) if (w && Object.prototype.hasOwnProperty.call(WORDS, w) && WORDS[w] !== null) hits += 1;
  return hits > 0 || PHRASES.some(([re]) => { re.lastIndex = 0; return re.test(t); });
}
