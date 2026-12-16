import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { storageFor, trackPageErrors } from './fixtures.js';

/**
 * CLASS BOOKING, end to end in the real app, against the real API and the
 * production CSP:
 *
 *   owner   adds a class type and a one-off class (1 place, 1 waitlist place)
 *   member  is refused with the reason (the seeded membership has ended)
 *   owner   renews the membership through the existing Renew flow
 *   member  books, cancels inside the cutoff (recorded late), books again
 *   coach   sees the class in "My classes" and marks the member attended
 *   owner   sees the roster and the member's class history
 *
 * jsdom (test/classes.test.jsx) proves each screen sends the right request;
 * this proves they work together. Concurrency (many members, one seat) is
 * proven against PostgreSQL in backend/test/classes.test.js.
 */
const WCAG_22_AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const axe = async (page) => {
  await page.evaluate(() => Promise.all(document.getAnimations()
    .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
    .map((a) => a.finished.catch(() => {}))));
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_22_AA).analyze();
  return violations.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => `${n.target.join(' ')}: ${n.failureSummary}`).join(' | ')})`);
};

/** The seeded gym runs on India time; the class starts ~40 minutes from now,
 *  on a 5-minute mark, inside the default cutoff and the attendance window. */
function classTime() {
  const at = new Date(Math.ceil((Date.now() + 40 * 60_000) / 300_000) * 300_000);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(at).map((x) => [x.type, x.value]));
  const h = Number(p.hour);
  // Run in the last ~40 minutes before midnight, the class falls tomorrow,
  // and the member app says so ("Tomorrow at 12:15 am").
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const date = `${p.year}-${p.month}-${p.day}`;
  return { date, time: `${p.hour}:${p.minute}`, label: `${h % 12 || 12}:${p.minute} ${h < 12 ? 'am' : 'pm'}`, day: date === today ? 'Today' : 'Tomorrow' };
}

test('owner adds a class, a member books it, the coach marks attendance', async ({ browser }) => {
  const name = `Spin ${Date.now().toString(36)}`;
  const when = classTime();

  // ── owner: a class type, then a one-off class ──
  const ownerCtx = await browser.newContext({ storageState: storageFor('owner') });
  const owner = await ownerCtx.newPage();
  const ownerErrors = trackPageErrors(owner);
  await owner.goto('/manager/classes?tab=types');
  await expect(owner.getByRole('heading', { name: 'Classes' })).toBeVisible();
  await owner.getByRole('button', { name: 'New class type' }).first().click();
  const typeForm = owner.getByRole('dialog', { name: 'New class type' });
  await typeForm.getByPlaceholder('e.g. Spin 45').fill(name);
  await typeForm.getByLabel('Usual length (minutes)').fill('45');
  expect(await axe(owner)).toEqual([]);
  await typeForm.getByRole('button', { name: 'Add class type' }).click();
  await expect(typeForm).toBeHidden();
  await expect(owner.locator('.mp-row', { hasText: name })).toBeVisible();

  await owner.getByRole('tab', { name: 'Week' }).click();
  await owner.getByRole('button', { name: 'Add a class' }).click();
  const add = owner.getByRole('dialog', { name: 'Add a class' });
  await add.getByLabel(/^Class/).selectOption({ label: name });
  await add.getByLabel('Date', { exact: true }).fill(when.date);
  await add.getByLabel('Starts at', { exact: true }).fill(when.time);
  await add.getByLabel('Places', { exact: true }).fill('1');
  await add.getByLabel(/^Waitlist places/).fill('1');
  await add.getByLabel(/^Coach/).selectOption({ label: 'Arjun Mehta' });
  expect(await axe(owner)).toEqual([]);
  await add.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(owner).toHaveURL(/\/manager\/classes\/sessions\/cls_/);
  await expect(owner.getByRole('heading', { name })).toBeVisible();
  await expect(owner.getByText('Nobody has booked yet.')).toBeVisible();
  const sessionUrl = owner.url();
  expect(await axe(owner)).toEqual([]);

  // ── member: refused, with the reason and where to fix it ──
  const memberCtx = await browser.newContext({ storageState: storageFor('client') });
  const member = await memberCtx.newPage();
  const memberErrors = trackPageErrors(member);
  await member.goto('/app/client/classes');
  const card = member.locator('.card', { hasText: name });
  await expect(card.getByText(/The membership ended on \d{4}-\d{2}-\d{2}\./)).toBeVisible();
  await expect(card.getByRole('link', { name: 'See membership' })).toHaveAttribute('href', '/app/client/membership');
  await expect(card.getByRole('button', { name: new RegExp(`^Book ${name}`) })).toHaveCount(0);
  expect(await axe(member)).toEqual([]);

  // ── owner: renew through the existing membership flow ──
  await owner.goto('/manager/members');
  await owner.getByRole('searchbox', { name: 'Search members' }).fill('Rahul Sharma');
  await owner.getByRole('row', { name: /Rahul Sharma/ }).click();
  await expect(owner.getByRole('heading', { name: 'Rahul Sharma' })).toBeVisible();
  await expect(owner.getByText('No class bookings yet.')).toBeVisible();
  await owner.getByRole('button', { name: 'Renew' }).click();
  const renew = owner.getByRole('dialog', { name: 'Renew membership' });
  await renew.getByLabel('Membership plan').selectOption({ index: 1 });
  await expect(renew.getByText(/–/).first()).toBeVisible(); // the quoted dates
  await renew.getByRole('button', { name: 'Confirm renewal' }).click();
  await expect(renew).toBeHidden();
  const memberUrl = owner.url();

  // ── member: book, cancel late, book again ──
  await member.reload();
  const book = card.getByRole('button', { name: `Book ${name} at ${when.label}` });
  await expect(book).toBeVisible();
  await book.click();
  await expect(member.getByText(`Booked: ${name}, ${when.day} at ${when.label}`)).toBeVisible();
  await expect(card.getByText('Booked', { exact: true })).toBeVisible();
  await expect(card.getByText(/Full$/)).toBeVisible();

  await card.getByRole('button', { name: 'Cancel' }).click();
  const cancel = member.getByRole('dialog', { name: 'Cancel this booking?' });
  await expect(cancel.getByText('late cancellation')).toBeVisible();
  expect(await axe(member)).toEqual([]);
  await cancel.getByRole('button', { name: 'Cancel booking' }).click();
  await expect(member.getByText('Booking cancelled (late cancellation)')).toBeVisible();
  await expect(card.getByText(/1 of 1 left/)).toBeVisible();

  await card.getByRole('button', { name: `Book ${name} at ${when.label}` }).click();
  await expect(card.getByText('Booked', { exact: true })).toBeVisible();
  await member.getByRole('tab', { name: /^My bookings/ }).click();
  const coming = member.getByRole('region', { name: 'Coming up' });
  await expect(coming.getByText(name)).toBeVisible();
  expect(await axe(member)).toEqual([]);

  // ── coach: my classes, roster, attendance ──
  const coachCtx = await browser.newContext({ storageState: storageFor('trainer') });
  const coach = await coachCtx.newPage();
  const coachErrors = trackPageErrors(coach);
  await coach.goto('/app/trainer/classes');
  await expect(coach.getByRole('heading', { name: 'My classes' })).toBeVisible();
  await coach.getByRole('button', { name: new RegExp(name) }).click();
  const roster = coach.getByRole('dialog', { name });
  // Booked now, and listed once more among the cancellations (the late one).
  await expect(roster.getByRole('region', { name: 'Booked' }).getByText('Rahul Sharma')).toBeVisible();
  expect(await axe(coach)).toEqual([]);
  await roster.getByRole('button', { name: 'Mark Rahul Sharma attended' }).click();
  await expect(roster.getByRole('region', { name: 'Booked' }).getByText('Attended', { exact: true })).toBeVisible();

  // The member sees it attended, with nothing left to cancel.
  await member.reload();
  await expect(card.getByText('Attended', { exact: true })).toBeVisible();
  await expect(card.getByRole('button', { name: 'Cancel' })).toHaveCount(0);

  // ── owner: the roster and the member's class history ──
  await owner.goto(sessionUrl);
  await expect(owner.getByRole('region', { name: 'Booked' }).getByText('Attended', { exact: true })).toBeVisible();
  await owner.getByText(/^Cancelled \(1\)/).click();
  await expect(owner.getByText('Late cancel', { exact: true })).toBeVisible();
  await owner.goto(memberUrl);
  await expect(owner.getByText('1 late cancel')).toBeVisible();

  expect(ownerErrors).toEqual([]);
  expect(memberErrors).toEqual([]);
  expect(coachErrors).toEqual([]);
  await ownerCtx.close();
  await memberCtx.close();
  await coachCtx.close();
});

test('a member cannot open the staff class screens, and the API refuses them too', async ({ browser }) => {
  const memberCtx = await browser.newContext({ storageState: storageFor('client') });
  const member = await memberCtx.newPage();
  await member.goto('/manager/classes');
  await expect(member.getByRole('heading', { name: 'No access to the Manager Portal' })).toBeVisible();
  await expect(member.getByRole('heading', { name: 'Classes' })).toHaveCount(0);
  // The API refuses too: the screens are never the only check.
  const status = await member.evaluate(async () => (await fetch('/api/classes/overview', { credentials: 'include' })).status);
  expect(status).toBe(403);
  await memberCtx.close();
});
