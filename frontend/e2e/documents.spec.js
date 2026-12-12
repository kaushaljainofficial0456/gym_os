import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { storageFor, trackPageErrors } from './fixtures.js';

/**
 * WAIVERS AND CONTRACTS, end to end in the real app: the gym owner writes
 * and publishes a waiver in the Manager Portal, a member reads and signs it
 * in their app, and the owner sees the signature and its record.
 *
 * jsdom (test/gymDocuments.test.jsx) proves each screen sends the right
 * request; this proves they work together against the real API, under the
 * production CSP, with real downloads.
 */
const WCAG_22_AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const axe = async (page) => {
  // As in a11y.spec.js: let entrance fades finish first, or text is
  // measured mid-fade at the wrong contrast.
  await page.evaluate(() => Promise.all(document.getAnimations()
    .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
    .map((a) => a.finished.catch(() => {}))));
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_22_AA).analyze();
  return violations.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => `${n.target.join(' ')}: ${n.failureSummary}`).join(' | ')})`);
};
const pdfBytes = async (download) => {
  const chunks = [];
  for await (const c of await download.createReadStream()) chunks.push(c);
  return Buffer.concat(chunks);
};

test('owner publishes a waiver, a member signs it, the owner sees the record', async ({ browser }) => {
  const title = `Liability waiver ${Date.now().toString(36)}`;
  const text = Array.from({ length: 60 }, (_, i) => `${i + 1}. I train at my own risk and follow the gym's safety rules.`).join('\n');

  // ── owner: create and publish ──
  const ownerCtx = await browser.newContext({ storageState: storageFor('owner') });
  const owner = await ownerCtx.newPage();
  const ownerErrors = trackPageErrors(owner);
  await owner.goto('/manager/documents');
  await expect(owner.getByRole('heading', { name: 'Documents' })).toBeVisible();
  await owner.getByRole('button', { name: 'New document' }).first().click();
  const create = owner.getByRole('dialog', { name: 'New document' });
  await create.getByPlaceholder('e.g. Liability waiver').fill(title);
  await create.getByPlaceholder('Write the full text members will read and accept.').fill(text);
  expect(await axe(owner)).toEqual([]);
  await create.getByRole('button', { name: 'Publish' }).click();
  await expect(owner).toHaveURL(/\/manager\/documents\/gdoc_/);
  await expect(owner.getByRole('heading', { name: title })).toBeVisible();
  await expect(owner.getByText(/^0 of \d+ signed · every member$/)).toBeVisible();
  const docUrl = owner.url();

  // ── member: find it, read it, sign it ──
  const memberCtx = await browser.newContext({ storageState: storageFor('client') });
  const member = await memberCtx.newPage();
  const memberErrors = trackPageErrors(member);
  await member.goto('/app/client/documents');
  const row = member.getByRole('region', { name: 'To sign' }).getByRole('link', { name: new RegExp(title) });
  await expect(row).toBeVisible();
  expect(await axe(member)).toEqual([]);
  await row.click();
  await expect(member.getByRole('heading', { name: title })).toBeVisible();

  const sign = member.getByRole('button', { name: 'Sign document' });
  await expect(member.getByText('Scroll to the end of the document to continue.')).toBeVisible();
  await expect(sign).toBeDisabled();
  await member.getByLabel(`${title}, full text`).evaluate((el) => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll')); });
  await expect(member.getByText('Scroll to the end of the document to continue.')).toBeHidden();

  await member.getByPlaceholder('Type your full name').fill('Rahul Sharma');
  const pad = member.getByRole('img', { name: /Signature pad/ });
  await pad.scrollIntoViewIfNeeded();
  const box = await pad.boundingBox();
  await member.mouse.move(box.x + 30, box.y + box.height * 0.6);
  await member.mouse.down();
  for (let i = 1; i <= 12; i += 1) await member.mouse.move(box.x + 30 + i * 20, box.y + box.height * (0.6 - 0.25 * Math.sin(i / 2)));
  await member.mouse.up();
  await member.getByLabel(`I have read and agree to "${title}"`, { exact: false }).check();
  expect(await axe(member)).toEqual([]);
  await sign.click();
  await expect(member.getByText('Thank you, it is signed')).toBeVisible();

  const [copy] = await Promise.all([member.waitForEvent('download'), member.getByRole('button', { name: 'Download signed copy' }).click()]);
  expect(copy.suggestedFilename()).toMatch(/-v1-signed\.pdf$/);
  expect((await pdfBytes(copy)).subarray(0, 5).toString()).toBe('%PDF-');

  // Signing again is a no-op: the page now shows the record, not the form.
  await member.reload();
  await expect(member.getByText(/^You signed this on /)).toBeVisible();
  await expect(member.getByRole('button', { name: 'Sign document' })).toHaveCount(0);

  // ── owner: the signature and its record ──
  await owner.goto(docUrl);
  await expect(owner.getByText(/^1 of \d+ signed · every member$/)).toBeVisible();
  await owner.getByRole('tab', { name: /^Signed/ }).click();
  const signedRow = owner.locator('.mp-row', { hasText: 'Rahul Sharma' });
  await expect(signedRow).toBeVisible();
  await signedRow.getByRole('button', { name: 'Record' }).click();
  const record = owner.getByRole('dialog', { name: 'Acceptance record' });
  await expect(record.getByText('Integrity check passed')).toBeVisible();
  await expect(record.getByRole('img', { name: 'Signature of Rahul Sharma' })).toBeVisible();
  expect(await axe(owner)).toEqual([]);
  const [rec] = await Promise.all([owner.waitForEvent('download'), record.getByRole('button', { name: 'Download record (PDF)' }).click()]);
  expect((await pdfBytes(rec)).subarray(0, 5).toString()).toBe('%PDF-');

  // A new version that needs re-signing puts the member back to "Sign again".
  await owner.keyboard.press('Escape');
  await expect(record).toBeHidden();
  await owner.getByRole('tab', { name: 'Versions' }).click();
  await owner.getByRole('button', { name: 'New version' }).click();
  const draft = owner.getByRole('dialog', { name: 'New version' });
  await draft.getByRole('textbox', { name: 'Document text' }).fill(`${text}\n61. Wipe down equipment after use.`);
  await draft.getByRole('button', { name: 'Save draft' }).click();
  await expect(draft).toBeHidden();
  await owner.getByRole('button', { name: 'Publish', exact: true }).click();
  const publish = owner.getByRole('dialog', { name: 'Publish version 2?' });
  await expect(publish.getByRole('tab', { name: 'Everyone signs again' })).toHaveAttribute('aria-selected', 'true');
  await publish.getByRole('button', { name: 'Publish' }).click();
  await expect(publish).toBeHidden();
  await owner.getByRole('tab', { name: 'Members' }).click();
  await owner.getByRole('tab', { name: /^Sign again/ }).click();
  await expect(owner.locator('.mp-row', { hasText: 'Rahul Sharma' })).toBeVisible();

  await member.goto('/app/client/documents');
  await expect(member.getByRole('region', { name: 'To sign' }).getByRole('link', { name: new RegExp(title) })).toContainText('Sign again');

  expect(ownerErrors).toEqual([]);
  expect(memberErrors).toEqual([]);
  await ownerCtx.close();
  await memberCtx.close();
});
