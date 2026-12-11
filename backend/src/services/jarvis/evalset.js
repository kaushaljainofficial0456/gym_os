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
];
