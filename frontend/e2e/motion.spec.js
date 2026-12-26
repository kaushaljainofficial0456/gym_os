/**
 * How pages move (src/components/shell/pageFeel.js), with motion ON -- the
 * other specs mostly run with Reduce Motion, so they would never notice a
 * card that stayed invisible.
 */
import { test, expect } from '@playwright/test';
import { storageFor, markFirstRunSeen } from './fixtures.js';

const PAGES = {
  client: ['/app/client', '/app/client/workout', '/app/client/nutrition', '/app/client/nutrition-tracker', '/app/client/progress', '/app/client/community', '/app/client/profile', '/app/client/settings', '/app/client/history'],
  owner: ['/app/trainer', '/app/trainer/clients', '/app/trainer/attendance', '/app/trainer/business', '/app/trainer/analytics', '/app/trainer/reports', '/app/trainer/settings', '/app/trainer/more',
    '/manager/today', '/manager/members', '/manager/payments', '/manager/reports', '/manager/settings'],
  trainer: ['/app/trainer', '/app/trainer/clients', '/app/trainer/workouts', '/app/trainer/more'],
};

/** Everything a person can see now is really there: opaque, in its place. */
const unsettled = () => {
  const bad = [];
  const page = document.querySelector('.anim-route, .ws-route');
  if (getComputedStyle(page).opacity !== '1' || getComputedStyle(page).transform !== 'none') bad.push('the page itself');
  for (const el of page.querySelectorAll('.card, .ws-group, .td-kpi, .td-hero, .td-now, .mp-card, .mp-stat, .mp-list, .mp-table-wrap')) {
    const box = el.getBoundingClientRect();
    if (!box.width || box.bottom < 0 || box.top > innerHeight - 40) continue;
    const css = getComputedStyle(el);
    if (Number(css.opacity) < 0.5 || (css.translate !== 'none' && css.translate !== '0px')) bad.push(`${el.className} at ${Math.round(box.top)}: opacity ${css.opacity}, translate ${css.translate}`);
  }
  if (document.documentElement.scrollWidth > innerWidth) bad.push(`page is ${document.documentElement.scrollWidth}px wide`);
  return bad;
};

for (const [who, paths] of Object.entries(PAGES)) {
  test.describe(`${who}: cards rise as they are reached, and none stays hidden`, () => {
    test.describe.configure({ mode: 'parallel' });
    test.use({ storageState: storageFor(who), viewport: { width: 390, height: 844 } });
    for (const path of paths) {
      test(path, async ({ page }) => {
        const errors = [];
        page.on('pageerror', (e) => errors.push(String(e)));
        await page.addInitScript(markFirstRunSeen);
        await page.goto(path);
        await page.locator('.anim-route h1, .ws-route h1').first().waitFor();
        await page.waitForLoadState('networkidle');
        for (let stop = 0; stop < 9; stop++) {
          await expect.poll(() => page.evaluate(unsettled), { message: `stop ${stop}`, timeout: 4000, intervals: [100, 200, 300, 400] }).toEqual([]);
          const more = await page.evaluate(() => { const at = scrollY; scrollBy(0, innerHeight * 0.8); return scrollY > at + 2; });
          if (!more) break;
        }
        expect(errors).toEqual([]);
      });
    }
  });
}

test.describe('member: where a page opens', () => {
  test.use({ storageState: storageFor('client'), viewport: { width: 390, height: 844 } });
  test.beforeEach(async ({ page }) => { await page.addInitScript(markFirstRunSeen); });
  const y = (page) => page.evaluate(() => Math.round(scrollY));
  const tab = (page, name) => page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name });

  test('a new page opens at its top, and Back returns to where you were', async ({ page }) => {
    await page.goto('/app/client/progress');
    await page.locator('#pg-food').waitFor();
    await page.evaluate(() => scrollTo(0, 1500));
    await expect.poll(() => y(page)).toBe(1500);
    await tab(page, 'Nutrition').click();
    await expect(page.locator('#main h1').first()).toBeVisible();
    await expect.poll(() => y(page)).toBe(0);
    // Seen before, so it is tall at once; it still opens at the top.
    await page.evaluate(() => scrollTo(0, 400));
    await tab(page, 'Progress').click();
    await page.locator('#pg-food').waitFor();
    expect(await y(page)).toBe(0);
    await page.goBack();
    await page.goBack();
    await page.locator('#pg-food').waitFor();
    await expect.poll(() => y(page)).toBe(1500);
  });

  test('the tab you are on takes you back to the top', async ({ page }) => {
    await page.goto('/app/client/progress');
    await page.locator('#pg-food').waitFor();
    await page.evaluate(() => scrollTo(0, 1500));
    await tab(page, 'Progress').click();
    await expect.poll(() => y(page)).toBe(0);
    await expect(page).toHaveURL(/progress$/);
  });

  test('pages arrive from the side their tab is on, and the title tucks into the bar', async ({ page }) => {
    await page.goto('/app/client/nutrition');
    await tab(page, 'Progress').click();
    await expect(page.locator('#main')).toHaveAttribute('data-from', 'next');
    await page.locator('#pg-food').waitFor();
    await expect(page.locator('.client-mid')).not.toHaveClass(/is-compact/);
    // At a finger's pace, not in one jump: the title is only just under the
    // bar when it counts as gone.
    await page.mouse.move(195, 400);
    for (let i = 0; i < 10; i++) { await page.mouse.wheel(0, 12); await page.waitForTimeout(30); }
    await expect(page.locator('.client-mid')).toHaveClass(/is-compact/);
    await expect(page.locator('.client-title')).toHaveText('Progress');
    await tab(page, 'Home').click();
    await expect(page.locator('#main')).toHaveAttribute('data-from', 'prev');
  });

  test('the food rings are at their value on the first frame they are drawn', async ({ page }) => {
    // Read inside the frame the hero first appears in, before anything could
    // have filled up, and again once everything has settled.
    await page.addInitScript(() => {
      window.engines = 0;
      const { getContext } = HTMLCanvasElement.prototype;
      HTMLCanvasElement.prototype.getContext = function count(kind, ...a) { if (/webgl/.test(kind)) window.engines += 1; return getContext.call(this, kind, ...a); };
      window.rings = () => [...document.querySelectorAll('.nt-hero .fr-now')].map((c) => Math.round(parseFloat(getComputedStyle(c).strokeDashoffset)));
      const look = () => {
        if (document.querySelector('.nt-hero .fr-now')) window.first = { rings: window.rings(), said: document.querySelector('.nt-big').textContent };
        else requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    await page.goto('/app/client');
    await page.locator('#main h1').first().waitFor();
    await page.waitForLoadState('networkidle');
    const engines = await page.evaluate(() => window.engines);
    await tab(page, 'Nutrition').click();
    await page.locator('.nt-hero').waitFor();
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(700);
    const now = await page.evaluate(() => ({ rings: window.rings(), said: document.querySelector('.nt-big').textContent }));
    expect(await page.evaluate(() => window.first)).toEqual(now);
    expect(now.rings).toHaveLength(4);
    expect(await page.evaluate(() => window.engines), 'no 3D engine is started for them').toBe(engines);
  });

  test('with Reduce Motion nothing is hidden or held back', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/app/client/progress');
    await page.locator('#pg-food').waitFor();
    const held = await page.evaluate(() => [...document.querySelectorAll('#main .card')].filter((el) => getComputedStyle(el).opacity !== '1' || el.getAnimations().length).length);
    expect(held).toBe(0);
  });
});
