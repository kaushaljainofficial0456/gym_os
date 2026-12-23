import { test, expect } from '@playwright/test';
import { storageFor } from './fixtures.js';

/**
 * JARVIS, the owner's assistant, through the real UI and the real API on
 * the seeded e2e database. Writes here are net zero (a cancelled renewal,
 * a check-in that is then undone) so specs that run after this one see the
 * seed unchanged. The deeper rules -- permissions, confirmation, isolation,
 * verification -- are covered by backend/test/jarvis.test.js.
 */

/** A seeded active member's name, from the same API the desk uses. */
async function activeMember(page) {
  const res = await page.request.get('/api/manager/members?status=ACTIVE&pageSize=20');
  expect(res.ok()).toBe(true);
  const { members } = await res.json();
  const names = members.map((m) => m.name);
  const unique = members.find((m) => names.filter((n) => n === m.name).length === 1);
  expect(unique, 'a seeded active member with a unique name').toBeTruthy();
  return unique;
}

test.describe('Jarvis (owner)', () => {
  test.use({ storageState: storageFor('owner') });

  test('opens from the sidebar and answers a question with a sourced number', async ({ page }) => {
    await page.goto('/app/trainer');
    await page.getByRole('link', { name: /Ask Jarvis/ }).click();
    await expect(page).toHaveURL(/\/app\/trainer\/jarvis$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Jarvis' })).toBeVisible();
    // How it answers is behind More, not on the page.
    await page.getByRole('button', { name: 'More', exact: true }).click();
    const more = page.getByRole('dialog', { name: 'Jarvis' });
    await expect(more.getByText(/Jarvis works everything out by itself/i)).toBeVisible();
    await more.getByRole('button', { name: 'Close' }).click();

    await page.getByRole('button', { name: 'New conversation' }).click();
    await page.getByRole('button', { name: 'Show pending payments' }).click();
    const card = page.getByRole('article', { name: 'Pending payments' });
    await expect(card).toContainText(/₹|nobody owes|no one owes/i);
    await expect(card.getByRole('button', { name: 'From your records' })).toBeVisible();
    // Activity logs it.
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await more.getByRole('button', { name: 'Activity' }).click();
    await expect(page.getByRole('list', { name: 'Jarvis activity' }).getByText('Pending payments').first()).toBeVisible();
  });

  test('a change waits for confirmation, and Cancel changes nothing', async ({ page }) => {
    await page.goto('/app/trainer/jarvis');
    await page.getByRole('button', { name: 'New conversation' }).click();
    const m = await activeMember(page);
    const before = await (await page.request.get(`/api/manager/members/${m.id}`)).json();

    const box = page.getByRole('textbox', { name: 'Message Jarvis' });
    await box.fill(`Renew ${m.name} paid cash`);
    await box.press('Enter');

    const sheet = page.getByRole('dialog', { name: `Renew ${m.name}` });
    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText('Nothing changes until you confirm');
    await expect(sheet.getByRole('button', { name: 'Confirm' })).toBeEnabled();
    await sheet.getByRole('button', { name: 'Cancel' }).click();
    await expect(sheet).toBeHidden();
    await expect(page.getByText(/Nothing was changed/).last()).toBeVisible();

    const after = await (await page.request.get(`/api/manager/members/${m.id}`)).json();
    expect(after.memberships?.length).toBe(before.memberships?.length);
  });

  test('a check-in runs directly, is really recorded, and can be undone', async ({ page }) => {
    await page.goto('/app/trainer/jarvis');
    await page.getByRole('button', { name: 'New conversation' }).click();
    const m = await activeMember(page);
    const present = async () => ((await (await page.request.get('/api/manager/checkins')).json()).checkins || []).some((c) => c.memberId === m.id);
    const wasIn = await present();
    test.skip(wasIn, 'already checked in today in this seed');

    const box = page.getByRole('textbox', { name: 'Message Jarvis' });
    await box.fill(`check in ${m.name}`);
    await box.press('Enter');
    const card = page.getByRole('article', { name: 'Check a member in' }).last();
    await expect(card).toBeVisible();
    await expect.poll(present).toBe(true);

    await card.getByRole('button', { name: /Undo|Remove/ }).click();
    await expect.poll(present).toBe(false);
  });

  test('Ctrl+J opens Jarvis from anywhere and focuses the message box', async ({ page }) => {
    await page.goto('/app/trainer');
    await expect(page.getByRole('link', { name: /Ask Jarvis/ })).toBeVisible();
    await page.keyboard.press('Control+j');
    await expect(page).toHaveURL(/\/app\/trainer\/jarvis$/);
    await expect(page.getByRole('textbox', { name: 'Message Jarvis' })).toBeFocused();
  });

  test('what Jarvis heard can be fixed and sent again, and ↑ brings back the last request', async ({ page }) => {
    // A scripted microphone: tap to talk, "hear" a sentence, tap to send.
    await page.addInitScript(() => {
      class FakeSR {
        constructor() { this.results = []; this.started = false; (window.__srs ||= []).push(this); }
        start() { this.started = true; }
        abort() { if (!this.started) return; this.started = false; setTimeout(() => this.onend?.(), 0); }
        stop() { this.abort(); }
      }
      window.SpeechRecognition = FakeSR;
      window.webkitSpeechRecognition = FakeSR;
      window.__hear = (text) => {
        const r = (window.__srs || []).filter((x) => x.started).at(-1);
        if (!r) return false;
        r.results.push(Object.assign([{ transcript: text }], { isFinal: true }));
        r.onresult?.({ resultIndex: 0, results: r.results });
        return true;
      };
      if (window.speechSynthesis) { window.speechSynthesis.speak = (u) => setTimeout(() => u.onend?.(), 30); window.speechSynthesis.cancel = () => {}; }
    });
    await page.goto('/app/trainer/jarvis');
    await page.getByRole('button', { name: 'New conversation' }).click();
    const composer = page.locator('form.jv-composer');
    await composer.getByRole('button', { name: 'Speak' }).click();
    await expect.poll(() => page.evaluate(() => window.__hear('show pendng payments'))).toBe(true);
    await composer.getByRole('button', { name: 'Stop listening and send' }).click();
    await expect(page.getByRole('article', { name: 'Pending payments' })).toBeVisible();

    // Edit puts the words back in the box, to fix and send again.
    const box = page.getByRole('textbox', { name: 'Message Jarvis' });
    await page.getByRole('button', { name: 'Edit what Jarvis heard: show pendng payments' }).click();
    await expect(box).toHaveValue('show pendng payments');
    await expect(box).toBeFocused();
    await box.fill('');
    // ↑ in an empty box brings back the last request
    await box.press('ArrowUp');
    await expect(box).toHaveValue('show pendng payments');
    // a typed request has no Edit button: it was never misheard
    await box.fill('how many members are active');
    await box.press('Enter');
    await expect(page.getByRole('article', { name: /members/i }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: /Edit what Jarvis heard: how many members/ })).toHaveCount(0);
  });

  test('switched off: the page says so and the rest of the app carries on', async ({ page }) => {
    await page.route('**/api/jarvis/status', async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), enabled: false } });
    });
    await page.goto('/app/trainer/jarvis');
    await expect(page.getByText('Jarvis is turned off for now')).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Message Jarvis' })).toBeDisabled();
    await page.getByRole('link', { name: 'Members' }).first().click();
    await expect(page).toHaveURL(/\/app\/trainer\/clients/);
  });

  test('a whole-gym briefing comes back as one report with labelled sections', async ({ page }) => {
    await page.goto('/app/trainer/jarvis');
    await page.getByRole('button', { name: 'New conversation' }).click();
    const box = page.getByRole('textbox', { name: 'Message Jarvis' });
    await box.fill('Give me a complete overview of my gym today');
    await box.press('Enter');
    const card = page.getByRole('article', { name: 'Morning briefing' });
    await expect(card).toBeVisible();
    await expect(card.locator('.jv-report-sec').first()).toBeVisible();
    expect(await card.locator('.jv-report-sec').count()).toBeGreaterThanOrEqual(3);
  });

  test('Jarvis mode: always listening, acts only on "Jarvis", keeps working across pages, sleeps on request', async ({ page }) => {
    // A scripted microphone and an instant speaker: headless Chromium has
    // neither a real recogniser nor voices.
    await page.addInitScript(() => {
      class FakeSR {
        constructor() { this.results = []; this.started = false; (window.__srs ||= []).push(this); }
        start() { this.started = true; }
        abort() { if (!this.started) return; this.started = false; setTimeout(() => this.onend?.(), 0); }
        stop() { this.abort(); }
      }
      window.SpeechRecognition = FakeSR;
      window.webkitSpeechRecognition = FakeSR;
      window.__hear = (text) => {
        const r = (window.__srs || []).filter((x) => x.started).at(-1);
        if (!r) return false;
        r.results.push(Object.assign([{ transcript: text }], { isFinal: true }));
        r.onresult?.({ resultIndex: 0, results: r.results });
        return true;
      };
      const synth = window.speechSynthesis;
      if (synth) {
        synth.speak = (u) => setTimeout(() => u.onend?.(), 30);
        synth.cancel = () => {};
      }
    });
    // The listener restarts for a moment after Jarvis speaks: say it once it's live.
    const hear = (text) => expect.poll(() => page.evaluate((t) => window.__hear(t), text)).toBe(true);
    await page.goto('/app/trainer');
    const toggle = page.locator('.ws-jmode');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    const bar = page.locator('.jv-hud-bar');
    await expect(bar).toContainText('Say “Jarvis…”');

    // Talk that isn't for Jarvis is not acted on.
    await hear('so how was the weekend');
    await page.waitForTimeout(1500);
    await expect(page.getByRole('region', { name: "Jarvis's answer" })).toHaveCount(0);

    await hear('Jarvis show pending payments');
    const answer = page.getByRole('region', { name: "Jarvis's answer" });
    await expect(answer.getByRole('article', { name: 'Pending payments' })).toBeVisible();
    await expect(bar).toContainText('Say “Jarvis…”');

    // It follows "open …" to another page -- here the Manager Portal, a
    // different layout -- and is still listening there.
    await hear('Jarvis open the payments page');
    await expect(page).toHaveURL(/\/manager\/payments/);
    await expect(bar).toContainText('Say “Jarvis…”');

    // The Jarvis page has what was said, marked as said in Jarvis mode.
    await page.getByRole('link', { name: /Owner workspace/ }).first().click();
    await expect(bar).toContainText('Say “Jarvis…”');
    await page.getByRole('link', { name: /Ask Jarvis/ }).click();
    await expect(page.locator('.jv-you', { hasText: 'show pending payments' }).first()).toContainText('Jarvis mode');
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('dialog', { name: 'Jarvis' }).getByRole('button', { name: /^Voice/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Voice' });
    await expect(sheet.getByText('Where your voice and words go')).toBeVisible();
    await expect(sheet.getByRole('switch', { name: /Jarvis mode/ })).toBeChecked();
    await sheet.getByRole('button', { name: 'Close' }).click();

    await hear('Jarvis go to sleep');
    await expect(page.locator('.ws-jmode')).toHaveAttribute('aria-pressed', 'false');
    expect(await page.evaluate(() => (window.__srs || []).filter((x) => x.started).length)).toBe(0);
  });

  test('Jarvis mode never goes deaf: a refused start, a voice that never ends, a request said mid-answer', async ({ page }) => {
    test.setTimeout(90_000);
    // A harsher microphone: the browser refuses to start twice, and its
    // voice never says it finished -- both seen in real browsers.
    await page.addInitScript(() => {
      class FakeSR {
        constructor() { this.results = []; this.started = false; (window.__srs ||= []).push(this); }
        start() {
          window.__starts = (window.__starts || 0) + 1;
          if (window.__starts <= 2) throw new DOMException('not now', 'InvalidStateError');
          this.started = true;
        }
        abort() { if (!this.started) return; this.started = false; setTimeout(() => this.onend?.(), 0); }
        stop() { this.abort(); }
      }
      window.SpeechRecognition = FakeSR;
      window.webkitSpeechRecognition = FakeSR;
      window.__hear = (text) => {
        const r = (window.__srs || []).filter((x) => x.started).at(-1);
        if (!r) return false;
        r.results.push(Object.assign([{ transcript: text }], { isFinal: true }));
        r.onresult?.({ resultIndex: 0, results: r.results });
        return true;
      };
      const synth = window.speechSynthesis;
      if (synth) { synth.speak = () => {}; synth.cancel = () => {}; }
    });
    const hear = (text) => expect.poll(() => page.evaluate((t) => window.__hear(t), text)).toBe(true);
    await page.goto('/app/trainer');
    await page.locator('.ws-jmode').click();
    // listening after the refusals, without anyone touching anything
    await expect.poll(() => page.evaluate(() => window.__starts || 0)).toBeGreaterThanOrEqual(3);
    const bar = page.locator('.jv-hud-bar');

    // The welcome is "still playing" (its end never comes): "Jarvis, …" still gets through.
    await hear('Jarvis show pending payments');
    const answer = page.getByRole('region', { name: "Jarvis's answer" });
    await expect(answer.getByRole('article', { name: 'Pending payments' })).toBeVisible();
    // ...and Jarvis stops waiting for a voice that never ends, and listens again.
    await expect(bar).toContainText('Say “Jarvis…”', { timeout: 45_000 });

    // Talk that isn't for Jarvis shows for a moment -- proof it hears -- and is not sent.
    await hear('so how was the weekend');
    await expect(bar).toContainText('Heard “so how was the weekend”');

    // A request said while Jarvis is still working on the last one is next, not lost.
    let held = true;
    await page.route('**/api/jarvis/chat', async (route) => {
      if (held) { held = false; await new Promise((r) => setTimeout(r, 2500)); }
      await route.continue();
    });
    await hear('Jarvis show pending payments');
    await page.waitForTimeout(1000); // taken (a short pause ends it), the answer held back
    await hear('Jarvis who are my trainers');
    await expect(bar).toContainText('Next: “who are my trainers”');
    await expect(page.locator('.jv-hud-q')).toContainText('who are my trainers', { timeout: 20_000 });
  });

  test('Jarvis mode hears the owner out: the rest of a request, said while it works, answers its question', async ({ page }) => {
    test.setTimeout(90_000);
    await page.addInitScript(() => {
      class FakeSR {
        constructor() { this.results = []; this.started = false; (window.__srs ||= []).push(this); }
        start() { this.started = true; }
        abort() { if (!this.started) return; this.started = false; setTimeout(() => this.onend?.(), 0); }
        stop() { this.abort(); }
      }
      window.SpeechRecognition = FakeSR;
      window.webkitSpeechRecognition = FakeSR;
      window.__hear = (text) => {
        const r = (window.__srs || []).filter((x) => x.started).at(-1);
        if (!r) return false;
        r.results.push(Object.assign([{ transcript: text }], { isFinal: true }));
        r.onresult?.({ resultIndex: 0, results: r.results });
        return true;
      };
      const synth = window.speechSynthesis;
      if (synth) { synth.speak = (u) => setTimeout(() => u.onend?.(), 30); synth.cancel = () => {}; }
    });
    const hear = (text) => expect.poll(() => page.evaluate((t) => window.__hear(t), text)).toBe(true);
    await page.goto('/app/trainer');
    await page.locator('.ws-jmode').click();
    const bar = page.locator('.jv-hud-bar');
    await expect(bar).toContainText('Say “Jarvis…”');

    // The owner pauses, Jarvis starts on it -- and the owner carries on.
    let held = true;
    await page.route('**/api/jarvis/chat', async (route) => {
      if (held) { held = false; await new Promise((r) => setTimeout(r, 2500)); }
      await route.continue();
    });
    const sent = page.waitForRequest('**/api/jarvis/chat');
    await hear('Jarvis add a new member with name Ritika Singh age 16');
    await sent; // taken after the pause; the answer held back
    await hear('her number is 98375 37472');
    await expect(bar).toContainText('Next: “her number is 98375 37472”');
    // Jarvis asked for the number; what the owner went on to say answers it.
    const answer = page.getByRole('region', { name: "Jarvis's answer" });
    await expect(answer).toContainText("What's Ritika's email?", { timeout: 20_000 });

    // "leave this work": dropped, and said so.
    await hear('leave this work');
    await expect(answer).toContainText("Okay, I've dropped that.");
  });

  test('Jarvis mode says why when the microphone is blocked, right under its switch', async ({ page }) => {
    await page.addInitScript(() => {
      class FakeSR { start() {} abort() {} stop() {} }
      window.SpeechRecognition = FakeSR;
      window.webkitSpeechRecognition = FakeSR;
      const q = navigator.permissions?.query?.bind(navigator.permissions);
      if (navigator.permissions) navigator.permissions.query = (d) => (d?.name === 'microphone' ? Promise.resolve({ state: 'denied' }) : q(d));
    });
    await page.goto('/app/trainer');
    await page.locator('.ws-jmode').click();
    await expect(page.locator('.ws-jmode')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.ws-jmode-error')).toContainText('microphone is blocked');
  });

  test('no sideways scroll from 320 to 1440 pixels wide', async ({ page }) => {
    for (const width of [320, 375, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/app/trainer/jarvis');
      await expect(page.getByRole('textbox', { name: 'Message Jarvis' })).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${width}px`).toBeLessThanOrEqual(0);
    }
  });
});

test.describe('Jarvis (trainer)', () => {
  test.use({ storageState: storageFor('trainer') });

  test('is the owner\'s: a trainer has no entry and is sent home', async ({ page }) => {
    await page.goto('/app/trainer');
    await expect(page.getByRole('link', { name: /Ask Jarvis/ })).toHaveCount(0);
    await page.goto('/app/trainer/jarvis');
    await expect(page).toHaveURL(/\/app\/trainer$/);
  });
});
