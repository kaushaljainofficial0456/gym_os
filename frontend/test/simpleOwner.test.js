import { describe, expect, it } from 'vitest';
import { byPerson } from '../src/pages/trainer/Alerts.jsx';
import { endsLabel, membershipState, owesMoney } from '../src/components/trainer/MembersTable.jsx';
import { portalHubFor, portalHubs, portalPageFor } from '../src/pages/manager/managerNav.js';

const alert = (id, client, type, severity, created_at = '2026-12-01T00:00:00Z') => ({ id, client_id: client, client_name: client, type, severity, created_at, title: type });

describe('Needs attention: one row per person', () => {
  it('groups warnings by member and puts the worst first', () => {
    const people = byPerson([
      alert('1', 'Asha', 'POOR_SLEEP', 'low'), alert('2', 'Ravi', 'NO_WORKOUT', 'high'),
      alert('3', 'Asha', 'LOW_PROTEIN', 'medium'), alert('4', 'Asha', 'LOW_PROTEIN', 'medium', '2026-11-01T00:00:00Z'),
    ]);
    expect(people.map((p) => p.name)).toEqual(['Ravi', 'Asha']);
    expect(people[1].reasons.map((r) => r.id)).toEqual(['3', '1']);
  });

  it('says one thing about somebody who stopped using the app, but still finishes every warning', () => {
    const [p] = byPerson([alert('1', 'Asha', 'NO_WORKOUT', 'high'), alert('2', 'Asha', 'INACTIVE', 'high'), alert('3', 'Asha', 'LOW_PROTEIN', 'high')]);
    expect(p.reasons.map((r) => r.type)).toEqual(['INACTIVE']);
    expect(p.alerts).toHaveLength(3);
  });
});

describe('Memberships: one word each', () => {
  const m = (over) => ({ subscription_id: 's', lifecycle_status: 'ACTIVE', payment_status: 'paid', ...over });
  it('money owed wins, and only the ledger says who owes', () => {
    expect(membershipState(m())[0]).toBe('Active');
    expect(membershipState(m({ owes: true, outstanding: 800 }))[0]).toBe('Not paid');
    // The label can still say pending after the last part payment.
    for (const payment_status of ['pending', 'overdue', 'failed']) expect(membershipState(m({ payment_status, owes: false }))[0]).toBe('Active');
    expect(owesMoney(m({ payment_status: 'overdue', lifecycle_status: 'CANCELLED', owes: false }))).toBe(false);
    expect(membershipState({})[0]).toBe('No plan');
    expect(membershipState(m({ lifecycle_status: 'SUSPENDED' }))[0]).toBe('Paused');
    expect(membershipState(m({ lifecycle_status: 'REFUND_PENDING' }))[0]).toBe('Refund due');
  });
  it('says how long is left when it is close', () => {
    const iso = (days) => { const n = new Date(); return new Date(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate() + days)).toISOString().slice(0, 10); };
    expect(endsLabel({ end_date: iso(0) })).toBe('ends today');
    expect(endsLabel({ end_date: iso(1) })).toBe('ends in 1 day');
    expect(endsLabel({ end_date: iso(-3) })).toMatch(/^ended /);
    expect(endsLabel({})).toBe('');
  });
});

describe('Manager Portal sections', () => {
  const portal = (perms, isOwner = false) => ({ isOwner, can: (...p) => p.some((x) => perms.includes(x)) });
  it('shows a manager only what they are allowed', () => {
    const hubs = portalHubs(portal(['checkin.record']));
    const pages = hubs.flatMap((h) => h.pages.map((p) => p.to));
    expect(pages).toContain('/manager/checkin');
    expect(pages).not.toContain('/manager/payments');
    expect(pages).not.toContain('/manager/staff');
  });
  it('keeps the section lit on deeper pages', () => {
    const hubs = portalHubs(portal(['members.view', 'members.create', 'members.import', 'payments.view', 'plans.manage'], true));
    expect(portalHubFor(hubs, '/manager/members/abc123')?.key).toBe('members');
    expect(portalPageFor(hubs, '/manager/plans')?.page.label).toBe('Plans');
  });
});
