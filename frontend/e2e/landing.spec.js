// The marketing page (landing.html + site/), as built, under the production CSP.
// Vercel serves it at "/"; `vite preview` serves the same file at /landing.html.
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test.use({ storageState: { cookies: [], origins: [] } });

/** Everything the browser complained about, CSP refusals included. */
const complaints = (page) => {
  const list = [];
  page.on('pageerror', (e) => list.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') list.push(m.text()); });
  return list;
};
const film = (page) => page.evaluate(() => {
  const v = document.querySelector('.film__v.is-on');
  return { file: v.currentSrc.split('/').pop(), playing: !v.paused && v.readyState > 2, muted: v.muted, rate: v.playbackRate, loop: v.loop, at: v.currentTime };
});

test('the film loops silently, and sound, speed and language are the visitor\'s', async ({ page }) => {
  const bad = complaints(page);
  await page.goto('/landing.html');
  await expect.poll(async () => (await film(page)).playing).toBe(true);
  expect(await film(page)).toMatchObject({ muted: true, loop: true, rate: 1, file: expect.stringContaining('film-en-') });

  await page.getByRole('button', { name: 'Tap for sound' }).click();
  expect((await film(page)).muted).toBe(false);

  await page.getByRole('button', { name: /^Playback speed/ }).click();
  await page.getByRole('menuitemradio', { name: '1.5×' }).click();
  expect((await film(page)).rate).toBe(1.5);

  // A new language carries on from the same moment, with the same sound and speed.
  for (const [name, code] of [['हिन्दी', 'hi'], ['ಕನ್ನಡ', 'kn']]) {
    const before = (await film(page)).at;
    await page.locator('.film__bar').getByRole('radio', { name }).click();
    await expect.poll(async () => (await film(page)).file).toContain(`film-${code}-`);
    const after = await film(page);
    expect(after).toMatchObject({ muted: false, rate: 1.5 });
    expect(after.at).toBeGreaterThan(before - 0.5);
  }

  await page.locator('.film__bar').getByRole('button', { name: 'Pause' }).click();
  expect((await film(page)).playing).toBe(false);
  expect(bad).toEqual([]);
});

test('every scene loads under the production CSP', async ({ page }) => {
  const bad = complaints(page);
  await page.goto('/landing.html');
  await expect(page.locator('h1')).toBeVisible();
  for (const id of ['owners', 'worth', 'gain', 'members', 'muscles', 'more', 'brand', 'faq', 'book']) {
    await page.evaluate((x) => document.getElementById(x).scrollIntoView({ behavior: 'instant' }), id);
    await page.waitForTimeout(700);
  }
  // A browser without WebGL gets the plain layout instead, on purpose.
  const calm = await page.evaluate(() => document.documentElement.classList.contains('calm'));
  if (!calm) {
    for (const scene of ['bar', 'worth', 'body', 'name']) await expect(page.locator('html')).toHaveClass(new RegExp(`\\bgl-${scene}\\b`), { timeout: 20_000 });
    // One engine draws them all, and its canvas has to be in the scene on screen, with something on it.
    // How much of what is on screen the canvas changes: a picture with it, less a picture without.
    const drawn = async (sel) => {
      const shot = async (o) => { await page.evaluate(([s, v]) => document.querySelectorAll(s).forEach((c) => { c.style.transition = 'none'; c.style.opacity = v; }), [sel, o]); return (await page.screenshot()).toString('base64'); };
      const pair = [await shot('1'), await shot('0')]; await shot('');
      return page.evaluate(async (two) => {
        const [a, b] = await Promise.all(two.map(async (t) => {
          const im = await createImageBitmap(new Blob([Uint8Array.from(atob(t), (x) => x.charCodeAt(0))])); const c = new OffscreenCanvas(im.width, im.height); const g = c.getContext('2d'); g.drawImage(im, 0, 0); return g.getImageData(0, 0, im.width, im.height).data;
        }));
        let n = 0; for (let i = 0; i < a.length; i += 400) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 30) n += 1; return n / (a.length / 400);
      }, pair);
    };
    for (const [id, sel] of [['top', '.show__gl'], ['worth', '.worth__gl'], ['muscles', '.body__gl'], ['brand', '.name__gl']]) {
      await page.evaluate((x) => document.getElementById(x).scrollIntoView({ behavior: 'instant' }), id);
      await expect.poll(() => page.evaluate((s) => document.querySelectorAll(`${s}[data-engine]`).length, sel), sel).toBe(1);
      await expect.poll(() => drawn(sel), { message: sel, timeout: 8000 }).toBeGreaterThan(0.02);
    }
  }
  expect(bad).toEqual([]);
});

test('the voice agent can be heard, in English and Hindi', async ({ page }) => {
  const bad = complaints(page);
  await page.goto('/landing.html');
  const call = page.getByRole('group', { name: 'Sample call' });
  await call.scrollIntoViewIfNeeded();
  await call.getByRole('button', { name: 'Play the sample call' }).click();
  const pause = call.getByRole('button', { name: 'Pause the sample call' });
  await expect(pause).toBeVisible();
  // It says it is a machine before anything else.
  await expect(call).toContainText('This is an automated call from Iron House Gym.');
  // Another language takes over mid-call, and carries on playing.
  await call.getByRole('radio', { name: 'हिन्दी' }).click();
  await expect(call).toContainText('ऑटोमेटेड कॉल');
  await pause.click();
  await expect(call.getByRole('button', { name: 'Play the sample call' })).toBeVisible();
  // Scrolling on ends the call, so no voice is left talking out of sight.
  await call.getByRole('button', { name: 'Play the sample call' }).click();
  await expect(pause).toBeAttached();
  await page.evaluate(() => document.getElementById('book').scrollIntoView({ behavior: 'instant' }));
  await expect(call.locator('.call__play')).toHaveAttribute('aria-label', 'Play the sample call');
  expect(bad).toEqual([]);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true });

  test('the header steps aside on the way down, and the member app turns through its screens', async ({ page }) => {
    await page.goto('/landing.html');
    const top = () => page.evaluate(() => Math.round(document.getElementById('nav').getBoundingClientRect().bottom));
    const by = async (d) => { for (let i = 0; i < 6; i += 1) { await page.evaluate((y) => scrollBy({ top: y, behavior: 'instant' }), d / 6); await page.waitForTimeout(30); } };
    expect(await top()).toBeGreaterThan(40);
    await by(600);
    await expect.poll(top).toBeLessThanOrEqual(0);
    await by(-120);
    await expect.poll(top).toBeGreaterThan(40);
    // No demo button follows the visitor down the page: it is in the menu and at the ends.
    expect(await page.locator('.nav__cta').getByRole('link').filter({ visible: true }).count()).toBe(0);

    const calm = await page.evaluate(() => document.documentElement.classList.contains('calm'));
    test.skip(calm, 'a browser without WebGL gets the plain layout');
    const seen = [];
    for (let i = 0; i < 40; i += 1) {
      const step = await page.evaluate((k) => {
        const a = document.querySelector('.app'); scrollTo({ top: a.offsetTop + (k / 39) * (a.offsetHeight - innerHeight), behavior: 'instant' });
        return new Promise((d) => { requestAnimationFrame(() => requestAnimationFrame(() => d(document.querySelector('.dev').dataset.step))); });
      }, i);
      if (seen.at(-1) !== step) seen.push(step);
    }
    expect(seen).toEqual(['0', '1', '2', '3', '4']);
    await expect(page.getByRole('heading', { name: 'Proof, in their own numbers.' })).toBeVisible();
    await expect(page.getByRole('img', { name: /^Progress: weight trend/ })).toBeVisible();
  });

  test('nothing is cut off, nothing waits to be revealed, and the menu leads to every part', async ({ page }) => {
    const bad = complaints(page);
    await page.goto('/landing.html');
    // Anything wider than the screen makes a phone lay the whole page out wider, and pushes the menu off the edge.
    for (const width of [320, 360, 390, 430]) {
      await page.setViewportSize({ width, height: 760 });
      expect(await page.evaluate(() => [innerWidth, document.documentElement.scrollWidth]), `${width}px`).toEqual([width, width]);
    }
    await page.setViewportSize({ width: 390, height: 760 });
    // A finger outruns a fade: whatever is scrolled to has to be there already.
    expect(await page.evaluate(() => [...document.querySelectorAll('.rv')].filter((e) => getComputedStyle(e).opacity !== '1').length)).toBe(0);

    const menu = page.getByRole('button', { name: 'Menu' });
    await expect(page.getByRole('link', { name: 'Member app' })).toBeHidden();
    // Going down hides the header, and a little way back up brings it in again.
    const back = () => page.evaluate(() => scrollBy({ top: -60, behavior: 'instant' }));
    for (const [name, id, gap] of [['For owners', 'owners', 0], ['Member app', 'members', 0], ['Everything in it', 'more', 0], ['Questions', 'faq', 64]]) {
      await back();
      await menu.click();
      await page.locator('#menu').getByRole('link', { name }).click();
      await expect(menu).toHaveAttribute('aria-expanded', 'false');
      await expect.poll(() => page.evaluate((x) => Math.abs(Math.round(document.getElementById(x[0]).getBoundingClientRect().top) - x[1]), [id, gap]), { timeout: 8000 }).toBeLessThan(3);
    }
    await back();
    await menu.click();
    await expect(page.locator('#menu').getByRole('link', { name: 'Log in' })).toHaveAttribute('href', '/login');
    await expect(page.locator('#menu').getByRole('link', { name: 'Request a demo' })).toBeVisible();
    expect(bad).toEqual([]);
  });
});

test.describe('laid out plainly for reduced motion', () => {
  test.use({ contextOptions: { reducedMotion: 'reduce' } });

  test('has every word, fits every width and passes the accessibility scan', async ({ page }) => {
    await page.goto('/landing.html');
    for (const h of ['Front desk', 'Member app', 'Now load it.', 'See the money before it walks.', 'Collect what you have earned.', 'Dal, roti, done.']) await expect(page.getByRole('heading', { name: h, exact: true }).first()).toBeVisible();
    for (const width of [320, 390, 820, 1280]) {
      await page.setViewportSize({ width, height: 780 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `${width}px`).toBe(width);
    }
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' | ')}`)).toEqual([]);
  });
});

test('an owner can clear the dues list and work out what a member is worth', async ({ page }) => {
  await page.goto('/landing.html');
  const total = page.locator('.till__n'); const left = page.locator('.till__left');
  await expect(total).toHaveText('₹1,37,975');
  await page.getByRole('button', { name: 'Collect ₹4,999 from Rohan Mehta' }).click();
  await expect(left).toContainText('₹13,999 still to come in');
  // Focus moves to the next person, so the whole list clears from the keyboard.
  for (let i = 0; i < 3; i += 1) await page.keyboard.press('Enter');
  await expect(left).toContainText('List clear.');
  await expect(total).toHaveText('₹1,56,973');
  await page.getByRole('button', { name: 'Run it again' }).click();
  await expect(total).toHaveText('₹1,37,975');

  const out = page.locator('.worth__out');
  const sum = page.locator('.worth__sum');
  await expect(out).toContainText('₹36,000');
  await expect(sum).toHaveText('2 members × ₹1,500 × 12 months');
  await page.getByLabel('Monthly fee').fill('2000');
  await page.getByLabel('Members who quit').fill('5');
  await page.getByLabel('Members you bring back').fill('3');
  await expect(out).toContainText('₹72,000more in a year, if 3 come back');
  await expect(out).toContainText('₹48,000gone in a year, with the other 2');
  await expect(sum).toHaveText('3 members × ₹2,000 × 12 months');
  // Nobody can bring back more members than left.
  await page.getByLabel('Members who quit').fill('1');
  await expect(out).toContainText('₹24,000more in a year, if one comes back');
});

test('the name typed on the plate carries into the demo request', async ({ page }) => {
  let sent = null;
  await page.route('**/api/demo/request', (route) => { sent = route.request().postDataJSON(); return route.fulfill({ status: 201, json: { ok: true } }); });
  await page.goto('/landing.html');
  await page.getByLabel("Your gym's name").fill('Titan Fitness');
  await page.getByRole('link', { name: 'Request a demo for Titan Fitness' }).click();
  await expect(page.getByLabel('Gym name', { exact: true })).toHaveValue('Titan Fitness');

  await page.getByRole('button', { name: 'Send request' }).click();
  await expect(page.getByLabel('Your name', { exact: true })).toBeFocused();
  expect(sent).toBeNull();

  await page.getByLabel('Your name', { exact: true }).fill('Asha Rao');
  await page.getByLabel('Email', { exact: true }).fill('asha@example.com');
  await page.getByLabel('Mobile number').fill('98765 43210');
  await page.getByLabel('City').fill('Bengaluru');
  await page.getByRole('button', { name: 'Send request' }).click();
  await expect(page.getByText('Thanks, your request is with the Barbell team.')).toBeVisible();
  expect(sent).toMatchObject({ ownerName: 'Asha Rao', gymName: 'Titan Fitness', email: 'asha@example.com', city: 'Bengaluru' });
});
