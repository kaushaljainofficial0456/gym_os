// ============================================================
// NAVIGATION REGISTRY (server half). Jarvis opens pages by id, never by
// URL or screen position. The browser maps each id to a route in
// frontend/src/pages/jarvis/navRegistry.js -- a test keeps the two lists
// identical. Words are what the owner might say for that page. `params`
// are only the ones that page itself reads from its address (?status=,
// ?tab=...), so opening a page never needs a click at a screen position.
// ============================================================
export const NAV_PAGES = [
  { id: 'home', label: 'Home', words: ['home', 'dashboard', 'main screen', 'overview page'] },
  { id: 'portal', label: 'Manager Portal', words: ['manager portal', 'portal', 'front desk portal'] },
  { id: 'members', label: 'Members', words: ['members', 'member list', 'directory', 'member directory'], params: ['status', 'owes', 'q', 'plan', 'payment', 'waiver', 'sort', 'from', 'to'] },
  { id: 'member', label: 'Member profile', words: ['profile', 'member profile'], params: ['id'] },
  { id: 'new_member', label: 'New member form', words: ['new member', 'add member form', 'registration', 'register form'], params: ['lead'] },
  { id: 'import_members', label: 'Import members', words: ['import members', 'member import', 'import', 'upload members', 'excel import', 'csv import'] },
  { id: 'onboarding', label: 'App invites', words: ['on barbell', 'app invites', 'member invites', 'invitations', 'onboarding'], params: ['status', 'q'] },
  { id: 'setup', label: 'Set up your gym', words: ['set up', 'setup', 'set-up', 'setup checklist', 'set-up checklist', 'launch checklist'] },
  { id: 'today', label: 'Today', words: ['today', 'worklist', 'renewals list', 'to do', 'todo'] },
  { id: 'checkin', label: 'Check-in desk', words: ['check in', 'check-in', 'checkin', 'front desk', 'desk'] },
  { id: 'leads', label: 'Enquiries', words: ['enquiries', 'inquiries', 'leads', 'enquiry'], params: ['open', 'new'] },
  { id: 'plans', label: 'Plans', words: ['plans', 'membership plans', 'pricing', 'packages'] },
  { id: 'payments', label: 'Payments', words: ['payments', 'collections', 'receipts'] },
  { id: 'reports', label: 'Reports', words: ['reports', 'finance', 'finance report', 'revenue report', 'accounts'] },
  { id: 'staff', label: 'Managers', words: ['staff', 'managers', 'team'] },
  { id: 'portal_settings', label: 'Portal settings', words: ['portal settings', 'activation policy'] },
  { id: 'trainers', label: 'Trainers', words: ['trainers', 'coaches', 'trainer list'] },
  { id: 'clients', label: 'Coaching clients', words: ['clients', 'coaching', 'client list'], params: ['status', 'money', 'new'] },
  { id: 'messages', label: 'Messages', words: ['messages', 'inbox', 'chat', 'chats'], params: ['to'] },
  { id: 'communication', label: 'AI reminders', words: ['ai reminders', 'ai reminder', 'ai communication', 'communication', 'campaigns', 'calls', 'call campaigns', 'follow ups', 'followups'], params: ['tab'] },
  { id: 'attendance', label: 'Attendance', words: ['attendance', 'member attendance', 'check-ins'], params: ['tab'] },
  { id: 'staff_attendance', label: 'Staff attendance', words: ['staff attendance', 'trainer attendance', 'employee attendance', 'shifts'] },
  { id: 'crowd', label: 'Live crowd', words: ['crowd', 'live crowd', 'occupancy', 'how busy'] },
  { id: 'access', label: 'Door access', words: ['access', 'door', 'door access', 'access control'] },
  { id: 'analytics', label: 'Insights', words: ['analytics', 'insights', 'churn', 'retention'] },
  { id: 'business', label: 'Payments', words: ['business', 'online payments', 'money by month'], params: ['record', 'tab'] },
  { id: 'settings', label: 'Settings', words: ['settings', 'preferences'] },
  { id: 'gym_settings', label: 'Gym and member app', words: ['gym and member app', 'gym & member app', 'member app settings', 'gym details', 'gym settings', 'gym profile', 'gym address', 'opening hours'] },
  { id: 'security', label: 'Two-step sign-in', words: ['two step sign in', 'two-step sign-in', 'two step', 'two factor', '2fa', 'security settings', 'security', 'authenticator'] },
  { id: 'payouts', label: 'Getting paid', words: ['getting paid', 'payouts', 'bank account', 'payout settings', 'razorpay'] },
  { id: 'billing', label: 'Plan and billing', words: ['plan and billing', 'plan & billing', 'billing', 'subscription', 'barbell plan', 'my plan'] },
  { id: 'qr', label: 'Join codes', words: ['join qr codes', 'qr', 'qr code', 'qr codes', 'join qr', 'join codes'], params: ['for'] },
  { id: 'branding', label: 'Branding', words: ['gym branding', 'branding', 'brand', 'logo', 'colours', 'colors'] },
  { id: 'alerts', label: 'Needs attention', words: ['needs attention', 'needs attention list', 'alerts', 'notifications'] },
  { id: 'concerns', label: 'Concerns', words: ['concerns', 'private concerns', 'complaints', 'concerns inbox'] },
  { id: 'workouts', label: 'Workouts', words: ['workouts', 'workout builder', 'programs', 'programmes'] },
  { id: 'nutrition', label: 'Nutrition', words: ['nutrition builder', 'nutrition', 'meal plans', 'diet plans'] },
  { id: 'tournaments', label: 'Tournaments', words: ['tournaments', 'competitions', 'events'] },
];

export const NAV_IDS = NAV_PAGES.map((p) => p.id);
export const navPage = (id) => NAV_PAGES.find((p) => p.id === id) || null;

/** "open AI reminders", "go to the needs attention page": a page asked for by
 *  its own name, and nothing more. Never a look-up or a change instead. */
export function asksForPage(text) {
  const said = String(text || '').toLowerCase().match(/^(?:please\s+|jarvis[,\s]+)*(?:open(?: up)?|go to|goto|take me to|navigate to|switch to|bring up|jump to)\s+(?:the\s+|my\s+|our\s+)?(.+?)(?:\s+(?:page|screen|tab|section))?(?:\s+please)?[.!?\s]*$/)?.[1];
  return !!said && NAV_PAGES.some((p) => p.label.toLowerCase() === said || p.words.includes(said));
}

/** Keep only params the page accepts, as short strings. */
export function cleanNavParams(id, params) {
  const page = navPage(id);
  const out = {};
  for (const k of page?.params || []) {
    const v = params?.[k];
    if (v == null || v === '') continue;
    out[k] = String(v).slice(0, 80);
  }
  return out;
}
