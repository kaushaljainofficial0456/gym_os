// ============================================================
// THE JARVIS BENCHMARK -- thousands of requests, written apart from the
// training phrasings (training.js) and the hand-written eval sets.
//
// Why another set: the eval batches are a few hundred sentences. This is
// a grammar of how owners and desk staff actually say things -- typed,
// spoken, Hinglish, with typos and fillers -- expanded with its own names,
// amounts and plans (none of training.js's fillers), into thousands of
// requests with the answer each one must get.
//
// Two halves, split by pattern, never by sentence, so a sentence and its
// near-twin never land on both sides:
//   dev  -- used to find what Jarvis gets wrong and fix it, and part of
//           the trained tier's training data (benchTraining below);
//   test -- sealed: scored before the fixes and once after, never trained
//           or tuned on.
// Every third pattern of each intent is a test pattern.
//
// Honest limit: one author wrote this, the training text and the fixes.
// Scores here say Jarvis generalises across this author's phrasings; real
// owners' words are what the learning in memory.js is for.
//
// Each pattern: [grammar, expected]. Expected is a plan (action ids in
// order), optionally with params to check, or a kind:
//   guide | advice | chit | none (no action may run) | help
// Grammar: (a|b) one of, [x] optional, {slot} a filler.
// ============================================================

export const BENCH_FILLERS = {
  name: ['Arjun Nair', 'Sneha', 'Vikas', 'Ritu Sharma', 'Manoj', 'Deepika', 'Harsh Patel', 'Tanvi', 'Imran', 'Gurpreet', 'Lakshmi', 'Nikhil', 'Ayesha Khan', 'Suresh', 'Pallavi', 'Rohit Verma', 'Meena', 'Farhan', 'Divya', 'Kunal'],
  trainer: ['Vikram', 'Sonal', 'Deepak', 'Anjali'],
  amount: [['1800', 1800], ['2,200', 2200], ['₹650', 650], ['3000', 3000], ['4k', 4000], ['950 rupees', 950], ['2500', 2500], ['₹1,250', 1250], ['6000', 6000]],
  method: ['cash', 'upi', 'gpay', 'phonepe', 'card', 'paytm', 'bank transfer'],
  plan: ['monthly', 'quarterly', 'annual', 'half yearly', '3 month'],
  n: ['3', '5', '7', '10', '14', '21'],
  range: ['today', 'yesterday', 'this week', 'last week', 'this month', 'last month', 'so far this year'],
  status: ['active', 'expired', 'frozen', 'inactive'],
  page: ['payments', 'members', 'reports', 'plans', 'attendance', 'enquiries', 'settings', 'messages', 'trainers'],
  phone: ['9812345670', '98123 45670'],
  email: ['arjun.nair@gmail.com', 'sneha99@yahoo.in'],
};

const P = (...plan) => ({ plan });
const PP = (plan, params) => ({ plan: Array.isArray(plan) ? plan : [plan], params });
const K = (kind) => ({ plan: [], kind });
const NAME = { member: { name: '{name}' } };

export const BENCH = {
  'members.count': [
    ['(quick question|real quick)[,] (what is|whats) our (total|current) (membership|member) number', P('members.count')],
    ['how many (folks|guys|people) have (an active|a running|a valid) membership (with us|here) [right now]', P('members.count')],
    ['(tell me|i need) (the|our) (active|total) (member|client) strength', P('members.count')],
    ['members (count|total) (batao|bata do|kitna hai)', P('members.count')],
    ['how many members are {status} (currently|now|at the moment)', P('members.count')],
    ['whats our member count looking like', P('members.count')],
  ],
  'members.list': [
    ['(pull up|bring up|display) (everyone|all members) (who is|that are) {status}', P('members.list')],
    ['i (want|need) to see (the|all) {status} (memberships|members)', P('members.list')],
    ['(names|list) of {status} (clients|members) please', P('members.list')],
    ['{status} members (ki list|dikhao|dikha do)', P('members.list')],
    ['(show|list) everyone on the {plan} plan', P('members.list')],
  ],
  'members.joined': [
    ['(how many|who) (signed up|joined|registered) {range}', P('members.joined')],
    ['new (admissions|joinings|sign ups) {range}', P('members.joined')],
    ['{range} (kitne|kaun) (naye log|new members) (aaye|join hue)', P('members.joined')],
    ['(list|show) (the|all) (fresh|new) (joinees|joiners|members) {range}', P('members.joined')],
    ['did anyone new join {range}', P('members.joined')],
  ],
  'members.expiring': [
    ['(whose|which) (memberships|plans|subscriptions) (are ending|run out|lapse) (this week|in the next {n} days|tomorrow)', P('members.expiring')],
    ['(is anyone|anyone) (due for renewal|up for renewal) (this week|soon|in the next {n} days)', P('members.expiring')],
    ['(list|show) renewals (due|coming up) (this week|this month)', P('members.expiring')],
    ['kiska (plan|membership) (khatam ho raha hai|expire ho raha hai) (is hafte|agle {n} din mein)', P('members.expiring')],
    ['who needs to renew (soon|this week)', P('members.expiring')],
    ['(memberships|plans) (expiring|ending) (in the next|within) {n} days', P('members.expiring')],
  ],
  'members.profile': [
    ['(pull up|open|show me) {name}s (profile|details|file|account)', PP('members.profile', NAME)],
    ['(whats|what is) the (status|deal) with {name}', PP('members.profile', NAME)],
    ['(details|info) (on|about|for) {name}', PP('members.profile', NAME)],
    ['{name} ka (profile|status) (dikhao|batao)', PP('members.profile', NAME)],
    ['is {name} (still active|paid up|a member)', PP('members.profile', NAME)],
  ],
  'members.add': [
    ['(sign up|register|enrol|enroll) a new (member|client|person) (called|named) {name}', P('members.add')],
    ['new admission[:] {name}[, phone {phone}]', P('members.add')],
    ['{name} (wants to join|is joining) (the gym|today)[,] add (him|her)', P('members.add')],
    ['naya member add karo {name}', P('members.add')],
    ['(add|create) {name} as a (new member|member)', P('members.add')],
  ],
  'members.note': [
    ['(add|put|leave) a note (on|to|for) {name}[:] (prefers morning slots|has a knee injury|wants a diet plan)', P('members.note')],
    ['(write|put) on {name}s (file|profile) that (she is vegetarian|he has back pain)', P('members.note')],
    ['{name} ke profile pe note (likho|daalo)[:] (knee injury|morning batch)', P('members.note')],
  ],
  'members.deactivate': [
    ['(deactivate|disable) {name}s (account|membership)', P('members.deactivate')],
    ['{name} (has left|left the gym|quit)[,] (deactivate|disable) (him|her)', P('members.deactivate')],
    ['{name} ko (deactivate|inactive) kar do', P('members.deactivate')],
  ],
  'members.reactivate': [
    ['(reactivate|re-enable|turn back on) {name}', P('members.reactivate')],
    ['{name} (is back|came back|rejoined)[,] (reactivate|activate) (his|her) account', P('members.reactivate')],
    ['{name} ko phir se active kar do', P('members.reactivate')],
  ],
  'memberships.renew': [
    ['{name} wants to (renew|continue) (for|on) the {plan} plan', PP('memberships.renew', NAME)],
    ['renewal for {name}[,] {plan}[, paid {method}]', PP('memberships.renew', NAME)],
    ['{name} ka (plan|membership) renew kar do[,] {plan}', PP('memberships.renew', NAME)],
    ['(renew|re-up) {name} (for|on) (another|one more) (month|quarter|year)', PP('memberships.renew', NAME)],
    ['(do|process) a renewal for {name}[ on {plan}]', PP('memberships.renew', NAME)],
    ['{name} (renewed|is renewing)[,] {plan}[, {method}]', PP('memberships.renew', NAME)],
  ],
  'memberships.extend': [
    ['(give|add) {name} {n} (free|bonus|extra) days', PP('memberships.extend', NAME)],
    ['(compensate|make it up to) {name} with {n} (extra|more) days', PP('memberships.extend', NAME)],
    ['{name} ko {n} din (extra|free) (de do|dedo)', PP('memberships.extend', NAME)],
    ['add {n} days to {name}s membership[, the gym was shut]', PP('memberships.extend', NAME)],
  ],
  'memberships.freeze': [
    ['(freeze|pause|put on hold) {name}s membership (for|till) {n} (days|weeks)', PP('memberships.freeze', NAME)],
    ['{name} is (travelling|injured|out of town)[,] (freeze|pause) (her|his) (plan|membership)', PP('memberships.freeze', NAME)],
    ['{name} ka membership (freeze|hold) kar do', PP('memberships.freeze', NAME)],
    ['hold {name}s (membership|plan) for {n} days', PP('memberships.freeze', NAME)],
  ],
  'memberships.unfreeze': [
    ['(unfreeze|resume|unpause|restart) {name}s membership', PP('memberships.unfreeze', NAME)],
    ['{name} is back from (travel|leave|injury)[,] (resume|unfreeze) (her|his) (plan|membership)', PP('memberships.unfreeze', NAME)],
    ['{name} ka (freeze|hold) hata do', PP('memberships.unfreeze', NAME)],
  ],
  'memberships.cancel': [
    ['(cancel|terminate|end) {name}s membership', PP('memberships.cancel', NAME)],
    ['{name} wants to cancel (his|her) (plan|membership)', PP('memberships.cancel', NAME)],
    ['{name} ka membership cancel kar do', PP('memberships.cancel', NAME)],
  ],
  'payments.record': [
    ['{name} [just] (paid|gave|cleared) {amount} (by|via|through) {method}', PP('payments.record', { amount: '{amount}', ...NAME })],
    ['(got|received|collected) {amount} from {name} (in|by|on) {method}', PP('payments.record', { amount: '{amount}', ...NAME })],
    ['(log|enter|record) {amount} {method} (for|from) {name}', PP('payments.record', { amount: '{amount}', ...NAME })],
    ['{name} se {amount} {method} (mila|aaya|aa gaya)', PP('payments.record', { amount: '{amount}' })],
    ['{name} ne {amount} {method} (diye|de diye|jama kiye)', PP('payments.record', { amount: '{amount}' })],
    ['payment of {amount} from {name}[, {method}]', PP('payments.record', { amount: '{amount}', ...NAME })],
  ],
  'payments.pending': [
    ['(who|which members) (havent|have not|didnt) paid (yet|this month)', P('payments.pending')],
    ['(outstanding|unpaid|due) (fees|balances|amounts) [please]', P('payments.pending')],
    ['(list|show) (the|all) defaulters', P('payments.pending')],
    ['kiska (paisa|payment) (baaki|pending) hai', P('payments.pending')],
    ['who all [still ]owe (us|me) money', P('payments.pending')],
    ['(how much|what) money is [still ](pending|due|outstanding)', P('payments.pending')],
  ],
  'payments.list': [
    ['(payments|collections) (received|that came in) {range}', P('payments.list')],
    ['(show|list) (all|the) (transactions|receipts) {range}', P('payments.list')],
    ['{range} (ke|ki) (payments|receipts) (dikhao|dikha do)', P('payments.list')],
    ['who paid {range}', P('payments.list')],
  ],
  'payments.refund': [
    ['(refund|return) {amount} to {name}', PP('payments.refund', { amount: '{amount}' })],
    ['{name} (was|got) charged twice[,] refund (the extra|it)', P('payments.refund')],
    ['{name} ko {amount} (wapas|refund) (karo|kar do)', PP('payments.refund', { amount: '{amount}' })],
    ['give {name} a refund of {amount}', PP('payments.refund', { amount: '{amount}' })],
  ],
  'finance.revenue': [
    ['(how much|what) (did we|have we) (make|earn|collect|bring in) {range}', P('finance.revenue')],
    ['[total ](collection|revenue|earnings|income) [for ]{range}', P('finance.revenue')],
    ['{range} (ka|ki) (collection|kamai|revenue) (kitna|kitni) (hai|hua|hui)', P('finance.revenue')],
    ['whats the money (in|so far) {range}', P('finance.revenue')],
  ],
  'finance.report': [
    ['(finance|money|financial) (report|summary|statement) [for ]{range}', P('finance.report')],
    ['(give|send) me the (accounts|financial summary) [for ]{range}', P('finance.report')],
    ['{range} ka (hisaab|finance report) (dikhao|do)', P('finance.report')],
  ],
  'finance.compare': [
    ['(how does|how is) this month (compare|stack up) (to|against|with) last month', P('finance.compare')],
    ['(this month vs last month|month on month) (revenue|collection)', P('finance.compare')],
    ['is (revenue|collection) (up|down) (from|compared to) last month', P('finance.compare')],
    ['pichle mahine se (zyada|kam) kamai hui kya', P('finance.compare')],
  ],
  'finance.trend': [
    ['(revenue|income|collection) (trend|graph|chart) (over|for) the (last|past) {n} months', P('finance.trend')],
    ['how has (revenue|income) (changed|moved|grown) over the (last|past) (few|six) months', P('finance.trend')],
    ['(monthly|month by month) revenue (for|over) the (year|last year)', P('finance.trend')],
  ],
  'trainers.list': [
    ['(who are|list) [all ](our|my|the) (trainers|coaches)', P('trainers.list')],
    ['(trainer|coach) (list|roster)', P('trainers.list')],
    ['kitne trainers hain (hamare|apne) paas', P('trainers.list')],
    ['(show|tell) me (my|the) coaching (staff|team)', P('trainers.list')],
  ],
  'trainers.performance': [
    ['(how are|how is) (my|our) trainers (doing|performing)', P('trainers.performance')],
    ['(best|top) performing (trainer|coach)', P('trainers.performance')],
    ['(trainer|coach) (performance|scorecard|ranking)', P('trainers.performance')],
  ],
  'trainers.assign': [
    ['(assign|give|put) {name} (to|with|under) (trainer|coach) {trainer}', P('trainers.assign')],
    ['{trainer} (will|should) (train|coach|handle) {name} from now', P('trainers.assign')],
    ['{name} ka trainer {trainer} (kar do|bana do)', P('trainers.assign')],
    ['(move|switch) {name} to {trainer}', P('trainers.assign')],
  ],
  'attendance.today': [
    ['(who|how many people) (came in|showed up|walked in|attended) today', P('attendance.today')],
    ['(todays|today\'s) (footfall|attendance|check-ins|turnout)', P('attendance.today')],
    ['aaj (kitne log|kaun kaun) (aaye|aaya)', P('attendance.today')],
    ['how many check ins (so far|today|till now)', P('attendance.today')],
  ],
  'attendance.check_in': [
    ['(check in|mark) {name} (as present|in|for today)', PP('attendance.check_in', NAME)],
    ['{name} (is here|just walked in|has arrived)[,] (check|sign) (him|her) in', PP('attendance.check_in', NAME)],
    ['{name} ki (attendance|hazri) (laga do|mark karo)', PP('attendance.check_in', NAME)],
    ['mark {name} present', PP('attendance.check_in', NAME)],
  ],
  'attendance.trend': [
    ['(attendance|footfall|visits) (trend|pattern) (over|for) [the ](last|past) {n} (weeks|days|months)', P('attendance.trend')],
    ['(show|plot) (daily|weekly) attendance (for|over) the (last|past) month', P('attendance.trend')],
    ['attendance ka trend dikhao', P('attendance.trend')],
  ],
  'messages.remind': [
    ['(remind|ping|nudge) {name} (to pay|about (the|their) dues|to renew)', P('messages.remind')],
    ['send [a ](payment|renewal|fee) reminder to {name}', P('messages.remind')],
    ['{name} ko (payment|renewal) (reminder bhejo|yaad dilao)', P('messages.remind')],
  ],
  'members.expiring>messages.remind': [
    ['(remind|message|ping) (everyone|all members) whose (memberships|plans) (end|expire) this week', P('members.expiring', 'messages.remind')],
    ['send renewal reminders to (everyone|all those) expiring (this week|soon)', P('members.expiring', 'messages.remind')],
    ['jinka plan is hafte khatam ho raha hai unko reminder bhejo', P('members.expiring', 'messages.remind')],
  ],
  'payments.pending>messages.remind': [
    ['(remind|message) (everyone|all) who (owes|has dues|hasnt paid)', P('payments.pending', 'messages.remind')],
    ['send [a ]payment reminder to (all|everyone with) (dues|pending payments)', P('payments.pending', 'messages.remind')],
    ['jinka paisa baaki hai unko reminder bhejo', P('payments.pending', 'messages.remind')],
  ],
  'followups.status': [
    ['(how are|status of) (the|my|our) [ai ](follow up|calling|call) campaigns', P('followups.status')],
    ['(are|is) (the|my) (ai calls|campaigns) running', P('followups.status')],
    ['(show|list) (my|the) ai communication campaigns', P('followups.status')],
  ],
  'followups.campaign': [
    ['(pause|stop|halt) the (renewal|payment|win back) campaign', P('followups.campaign')],
    ['(resume|restart|turn on) the (renewal|payment) campaign', P('followups.campaign')],
    ['renewal campaign (band|pause) kar do', P('followups.campaign')],
  ],
  // the owner pages as they are since 2026-12-23
  'followups.power': [
    ['[please ](switch|turn) [the ]ai reminders (on|off)', P('followups.power')],
    ['(pause|halt) (all|my) automatic reminders', P('followups.power')],
    ['(automatic|ai) reminders (chalu|band) karo', P('followups.power')],
  ],
  'followups.overview': [
    ['how much (calling|call) balance (is left|do i have)', P('followups.overview')],
    ['(what|which) are (our|the) calling (hours|timings)', P('followups.overview')],
    ['(how many|which) members (have agreed to|agreed to) reminders', P('followups.overview')],
  ],
  'followups.callbacks': [
    ['(which members|who all) (asked|want) for a (callback|call back)', P('followups.callbacks')],
    ['(is|are) (anyone|any members) waiting for a call back', P('followups.callbacks')],
  ],
  'followups.callback_done': [
    ['(i|we) (rang|phoned) {name} back', P('followups.callback_done')],
    ["{name}'s (callback|call back) is (done|over)", P('followups.callback_done')],
  ],
  'alerts.done': [
    ['(mark|set) {name} (done|as done) (on|in) needs attention', P('alerts.done')],
    ["(clear|close|dismiss) {name}'s (warning|alert)", P('alerts.done')],
    ['(remove|take) {name} (off|from) the needs attention list', P('alerts.done')],
  ],
  'insights.inactive_members': [
    ['(who|which members) (havent|have not) (come|shown up|visited|been in) (for|in) {n} days', P('insights.inactive_members')],
    ['(members|people) (missing|absent|not seen) for [the last ]{n} days', P('insights.inactive_members')],
    ['{n} din se kaun nahi aaya', P('insights.inactive_members')],
    ['(list|show) people who stopped (coming|showing up)', P('insights.inactive_members')],
  ],
  'insights.retention': [
    ['(what is|whats|show) (our|the) (retention|churn) rate', P('insights.retention')],
    ['how many (members|people) (are we losing|leave us) (each|every|per) month', P('insights.retention')],
    ['[member ](retention|churn) (numbers|stats|analysis)', P('insights.retention')],
  ],
  'insights.today': [
    ['(whats|what is) on (my|our|the) (plate|list|agenda|to do list) today', P('insights.today')],
    ['(todays|today\'s) (tasks|worklist|to-dos)', P('insights.today')],
    ['aaj kya kya karna hai', P('insights.today')],
  ],
  'insights.summary': [
    ['(how is|hows) (the gym|business|everything) (doing|going) [(overall|lately|these days)]', P('insights.summary')],
    ['(give|tell) me (a|the) (summary|status update|health check) of the (gym|business)', P('insights.summary')],
    ['gym ka haal (kaisa hai|batao)', P('insights.summary')],
  ],
  'plans.list': [
    ['(what|which) (plans|packages|memberships) do we (offer|sell|have)', P('plans.list')],
    ['(show|list) (our|the) (price list|rate card|fee chart|membership prices)', P('plans.list')],
    ['(plans|packages) (ki|ka) (list|rate) (batao|dikhao)', P('plans.list')],
    ['how much (is|does) the {plan} plan [cost]', P('plans.list')],
  ],
  'plans.set_price': [
    ['(change|set|update|make) the {plan} plan [price ](to|at) {amount}', P('plans.set_price')],
    ['the {plan} plan (should|will) now cost {amount}', P('plans.set_price')],
    ['(increase|raise|drop|lower) the {plan} (plan|fee) to {amount}', P('plans.set_price')],
  ],
  'settings.read': [
    ['(what are|show) (my|our|the) membership (settings|activation settings)', P('settings.read')],
    ['when (do|does) [a ]new membership[s] (become active|activate)', P('settings.read')],
  ],
  'staff.list': [
    ['(who are|list) (my|our|the) (managers|front desk staff|receptionists)', P('staff.list')],
    ['(which|who) managers (have|has) access', P('staff.list')],
  ],
  'leads.due': [
    ['(which|what) (enquiries|leads) (need|are due) [a ](follow up|call|callback) today', P('leads.due')],
    ['(who|which leads) (should|do) (i|we) call back today', P('leads.due')],
    ['aaj kis (lead|enquiry) ko call karna hai', P('leads.due')],
  ],
  'leads.add': [
    ['(add|create|log) [a ][new ](enquiry|lead) (for|from) {name}[, phone {phone}]', P('leads.add')],
    ['{name} (came|walked) in (to enquire|asking about membership)[,] (add|save) (it|the lead)', P('leads.add')],
    ['{name} ne enquiry ki hai[,] add karo', P('leads.add')],
  ],
  'leads.list': [
    ['(show|list) (all|the) (enquiries|leads|prospects) [(we have|this month)]', P('leads.list')],
    ['(open|pending) (enquiries|leads) list', P('leads.list')],
    ['saari enquiries dikhao', P('leads.list')],
  ],
  'leads.update': [
    ['(mark|move|set) {name}s (enquiry|lead) (as|to) (contacted|lost|trial)', P('leads.update')],
    ['{name}s lead (is|went) (cold|lost)[,] (update|mark) it', P('leads.update')],
  ],
  'members.app_status': [
    ['(who|which members) (is|are) (not on|still not on|not using) (the|our) app [yet]', P('members.app_status')],
    ['how many (members|people) (use|are on|have) the app', P('members.app_status')],
    ['kitne members app par hai', P('members.app_status')],
  ],
  'members.invite_many': [
    ['invite (everyone|everybody|all members) to [use ]the app', P('members.invite_many')],
    ['send [the ]app (invite|link) to (everyone|all members)', P('members.invite_many')],
  ],
  'members.no_waiver': [
    ['(who|which members) (has not|have not|did not) sign[ed] the (waiver|health form)', P('members.no_waiver')],
    ['(pending|unsigned) (waivers|health forms) [list]', P('members.no_waiver')],
  ],
  'gym.setup': [
    ['what (is|all is) (left|pending) in [the ][gym ](setup|set up)', P('gym.setup')],
    ['(is|has) (my|our) gym (been fully|fully|been) set up', P('gym.setup')],
  ],
  'concerns.list': [
    ['(any|are there any) [new ](complaints|concerns) [(today|this week|from members)]', P('concerns.list')],
    ['(show|read) me the (private concerns|member complaints)', P('concerns.list')],
    ['kisi ne complaint ki kya', P('concerns.list')],
  ],
  'concerns.update': [
    ['(mark|set) the (treadmill|shower|ac) (complaint|concern) (as|to) (resolved|in progress)', P('concerns.update')],
    ['(close|resolve) the (cleaning|locker) (complaint|concern)', P('concerns.update')],
  ],
  'insights.at_risk': [
    ['(who|which members) (might|may|are likely to|could) (leave|quit|drop out|not renew)', P('insights.at_risk')],
    ['[members ]at risk of (leaving|churning|quitting)', P('insights.at_risk')],
    ['kaun kaun chhod sakta hai', P('insights.at_risk')],
  ],
  'insights.attendance_drop': [
    ['why (is|has) (attendance|footfall) (dropped|fallen|gone down|dipped) (this month|lately|recently)', P('insights.attendance_drop')],
    ['(what|why) (caused|is causing) the (drop|dip|fall) in (attendance|visits)', P('insights.attendance_drop')],
    ['attendance kam kyun ho gayi', P('insights.attendance_drop')],
  ],
  'insights.declining': [
    ['(whose|which members) attendance is (dropping|falling|going down|slipping)', P('insights.declining')],
    ['(members|people) (coming|showing up) less (often|than before)', P('insights.declining')],
  ],
  'insights.trainer_engagement': [
    ['(which|what) trainer (has|have) the most inactive (clients|members)', P('insights.trainer_engagement')],
    ['(how engaged are|engagement of) each trainers clients', P('insights.trainer_engagement')],
  ],
  'insights.plan_revenue': [
    ['(which|what) (plan|package) (makes|brings in|earns) the most (money|revenue)', P('insights.plan_revenue')],
    ['revenue (by|per|split by) (plan|package)', P('insights.plan_revenue')],
  ],
  'insights.renewal_revenue': [
    ['how much (money|revenue) (came|comes) from renewals {range}', P('insights.renewal_revenue')],
    ['renewal (revenue|income|collection) {range}', P('insights.renewal_revenue')],
  ],
  'insights.collection': [
    ['(how good|how well) (are we|is the desk) at (collecting|recovering) (dues|fees|payments)', P('insights.collection')],
    ['(collection|recovery) (rate|efficiency|percentage)', P('insights.collection')],
  ],
  'insights.lead_funnel': [
    ['how well are (enquiries|leads) (converting|turning into members)', P('insights.lead_funnel')],
    ['(lead|enquiry) (conversion|funnel) (rate|numbers)', P('insights.lead_funnel')],
  ],
  'insights.attendance_patterns': [
    ['(when|what time) (do|are) (members|people) (come in|most busy|busiest)', P('insights.attendance_patterns')],
    ['(peak|busiest|rush) (hours|times|days) [at the gym]', P('insights.attendance_patterns')],
  ],
  'staff.attendance_today': [
    ['(which|are any) (trainers|staff) (absent|late|missing|not in) today', P('staff.attendance_today')],
    ['(staff|trainer) attendance (today|for today)', P('staff.attendance_today')],
    ['aaj kaun sa trainer nahi aaya', P('staff.attendance_today')],
  ],
  'staff.corrections': [
    ['(any|show) pending [attendance ]correction requests', P('staff.corrections')],
    ['(what|which) corrections (are waiting|need approval)', P('staff.corrections')],
  ],
  'staff.correction_decide': [
    ['(approve|accept) {trainer}s [attendance ]correction', PP('staff.correction_decide', { decision: 'approve' })],
    ['(reject|deny|decline) the correction (from|by) {trainer}', PP('staff.correction_decide', { decision: 'reject' })],
  ],
  'plans.create': [
    ['(create|add|make|set up) a [new ]{n} month plan (called|named) (Summer Special|Student Saver|Couple Pack) (for|at|priced at) {amount}', P('plans.create')],
  ],
  'plans.archive': [
    ['(archive|retire|discontinue) the {plan} plan', P('plans.archive')],
    ['{plan} plan band kar do', P('plans.archive')],
  ],
  'members.update': [
    ['(change|update|fix) {name}s (phone|mobile|number) to {phone}', PP('members.update', { field: 'phone' })],
    ['(update|change) {name}s email (to|as) {email}', PP('members.update', { field: 'email' })],
    ['{name} ka (number|phone) {phone} kar do', PP('members.update', { field: 'phone' })],
  ],
  'members.invite': [
    ['(send|resend) {name} (an|the) [app ](invite|invitation|login link)', P('members.invite')],
    ['{name} ko app ka (invite|link) bhejo', P('members.invite')],
  ],
  'members.by_trainer': [
    ['(who|which members) (does|is) {trainer} (train|training|coach|coaching)', P('members.by_trainer')],
    ['{trainer}s (clients|members|trainees)', P('members.by_trainer')],
    ['{trainer} ke clients (dikhao|kaun hain)', P('members.by_trainer')],
  ],
  'messages.unread': [
    ['(any|do i have) (new|unread) (messages|chats)', P('messages.unread')],
    ['(has anyone|did anyone) (messaged|texted|written to) (me|us)', P('messages.unread')],
  ],
  'alerts.list': [
    ['(any|show) (open|active|new) (alerts|warnings)', P('alerts.list')],
    ['koi alert hai kya', P('alerts.list')],
  ],
  'workflows.briefing': [
    ['(give me|start with) (my|the) (morning|daily) (briefing|rundown)', P('workflows.briefing')],
    ['(brief|update) me on (the|my) day', P('workflows.briefing')],
  ],
  'workflows.renewal_desk': [
    ['(open|start|show) the renewal (desk|workflow)', P('workflows.renewal_desk')],
    ['lets (do|handle|work through) [todays ]renewals', P('workflows.renewal_desk')],
  ],
  // merged into insights.inactive_members; the group keeps its name so the dev/test split stays the same
  'workflows.win_back': [
    ['(win back|bring back|re-engage) (lapsed|old|former|ex) members', P('insights.inactive_members')],
    ['(win-back|winback) (list|workflow|members)', P('insights.inactive_members')],
  ],
  // merged into payments.pending; the group keeps its name so the dev/test split stays the same
  'workflows.collections': [
    ['(start|open|run) the (collections|dues recovery|payment collection) (desk|workflow|drive)', P('payments.pending')],
    ['(lets|let us) (chase|go after) [the ][pending ]dues', P('payments.pending')],
  ],
  'workflows.trainer_review': [
    ['(review|evaluate|assess) (my|our|the) trainers', P('workflows.trainer_review')],
    ['(trainer|coach) review [please|now]', P('workflows.trainer_review')],
  ],
  'workflows.monthly_review': [
    ['(monthly|month end) [business ]review', P('workflows.monthly_review')],
    ['(review|recap) how (the|this|last) month went', P('workflows.monthly_review')],
  ],
  'workflows.attendance_watch': [
    ['(watch|monitor|keep an eye on) attendance', P('workflows.attendance_watch')],
    ['attendance (watch|monitoring) [please|report]', P('workflows.attendance_watch')],
  ],
  'nav.open': [
    ['(take me to|go to|open|navigate to) the {page} (page|screen|section)', P('nav.open')],
    ['{page} (kholo|khol do)', P('nav.open')],
    ['(jump|switch) to {page}', P('nav.open')],
  ],
  'multi': [
    ['{range} revenue and (who|which members) (owe|havent paid)', P('finance.revenue', 'payments.pending')],
    ['(show|give me) todays attendance (and|then|and also) pending payments', P('attendance.today', 'payments.pending')],
    ['(who is|whos) expiring this week and (how much|what) did we (make|collect) today', P('members.expiring', 'finance.revenue')],
  ],
  // ── not actions ──
  'guide': [
    ['how do i (add|register) a new member', K('guide')],
    ['how does the check in (desk|screen) work', K('guide')],
    ['how do i give (access|a login) to my (front desk staff|manager)', K('guide')],
    ['where (do|can) i (change|update) (the|our) (logo|gym colours)', K('guide')],
    ['can (members|clients) pay (online|by upi link)', K('guide')],
    ['how do i (export|download) the reports', K('guide')],
    ['what is the today page [for]', K('guide')],
    ['how do (enquiries|leads) work', K('guide')],
    ['how do i (invite|add) a (trainer|coach)', K('guide')],
    ['(member add|renew|freeze) kaise karte hain', K('guide')],
    ['how do refunds work', K('guide')],
    ['how do i (record|take) a payment', K('guide')],
  ],
  'advice': [
    ['how (can|do) i get more (members|people|clients)', K('advice')],
    ['[any ]tips (to|for) (reduce|reducing) churn', K('advice')],
    ['how do i (get|make) members [to ]renew', K('advice')],
    ['how should i price my (plans|memberships)', K('advice')],
    ['(ideas|tips) to (grow|increase) (revenue|sales)', K('advice')],
    ['how do i motivate my trainers', K('advice')],
  ],
  'chit': [
    ['(good morning|good evening|hello|hi there)[ jarvis]', K('chit')],
    ['(thanks|thank you|thanks a lot)[ jarvis]', K('chit')],
    ['how are you [doing][ today]', K('chit')],
    ['tell me a joke', K('chit')],
    ['(who|what) are you', K('chit')],
    ['(youre|you are) (awesome|great|the best)', K('chit')],
  ],
  'none': [
    ['(book|order) me (a cab|an uber|some food|a pizza)', K('none')],
    ['(whats|what is) the weather (today|tomorrow)', K('none')],
    ['(play|put on) [some ](music|a song)', K('none')],
    ['(send|transfer) money to my (brother|friend)', K('none')],
    ['(post|share) a photo on (instagram|facebook)', K('none')],
    ['book a (flight|train ticket) (to delhi|for tomorrow)', K('none')],
    // what the app itself doesn't have (2026-12-13): never guessed as something near it
    ['(book|schedule) a (pt|personal training|yoga|zumba) (session|class) for {name}', K('none')],
    ['(show|list) [the] (referrals|referral list|who referred whom)', K('none')],
  ],
  'attendance.crowd': [
    ['how many (people|members|log) are (in the gym|inside) [right now]', P('attendance.crowd')],
    ['is the gym (busy|crowded|full|empty) [right now]', P('attendance.crowd')],
    ['abhi gym (me|mein) kitne log hain', P('attendance.crowd')],
    ['(show|check) [the] live crowd', P('attendance.crowd')],
    ['how (busy|crowded|packed) is (the gym|it) (now|right now|at the moment)', P('attendance.crowd')],
    ['(whats|what is) the (crowd|occupancy) [like] (now|right now|currently)', P('attendance.crowd')],
  ],
  'gym.hours': [
    ['(what are|tell me) [the|our] (gym timings|opening hours|gym hours)', P('gym.hours')],
    ['when (does the gym|do we) (open|close)', P('gym.hours')],
    ['gym kab (khulta|band hota) hai', P('gym.hours')],
    ['(what time|when) do we (open|close) [in the morning|at night]', P('gym.hours')],
    ['(what are|whats) (our|the) working hours', P('gym.hours')],
    ['tell me the (opening|closing) time', P('gym.hours')],
  ],
  'settings.hours': [
    ['(change|set|update) [the] (gym timings|opening hours) to (6 am to 10 pm|5 to 11|6:30 am to 9:30 pm)', P('settings.hours')],
    ['(from tomorrow|from now on) we (open|will open) at (5|6) am', P('settings.hours')],
    ['gym (subah|morning) (5|6) baje khulega', P('settings.hours')],
    ['(make|set) the closing time (10 pm|11 pm|9 at night)', P('settings.hours')],
    ['we now close at (10|11) (pm|at night)', P('settings.hours')],
    ['(change|update) [the] timings, open at 6 and close at 10', P('settings.hours')],
  ],
  'settings.gym_details': [
    ['(change|update|set) [the] gym phone number to {phone}', P('settings.gym_details')],
    ['(change|update) [the|our] gym address to 12 mg road (indore|pune)', P('settings.gym_details')],
    ['(rename|change the name of) (my|the|our) gym to iron temple', P('settings.gym_details')],
    ['(change|set) [the|our] gym email to {email}', P('settings.gym_details')],
    ['(change|update) [our] instagram to instagram.com/irontemple', P('settings.gym_details')],
    ['set [the] gym capacity to (100|150|200)', P('settings.gym_details')],
  ],
  'settings.branding': [
    ['(change|set) the (theme|colours|colors) [of the gym|of the app] to (royal blue and white|black and yellow|red and black)', P('settings.branding')],
    ['make [my|the] (gym|app) (black and yellow|red and black|navy and gold)', P('settings.branding')],
    ['(i want to|i need to) change [my] gym(s)? (theme|colours|look)', P('settings.branding')],
    ['(reset|restore) [my|the] gym(s)? (colours|colors|theme)', P('settings.branding')],
    ['gym ka (theme|rang) (lal aur kala|neela aur safed) kar do', P('settings.branding')],
    ['go back to the barbell (look|colours|theme)', P('settings.branding')],
  ],
  'help': [
    ['what [all ]can you (do|help with)', K('help')],
    ['(list|show) your (skills|abilities|commands)', K('help')],
  ],
};

/* ── the grammar ── */
function parse(src) {
  let i = 0;
  const seq = () => {
    const items = [];
    let lit = '';
    const flush = () => { if (lit) { items.push({ t: 'lit', v: lit }); lit = ''; } };
    while (i < src.length) {
      const ch = src[i];
      if (ch === '(' || ch === '[') {
        flush();
        i += 1;
        const alts = [seq()];
        while (src[i] === '|') { i += 1; alts.push(seq()); }
        const close = src[i];
        i += 1;
        items.push({ t: close === ']' ? 'opt' : 'alt', alts });
      } else if (ch === ')' || ch === ']' || ch === '|') break;
      else { lit += ch; i += 1; }
    }
    flush();
    return items;
  };
  return seq();
}
function expand(items) {
  let outs = [''];
  for (const it of items) {
    if (it.t === 'lit') outs = outs.map((o) => o + it.v);
    else {
      const choices = it.alts.flatMap((a) => expand(a));
      if (it.t === 'opt') choices.push('');
      const next = [];
      for (const o of outs) for (const c of choices) next.push(o + c);
      outs = next;
      if (outs.length > 4000) outs = outs.slice(0, 4000);
    }
  }
  return outs;
}

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

/* ── noise: how real requests arrive ── */
const FILLERS_PRE = ['umm ', 'ok so ', 'hey jarvis ', 'jarvis ', 'so ', 'please ', 'arre ', 'listen '];
const FILLERS_POST = [' please', ' jarvis', ' quickly', ' yaar', ' for me', ''];
function typo(text, r, keep) {
  const ws = text.split(' ');
  const idx = ws.map((w, k) => [w, k]).filter(([w]) => w.length >= 6 && /^[a-z]+$/.test(w) && !keep.has(w));
  if (!idx.length) return text;
  const [w, k] = idx[Math.floor(r() * idx.length)];
  const p = 1 + Math.floor(r() * (w.length - 2));
  ws[k] = r() < 0.5 ? w.slice(0, p) + w.slice(p + 1) : w.slice(0, p) + w[p + 1] + w[p] + w.slice(p + 2);
  return ws.join(' ');
}
function noisy(text, kind, r, keep) {
  switch (kind) {
    case 1: return text.toLowerCase().replace(/[,.:?!']/g, '');
    case 2: return FILLERS_PRE[Math.floor(r() * FILLERS_PRE.length)] + text;
    case 3: return typo(text, r, keep);
    case 4: return text + FILLERS_POST[Math.floor(r() * FILLERS_POST.length)];
    case 5: return `${text.charAt(0).toUpperCase()}${text.slice(1)}?`;
    default: return text;
  }
}

/**
 * The benchmark's requests: { text, plan, params?, kind?, split, intent, pattern }.
 * `perPattern` variants of each pattern (fillers and noise vary), seeded.
 */
export function expandBench({ perPattern = 24, seed = 77, split } = {}) {
  const r = rng(seed);
  const out = [];
  for (const [intent, patterns] of Object.entries(BENCH)) {
    patterns.forEach(([pattern, want], pi) => {
      const which = pi % 3 === 2 ? 'test' : 'dev';
      if (split && split !== which) return;
      const shapes = [...new Set(expand(parse(pattern)).map((s) => s.replace(/\s+/g, ' ').trim()))];
      const seen = new Set();
      for (let k = 0; k < perPattern * 4 && seen.size < perPattern; k += 1) {
        let s = shapes[Math.floor(r() * shapes.length)];
        const vals = {};
        s = s.replace(/\{(\w+)\}/g, (_, slot) => {
          const pool = BENCH_FILLERS[slot];
          if (!pool) return slot;
          const v = pool[Math.floor(r() * pool.length)];
          if (slot === 'amount') { vals.amount = v[1]; return v[0]; }
          vals[slot] = v;
          return v;
        });
        const keep = new Set(Object.values(vals).flatMap((v) => String(v).toLowerCase().split(/\s+/)));
        const noise = k % 6;
        s = noisy(s, noise, r, keep).replace(/\s+/g, ' ').trim();
        if (seen.has(s)) continue;
        seen.add(s);
        const fill = (o) => (o && typeof o === 'object'
          ? Object.fromEntries(Object.entries(o).map(([key, v]) => [key, fill(v)]))
          : typeof o === 'string' && /^\{(\w+)\}$/.test(o) ? vals[o.slice(1, -1)] ?? o : o);
        out.push({ text: s, plan: want.plan, ...(want.params ? { params: fill(want.params) } : {}), ...(want.kind ? { kind: want.kind } : {}), split: which, intent, pattern, patternIndex: pi, noise, vals });
      }
    });
  }
  return out;
}

/**
 * The dev half's patterns, as training phrasings for the trained tier
 * (intent.js), by label. Test patterns are never included. Talk kinds
 * (guide, advice, small talk) are answered before the trained tier and are
 * not its job; "none" teaches it what Jarvis does not do.
 */
export function benchTraining() {
  const out = {};
  for (const [intent, patterns] of Object.entries(BENCH)) {
    // two requests in one are split by the rules, not learned as a pair
    if (intent === 'multi') continue;
    patterns.forEach(([pattern, want], pi) => {
      if (pi % 3 === 2) return;
      const label = want.kind === 'none' ? 'none' : want.kind === 'help' ? 'help.capabilities' : want.plan.length ? want.plan.join('>') : null;
      if (label) (out[label] ||= []).push(pattern);
    });
  }
  return out;
}

// The grammar helpers, for the dataset generator (scripts/jarvis-dataset.js),
// so its sentences are expanded exactly as the benchmark's are.
export { parse as parseGrammar, expand as expandGrammar, noisy, rng as benchRng };
