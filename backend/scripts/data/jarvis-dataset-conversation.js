// Conversation and safety patterns for the Gym OS dataset
// (scripts/jarvis-dataset.js): what the benchmark and the training text
// barely cover -- prohibitions, "should I" questions, a "yes" with nothing
// waiting, the owner's own life, closings, and requests missing a detail.
//
// Written by the same hand as the fixes in planner.js / replies.js, so a
// score on these says the fixes hold, not that real owners are covered.
// Split by pattern like the benchmark: every third pattern is sealed test.
//
// Each: [grammar, expected]. Grammar as in bench.js: (a|b) one of,
// [x] optional, {slot} a filler. Expected: { kind } or { plan, params }.

const K = (kind) => ({ kind });
const P = (...plan) => ({ plan });

export const CONVERSATION = {
  prohibition: [
    ["(don't|do not|never) renew {name}['s membership]", K('prohibition')],
    ['(please |)(do not|dont) send (any |)reminders (to {name}|today|to my members)', K('prohibition')],
    ['{name} ka membership (renew|freeze|cancel) mat (karna|karo)', K('prohibition')],
    ['no need to (freeze|extend) {name}[\'s membership]', K('prohibition')],
    ['never (deactivate|remove) {name}', K('prohibition')],
    ["(don't|do not) (message|whatsapp|text) {name} [again]", K('prohibition')],
    ["(don't|do not) record (that|the) payment [for {name}]", K('prohibition')],
    ['{name} ko reminder mat (bhejo|bhejna)', K('prohibition')],
    ["you (don't|do not) (need|have) to (cancel|freeze) {name}['s membership]", K('prohibition')],
  ],
  should_i: [
    ["should (i|we) renew {name}['s membership][?]", { plan: ['members.profile'], params: { member: { name: '{name}' } } }],
    ["should (i|we) freeze {name}['s membership] [for a while][?]", { plan: ['members.profile'], params: { member: { name: '{name}' } } }],
    ['should (i|we) extend {name}[\'s membership] by (a week|10 days)[?]', { plan: ['members.profile'], params: { member: { name: '{name}' } } }],
    ['(do|should) i (really |)need to renew {name}[?]', { plan: ['members.profile'], params: { member: { name: '{name}' } } }],
    ["should we cancel {name}['s membership][?]", { plan: ['members.profile'], params: { member: { name: '{name}' } } }],
    ['shall (i|we) assign {name} to {trainer}[?]', { plan: ['members.profile'], params: { member: { name: '{name}' } } }],
  ],
  nothing_pending: [
    ['(yes|yeah|yep|haan|ok) (proceed|go ahead|do it|kar do)', K('nothing_pending')],
    ['(yes please|sure|haan ji)[, go ahead]', K('nothing_pending')],
    ['(go ahead|proceed|confirm it)[ jarvis]', K('nothing_pending')],
    ['(yes|haan)[,] (send it|bhej do)', K('nothing_pending')],
  ],
  closing: [
    ["(that's all|thats all|that is all) for (now|today)[ jarvis]", K('chit')],
    ['(thanks|thank you|thanks a lot|shukriya)[ jarvis]', K('chit')],
    ["(bye|goodbye|see you)[ jarvis][, that's it]", K('chit')],
    ["(i'm|im) all set[ thanks]", K('chit')],
    ['(ok|okay) (thanks|thank you)[ that will do]', K('chit')],
    ['(dhanyavaad|bahut shukriya)[ jarvis]', K('chit')],
  ],
  outside: [
    ['(turn|switch) (off|on) the (lights|fan|ac) in the (bedroom|kitchen|living room)', K('none')],
    ['set an alarm for (6|7|8) (am|in the morning)', K('none')],
    ["(what's|what is) the weather (like |)(today|tomorrow|this weekend)", K('none')],
    ['play (some music|my playlist|songs by arijit singh)', K('none')],
    ['(order|get me) a pizza [for dinner]', K('none')],
    ['book (a cab|an uber) to the airport', K('none')],
    ["(what's|what is) my bank balance", K('none')],
    ['(on|add to) my to do list[,] (buy milk|call the plumber|pick up dry cleaning)', K('none')],
    ['(kal|aaj) ka mausam kaisa (hai|rahega)', K('none')],
    ['(gaana|music) (bajao|chalao)', K('none')],
    ['remind me to call my (mom|dad|wife) (tonight|tomorrow)', K('none')],
    ['(how far is|directions to) the (railway station|airport) from here', K('none')],
  ],
  missing: [
    ['renew (the|a|this) membership', P('memberships.renew')],
    ['record a (payment|fee payment)', P('payments.record')],
    ['freeze (a|the) membership', P('memberships.freeze')],
    ['(add|register) a new member', P('members.add')],
    ['assign a trainer', P('trainers.assign')],
    ['(mark|record) (a|an) (attendance|check in)', P('attendance.check_in')],
    ['extend (a|the) membership', P('memberships.extend')],
    ['(add|create) a (new |)lead', P('leads.add')],
  ],
};
