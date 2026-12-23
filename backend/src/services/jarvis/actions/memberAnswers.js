// Straight answers to a question about one member.
//
// "What's Rahul's number?", "did Aman pay this month?", "who is Vikram's
// trainer?": a person answers the question asked, not with the whole file.
// members.profile reads the member once (GET /manager/members/:id, the
// same as the member page) and, when the request asked about one thing
// (`focus`), says that first. Nothing here reads anything the member page
// doesn't show the same person.
import { inr, plural, dayText, relDay, firstName, daysBetween, nameList } from '../text.js';
import { dayKey, shiftDayKey } from '../../../utils/time.js';
import { targetMembership, METHOD_WORDS } from './_util.js';

export const MEMBER_FOCI = ['phone', 'email', 'plan', 'end', 'dues', 'paid', 'last_visit', 'visits', 'trainer', 'joined', 'birthday', 'address', 'emergency', 'notes'];

const ENDED = new Set(['EXPIRED', 'CANCELLED', 'REFUNDED', 'TRANSFERRED']);
const gymDay = (ts, tz) => {
  const s = String(ts || '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s.slice(0, 10) : dayKey(d, tz);
};
const inDays = (n) => (n === 1 ? 'tomorrow' : `in ${n} days`);
const ago = (n) => (n === 1 ? 'yesterday' : n < 60 ? `${n} days ago` : n < 730 ? `about ${Math.round(n / 30)} months ago` : `about ${Math.round(n / 365)} years ago`);

/** The membership after the current one, if the member has already renewed. */
function nextMembership(d, cur) {
  if (!cur) return null;
  return (d.memberships || []).filter((m) => m.id !== cur.id && !ENDED.has(m.status) && m.startDate > cur.startDate)
    .sort((a, b) => a.startDate.localeCompare(b.startDate))[0] || null;
}

function ageOn(dob, today) {
  const [y, m, dd] = dob.split('-').map(Number);
  const [ty, tm, td] = today.split('-').map(Number);
  return ty - y - (tm < m || (tm === m && td < dd) ? 1 : 0);
}

function nextBirthday(dob, today) {
  const md = dob.slice(5, 10);
  let key = `${today.slice(0, 4)}-${md}`;
  if (md === '02-29' && !/^\d{2}(?:[02468][048]|[13579][26])/.test(today.slice(0, 4))) key = `${today.slice(0, 4)}-03-01`;
  if (key < today) key = `${Number(today.slice(0, 4)) + 1}-${md === '02-29' ? '03-01' : md}`;
  return key;
}

/**
 * The answer to a question about one thing, or null when there was no
 * focus. `range`: the period a payment question was about, if one was said.
 */
export function focusAnswer(ctx, focus, d, range = null) {
  if (!focus || !MEMBER_FOCI.includes(focus) || !d?.member) return null;
  const m = d.member;
  const first = firstName(m.name);
  const today = ctx.today;
  const cur = targetMembership(d);
  switch (focus) {
    case 'phone':
      return m.phone ? `${m.name}'s number is ${m.phone}.` : `There's no phone number on ${first}'s profile.`;
    case 'email':
      return m.email ? `${m.name}'s email is ${m.email}.` : `There's no email on ${first}'s profile.`;
    case 'address':
      return m.address ? `${first}'s address is ${String(m.address).trim().replace(/[.\s]+$/, '')}.` : `There's no address on ${first}'s profile.`;
    case 'emergency': {
      const who = [m.emergencyContactName, m.emergencyContactPhone].filter(Boolean).join(', ');
      return who ? `${first}'s emergency contact is ${who}.` : `There's no emergency contact on ${first}'s profile.`;
    }
    case 'birthday': {
      const dob = String(m.dateOfBirth || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return `I don't have ${first}'s date of birth.`;
      const next = nextBirthday(dob, today);
      const n = daysBetween(today, next);
      const when = n === 0 ? 'Today is the birthday!' : n <= 31 ? `The birthday is ${inDays(n)}, on ${dayText(next, today)}.` : `The birthday is on ${dayText(next, today).replace(/ \d{4}$/, '')}.`;
      return `${first} is ${ageOn(dob, today)}. ${when}`;
    }
    case 'joined': {
      const days = [gymDay(m.registeredAt, ctx.tz), ...(d.memberships || []).map((x) => x.startDate)].filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x)).sort();
      if (!days.length) return `I can't tell when ${first} joined.`;
      const n = daysBetween(days[0], today);
      return `${first} joined on ${dayText(days[0], today)}${n > 1 ? `, ${ago(n)}` : n === 1 ? ', yesterday' : ', today'}.`;
    }
    case 'plan': {
      if (!cur) return `${first} doesn't have a membership.`;
      const price = cur.payable ? ` (${inr(cur.payable)})` : '';
      if (ENDED.has(cur.status) || cur.endDate < today) return `${first}'s last plan was ${cur.planName}${price}. It ended ${relDay(cur.endDate, today)}.`;
      if (cur.status === 'PAUSED') return `${first} is on ${cur.planName}${price}, frozen for now.`;
      if (cur.status === 'UPCOMING') return `${first}'s ${cur.planName} membership${price} starts ${relDay(cur.startDate, today)}.`;
      return `${first} is on ${cur.planName}${price}, from ${dayText(cur.startDate, today)} to ${dayText(cur.endDate, today)}.`;
    }
    case 'end': {
      if (!cur) return `${first} doesn't have a membership.`;
      const nxt = nextMembership(d, cur);
      const renewed = nxt ? ` Already renewed: the next one runs to ${dayText(nxt.endDate, today)}.` : '';
      if (cur.status === 'PAUSED') return `${first}'s ${cur.planName} membership is frozen; it was due to end ${relDay(cur.endDate, today)}.${renewed}`;
      const n = daysBetween(today, cur.endDate);
      if (n < 0) return `${first}'s ${cur.planName} membership ended ${relDay(cur.endDate, today)}, ${ago(-n)}.${renewed || ' Want me to renew it?'}`;
      if (n === 0) return `${first}'s ${cur.planName} membership ends today.${renewed}`;
      return `${first}'s ${cur.planName} membership ends ${relDay(cur.endDate, today)}${n > 1 ? `, ${inDays(n)}` : ''}.${renewed}`;
    }
    case 'dues': {
      const owing = (d.memberships || []).filter((x) => Number(x.outstanding) > 0 && !['CANCELLED', 'REFUNDED'].includes(x.status));
      if (!(d.outstanding > 0)) return `${first} doesn't owe anything.`;
      return `${first} owes ${inr(d.outstanding)}${owing.length ? ` on ${nameList(owing.map((x) => x.planName))}` : ''}.`;
    }
    case 'paid': {
      const pays = (d.payments || []).filter((x) => x.status === 'paid').map((x) => ({ ...x, day: gymDay(x.paidAt, ctx.tz) })).sort((a, b) => b.day.localeCompare(a.day));
      const last = pays[0];
      // "did Aman pay" means this month, unless a period was said
      const rg = range?.from ? range : { from: `${today.slice(0, 7)}-01`, to: today, label: 'this month' };
      const window = pays.filter((x) => x.day >= rg.from && x.day <= rg.to);
      const owe = d.outstanding > 0 ? ` ${first} still owes ${inr(d.outstanding)}.` : '';
      if (window.length) {
        const sum = window.reduce((s, x) => s + Number(x.amount || 0), 0);
        const how = METHOD_WORDS[window[0].method] || window[0].method;
        return `Yes. ${first} paid ${inr(sum)} ${rg.label}${window.length > 1 ? ` in ${plural(window.length, 'payment')}` : ''}, last ${relDay(window[0].day, today)}${how ? ` by ${how}` : ''}.${owe}`;
      }
      if (!last) return `${first} hasn't made a payment yet.${owe}`;
      const paidUp = !owe && cur && !ENDED.has(cur.status) && cur.endDate >= today ? ` Nothing is owed, though: the membership is paid up to ${dayText(cur.endDate, today)}.` : '';
      return `No payment ${rg.label}. ${first}'s last payment was ${inr(last.amount)} ${relDay(last.day, today)}.${owe || paidUp}`;
    }
    case 'last_visit': {
      if (!Array.isArray(d.attendance)) return `Your access doesn't include attendance, so I can't see ${first}'s visits.`;
      const last = d.attendance[0];
      if (!last) return `${first} has no visits recorded.`;
      const n = daysBetween(last, today);
      if (n <= 0) return `${first} came in today.`;
      if (n === 1) return `${first} last came in yesterday.`;
      const running = cur && ['ACTIVE', 'EXPIRING'].includes(cur.status);
      return `${first} last came in on ${dayText(last, today)}, ${ago(n)}.${n >= 14 && running ? ' That is a long gap for a running membership: worth a call.' : ''}`;
    }
    case 'visits': {
      if (!Array.isArray(d.attendance)) return `Your access doesn't include attendance, so I can't see ${first}'s visits.`;
      const from = shiftDayKey(today, -29);
      const n = d.attendance.filter((x) => x >= from && x <= today).length;
      const last = d.attendance[0];
      const how = n >= 16 ? 'Very regular.' : n >= 8 ? 'Fairly regular.' : n >= 3 ? 'Not very regular.' : 'Hardly coming in.';
      return `${first} came in ${plural(n, 'time')} in the last 30 days${last ? `, last ${relDay(last, today)}` : ''}. ${how}`;
    }
    case 'trainer':
      if (d.trainer === undefined) return `I can't see trainer assignments with your access.`;
      return d.trainer?.name ? `${first}'s trainer is ${d.trainer.name}.` : `${first} has no trainer assigned.`;
    case 'notes': {
      const n = (d.notes || [])[0];
      if (!n) return `There are no notes on ${first}.`;
      return `The latest note on ${first}, from ${dayText(gymDay(n.createdAt, ctx.tz), today)}${n.author ? ` by ${n.author}` : ''}: ${String(n.body).slice(0, 300)}`;
    }
    default: return null;
  }
}
