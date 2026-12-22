// ============================================================
// OWNER ASSISTANT — deterministic intent router.
//
// The questions an owner actually asks are few and repetitive: who is
// due, who hasn't paid, how much came in, who stopped coming. Those are
// answered here with a regex and a database query -- instantly, for free,
// and with no AI provider configured at all (the default on this
// codebase, see aiProvider.js's zero-cost policy). A language model is
// only reached for phrasings this file does not recognise.
//
// Hinglish is first-class, not an afterthought: "kiska fees baaki hai",
// "aaj kitna collection hua", "kaun nahi aa raha" are how many owners
// will type. Matching is on lower-cased text with word-ish boundaries;
// order matters (a reminder request mentions "dues" too, and must be
// routed as a reminder, not as a question about dues).
//
// Returns { tool, args } or null. Pure -- no database, no I/O -- so
// every phrasing is unit-testable (test/ownerAssistant.test.js).
// ============================================================

const has = (t, re) => re.test(t);

const RE = {
  remind: /\b(remind|reminders?|nudge|notify|follow ?up|send\b.{0,30}\b(reminder|message|note|msg)|message (them|all|everyone|these|those)|yaad dila\w*|reminder bhej\w*|msg bhej\w*)\b/,
  dues: /\b(pending|unpaid|not paid|haven'?t paid|hasn'?t paid|didn'?t pay|owe[sd]?|owing|outstanding|dues|baa?ki|bakaya|udhaa?r|payment due|fees? due|due fees?|fees? (pending|baa?ki))\b/,
  lapsed: /\b(didn'?t renew|did not renew|not renewed|haven'?t renewed|lapsed|churn\w*|lost members?|who left|members? left|quit|chhod\w*|stopped paying|expired)\b/,
  inactive: /\b(not coming|stopped coming|stop coming|haven'?t (come|been|visited)|hasn'?t (come|been|visited)|not visited|not been in|absent|inactive|irregular|skipping|ghost\w*|nahi? aa\w*|nahi? aate|gayab|missing)\b/,
  expiring: /\b(expir\w*|renew\w*|ending|ends?|due|khatam|plan end\w*)\b/,
  collections: /\b(collect\w*|revenue|income|earn\w*|sales|kitna (aaya|aya|paisa|collection)|kitne paise|paisa|paise|hisaa?b|money|received|cash ?flow|turnover|how much (did we|have we) (make|made|get|got))\b/,
  joins: /\b(new (members?|joinee?s|joinings?|admissions?|signups?)|joined|joining|sign ?ups?|admissions?|naye? (member|log))\b/,
  atRisk: /\b(at[- ]risk|drift\w*|falling off|off track|struggling|need(s|ing)? attention|losing motivation)\b/,
  trainers: /\b(trainers?|coach(es)?|staff)\b/,
  today: /\b(today|aaj|right now|so far)\b/,
  overview: /\b(summary|overview|snapshot|how('?s| is| was) (the |my )?(gym|business|day)|status|kaisa|kya haal|update)\b/,
  find: /\b(?:find|search|look ?up|details? (?:of|for|about)|tell me about|show me|who is|info (?:on|about)|status of)\s+(.+)/,
};

const PRONOUNS = new Set(['them', 'all', 'everyone', 'everybody', 'members', 'people', 'those', 'these', 'him', 'her', 'the', 'a', 'my', 'our']);

/** A period keyword, for collections/joins. Null when none is named. */
export function parsePeriod(t) {
  if (/\b(today|aaj)\b/.test(t)) return 'today';
  if (/\byesterday\b/.test(t)) return 'yesterday';
  if (/\b(last|previous|pichh?le|pichhla) (week|hafte|hafta)\b/.test(t)) return 'last_week';
  if (/\b(this|is) (week|hafte|hafta)\b|\bweek so far\b/.test(t)) return 'this_week';
  if (/\b(last|previous|pichh?le|pichhla) (month|mahine|mahina)\b/.test(t)) return 'last_month';
  if (/\b(last|past) 30 days\b/.test(t)) return 'last_30_days';
  if (/\b(last|past) 7 days\b/.test(t)) return 'last_7_days';
  if (/\b(this|is) (year|saal)\b/.test(t)) return 'this_year';
  if (/\b(this|is) (month|mahine|mahina)\b|\bmonth so far\b/.test(t)) return 'this_month';
  return null;
}

/** Days AHEAD for "expiring". Null when the text names no window. */
export function parseDaysAhead(t, today) {
  const m = t.match(/\b(?:next|in|within|agle|coming)\s+(\d{1,3})\s*(?:days?|din)\b/);
  if (m) return Number(m[1]);
  if (/\b(today|aaj)\b/.test(t)) return 0;
  if (/\b(tomorrow|kal)\b/.test(t)) return 1;
  if (/\b(next|agle|coming) (week|hafte)\b/.test(t)) return 14;
  if (/\b(next|agle|coming) (month|mahine)\b/.test(t)) return 60;
  if (/\b(this|is) (month|mahine)\b/.test(t) && today) {
    const d = new Date(`${today}T00:00:00Z`);
    const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
    return Math.round((end - d) / 86400000);
  }
  if (/\b(this|is) (week|hafte)\b|\bweek\b/.test(t)) return 7;
  return null;
}

/** Days BACK, for "inactive"/"lapsed": "3 weeks", "a month", "20 days". */
export function parseDaysBack(t) {
  const d = t.match(/\b(\d{1,3})\s*(?:days?|din)\b/);
  if (d) return Number(d[1]);
  const w = t.match(/\b(\d{1,2})\s*(?:weeks?|hafte)\b/);
  if (w) return Number(w[1]) * 7;
  if (/\b(a|one|ek|last|this|is) (month|mahine|mahina)\b/.test(t)) return 30;
  if (/\b(a|one|ek|last|this|is) (week|hafte|hafta)\b/.test(t)) return 7;
  return null;
}

/** "remind sanjay to renew" -> "sanjay". Pronouns and group words are
 *  not names: "remind them" is about the list on screen. */
function remindTarget(t) {
  const m = t.match(/\bremind\s+([a-z][a-z.' ]{1,40}?)(?:\s+(?:to|about|that|ki|ko|for|of)\b|[?.!,]|$)/);
  if (!m) return null;
  const name = m[1].trim();
  const first = name.split(/\s+/)[0];
  if (PRONOUNS.has(first) || /\b(member|people|everyone|expir|due|pending|lapsed)/.test(name)) return null;
  return name;
}

const GROUP_TOOLS = { memberships_expiring: 'expiring', dues_pending: 'dues', lapsed_members: 'lapsed' };

export function routeIntent(rawText, { last = null, today = null } = {}) {
  const t = String(rawText || '').toLowerCase().replace(/[’`]/g, "'").replace(/\s+/g, ' ').trim();
  if (!t) return null;

  // Reminders first: "remind everyone whose dues are pending" is a
  // request to ACT on the dues list, not a question about it.
  if (has(t, RE.remind)) {
    const memberName = remindTarget(t);
    let group = has(t, RE.dues) || has(t, /\b(to pay|payment)\b/) ? 'dues'
      : has(t, RE.lapsed) ? 'lapsed' : has(t, RE.expiring) ? 'expiring' : null;
    let days = group === 'lapsed' ? parseDaysBack(t) : group === 'expiring' ? parseDaysAhead(t, today) : null;
    // "remind them" -- whatever list the owner is looking at.
    if (!group && last && GROUP_TOOLS[last.tool]) {
      group = GROUP_TOOLS[last.tool];
      days = last.args?.days ?? null;
    }
    const args = { group: group || 'expiring' };
    if (days !== null && days !== undefined) args.days = days;
    if (memberName) args.member_name = memberName;
    return { tool: 'propose_reminders', args };
  }

  if (has(t, RE.dues)) return { tool: 'dues_pending', args: {} };

  if (has(t, RE.lapsed)) {
    const days = parseDaysBack(t);
    return { tool: 'lapsed_members', args: days ? { days } : {} };
  }

  if (has(t, RE.inactive)) {
    const days = parseDaysBack(t);
    return { tool: 'inactive_members', args: days ? { days } : {} };
  }

  if (has(t, RE.atRisk)) return { tool: 'at_risk_members', args: {} };

  if (has(t, RE.joins)) {
    const period = parsePeriod(t);
    return { tool: 'new_joins', args: period ? { period } : {} };
  }

  // Money before "expiring": "how much is due this week" is a renewal
  // question (it says due), but "how much did we collect" is not.
  if (has(t, RE.collections) && !has(t, /\bdue\b/)) {
    const period = parsePeriod(t);
    return { tool: 'collections', args: period ? { period } : {} };
  }

  if (has(t, RE.expiring)) {
    const days = parseDaysAhead(t, today);
    return { tool: 'memberships_expiring', args: days !== null ? { days } : {} };
  }

  if (has(t, RE.trainers)) return { tool: 'trainers_overview', args: {} };

  // A named lookup ("status of sanjay") beats the overview words it may
  // contain -- unless what follows is the gym itself ("show me today").
  const f = t.match(RE.find);
  if (f) {
    const query = f[1].replace(/[?.!]+$/, '').replace(/^(member|client)\s+/, '').trim();
    if (query && !PRONOUNS.has(query) && !/\b(today|gym|business|summary|overview|everything)\b/.test(query)) {
      return { tool: 'find_member', args: { query } };
    }
  }

  if (has(t, RE.overview) || (has(t, RE.today) && t.split(' ').length <= 6)) return { tool: 'gym_today', args: {} };

  return null;
}

/** Follow-up chips after an answer -- the next question an owner tends
 *  to ask, so the conversation keeps going without typing. */
export function followUps(tool) {
  return {
    gym_today: ['Who is due this week?', 'Who hasn\'t paid?', 'Who stopped coming?'],
    memberships_expiring: ['Remind them', 'Who hasn\'t paid?', 'Who didn\'t renew last month?'],
    dues_pending: ['Remind them to pay', 'How much did we collect this month?'],
    lapsed_members: ['Send them a we-miss-you note', 'Who stopped coming?'],
    collections: ['Collection last month', 'Who hasn\'t paid?', 'New members this month'],
    inactive_members: ['Who is drifting?', 'Who is due this week?'],
    find_member: ['Who is due this week?', 'Who hasn\'t paid?'],
    new_joins: ['How much did we collect this month?', 'Trainers'],
    trainers_overview: ['Who is drifting?', 'New members this month'],
    at_risk_members: ['Who stopped coming?', 'Trainers'],
    propose_reminders: ['Who hasn\'t paid?', 'How\'s the gym today?'],
  }[tool] || STARTERS.slice(0, 3);
}

export const STARTERS = [
  'How\'s the gym today?',
  'Who is due this week?',
  'Who hasn\'t paid?',
  'How much did we collect this month?',
  'Who stopped coming?',
  'Who didn\'t renew last month?',
];
