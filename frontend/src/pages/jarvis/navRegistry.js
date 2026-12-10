// Jarvis navigation registry (browser half). The server names a page by id
// (backend/src/services/jarvis/nav.js); this maps the id to a route of the
// app. Navigation goes through react-router -- never by clicking at screen
// positions. A backend test keeps the two id lists identical.
export const NAV_ROUTES = {
  home: { path: '/app/trainer' },
  portal: { path: '/manager' },
  members: { path: '/manager/members', query: ['status', 'owes', 'q', 'plan'] },
  member: { path: '/manager/members/:id' },
  new_member: { path: '/manager/members/new' },
  today: { path: '/manager/today' },
  checkin: { path: '/manager/checkin' },
  leads: { path: '/manager/leads' },
  plans: { path: '/manager/plans' },
  payments: { path: '/manager/payments' },
  reports: { path: '/manager/reports' },
  staff: { path: '/manager/staff' },
  portal_settings: { path: '/manager/settings' },
  trainers: { path: '/app/trainer/trainers' },
  clients: { path: '/app/trainer/clients' },
  messages: { path: '/app/trainer/messages' },
  communication: { path: '/app/trainer/communication' },
  attendance: { path: '/app/trainer/attendance' },
  crowd: { path: '/app/trainer/crowd' },
  access: { path: '/app/trainer/access' },
  analytics: { path: '/app/trainer/analytics' },
  business: { path: '/app/trainer/business' },
  settings: { path: '/app/trainer/settings' },
  branding: { path: '/app/trainer/enterprise/brand' },
  alerts: { path: '/app/trainer/alerts' },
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
  const q = new URLSearchParams();
  for (const k of route.query || []) if (params[k] != null && params[k] !== '') q.set(k, String(params[k]));
  const qs = q.toString();
  return qs ? `${path}?${qs}` : path;
}
