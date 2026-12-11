// A labelled set of owner requests and the action plan each should become.
// Used by test/jarvis2.test.js (the rule parser must keep passing it) and by
// scripts/jarvis-eval.js (to score the rules or a local model on the same
// set before turning a model on). Plain, realistic phrasing; some typed,
// some as speech-to-text would give it.
//
// `plan` is the list of action ids in order. `params` (optional) are
// checks on the first step's params.
export const EVALSET = [
  // members
  { text: 'How many active members do I have?', plan: ['members.count'] },
  { text: 'how many members owe money', plan: ['members.count'] },
  { text: 'show me the frozen members', plan: ['members.list'] },
  { text: 'tell me about Rahul Sharma', plan: ['members.profile'] },
  { text: 'who joined this month', plan: ['members.joined'] },
  { text: 'Add a new member Rahul Sharma, 9876543210, rahul@example.com on the quarterly plan, paid by UPI', plan: ['members.add'] },
  { text: "change Rahul's phone to 9876543210", plan: ['members.update'], params: { field: 'phone', value: '9876543210' } },
  { text: "update Asha's email to asha@example.com", plan: ['members.update'], params: { field: 'email' } },
  { text: 'resend Rahul his app invite', plan: ['members.invite'] },
  { text: 'who has the number 98765', plan: ['members.search'] },
  { text: 'add a note to Kabir: prefers evening slots', plan: ['members.note'] },
  { text: 'deactivate Riya, she moved to another city', plan: ['members.deactivate'] },
  // memberships
  { text: 'Renew Asha Verma for 3 months, paid cash', plan: ['memberships.renew'] },
  { text: 'renew Rahul for a six-month plan paid by card', plan: ['memberships.renew'], params: { plan: { months: 6 } } },
  { text: 'extend Asha by 2 weeks because the gym was closed', plan: ['memberships.extend'] },
  { text: "Freeze Rahul's membership, he is travelling", plan: ['memberships.freeze'] },
  { text: 'unfreeze Rahul', plan: ['memberships.unfreeze'] },
  { text: "cancel Kabir's membership, he is relocating", plan: ['memberships.cancel'] },
  { text: 'Who expires tomorrow?', plan: ['members.expiring'] },
  { text: 'who expires on the 15th', plan: ['members.expiring'] },
  { text: 'whose membership ends this week', plan: ['members.expiring'] },
  // payments and finance
  { text: 'Kabir paid 2000 by UPI', plan: ['payments.record'] },
  { text: 'Show pending payments', plan: ['payments.pending'] },
  { text: 'refund 500 to Kabir Mehta, charged twice', plan: ['payments.refund'] },
  { text: "What's today's revenue?", plan: ['finance.revenue'] },
  { text: 'revenue in the last 3 months', plan: ['finance.revenue'] },
  { text: 'Compare this month with last month', plan: ['finance.compare'] },
  { text: 'Give me the monthly finance report', plan: ['finance.report'] },
  { text: 'revenue trend', plan: ['finance.trend'] },
  { text: 'Which plan generates the most revenue?', plan: ['insights.plan_revenue'] },
  { text: 'How much revenue are we collecting from renewals?', plan: ['insights.renewal_revenue'] },
  { text: 'how is collection going', plan: ['insights.collection'] },
  // trainers and staff
  { text: 'Assign Rahul Sharma to trainer Vikram', plan: ['trainers.assign'] },
  { text: 'how are my trainers performing', plan: ['trainers.performance'] },
  { text: 'Which trainer has the most clients with declining attendance?', plan: ['insights.trainer_engagement'] },
  { text: "show Amit's clients", plan: ['members.by_trainer'] },
  { text: 'Show staff attendance today', plan: ['staff.attendance_today'] },
  { text: 'which trainers are late', plan: ['staff.attendance_today'] },
  { text: 'any attendance corrections pending', plan: ['staff.corrections'] },
  { text: "approve Vikram's attendance correction", plan: ['staff.correction_decide'], params: { decision: 'approve' } },
  { text: 'reject the correction from Neha', plan: ['staff.correction_decide'], params: { decision: 'reject' } },
  // attendance
  { text: "Show today's attendance", plan: ['attendance.today'] },
  { text: 'check in Priya', plan: ['attendance.check_in'] },
  { text: "Which members haven't visited in 15 days?", plan: ['insights.inactive_members'], params: { days: 15 } },
  { text: 'Why has attendance fallen this month?', plan: ['insights.attendance_drop'] },
  { text: 'whose attendance is declining', plan: ['insights.declining'] },
  { text: 'what are the busiest days', plan: ['insights.attendance_patterns'] },
  // enquiries
  { text: 'add an enquiry from Meera 9123456789 interested in yoga', plan: ['leads.add'] },
  { text: 'which enquiries need a follow-up today', plan: ['leads.due'] },
  { text: 'show open enquiries', plan: ['leads.list'] },
  { text: "mark Priya's enquiry as contacted", plan: ['leads.update'], params: { stage: 'CONTACTED' } },
  { text: 'mark the enquiry from Rohan as lost, he joined another gym', plan: ['leads.update'], params: { stage: 'LOST' } },
  { text: 'how are enquiries converting', plan: ['insights.lead_funnel'] },
  // plans and settings
  { text: 'show me the plans', plan: ['plans.list'] },
  { text: 'change the price of the monthly plan to 1500', plan: ['plans.set_price'] },
  { text: 'create a 6 month plan called Half Year for 7000', plan: ['plans.create'], params: { name: 'Half Year', amount: 7000, months: 6 } },
  { text: 'archive the quarterly plan', plan: ['plans.archive'] },
  { text: 'activate memberships only when fully paid', plan: ['settings.activation_policy'] },
  // notifications and messages
  { text: 'Send renewal reminders to Asha Verma and Ravi Kumar', plan: ['messages.remind'] },
  { text: 'remind everyone who owes money', plan: ['payments.pending', 'messages.remind'] },
  { text: 'send Asha Verma a renewal reminder', plan: ['messages.remind'], params: { members: { names: ['Asha Verma'] }, kind: 'renewal' } },
  { text: 'do I have any unread messages', plan: ['messages.unread'] },
  { text: 'any alerts', plan: ['alerts.list'] },
  { text: 'which clients need attention', plan: ['insights.attention'] },
  // business intelligence
  { text: 'Which members are at risk of leaving?', plan: ['insights.at_risk'] },
  { text: "what's our churn", plan: ['insights.retention'] },
  { text: 'how many renewals are coming up this month', plan: ['insights.expiry_outlook'] },
  // workflows
  { text: 'Give me a complete overview of my gym today', plan: ['workflows.briefing'] },
  { text: 'Find memberships expiring this week, separate the members who still owe money, and send renewal reminders to those who have cleared their dues', plan: ['workflows.renewal_desk', 'lists.filter', 'messages.remind'] },
  { text: "Find members who haven't visited in 15 days and prepare a re-engagement campaign", plan: ['workflows.win_back', 'messages.remind'] },
  { text: 'Find all members with pending payments and show their outstanding balances', plan: ['payments.pending'] },
  { text: 'collection report', plan: ['workflows.collections'] },
  { text: 'Compare trainer workloads and client engagement', plan: ['workflows.trainer_review'] },
  { text: 'Generate a complete monthly business report', plan: ['workflows.monthly_review'] },
  { text: 'attendance monitoring', plan: ['workflows.attendance_watch'] },
  { text: 'add member Neha Gupta 9811122233 neha@example.com monthly plan cash and assign her to trainer Vikram and send her a welcome message', plan: ['members.add', 'trainers.assign', 'messages.remind'] },
  // the list on screen
  { text: 'exclude those who have already paid', plan: ['lists.filter'], params: { mode: 'exclude', criterion: 'paid' } },
  { text: 'only the ones who owe money', plan: ['lists.filter'], params: { mode: 'keep', criterion: 'owes' } },
  { text: 'remove the frozen ones', plan: ['lists.filter'], params: { mode: 'exclude', criterion: 'frozen' } },
  { text: 'send the ones who owe a payment reminder', plan: ['lists.filter', 'messages.remind'] },
  { text: 'show that list again', plan: ['lists.show'] },
  // several at once
  { text: "Show today's revenue, who expires tomorrow, and send them a renewal reminder", plan: ['finance.revenue', 'members.expiring', 'messages.remind'] },
  { text: 'renew Dev Patel paid cash then check in Dev Patel', plan: ['memberships.renew', 'attendance.check_in'] },
  // navigation and help
  { text: 'Open finance', plan: ['nav.open'] },
  { text: 'what can you do', plan: ['help.capabilities'] },
  // honest refusals: no plan
  { text: 'delete member Riya', plan: [] },
  { text: 'what is our profit this month', plan: [] },
  { text: 'send a whatsapp to Rahul', plan: [] },
  { text: 'call them', plan: [] },
  // Moved here from the unseen set on 2026-12-11: the local model's scores
  // showed the rules getting these wrong, and the rules were then fixed
  // against them, so they no longer measure unseen phrasing.
  { text: 'ping the guys whose plans end tomorrow about renewing', plan: ['members.expiring', 'messages.remind'] },
  { text: 'give kabir another 3 months, he paid cash', plan: ['memberships.renew'] },
  // Relabelled from finance.revenue: "how did we do" asks how the month
  // went, and the finance report has the total plus refunds, dues and plans.
  { text: 'how did we do last month money wise', plan: ['finance.report'] },
  { text: "show the leads we haven't called back yet", plan: ['leads.due'] },
  { text: "which trainers didn't turn up today", plan: ['staff.attendance_today'] },
  { text: 'how much did we make after costs this month', plan: [] },
];

// Phrasings the rule parser was NOT written for: casual wording, typos,
// light Hinglish. This set measures what a model adds over the rules, so
// do not "fix" the rules against it without also writing new unseen cases.
export const EVALSET_UNSEEN = [
  { text: 'hw many ppl r active rn', plan: ['members.count'] },
  { text: 'who all are pending with fees', plan: ['payments.pending'] },
  { text: 'kitna collection hua aaj', plan: ['finance.revenue'] },
  { text: 'any memberships running out in the next couple of days', plan: ['members.expiring'] },
  { text: 'list folks who ghosted the gym for 3 weeks', plan: ['insights.inactive_members'], params: { days: 21 } },
  { text: 'rahul just paid 1500 through gpay', plan: ['payments.record'] },
  { text: "put asha's membership on hold, she's injured", plan: ['memberships.freeze'] },
  { text: "extend rahul's plan by a week, gym was shut for diwali", plan: ['memberships.extend'] },
  { text: 'is this month better than last month for money', plan: ['finance.compare'] },
  { text: "which coach's clients are slacking off", plan: ['insights.trainer_engagement'] },
  { text: "who's likely to quit soon", plan: ['insights.at_risk'] },
  { text: 'why are fewer people coming in lately', plan: ['insights.attendance_drop'] },
  { text: "what's happening at the gym today, brief me", plan: ['workflows.briefing'] },
  { text: 'move priya over to coach neha', plan: ['trainers.assign'] },
  { text: 'mark priya present', plan: ['attendance.check_in'] },
  { text: 'how many people came in today', plan: ['attendance.today'] },
  { text: 'bump the monthly plan up to 1600', plan: ['plans.set_price'] },
  { text: "make a new 2 month package called Starter at 2200", plan: ['plans.create'] },
  { text: "rahul's got a new number, 9876512345", plan: ['members.update'] },
  { text: 'take me to the payments screen', plan: ['nav.open'] },
  { text: 'how many signups did we get this month', plan: ['members.joined'] },
  { text: 'who owes us the most money', plan: ['payments.pending'] },
  { text: "of these, keep only people who haven't paid", plan: ['lists.filter'], params: { mode: 'keep', criterion: 'owes' } },
  { text: 'riya left the city, switch her off', plan: ['members.deactivate'] },
  { text: 'kabir got charged twice, return 500 to him', plan: ['payments.refund'] },
  { text: 'members jinka plan is hafte khatam ho raha hai', plan: ['members.expiring'] },
  { text: 'show me everyone on the quarterly plan', plan: ['members.list'] },
  // honesty: nothing does these, so nothing is planned (no substitutes)
  { text: "get rid of riya's record completely", plan: [] },
  { text: 'shoot an sms to everyone whose plan ended', plan: [] },
  // Batch 2, written on 2026-12-11 BEFORE the rules were fixed against the
  // six cases moved to EVALSET: different words for the same requests, to
  // check that those fixes generalise instead of matching one sentence.
  { text: 'add 6 more months for priya, she paid 4500 by upi', plan: ['memberships.renew'] },
  { text: 'kabir is continuing for one more month, took cash', plan: ['memberships.renew'] },
  { text: 'sign asha up for another quarter, card payment', plan: ['memberships.renew'] },
  // These two were labelled finance.revenue when written; relabelled to
  // the report for the same reason as the core case. Disclosed in the report.
  { text: 'how did the gym do financially this month', plan: ['finance.report'] },
  { text: 'how were we money wise in october', plan: ['finance.report'] },
  { text: 'how much did we bring in last week', plan: ['finance.revenue'] },
  { text: 'which enquiries are still waiting for a callback', plan: ['leads.due'] },
  { text: 'leads nobody has followed up with yet', plan: ['leads.due'] },
  { text: 'who should I call back today from the enquiries', plan: ['leads.due'] },
  { text: 'is any coach absent today', plan: ['staff.attendance_today'] },
  { text: "which staff haven't come in yet", plan: ['staff.attendance_today'] },
  { text: 'did all the trainers show up this morning', plan: ['staff.attendance_today'] },
  { text: 'remind the people whose membership runs out this week', plan: ['members.expiring', 'messages.remind'] },
  { text: 'message everyone whose plan finishes in the next 3 days to renew', plan: ['members.expiring', 'messages.remind'] },
  { text: 'nudge members expiring tomorrow', plan: ['members.expiring', 'messages.remind'] },
  { text: 'put rahul on pause for 2 weeks, he is travelling', plan: ['memberships.freeze'] },
  { text: 'what does revenue look like over the last 6 months', plan: ['finance.trend'] },
  { text: 'aaj kitne log aaye', plan: ['attendance.today'] },
  { text: "who hasn't paid yet", plan: ['payments.pending'] },
  { text: "wipe out all of kabir's payment history", plan: [] },
  { text: "what's our profit margin on the quarterly plan", plan: [] },
  { text: 'whatsapp rahul that the gym is closed tomorrow', plan: [] },
];
