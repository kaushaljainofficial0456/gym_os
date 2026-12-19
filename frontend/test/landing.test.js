// The marketing landing page (public/landing.html) is served at "/" by
// vercel.json. It is plain HTML whose only code is one same-origin file for its
// interactions (public/landing/motion.js), under the same strict CSP as the
// app, so these checks read the file as text: no DOM needed.
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const html = readFileSync(join(publicDir, 'landing.html'), 'utf8');

const SITE = 'https://www.barbell.co.in';
// Public routes of the React app (src/App.jsx) the page may link to.
const APP_ROUTES = ['/login', '/demo', '/about', '/contact', '/terms', '/privacy', '/refund-policy', '/shipping-policy'];

const attrs = (name) => [...html.matchAll(new RegExp(`\\s${name}="([^"]*)"`, 'g'))].map((m) => m[1]);
const tags = (name) => [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, 'gi'))].map((m) => m[0]);

describe('landing.html', () => {
  it('has exactly one <h1>', () => {
    expect(tags('h1')).toHaveLength(1);
  });

  it('has a title and a canonical link to the site root', () => {
    expect(html).toMatch(/<title>[^<]+<\/title>/);
    expect(html).toContain(`<link rel="canonical" href="${SITE}/">`);
  });

  it('has no script other than valid JSON-LD and the interactions file', () => {
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    expect(scripts.length).toBeGreaterThan(0);
    // The one external script: same origin, deferred, empty body, file exists.
    const MOTION = 'src="/landing/motion.js" defer';
    const external = scripts.filter(([, attrsText]) => attrsText.trim() === MOTION);
    expect(external).toHaveLength(1);
    expect(external[0][2]).toBe('');
    expect(existsSync(join(publicDir, 'landing', 'motion.js'))).toBe(true);
    for (const [, attrsText, body] of scripts) {
      if (attrsText.trim() === MOTION) continue;
      expect(attrsText.trim()).toBe('type="application/ld+json"');
      expect(() => JSON.parse(body)).not.toThrow();
    }
    // Nothing else that could run code.
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/javascript:/i);
  });

  it('loads nothing from another host', () => {
    const allowed = new Set([`${SITE}/`, `${SITE}/landing/og.png`]);
    for (const url of [...attrs('src'), ...attrs('href')]) {
      if (url.startsWith('mailto:')) continue;
      if (/^https?:/i.test(url)) expect(allowed.has(url), url).toBe(true);
      else expect(url.startsWith('/') || url.startsWith('#'), url).toBe(true);
    }
    // og/twitter image and JSON-LD URLs must stay on our own site too.
    for (const [, url] of html.matchAll(/content="(https?:[^"]*)"/g)) expect(url.startsWith(SITE), url).toBe(true);
    for (const [, url] of html.matchAll(/url\('([^']*)'\)/g)) expect(url.startsWith('/'), url).toBe(true);
  });

  it('every local link is an anchor, a public file or a known app route', () => {
    const local = [...attrs('href'), ...attrs('src'), ...[...html.matchAll(/url\('([^']*)'\)/g)].map((m) => m[1])];
    for (const url of local) {
      if (url.startsWith('#')) {
        expect(html, url).toContain(`id="${url.slice(1)}"`);
        continue;
      }
      if (!url.startsWith('/')) continue;
      const path = url.split(/[?#]/)[0];
      const ok = APP_ROUTES.includes(path) || existsSync(join(publicDir, path));
      expect(ok, url).toBe(true);
    }
  });

  it('every image has alt text, width and height', () => {
    const imgs = tags('img');
    expect(imgs.length).toBeGreaterThan(0);
    for (const img of imgs) {
      expect(img, img).toMatch(/\salt="[^"]+"/);
      expect(img, img).toMatch(/\swidth="\d+"/);
      expect(img, img).toMatch(/\sheight="\d+"/);
    }
  });
});
