// ============================================================
// NAVIGATION REGISTRY (server half). Jarvis opens pages by id, never by
// URL or screen position. The browser maps each id to a route in
// frontend/src/pages/jarvis/navRegistry.js -- a test keeps the two lists
// identical. Words are what the owner might say for that page.
// ============================================================
export const NAV_PAGES = [
  { id: 'home', label: 'Home', words: ['home', 'dashboard', 'main screen', 'overview page'] },
  { id: 'portal', label: 'Manager Portal', words: ['manager portal', 'portal', 'front desk portal'] },
  { id: 'members', label: 'Members', words: ['members', 'member list', 'directory', 'member directory'], params: ['status', 'owes', 'q', 'plan'] },
  { id: 'member', label: 'Member profile', words: ['profile', 'member profile'], params: ['id'] },
  { id: 'new_member', label: 'New member form', words: ['new member', 'add member form', 'registration', 'register form'] },
  { id: 'today', label: 'Today', words: ['today', 'worklist', 'renewals list', 'to do', 'todo'] },
  { id: 'checkin', label: 'Check-in desk', words: ['check in', 'check-in', 'checkin', 'front desk', 'desk'] },
  { id: 'leads', label: 'Enquiries', words: ['enquiries', 'inquiries', 'leads', 'enquiry'] },
  { id: 'plans', label: 'Plans', words: ['plans', 'membership plans', 'pricing', 'packages'] },
  { id: 'payments', label: 'Payments', words: ['payments', 'collections', 'receipts'] },
  { id: 'reports', label: 'Reports', words: ['reports', 'finance', 'finance report', 'revenue report', 'accounts'] },
  { id: 'staff', label: 'Staff', words: ['staff', 'managers', 'team'] },
  { id: 'portal_settings', label: 'Portal settings', words: ['portal settings', 'activation policy'] },
  { id: 'trainers', label: 'Trainers', words: ['trainers', 'coaches', 'trainer list'] },
  { id: 'clients', label: 'Coaching clients', words: ['clients', 'coaching', 'client list'] },
  { id: 'messages', label: 'Messages', words: ['messages', 'inbox', 'chat', 'chats'] },
  { id: 'communication', label: 'AI Communication', words: ['ai communication', 'communication', 'campaigns', 'calls', 'call campaigns', 'follow ups', 'followups'] },
  { id: 'attendance', label: 'Attendance', words: ['attendance', 'staff attendance', 'trainer attendance'] },
  { id: 'crowd', label: 'Live crowd', words: ['crowd', 'live crowd', 'occupancy', 'how busy'] },
  { id: 'access', label: 'Door access', words: ['access', 'door', 'door access', 'access control'] },
  { id: 'analytics', label: 'Analytics', words: ['analytics', 'insights', 'churn', 'retention'] },
  { id: 'business', label: 'Business', words: ['business', 'online payments', 'billing'] },
  { id: 'settings', label: 'Settings', words: ['settings', 'preferences'] },
  { id: 'branding', label: 'Gym branding', words: ['branding', 'brand', 'logo', 'colours', 'colors'] },
  { id: 'alerts', label: 'Alerts', words: ['alerts', 'notifications'] },
  { id: 'workouts', label: 'Workout builder', words: ['workouts', 'workout builder', 'programs', 'programmes'] },
  { id: 'nutrition', label: 'Nutrition builder', words: ['nutrition', 'meal plans', 'diet plans'] },
  { id: 'tournaments', label: 'Tournaments', words: ['tournaments', 'competitions', 'events'] },
];

export const NAV_IDS = NAV_PAGES.map((p) => p.id);
export const navPage = (id) => NAV_PAGES.find((p) => p.id === id) || null;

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
