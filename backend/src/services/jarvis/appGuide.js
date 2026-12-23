// ============================================================
// THE APP GUIDE -- what Jarvis knows about Barbell itself.
//
// "How do I add a trainer?", "where do I see revenue?", "what is the Today
// page?", "can members pay online?", "plans kahan hain?". A person who
// knows the app answers those in a sentence or two and offers to take you
// there; Jarvis does the same.
//
// Every answer here was written from the page it describes (each page's
// header comment says what it does) and from what Jarvis can really do
// (registry.js). Nothing is guessed: a feature that isn't in the app is
// not described. Offers are fixed look-ups or "open <page>" requests, and
// a test checks each one plans to a read.
//
// The same entries are handed to the local model, when it answers a
// general question, as facts about the app -- so it doesn't invent menus.
// ============================================================

const lower = (t) => String(t || '').toLowerCase().replace(/[’‘]/g, "'")
  .replace(/^\s*(?:hey |ok |okay |hi )?jarvis[,!. ]*/i, '')
  .replace(/[,!. ]*jarvis\s*$/i, '')
  .replace(/\s+/g, ' ')
  .trim();

/** A question about using the app, not a request to do something now. */
const HOW = /^(?:(?:so|ok|okay|and|but|um|hey|please|tell me|bata(?:o|ana)?)[, ]+)?(?:how (?:do|can|should|would|could|will) (?:i|we|you|they|(?:my |our |the |a |new |existing )?(?:staff|managers?|desk|trainers?|members?|clients?|people))|how to|how does|how do (?:\w+ ){1,3}work|how is|how are|where (?:do|can|is|are|will|should|would)|where'?s|what(?:'s| is| are| does| do)|which (?:page|screen|section|menu|tab)|can (?:i|we|my|members|clients|trainers|managers|the desk|staff|it)|is there|is it possible|does (?:barbell|the app|this app|it|jarvis)|do (?:i|we) (?:have|need|get)|explain|tell me (?:about|how)|show me how|teach me|help me (?:with|to|understand)|i (?:want|need) to (?:know|learn|understand) how|what happens (?:when|if))\b/;
const HOW_HI = /\b(?:kaise|kaisey|kese|kahan|kaha|kidhar|kya hai|kya hota|kya karta|kya kar sakta|kaam kaise)\b/;
/** Business questions belong to advice ("how do I get members to renew?"). */
const ADVICE_LIKE = /\bhow (?:should|much should|would you) (?:i|we)? ?(?:price|charge|set (?:my |our |the )?(?:prices?|fees))\b|\b(?:get (?:more|new)|more (?:members|people|clients|sales|money)|grow|increase|improve|boost|motivate|retain|keep (?:members|people)|convince|encourage|persuade|attract|stop (?:losing|members))\b|\b(?:get|make) (?:members|people|clients|them) (?:to )?(?:renew|pay|come|stay|join)\b/;

/**
 * Each: key, re (tested against the lower-cased question), text (said and
 * shown: at most three sentences), offer (a request Jarvis runs on "yes").
 */
export const GUIDE = [
  {
    key: 'jarvis_learning',
    re: /\b(?:you|jarvis)\b.*\b(?:learn|remember|teach|memory|forget)\b|\b(?:learn|teach|train|remember)\b.*\b(?:you|jarvis)\b/,
    text: "I learn your words as we go: when I get something wrong and you pick the right one, or say \"no, I meant…\", I remember it, and you can teach me directly: \"when I say collection, I mean pending payments\". Say \"what have you learned\" to see it all, and \"forget that\" to undo the last one. I also keep my answers to general questions, with nothing about you or your gym in them, so the same question is answered at once next time.",
  },
  {
    key: 'jarvis_mode',
    re: /\b(?:jarvis mode|wake word|always listen\w*|hands ?free|keep listening|voice mode|talk to (?:you|jarvis)|say (?:your name|jarvis))\b/,
    text: "Turn on Jarvis mode and I listen in the background. Say Jarvis and what you need; after I answer, just keep talking for a few seconds without my name. Say \"stop\" to cut me off, or \"go to sleep\" to turn it off.",
  },
  {
    key: 'jarvis_voice',
    re: /\b(?:your voice|jarvis'?s? voice|change (?:the |your )?voice|voice settings|speak (?:faster|slower)|elevenlabs|premium voice|robotic)\b/,
    text: "Voice settings, next to the microphone, picks my voice and how fast I speak. The most natural voice is the premium one, which needs an ElevenLabs key on the server; without it I use the best voice your browser has, and Microsoft Edge has the most natural free ones.",
  },
  {
    key: 'jarvis_what',
    re: /\b(?:what can (?:you|jarvis) do|what (?:are|is) (?:you|jarvis)|what do you do)\b/,
    text: "I run the gym with you: members, renewals, payments, attendance, trainers, enquiries, reports and reminders. Ask me anything about them, or tell me what to change, and I'll ask before anything important.",
    offer: { text: 'what can you do', label: 'Everything I can do' },
  },
  {
    key: 'import_members',
    re: /\b(?:import|upload|bring in|migrate|move)\b.*\b(?:members?|clients?|data|list|excel|csv|sheet|register|software)\b|\bbring\b.*\b(?:members?|clients?)\b.*\bin\b|\b(?:excel|csv|spreadsheet)\b.*\b(?:members?|import|upload)\b|\bexisting members\b/,
    text: 'To bring your existing members in, go to Members, Import. Upload an Excel or CSV file, or type them in; match the columns; and Barbell checks every row before anything is added: ready, already a member, a duplicate, or needs fixing. It is safe to run again, and nobody gets a login until they accept an invite.',
    offer: { text: 'open import members', label: 'Import members' },
  },
  {
    key: 'add_member',
    re: /\b(?:add|register|enrol+|sign ?up|onboard|create|join)\b(?!.*\bmore\b).*\b(?:new )?(?:members?|clients?|customers?|person|someone|people)\b|\bnew (?:member|admission|joining)\b|\b(?:member|admission) (?:kaise|add)\b/,
    text: 'In the Manager Portal, open Members and choose New member. You fill in their details, then the plan and payment, then check and save: that one save creates the membership, the payment and the receipt together. Or just tell me: "add a new member Rahul Sharma, phone 98765 43210".',
  },
  {
    key: 'renew',
    re: /\brenew(?:al|ing)?\b.*\b(?:membership|member|plan|someone|it|them)\b|\b(?:do|make|process|record|take) (?:a )?renewal\b|\brenew(?:al)? kaise\b/,
    text: 'Open the member in the Manager Portal and choose Renew, then pick the plan and take the payment. Or tell me: "renew Rahul for 3 months".',
    offer: { text: 'who expires this week', label: 'Expiring this week' },
  },
  {
    key: 'freeze',
    re: /\b(?:freeze|frozen|pause|hold|unfreeze)\b.*\b(?:membership|member|plan|someone|it)\b|\bfreeze kaise\b/,
    text: 'On the member\'s profile, choose Freeze and give a reason, then Unfreeze when they\'re back. Or tell me: "freeze Neha\'s membership".',
  },
  {
    key: 'record_payment',
    re: /\b(?:record|take|add|enter|log|collect|accept)\b.*\b(?:payment|fees?|money|cash|upi)\b|\bpayment (?:kaise|entry)\b/,
    text: 'A payment is recorded against a membership, from the member\'s profile, and it gets a receipt. Or tell me: "Rahul paid 2000 by UPI", and I\'ll check it with you first.',
  },
  {
    key: 'refund',
    re: /\b(?:refund(?:s|ed|ing)?|return (?:the )?money|money back|correct(?:ion)? (?:a |the )?payment|wrong payment|edit (?:a |the )?payment|undo (?:a |the )?payment)\b/,
    text: "Payments are never edited. A refund or a correction is made against the payment, from the member's profile, so the original stays on record. I can do it too, and I'll always ask you to confirm on screen.",
  },
  {
    key: 'dues',
    re: /\b(?:dues|owe|owes|owing|pending (?:payments?|fees|money)|unpaid|balance due|udhaar|udhar|baaki|baki)\b/,
    text: 'Today, in the Manager Portal, lists who owes money next to whose membership is ending and which enquiries are due a call. Each row has Call and WhatsApp buttons with the message already typed.',
    offer: { text: 'show pending payments', label: 'Pending payments' },
  },
  {
    key: 'today_page',
    re: /\btoday(?:'s)? (?:page|screen|list|tab|worklist)\b|\bworklist\b|\bwhat (?:is|does) today\b/,
    text: "Today is the desk's worklist: memberships ending or just ended, who owes money, enquiries due a call, and birthdays. Each row has Call and WhatsApp, with the message already typed, and opens the member.",
    offer: { text: 'open today', label: 'Open Today' },
  },
  {
    key: 'checkin',
    re: /\bcheck(?:\s|-)?(?:\w+ )?ins?\b|\bmark (?:a )?(?:member'?s? )?(?:attendance|present)\b|\bentry (?:kaise|karna)\b/,
    text: 'At the Check-in desk in the Manager Portal, type a few letters of a name or the last digits of a phone number and press Enter. It warns you if their membership has ended, is frozen, or they owe money. Or tell me: "check in Amit".',
    offer: { text: 'open check in desk', label: 'Check-in desk' },
  },
  {
    key: 'enquiries',
    re: /\b(?:enquir\w*|inquir\w*|leads?|walk ?ins?|prospects?|trial)\b/,
    text: "Enquiries are people who asked about the gym and haven't joined. Each one moves from New to Contacted to Trial to Joined, or Lost with a reason, and has a next follow-up date; the ones due show on Today. Register turns an enquiry into a member with their details already filled in.",
    offer: { text: 'show open leads', label: 'Open enquiries' },
  },
  {
    key: 'plans',
    re: /\b(?:plans?|packages?|price list|pricing|prices?|membership types?)\b/,
    text: 'Plans is the gym\'s price list, in the Manager Portal. A new price only applies to memberships sold from then on, and an old plan is archived rather than deleted. I can change a price too, after you confirm: "make the quarterly plan 3200".',
    offer: { text: 'show plans', label: 'Current plans' },
  },
  {
    key: 'reports',
    re: /\b(?:reports?|export|csv|excel|download (?:the )?data|accounts|statement)\b/,
    text: 'Reports, in the Manager Portal, shows registrations, renewals, collections and dues for any dates you pick, and exports each as a CSV file. For why the numbers moved, open Insights.',
    offer: { text: 'open reports', label: 'Open Reports' },
  },
  {
    key: 'revenue',
    re: /\b(?:revenue|income|earnings|collections?|kamai|sales)\b/,
    text: "Insights shows why revenue moved: who joined against who left, renewals, and whether people are actually coming in. For the money itself, ask me, or open Reports in the Manager Portal.",
    offer: { text: "what's this month's revenue", label: "This month's revenue" },
  },
  {
    key: 'managers',
    re: /\b(?:managers?|front ?desk staff|receptionist|desk staff|staff access|permissions?|roles?|give access|login for (?:my )?staff)\b/,
    text: "Only you can add managers, from Managers in the Manager Portal. Each one gets a one-time link to choose their own password, you choose what each can do, and a change applies on their very next action.",
    offer: { text: 'open staff', label: 'Open Managers' },
  },
  {
    key: 'activation',
    re: /\b(?:activation|activate|start date|when (?:does|do|will) (?:a |the )?membership(?:s)? start)\b/,
    text: 'Portal settings decides when a membership sold at the desk becomes active. I can tell you the current setting, and change it after you confirm on screen.',
    offer: { text: 'show membership settings', label: 'Current setting' },
  },
  {
    key: 'trainer_add',
    re: /\b(?:add|invite|hire|onboard|register|join)\b.*\b(?:trainers?|coach(?:es)?)\b/,
    text: 'Invite a trainer from Join codes: they scan the trainer code, or open the link, and join your gym. Then they show up under Trainers.',
    offer: { text: 'open join codes', label: 'Join codes' },
  },
  {
    key: 'trainer_assign',
    re: /\b(?:assign|change|move|switch)\b.*\btrainer\b|\btrainer (?:assign|change)\b/,
    text: 'Assign a trainer from the member\'s profile, or tell me: "assign Priya to trainer Rohit".',
    offer: { text: 'show trainers', label: 'Trainers' },
  },
  {
    key: 'trainers',
    re: /\b(?:trainers?|coaches|coach)\b/,
    text: 'Trainers shows each trainer\'s load: how many clients they have against their capacity, so you can see who has room and who is carrying too many.',
    offer: { text: 'show trainers', label: 'Trainers' },
  },
  {
    key: 'staff_attendance',
    re: /\b(?:staff|trainer|employee)s? (?:attendance|shifts?|present|absent)\b|\bshifts?\b/,
    text: 'Attendance has a Trainers tab for staff: who has checked in for their shift today. Attendance corrections your staff ask for wait for you to approve.',
    offer: { text: 'show staff attendance today', label: 'Staff today' },
  },
  {
    key: 'attendance',
    re: /\battendance\b|\bwho (?:came|comes)\b|\bvisits?\b/,
    text: 'Attendance, under Front desk, shows who came in, for members and for trainers, in one place.',
    offer: { text: "show today's attendance", label: "Today's attendance" },
  },
  {
    key: 'crowd',
    re: /\b(?:live crowd|crowd|occupancy|how (?:many people are |busy)|inside (?:right )?now)\b/,
    text: "Live crowd shows how many people are inside right now, how fresh that number is, and whether the door devices are healthy. It's switched on in Settings, Gym and member app.",
    offer: { text: 'open live crowd', label: 'Live crowd' },
  },
  {
    key: 'access',
    re: /\b(?:doors?|access control|biometric|turnstile|gate|essl|fingerprint|face (?:scan|recognition)|rfid)\b/,
    text: "Door access, under Front desk, connects the gym's doors and biometric devices to Barbell and runs them from there. It only offers devices it really supports, and never calls a connection working just because it saved.",
    offer: { text: 'open door access', label: 'Door access' },
  },
  {
    key: 'on_app',
    re: /\b(?:on barbell|invit\w+ (?:members?|people|everyone)|members? (?:join|get on|use|download|install) (?:the )?app|link (?:an? )?(?:existing )?(?:barbell )?account)\b/,
    text: 'App invites, under Members in the Manager Portal, shows who has their own app account and who doesn\'t yet, and sends invites by email, WhatsApp, a link or a QR code. An invite works for 14 days; the member confirms their email with a 6-digit code, or links the Barbell account they already have. Or tell me: "invite everyone who isn\'t on the app".',
    offer: { text: 'who is not on the app yet', label: 'Who is not on the app' },
  },
  {
    key: 'setup',
    re: /\b(?:set ?-?up (?:my|the|our|a) gym|setup checklist|set-?up (?:checklist|page|steps?)|get(?:ting)? started|start using barbell|launch (?:my|the) gym)\b/,
    text: 'Set up your gym, in the Manager Portal, is a checklist: gym details and plans are needed; trainers, managers, your existing members, check-in and online payments can come later. Steps tick themselves off as the data goes in, and then you launch.',
    offer: { text: 'what is left to set up', label: "What's left to set up" },
  },
  {
    key: 'health',
    re: /\b(?:health (?:declaration|form|questions?)|waivers?|disclaimer|medical (?:form|history|conditions?)|par-?q)\b/,
    text: "Each member signs a health declaration and waiver, in their app or on your device from their page. You see who has signed, while the answers themselves are only for people you give the health permission. Ask me \"who hasn't signed the health form\", and choose in the Manager Portal's Settings whether members are asked in their app.",
    offer: { text: "who hasn't signed the health form", label: "Who hasn't signed" },
  },
  {
    key: 'concerns',
    re: /\b(?:private concerns?|concerns?|complaints?|complain|report an? (?:issue|problem))\b/,
    text: 'Members and trainers can raise a private concern with you: equipment, hygiene, trainer feedback or something else, with a photo if they like. Feedback about a trainer can be anonymous, and trainers see only the equipment and hygiene ones. You mark each one in progress or resolved, and the person is told.',
    offer: { text: 'show open concerns', label: 'Open concerns' },
  },
  {
    key: 'security',
    re: /\b(?:two[- ]?(?:step|factor)|2fa|authenticator|recovery codes?|secure my account|sign[- ]?in codes?|security)\b/,
    text: 'Two-step sign-in is in Settings. After your password you also enter a code from an authenticator app on your phone, so a stolen password is not enough. Keep the recovery codes somewhere safe for a lost phone; turning it on signs out every other device.',
    offer: { text: 'open two-step sign-in', label: 'Two-step sign-in' },
  },
  {
    key: 'qr',
    re: /\b(?:qr|join (?:link|code)|sign ?up link|gym code|invite (?:members?|people|clients?))\b/,
    text: 'Join codes, under Front desk, lets people join your gym by scanning a QR code, as a member or a trainer. Your join link opens a sign-up screen in your gym\'s colours with your gym code already filled in.',
    offer: { text: 'open join codes', label: 'Join codes' },
  },
  {
    key: 'app_invite',
    re: /\b(?:member app|their app|app invite|invite (?:to|for) the app|download the app|login for (?:a )?member)\b/,
    text: 'Members get their own app for their workouts, nutrition, progress, their membership and the gym community. I can send a member their app invite: "send Rahul his app invite".',
  },
  {
    key: 'client_progress',
    re: /\b(?:body )?measurements?\b|\b(?:body )?weight\b|\bbody fat\b|\bprogress (?:photos?|pics?|pictures?)\b|\b(?:his|her|their|\w+'s) progress\b|\bbmi\b/,
    text: "A member's progress -- weight, body measurements and photos -- is logged from their own app, and you see it in Coaching, Clients, on their page.",
    offer: { text: 'open clients', label: 'Coaching clients' },
  },
  {
    key: 'branding',
    re: /\b(?:brand\w*|logo|colou?rs?|theme|white ?label|own app|look of)\b/,
    text: "Branding, in Settings, sets your gym's two colours and logo, and gives you the join link that opens sign-up in your gym's look.",
    offer: { text: 'open branding', label: 'Branding' },
  },
  {
    key: 'online_pay',
    re: /\b(?:online|razorpay|upi link|payment link|pay (?:online|by link)|bank account|payouts?|get paid|card payments?)\b/,
    text: "Members can pay online straight into your bank once you set up Getting paid, in Settings, with your payout account. Barbell never stores card details.",
    offer: { text: 'open payouts', label: 'Getting paid' },
  },
  {
    key: 'billing',
    re: /\b(?:subscription|billing|barbell plan|my plan|invoice|upgrade|capacity|how many clients|barbell (?:bill|fees?|charges?|payment)|my bill)\b/,
    text: 'Plan and billing, in Settings, shows your Barbell plan: how many clients it covers, when it renews, and your receipts.',
    offer: { text: 'open billing', label: 'Plan & billing' },
  },
  {
    key: 'reminders',
    re: /^(?!.*\bai reminders?\b).*\b(?:remind\w*|whatsapp|sms|text (?:members|them)|message (?:members|everyone|all)|bulk message|broadcast)\b/,
    text: 'I can send reminders for you, for example "remind everyone whose membership ends this week", and I show you the list before anything is sent. For automatic ones by AI call, WhatsApp and SMS, there\'s AI reminders, under Messages.',
    offer: { text: 'who expires this week', label: 'Expiring this week' },
  },
  {
    key: 'ai_comm',
    re: /\b(?:ai (?:communication|reminders?|calls?|follow ?ups?)|campaigns?|follow ?ups?|automatic (?:calls?|messages?))\b/,
    text: "AI reminders, under Messages, call and message members for you when a membership is ending, a payment is pending, someone stops coming or a new member hasn't come in. Set-up is three steps, only members who agreed are contacted, and the call minutes and messages are bought separately from your plan. I can turn it on or off, pause one reminder, and tell you who wants to talk to you.",
    offer: { text: 'which ai reminders are on', label: 'Which reminders are on' },
  },
  {
    key: 'messages',
    re: /\b(?:messages?|inbox|chats?)\b/,
    text: 'Messages is your inbox with members: the latest conversations first, with the unread ones marked. Ask me "any unread messages?" to hear who has written.',
    offer: { text: 'show unread messages', label: 'Unread messages' },
  },
  {
    key: 'alerts',
    re: /\b(?:needs attention|alerts?|warnings?|at risk|slipping)\b/,
    text: 'Needs attention, under Members, lists the people who are slipping, one row each with the reason. Tap a name to see why, then mark them done, and they stay off the list for a week unless it gets worse. Or tell me: "mark Rahul as done in needs attention".',
    offer: { text: 'show open alerts', label: 'Who needs attention' },
  },
  {
    key: 'insights',
    re: /\b(?:insights?|analytics|charts?|graphs?|churn|retention|trends?)\b/,
    text: 'Insights explains why the numbers moved: joins against departures, renewals, and whether people are actually turning up. Ask me "how is the gym doing?" for the short version.',
    offer: { text: 'how is the gym doing', label: 'How the gym is doing' },
  },
  {
    key: 'workouts',
    re: /\b(?:workouts?|programs?|programmes?|exercises?|training plans?|routines?)\b/,
    text: 'Workouts, under Coaching, holds your training programs and templates, built from the exercise library.',
    offer: { text: 'open workouts', label: 'Workouts' },
  },
  {
    key: 'nutrition',
    re: /\b(?:nutrition|diet|meal plans?|food|calories|macros)\b/,
    text: 'In Nutrition, you write each meal the way you\'d say it, like "2 roti, 150 grams dal", and the food model works out the calories and macros of every item.',
    offer: { text: 'open nutrition', label: 'Nutrition' },
  },
  {
    key: 'client_reports',
    re: /\b(?:client|progress) reports?\b|\bpdf\b/,
    text: 'Client reports, under Coaching, are progress reports for your coaching clients that you can share as a PDF.',
  },
  {
    key: 'tournaments',
    re: /\b(?:tournaments?|competitions?|challenges?|events?)\b/,
    text: 'Tournaments, under Coaching, is where you run competitions and challenges for your members.',
    offer: { text: 'open tournaments', label: 'Tournaments' },
  },
  {
    key: 'gym_settings',
    re: /\b(?:gym (?:name|details|settings|profile|address|timings?|hours)|opening hours|community|leaderboards?)\b/,
    text: "Settings, Gym and member app, holds the gym's name and sign-up code, capacity, the live-crowd switch, what members may change in their workouts, and the community.",
    offer: { text: 'open gym details', label: 'Gym and member app' },
  },
  {
    key: 'deactivate',
    re: /\b(?:deactivate|remove|delete|cancel|stop)\b.*\b(?:members?|membership|client)\b/,
    text: "Deactivate a member, or cancel a membership, from their profile, with a reason. Nothing is deleted, so their history stays. I can do it too, and I'll always ask you to confirm on screen.",
  },
  {
    key: 'edit_member',
    re: /\b(?:change|edit|update|correct)\b.*\b(?:phone|number|email|name|details|address)\b/,
    text: 'Change a member\'s details from their profile, with Edit details, or tell me: "change Rahul\'s phone to 98765 43210".',
  },
  {
    key: 'manager_portal',
    re: /\b(?:manager portal|portal|front desk screen|desk screen)\b/,
    text: "The Manager Portal is the front desk's screen: Today, Check-in, Members, Enquiries, Payments, Plans, Reports, Managers and Settings. Your managers see only the parts you allow.",
    offer: { text: 'open manager portal', label: 'Manager Portal' },
  },
  {
    key: 'home',
    re: /\b(?:home|dashboard|main screen|overview)\b/,
    text: 'Home is your daily overview, with every section one tap away. For a spoken summary, ask me "how is the gym doing today?".',
    offer: { text: 'how is the gym doing', label: 'How the gym is doing' },
  },
  {
    key: 'settings',
    re: /\bsettings?\b/,
    text: "Settings is one list: the gym and member app, branding, getting paid, two-step sign-in, and your Barbell plan and billing. Each row says what's inside and opens it.",
    offer: { text: 'open settings', label: 'Settings' },
  },
];

/** A question about how to use the app -> { key, text, offer }, else null. */
export function guideFor(text) {
  const t = lower(text);
  if (!t || t.length > 200) return null;
  if (!HOW.test(t) && !HOW_HI.test(t)) return null;
  if (ADVICE_LIKE.test(t)) return null;
  const g = GUIDE.find((e) => e.re.test(t));
  // "How do I…", "how does X work", "explain…", "kaise": the owner wants to
  // know how, not the data -- this beats a plain look-up. "Where is…" and
  // "what are…" may want the data itself, so a look-up wins those.
  const strong = /^(?:how (?:do|can|should) (?:i|we)|how (?:do|does|can) (?:my |the |our |a |existing |new )?(?:members?|clients?|people|trainers?|managers?|staff|they)\b|how to|how does|how do (?:\w+ ){1,3}work|explain|teach me|show me how|what (?:is|does) (?:the |a |an )?[\w ]{2,30}(?:page|screen|tab|section|portal|feature|for|mean)\b)/.test(t)
    // "kitne plans hai aur unka price kya hai" asks for the data, not how the page works
    || (HOW_HI.test(t) && !/^(?:kitne|kitna|kitni|kaun|kon|kisne|kis kis|kab)\b/.test(t));
  return g ? { key: g.key, text: g.text, offer: g.offer || null, strong } : null;
}

/**
 * The part of the app a request is about, when nothing could do it:
 * "change the logo", "I want to set up online payments". Not only "how"
 * questions -- used only after the rules, the trained tier and the model
 * all came up empty, so it never takes a request Jarvis can do.
 */
// A topic that names one part of the app beats a general one: "make a
// workout plan" is Workouts, not membership plans.
export const SPECIFIC = ['workouts', 'nutrition', 'client_progress', 'tournaments', 'client_reports', 'crowd', 'access', 'qr', 'branding', 'online_pay', 'billing', 'gym_settings', 'ai_comm', 'app_invite', 'managers', 'import_members', 'on_app', 'setup', 'health', 'concerns', 'security'];
export function guideTopic(text) {
  const t = lower(text);
  if (!t || t.length > 200 || ADVICE_LIKE.test(t)) return null;
  const hits = GUIDE.filter((e) => e.re.test(t));
  const g = hits.find((e) => SPECIFIC.includes(e.key)) || hits[0];
  return g ? { key: g.key, text: g.text, offer: g.offer || null } : null;
}

const STOP = new Set('a an the and or of to in on at for with by from is are was be it this that my our your i we you me do does did how what where which who can could should would will there here about please tell show'.split(' '));
const stem = (w) => w.replace(/ies$/, 'y').replace(/(?:es|s)$/, '');
const terms = (t) => lower(t).replace(/[^a-z0-9 ]+/g, ' ').split(' ').filter((w) => w.length > 2 && !STOP.has(w)).map(stem);

/**
 * The guide entries most related to a question, for the local model's
 * prompt: plain facts about the app, so it never invents a menu.
 */
export function guideFacts(text, n = 2) {
  const want = new Set(terms(text));
  if (!want.size) return [];
  const scored = GUIDE.map((e) => {
    const hit = e.re.test(lower(text)) ? 3 : 0;
    const words = terms(`${e.key.replace(/_/g, ' ')} ${e.text}`);
    return { e, s: hit + words.filter((w) => want.has(w)).length / Math.sqrt(words.length + 4) };
  }).filter((x) => x.s > 0.35).sort((a, b) => b.s - a.s);
  return scored.slice(0, n).map((x) => x.e.text);
}

/** One paragraph about the whole app, always given to the local model. */
export const APP_OVERVIEW = 'About the app: Barbell is the gym management app this gym uses. The owner\'s workspace has Home, Members (with Needs attention, and Concerns raised privately with the owner), Front desk (Attendance, Live crowd, Door access, Join codes), Payments (who still has to pay, memberships and plans), Messages (with AI reminders: automatic calls and messages to members, with one on/off switch), Coaching (Workouts, Nutrition, Client reports, Tournaments), Trainers, Insights and Settings (Gym and member app, Branding, Getting paid, Plan and billing, and two-step sign-in). The Manager Portal is the front desk\'s screen: Today, Check-in, Members (with Enquiries, App invites for who has the app, and Import to bring existing members in from Excel or CSV), Payments (with Plans), Insights (with Reports) and Settings (with Managers and Set up your gym, the checklist). Members have their own app for workouts, nutrition, progress, their membership and the gym community. Jarvis, you, can look things up and make changes in the app when the owner asks, checked against their permissions, and asks before the bigger changes.';
