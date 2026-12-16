import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { storageFor, trackPageErrors } from './fixtures.js';

/**
 * MULTI-LOCATION, end to end in the real app, against the real API and the
 * production CSP:
 *
 *   owner   adds two branches and a plan that covers the home branch only
 *   owner   registers a member on it: the form asks for the home branch
 *           and will not go without one; their profile shows where they
 *           can train
 *   member  asks to change their home branch (they cannot change it)
 *   owner   sees the request, approves it; the member's page follows
 *   owner   filters members by home branch; closes a branch after seeing
 *           what it affects, and reopens it
 *
 * Uses its own plan and branches (unique per run) and never sells the
 * seeded member a membership, so the class-booking journey that runs after
 * this one starts from the same seeded state. Whether a member may book at
 * a branch is proven at the API (backend/test/branches.test.js) and on the
 * screens in jsdom (test/branches.test.jsx).
 */
const WCAG_22_AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const axe = async (page) => {
  await page.evaluate(() => Promise.all(document.getAnimations()
    .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
    .map((a) => a.finished.catch(() => {}))));
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_22_AA).analyze();
  return violations.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => `${n.target.join(' ')}: ${n.failureSummary}`).join(' | ')})`);
};

test('owner sets up branches and a home-branch plan; a member asks to move; the owner approves', async ({ browser }) => {
  const tag = Date.now().toString(36);
  const A = `Andheri ${tag}`;
  const B = `Bandra ${tag}`;
  const planName = `Home plan ${tag}`;
  const memberName = `Branch Tester ${tag}`;

  // ── owner: two branches ──
  const ownerCtx = await browser.newContext({ storageState: storageFor('owner') });
  const owner = await ownerCtx.newPage();
  const ownerErrors = trackPageErrors(owner);
  await owner.goto('/manager/branches');
  await expect(owner.getByRole('heading', { name: 'Branches', exact: true })).toBeVisible();
  for (const name of [A, B]) {
    await owner.getByRole('button', { name: 'Add a branch' }).click();
    const form = owner.getByRole('dialog', { name: 'Add a branch' });
    await form.getByLabel('Name').fill(name);
    if (name === A) expect(await axe(owner)).toEqual([]);
    await form.getByRole('button', { name: 'Save branch' }).click();
    await expect(form).toBeHidden();
    await expect(owner.getByRole('row', { name: new RegExp(name) })).toBeVisible();
  }
  expect(await axe(owner)).toEqual([]);

  // ── owner: a plan that covers the member's home branch only ──
  await owner.goto('/manager/plans');
  await owner.getByRole('button', { name: 'New plan' }).click();
  const planForm = owner.getByRole('dialog', { name: 'New plan' });
  await planForm.getByLabel('Name').fill(planName);
  await planForm.getByLabel('Price (₹)').fill('1500');
  await planForm.getByRole('button', { name: 'Save plan' }).click();
  await expect(planForm).toBeHidden();
  const planRow = owner.getByRole('row', { name: new RegExp(planName) });
  await expect(planRow).toContainText('Every branch');
  await planRow.getByRole('button', { name: 'Branches' }).click();
  const rule = owner.getByRole('dialog', { name: 'Branches this plan covers' });
  await rule.getByRole('radio', { name: /Home branch only/ }).check();
  expect(await axe(owner)).toEqual([]);
  await rule.getByRole('button', { name: 'Save' }).click();
  await expect(rule).toBeHidden(); // a new plan has no current members to ask about
  await expect(planRow).toContainText('Home branch only');

  // ── owner: register a member on it ──
  await owner.goto('/manager/members/new');
  await owner.getByLabel('Full name').fill(memberName);
  await owner.getByLabel('Email').fill(`branch-${tag}@example.com`);
  await owner.getByLabel('Phone', { exact: true }).fill(`98${String(Date.now()).slice(-8)}`);
  await owner.getByLabel('Gender').selectOption('female');
  await owner.getByRole('button', { name: 'Continue' }).click();
  const planSelect = owner.getByLabel('Membership plan');
  await planSelect.selectOption(await owner.locator('option', { hasText: planName }).getAttribute('value'));
  await expect(owner.getByText('Covers: Home branch only')).toBeVisible();
  await owner.getByRole('button', { name: 'Continue' }).click();
  await expect(owner.getByText('Choose their home branch. This plan covers the home branch only.')).toBeVisible();
  await owner.getByLabel(/^Home branch/).selectOption({ label: A });
  expect(await axe(owner)).toEqual([]);
  await owner.getByRole('button', { name: 'Continue' }).click();
  await expect(owner.getByText(A)).toBeVisible(); // the review lists the home branch
  await owner.getByRole('button', { name: 'Confirm and register' }).click();
  await expect(owner.getByRole('heading', { name: 'Member registered' })).toBeVisible();
  await owner.getByRole('button', { name: 'Open profile' }).click();
  const card = owner.locator('.card', { has: owner.getByText('Branches', { exact: true }) });
  await expect(card).toContainText(`Home branch${A}`);
  await expect(card).toContainText(`Can train today at${A}`);
  await expect(card).toContainText(`Home branch only · ${A}`);
  expect(await axe(owner)).toEqual([]);

  // ── member: asks to change home branch ──
  const memberCtx = await browser.newContext({ storageState: storageFor('client') });
  const member = await memberCtx.newPage();
  const memberErrors = trackPageErrors(member);
  await member.goto('/app/client/membership');
  const where = member.locator('.card', { has: member.getByText('Where you can train') });
  await expect(where).toBeVisible();
  // A request left from an earlier local run (the server is reused) is withdrawn first.
  if (await where.getByRole('button', { name: 'Withdraw' }).isVisible()) {
    await where.getByRole('button', { name: 'Withdraw' }).click();
  }
  await where.getByRole('button', { name: /^Ask (to change home branch|for a home branch)$/ }).click();
  await where.getByLabel('New home branch').selectOption({ label: B });
  await where.getByLabel(/Reason/).fill('Closer to home');
  expect(await axe(member)).toEqual([]);
  await where.getByRole('button', { name: 'Send request' }).click();
  // A first home branch reads "for B as your home branch"; a move, "to move to B"
  // (a reused local server may already have given this member one).
  await expect(where).toContainText(new RegExp(`(to move to ${B}|for ${B} as your home branch)\\. Waiting for the gym\\.`));
  expect(await axe(member)).toEqual([]);

  // ── owner: approves it ──
  await owner.goto('/manager/branches?tab=requests');
  const request = owner.locator('.mp-row', { hasText: B });
  await expect(request).toContainText('Closer to home');
  await request.getByRole('button', { name: 'Approve' }).click();
  const decide = owner.getByRole('dialog', { name: new RegExp(`to ${B}\\?$`) });
  await decide.getByLabel(/Note to the member/).fill('See you there');
  expect(await axe(owner)).toEqual([]);
  await decide.getByRole('button', { name: 'Approve' }).click();
  await expect(decide).toBeHidden();
  await expect(owner.getByText('No requests waiting')).toBeVisible();

  await member.reload();
  await expect(where).toContainText(`Home branch${B}`);
  await expect(where).toContainText(new RegExp(`Your request (to move to ${B}|for ${B} as your home branch) was approved: “See you there”`));

  // ── owner: members by home branch ──
  await owner.goto('/manager/members?status=');
  await owner.getByRole('button', { name: /^Filters/ }).click();
  await owner.getByLabel('Home branch').selectOption({ label: A });
  await expect(owner.getByRole('row', { name: new RegExp(memberName) })).toBeVisible();
  await expect(owner.getByRole('row')).toHaveCount(2); // the header and our member

  // ── owner: closing a branch shows what it affects; reopening ──
  await owner.goto('/manager/branches');
  await owner.getByRole('row', { name: new RegExp(B) }).getByRole('button', { name: 'Close' }).click();
  const closing = owner.getByRole('dialog', { name: `Close ${B}?` });
  await expect(closing).toContainText('1 member has it as their home branch');
  expect(await axe(owner)).toEqual([]);
  await closing.getByRole('button', { name: 'Close branch' }).click();
  await expect(closing).toBeHidden();
  const bRow = owner.getByRole('row', { name: new RegExp(B) });
  await expect(bRow).toContainText('Closed');
  await bRow.getByRole('button', { name: 'Reopen' }).click();
  await owner.getByRole('dialog', { name: `Reopen ${B}?` }).getByRole('button', { name: 'Reopen branch' }).click();
  await expect(bRow).toContainText('Open');

  expect(ownerErrors).toEqual([]);
  expect(memberErrors).toEqual([]);
  await ownerCtx.close();
  await memberCtx.close();
});
