import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { storageFor, trackPageErrors } from './fixtures.js';

/**
 * QR CHECK-IN, end to end in the real app, against the real API and the
 * production CSP. Both methods, kept apart:
 *
 *   A  member  opens their personal code
 *      owner   scans it at the desk (pasted: there is no camera here), sees
 *              who it is and why they cannot come in, admits by override
 *              with a reason; the same code again is refused as used; a
 *              fresh code for someone already inside counts once
 *   B  owner   turns member self check-in on, sets up an entrance screen
 *      screen  a browser with NO login opens the screen's link and shows
 *              the code (no member names, no portal); a session-less
 *              request with the key to any other API is refused
 *      member  scans it and gets the server's answer
 *      owner   switches the screen off (the screen says so) and turns self
 *              check-in off again
 *   the desk's "In today" list (attendance) shows the member.
 *
 * The seeded membership has ended when this runs (classes.spec.js renews
 * it later), so A needs an override and B is refused; on a reused local
 * server where it was renewed, A admits and B is a duplicate. Either way,
 * nothing here changes the membership. Every rule is proven at the API on
 * SQLite and PostgreSQL in backend/test/checkins.test.js.
 */
const WCAG_22_AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const axe = async (page) => {
  await page.evaluate(() => Promise.all(document.getAnimations()
    .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
    .map((a) => a.finished.catch(() => {}))));
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_22_AA).analyze();
  return violations.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => `${n.target.join(' ')}: ${n.failureSummary}`).join(' | ')})`);
};

/** Open the member's check-in page and return the code it was given. */
async function memberPass(page) {
  const got = page.waitForResponse((r) => r.url().includes('/api/checkins/mine/pass') && r.request().method() === 'GET');
  await page.goto('/app/client/checkin');
  const body = await (await got).json();
  await expect(page.getByRole('heading', { name: 'Check in' })).toBeVisible();
  return body;
}

/** Paste a code into the scanner (no camera in the test browser). */
async function scan(page, button, code, action) {
  await page.getByRole('button', { name: button }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('QR code payload').fill(code);
  await dialog.getByRole('button', { name: action }).click();
}

/** Admit when the check passes, otherwise override with a reason. */
async function decide(owner) {
  const result = owner.getByRole('region', { name: 'Scan result' });
  await expect(result).toBeVisible();
  if (await result.getByText('Cannot come in').isVisible()) {
    await result.getByRole('button', { name: 'Override & admit…' }).click();
    await result.getByLabel('Why are you letting them in?').fill('Renewing at the desk now');
    expect(await axe(owner)).toEqual([]);
    await result.getByRole('button', { name: 'Override & admit' }).click();
  } else {
    await result.getByRole('button', { name: 'Admit' }).click();
  }
  await expect(result).toBeHidden();
}

test('QR check-in: the desk scans a member’s code; members scan the entrance code once it is on', async ({ browser }) => {
  const memberCtx = await browser.newContext({ storageState: storageFor('client') });
  const member = await memberCtx.newPage();
  const memberErrors = trackPageErrors(member);
  const ownerCtx = await browser.newContext({ storageState: storageFor('owner') });
  const owner = await ownerCtx.newPage();
  const ownerErrors = trackPageErrors(owner);

  // ── A: the member's personal code ──
  const first = await memberPass(member);
  expect(first.enabled).toBe(true);
  const name = first.member.name;
  await expect(member.getByRole('img', { name: `Check-in code for ${name}` })).toBeVisible();
  await expect(member.getByText(/a screenshot won’t work/)).toBeVisible();
  // The code carries no personal details.
  expect(first.token).toMatch(/^SKQ1\./);
  expect(first.token).not.toContain(name);
  expect(await axe(member)).toEqual([]);

  // ── A: the desk scans it; nothing is recorded until staff decide ──
  await owner.goto('/manager/checkin/qr');
  await expect(owner.getByRole('heading', { name: 'QR check-in' })).toBeVisible();
  expect(await axe(owner)).toEqual([]);
  await scan(owner, 'Scan member’s code', first.token, 'Look up');
  const result = owner.getByRole('region', { name: 'Scan result' });
  await expect(result).toContainText(name);
  expect(await axe(owner)).toEqual([]);
  await decide(owner);
  await expect(owner.getByText(new RegExp(`${name} (admitted|is already checked in)`))).toBeVisible();

  // The same code again: refused as used.
  await scan(owner, 'Scan member’s code', first.token, 'Look up');
  await expect(owner.getByText('This code has already been used. A new one is needed.')).toBeVisible();
  await expect(result).toBeHidden();

  // A fresh code for someone already inside: counted once.
  const second = await memberPass(member);
  expect(second.token).not.toBe(first.token);
  await scan(owner, 'Scan member’s code', second.token, 'Look up');
  await expect(result).toContainText('Admitting again won’t count a second visit');
  await decide(owner);
  await expect(owner.getByText(`${name} is already checked in. Nothing was counted twice.`)).toBeVisible();
  await expect(owner.locator('.mp-row', { hasText: name }).first()).toBeVisible();

  // The member's history shows the visit.
  await member.reload();
  await expect(member.getByText('Recent check-ins')).toBeVisible();

  // ── B: off by default; the owner turns it on and sets up an entrance screen ──
  await expect(member.getByRole('button', { name: 'Scan the gym’s code' })).toHaveCount(0);
  await owner.goto('/manager/checkin/qr?tab=entrance');
  await owner.getByRole('button', { name: 'Turn on self check-in' }).click();
  await owner.getByLabel('Screen name').fill('E2E front door');
  await owner.getByRole('button', { name: /^Set up a screen/ }).click();
  const linkBox = owner.getByLabel('Link for E2E front door');
  await expect(linkBox).toBeVisible();
  const link = await linkBox.inputValue();
  expect(link).toMatch(/\/entrance#key=SKD1\./);
  expect(await axe(owner)).toEqual([]);

  // ── B: the screen at the door: no login at all ──
  const screenCtx = await browser.newContext();
  const door = await screenCtx.newPage();
  const doorErrors = trackPageErrors(door);
  const shown = door.waitForResponse((r) => r.url().includes('/api/checkins/display/code'));
  await door.goto(link.replace(/^https?:\/\/[^/]+/, ''));
  const gym = await (await shown).json();
  await expect(door.getByRole('img', { name: 'Entrance check-in code' })).toBeVisible();
  await expect(door.getByText(/It does not open the door/)).toBeVisible();
  await expect(door.getByText(name)).toHaveCount(0);
  await expect(door.getByRole('link')).toHaveCount(0);
  expect(Object.keys(gym).sort()).toEqual(['branch', 'expiresAt', 'gym', 'refreshInSec', 'token']);
  expect(await axe(door)).toEqual([]);
  // The key opens nothing else: the portal's own APIs refuse it.
  const key = decodeURIComponent(link.split('#key=')[1]);
  for (const path of ['/api/checkins', '/api/manager/checkins', '/api/checkins/displays']) {
    const r = await door.request.get(path, { headers: { 'X-Display-Key': key, authorization: `Bearer ${key}` } });
    expect(r.status(), path).toBe(401);
  }

  // ── B: the member scans it ──
  await member.reload();
  await scan(member, 'Scan the gym’s code', gym.token, 'Check in');
  await expect(member.getByText(/You can't check in here|You're already checked in/)).toBeVisible();
  expect(await axe(member)).toEqual([]);

  // A personal code is not an entrance code.
  await scan(member, 'Scan the gym’s code', second.token, 'Check in');
  await expect(member.getByText("That didn't work")).toBeVisible();

  // ── the owner switches the screen off: the screen says so at its next refresh ──
  await owner.getByRole('button', { name: 'Switch off' }).click();
  await owner.getByRole('dialog').getByRole('button', { name: 'Switch off' }).click();
  await door.reload();
  await expect(door.getByRole('alert')).toContainText('switched off by the gym');
  await expect(door.getByRole('img', { name: 'Entrance check-in code' })).toHaveCount(0);
  expect(doorErrors).toEqual([]);
  await screenCtx.close();

  // ── the owner turns self check-in off again ──
  await owner.getByRole('button', { name: 'Turn off self check-in' }).click();
  await expect(owner.getByRole('button', { name: 'Turn on self check-in' })).toBeVisible();

  // ── attendance: the desk's own "In today" list has the member ──
  await owner.goto('/manager/checkin');
  await expect(owner.locator('a.mp-row', { hasText: name })).toBeVisible();

  expect(ownerErrors).toEqual([]);
  expect(memberErrors).toEqual([]);
  await ownerCtx.close();
  await memberCtx.close();
});
