/**
 * Gym-level settings as owners say them: opening hours ("6 am to 10 pm",
 * "subah 6 se raat 10 baje tak") and the gym's own details ("change the
 * gym phone number to 98…", "our address is 12 MG Road").
 */

const NIGHT = /\b(?:pm|p\.m\.?|evening|night|raat|shaam|sham)\b/;
const MORNING = /\b(?:am|a\.m\.?|morning|subah|savere)\b/;

/** One time as said -> minutes after midnight, and whether am/pm was clear. */
function readTime(s) {
  const m = s.match(/\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.?|p\.m\.?|baje|o'?clock|hrs|hours)?\b/i);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] || 0);
  if (h > 23 || min > 59) return null;
  const ctx = s.toLowerCase();
  let clear = h > 12 || h === 0 || !!m[2] && h >= 13;
  if (/^p/i.test(m[3] || '') || (!/^a/i.test(m[3] || '') && NIGHT.test(ctx))) { if (h < 12) h += 12; clear = true; }
  else if (/^a/i.test(m[3] || '') || MORNING.test(ctx)) { if (h === 12) h = 0; clear = true; }
  return { min: h * 60 + min, clear };
}

const hhmm = (min) => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/** "6 am to 10 pm" -> { open: '06:00', close: '22:00' }; one side may be missing. */
export function parseHours(text) {
  const t = String(text || '').toLowerCase().replace(/(\d)\s*:\s*(\d)/g, '$1:$2');
  // the two sides: "from A to B", "A - B", "A se B tak", "open at A, close at B"
  let a = null;
  let b = null;
  // "open at 6", "opening time 5:30", "6 baje khulega" -- not "opening hours 7 to 9"
  const openAt = t.match(/\b(?:opens?\s+(?:at|from|by)|opening time(?:\s+(?:is|to|at))?|start(?:s|ing)?\s+(?:at|from))\s+([^,;]*?\d[^,;]*?)(?=,|;|\band\b|\bclos|\bband\b|$)/);
  const closeAt = t.match(/\b(?:closes?\s+(?:at|by)|closing time(?:\s+(?:is|to|at))?|shuts?\s+(?:at|by))\s+([^,;]*?\d[^,;]*?)(?=,|;|\band\b|\bopen|\bkhul|$)/);
  if (openAt) a = readTime(openAt[1]);
  if (closeAt) b = readTime(closeAt[1]);
  // "6 baje khulega, raat 10 baje band hoga"
  const khul = t.match(/((?:subah|raat|shaam)?\s*\d{1,2}(?::\d{2})?)\s*baje\s+khul/);
  const band = t.match(/((?:subah|raat|shaam)?\s*\d{1,2}(?::\d{2})?)\s*baje\s+band/);
  if (!a && khul) a = readTime(khul[1]);
  if (!b && band) b = readTime(band[1]);
  if (!a && !b) {
    const span = t.match(/(\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.?|p\.m\.?|baje)?(?:\s+(?:in the |at )?(?:morning|evening|night|subah|raat|shaam))?)\s*(?:to|till|until|-|–|se|and)\s*(?:(?:in the )?(?:morning|evening|night|subah|raat|shaam)\s+)?(\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.?|p\.m\.?|baje)?(?:\s+(?:in the |at )?(?:morning|evening|night|subah|raat|shaam))?)/);
    if (span) {
      // "subah 6 se raat 10": a time word said before the number belongs to it
      const before = t.slice(0, span.index).split(/\s+/).slice(-2).join(' ');
      const mid = t.slice(span.index, span.index + span[0].length).replace(span[2], '');
      a = readTime(`${MORNING.test(before) ? 'morning ' : ''}${span[1]}`);
      b = readTime(`${/(?:raat|shaam|night|evening)\s*$/.test(mid) ? 'night ' : ''}${span[2]}`);
    }
  }
  // a bare "6 to 10": a gym opens in the morning and closes at night
  if (b && !b.clear && b.min < 12 * 60) b = { min: b.min + 12 * 60, clear: true };
  return { open: a ? hhmm(a.min) : null, close: b ? hhmm(b.min) : null };
}

/** "22:00" -> "10 pm", "05:30" -> "5:30 am". */
export function sayTime(v) {
  if (!v || !/^\d{2}:\d{2}$/.test(v)) return v || '';
  const [h, m] = v.split(':').map(Number);
  const hh = h % 12 || 12;
  return `${hh}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'am' : 'pm'}`;
}

/* The gym's own details, on Settings > Gym details. */
export const GYM_FIELDS = {
  brand_name: { label: 'gym name', words: /\b(?:gym(?:'s)?|my|our)\s+name\b|\bname of (?:the|my|our) gym\b|\brename (?:the |my |our )?gym\b/, max: 40 },
  tagline: { label: 'tagline', words: /\b(?:tag ?line|slogan|motto)\b/, max: 80 },
  contact_phone: { label: 'gym phone number', words: /\bgym(?:'s)?\s+(?:phone|mobile|contact|whatsapp)(?:\s+number)?\b|\bgym(?:'s)?\s+number\b|\b(?:phone|contact)\s+number\s+of\s+(?:the|my|our)\s+gym\b/, max: 20 },
  contact_email: { label: 'gym email', words: /\bgym(?:'s)?\s+(?:e-?mail|mail(?: id)?)\b|\be-?mail\s+of\s+(?:the|my|our)\s+gym\b/, max: 120 },
  address: { label: 'gym address', words: /\bgym(?:'s)?\s+(?:address|location)\b|\b(?:address|location)\s+of\s+(?:the|my|our)\s+gym\b|\bour\s+(?:address|location)\b|\bmy\s+(?:gym\s+)?address\b/, max: 300 },
  city: { label: 'city', words: /\bgym(?:'s)?\s+city\b|\b(?:our|my)\s+city\b/, max: 80 },
  website: { label: 'website', words: /\b(?:web ?site|web page)\b/, max: 200 },
  instagram_url: { label: 'Instagram', words: /\b(?:instagram|insta)(?:\s+(?:page|handle|link|id|account))?\b/, max: 200 },
  crowd_capacity: { label: 'capacity', words: /\b(?:capacity|max(?:imum)? (?:people|members|crowd)|how many people (?:the gym|it) (?:can )?(?:hold|fit))\b/, max: 6 },
};

/** "change the gym phone number to 98…" -> { field, value } (value may be null). */
export function parseGymField(t, o) {
  const field = Object.keys(GYM_FIELDS).find((k) => GYM_FIELDS[k].words.test(t));
  if (!field) return null;
  // the new value: whatever follows "to" / "is" / "as" after the field words
  const at = o.search(GYM_FIELDS[field].words);
  const tail = at >= 0 ? o.slice(at).replace(GYM_FIELDS[field].words, '') : o;
  const m = tail.match(/^\s*(?:number\s+)?(?:to|is|as|should be|will be|=|:|ko|se)\s+(.+?)\s*(?:kar\s*do|karo|please)?[.!]*$/i);
  let value = m ? m[1].trim().replace(/^["“']|["”']$/g, '') : null;
  if (value && field === 'contact_phone') { const d = value.replace(/[^\d+]/g, ''); value = d.length >= 8 ? d : null; }
  if (value && field === 'crowd_capacity') { const n = Number((value.match(/\d+/) || [])[0]); value = n >= 1 && n <= 20000 ? n : null; }
  if (value && field === 'contact_email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) value = null;
  if (typeof value === 'string' && value.length > GYM_FIELDS[field].max) value = value.slice(0, GYM_FIELDS[field].max);
  return { field, value: value === '' ? null : value };
}
