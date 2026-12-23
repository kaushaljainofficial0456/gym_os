// Jarvis navigation registry (browser half). The server names a page by id
// (backend/src/services/jarvis/nav.js); this maps the id to a route of the
// app. Navigation goes through react-router -- never by clicking at screen
// positions. A backend test keeps the two id lists identical.
export const NAV_ROUTES = {
  home: { path: '/app/trainer' },
  portal: { path: '/manager' },
  members: { path: '/manager/members', query: ['status', 'owes', 'q', 'plan', 'payment', 'waiver', 'sort', 'from', 'to'] },
  member: { path: '/manager/members/:id' },
  new_member: { path: '/manager/members/new', query: ['lead'] },
  import_members: { path: '/manager/members/import' },
  onboarding: { path: '/manager/members/onboarding', query: ['status', 'q'] },
  setup: { path: '/manager/setup' },
  today: { path: '/manager/today' },
  checkin: { path: '/manager/checkin' },
  leads: { path: '/manager/leads', query: ['open', 'new'] },
  plans: { path: '/manager/plans' },
  payments: { path: '/manager/payments' },
  reports: { path: '/manager/reports' },
  staff: { path: '/manager/staff' },
  portal_settings: { path: '/manager/settings' },
  trainers: { path: '/app/trainer/trainers' },
  clients: { path: '/app/trainer/clients', query: ['status', 'money', 'new'] },
  messages: { path: '/app/trainer/messages', query: ['to'] },
  communication: { path: '/app/trainer/communication', query: ['tab'] },
  attendance: { path: '/app/trainer/attendance', query: ['tab'] },
  staff_attendance: { path: '/app/trainer/attendance', fixed: { tab: 'trainers' } },
  crowd: { path: '/app/trainer/crowd' },
  access: { path: '/app/trainer/access' },
  analytics: { path: '/app/trainer/analytics' },
  business: { path: '/app/trainer/business', query: ['record', 'tab'] },
  settings: { path: '/app/trainer/settings' },
  gym_settings: { path: '/app/trainer/settings/gym' },
  security: { path: '/app/trainer/settings/security' },
  payouts: { path: '/app/trainer/settings/payouts' },
  billing: { path: '/app/trainer/enterprise/billing' },
  qr: { path: '/app/trainer/enterprise/qr', query: ['for'] },
  branding: { path: '/app/trainer/enterprise/brand' },
  alerts: { path: '/app/trainer/alerts' },
  concerns: { path: '/app/trainer/concerns' },
  workouts: { path: '/app/trainer/workouts' },
  nutrition: { path: '/app/trainer/nutrition' },
  tournaments: { path: '/app/trainer/tournaments' },
};

/** The URL for a page id and its params, or null for an unknown page. */
export function hrefFor(page, params = {}) {
  const route = NAV_ROUTES[page];
  if (!route) return null;
  let path = route.path;
  if (path.includes(':id')) {
    if (!params.id || !/^[\w-]{1,80}$/.test(String(params.id))) return null;
    path = path.replace(':id', encodeURIComponent(params.id));
  }
  const q = new URLSearchParams(route.fixed || {});
  for (const k of route.query || []) if (params[k] != null && params[k] !== '') q.set(k, String(params[k]));
  const qs = q.toString();
  return qs ? `${path}?${qs}` : path;
}
