/**
 * WHERE EVERYTHING LIVES IN THE MANAGER PORTAL -- one list, read by the
 * sidebar, the phone tab bar, the section tabs, More and the search box.
 * The same shape as the owner workspace's (workspaceNav.js), so the two
 * places look and behave alike: a few plain words down the side, and the
 * pages inside a section as tabs along its top.
 *
 * `perm` is any-of; `owner` pages are for the gym's owner only. Hiding a
 * page here is a convenience: the server checks every request itself.
 */
import { matchPath } from 'react-router-dom';
import { TINT } from '../../components/trainer/workspaceNav.js';

const page = (to, label, icon, tint, extra = {}) => ({ to, label, icon, tint, ...extra });

const HUBS = [
  { key: 'today', label: 'Today', icon: 'home',
    pages: [page('/manager/today', 'Today', 'home', TINT.accent, { perm: ['dashboard.view'], badge: 'today' })] },
  { key: 'checkin', label: 'Check-in', icon: 'door',
    pages: [page('/manager/checkin', 'Check-in', 'door', TINT.orange, { perm: ['checkin.record', 'attendance.view'] })] },
  { key: 'biometric', label: 'Biometric', icon: 'shield',
    pages: [page('/manager/biometric', 'Biometric access', 'shield', TINT.graphite, { perm: ['access.view', 'access.manage', 'access.connect'] })] },
  { key: 'members', label: 'Members', icon: 'users',
    pages: [
      page('/manager/members', 'Members', 'users', TINT.blue, { perm: ['members.view'], also: ['/manager/members/new', '/manager/members/import', '/manager/members/:id'] }),
      page('/manager/leads', 'Enquiries', 'inbox', TINT.pink, { perm: ['leads.manage'], badge: 'leads' }),
      page('/manager/members/onboarding', 'App invites', 'phone', TINT.teal, { perm: ['members.view'] }),
    ] },
  { key: 'payments', label: 'Payments', icon: 'card',
    pages: [
      page('/manager/payments', 'Payments', 'card', TINT.green, { perm: ['payments.record', 'reports.financial'] }),
      page('/manager/plans', 'Plans', 'receipt', TINT.gold, { perm: ['members.view', 'plans.manage'] }),
    ] },
  { key: 'insights', label: 'Insights', icon: 'chart',
    pages: [
      page('/manager', 'Overview', 'chart', TINT.brown, { perm: ['dashboard.view'] }),
      page('/manager/reports', 'Reports', 'doc', TINT.cyan, { perm: ['reports.financial'] }),
    ] },
  { key: 'settings', label: 'Settings', icon: 'settings', tabs: false,
    pages: [
      page('/manager/settings', 'Settings', 'settings', TINT.gray),
      page('/manager/staff', 'Managers', 'shield', TINT.purple, { owner: true }),
      page('/manager/setup', 'Set up your gym', 'clipboard', TINT.green, { owner: true }),
    ] },
];

const matches = (patterns, pathname) => patterns.some((path) => !!matchPath({ path, end: true }, pathname));
export const patternsOf = (hub) => hub.pages.flatMap((p) => [p.to, ...(p.also || [])]);

/** The sections this account may see, each opening on its first allowed page. */
export function portalHubs(portal) {
  const allowed = (p) => (p.owner ? portal.isOwner : !p.perm || portal.can(...p.perm));
  return HUBS.map((h) => ({ ...h, pages: h.pages.filter(allowed) })).filter((h) => h.pages.length).map((h) => ({ ...h, to: h.pages[0].to }));
}

/* An exact page wins over a pattern: "/manager/members/onboarding" also
   looks like "/manager/members/:id". */
export const portalHubFor = (hubs, pathname) => hubs.find((h) => h.pages.some((p) => p.to === pathname))
  || hubs.find((h) => matches(patternsOf(h), pathname)) || null;

/** { hub, page } when this route is one of a section's own pages. */
export function portalPageFor(hubs, pathname) {
  const path = pathname.replace(/\/+$/, '') || '/manager';
  for (const hub of hubs) {
    const p = hub.pages.find((x) => x.to === path);
    if (p) return { hub, page: p };
  }
  return null;
}

/** Phone tab bar: the desk's four places, and More for the rest. */
export function portalTabs(hubs) {
  const main = ['today', 'members', 'checkin', 'payments'].map((k) => hubs.find((h) => h.key === k)).filter(Boolean);
  const rest = hubs.filter((h) => !main.includes(h));
  return [
    ...main.map((h) => ({ to: h.to, label: h.label, icon: h.icon, match: patternsOf(h) })),
    { to: '/manager/more', label: 'More', icon: 'grid', match: ['/manager/more', ...rest.flatMap(patternsOf)] },
  ];
}
