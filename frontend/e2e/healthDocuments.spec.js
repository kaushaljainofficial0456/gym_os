import { test, expect } from '@playwright/test';
import { storageFor, trackPageErrors } from './fixtures.js';

/**
 * HEALTH FORM + WAIVER, end to end in the real app: the owner links Barbell's
 * standard waiver to the health form and turns on the in-app request; the
 * member then sees ONE "Before you train" sheet (health form, then the waiver,
 * signed through the documents system) and nothing more after it.
 *
 * jsdom (test/healthDocuments.test.jsx) proves each step sends the right
 * request; this proves they work together against the real API.
 *
 * The settings are put back afterwards (in-app off, no linked waiver, waiver
 * archived) so later specs see the seeded gym as it was.
 */
test('owner links the standard waiver; the member does health form then waiver in one sheet', async ({ browser }) => {
  const ownerCtx = await browser.newContext({ storageState: storageFor('owner') });
  const owner = await ownerCtx.newPage();
  const ownerErrors = trackPageErrors(owner);
  let waiverId = null;
  try {
    // ── owner: standard waiver + in-app request (the Settings buttons' API) ──
    const made = await owner.request.post('/api/manager/settings/standard-waiver');
    expect(made.status()).toBe(201);
    waiverId = (await made.json()).document.id;
    expect((await owner.request.put('/api/manager/settings', { data: { healthFormInApp: true } })).ok()).toBe(true);

    await owner.goto('/manager/settings');
    await expect(owner.getByLabel('Waiver signed with the health form')).toHaveValue(waiverId);
    await expect(owner.getByRole('checkbox', { name: /Ask members in the Barbell app/ })).toBeChecked();

    // ── member: one sheet, two steps ──
    const memberCtx = await browser.newContext({ storageState: storageFor('client') });
    const member = await memberCtx.newPage();
    const memberErrors = trackPageErrors(member);
    await member.goto('/app/client');
    const sheet = member.getByRole('dialog', { name: 'Before you train' });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByText('Step 1 of 2')).toBeVisible();

    for (const no of await sheet.getByRole('radio', { name: 'No' }).all()) await no.click();
    await sheet.getByRole('checkbox', { name: 'I confirm the statements above' }).check();
    await sheet.getByLabel('Type your full name to sign').fill('Rahul Sharma');
    await sheet.getByRole('button', { name: 'Submit' }).click();

    await expect(sheet.getByText('Step 2 of 2')).toBeVisible();
    await sheet.getByLabel('Liability waiver, full text').evaluate((el) => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll')); });
    await sheet.getByPlaceholder('Type your full name').fill('Rahul Sharma');
    await sheet.getByLabel('I have read and agree to "Liability waiver"', { exact: false }).check();
    await sheet.getByRole('button', { name: 'Sign document' }).click();
    await expect(member.getByRole('dialog', { name: 'All done' })).toBeVisible();
    await expect(member.getByRole('dialog')).toHaveCount(1);

    // Both are recorded: the form is current and the waiver is signed in
    // the documents system, so nothing is left to ask.
    const req = await (await member.request.get('/api/me/gym-requirements')).json();
    expect(req.health.status).toBe('CURRENT');
    expect(req.showSheet).toBe(false);

    // A fresh visit asks nothing.
    await member.reload();
    await expect(member.getByRole('dialog', { name: /Before you train|All done/ })).toHaveCount(0);

    expect(memberErrors).toEqual([]);
    expect(ownerErrors).toEqual([]);
    await memberCtx.close();
  } finally {
    await owner.request.put('/api/manager/settings', { data: { healthFormInApp: false, healthWaiverDocumentId: null } });
    if (waiverId) await owner.request.post(`/api/documents/${waiverId}/archive`);
    await ownerCtx.close();
  }
});
