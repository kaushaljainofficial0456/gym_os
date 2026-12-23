// The marketing landing page (landing.html, with its code and styles in site/)
// is served at "/" on Vercel by scripts/landing-swap.mjs. Every word and image
// is in the HTML and the page works without its script, under the same strict
// CSP as the app, so these checks read the file as text: no DOM needed.
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = join(root, 'public');
const html = readFileSync(join(root, 'landing.html'), 'utf8');
const css = readFileSync(join(root, 'site', 'landing.css'), 'utf8');
/** A path the page uses: a file in public/, or one of its own in site/. */
const isFile = (path) => existsSync(join(publicDir, path)) || (path.startsWith('/site/') && existsSync(join(root, path)));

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

  it('has no script other than valid JSON-LD and its own module', () => {
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    expect(scripts.length).toBeGreaterThan(0);
    // The one external script: same origin, a module (so deferred), empty body, file exists.
    const MAIN = 'type="module" src="/site/main.js"';
    const external = scripts.filter(([, attrsText]) => attrsText.trim() === MAIN);
    expect(external).toHaveLength(1);
    expect(external[0][2]).toBe('');
    expect(existsSync(join(root, 'site', 'main.js'))).toBe(true);
    for (const [, attrsText, body] of scripts) {
      if (attrsText.trim() === MAIN) continue;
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
    for (const [, url] of css.matchAll(/url\('?([^')]*)'?\)/g)) expect(url.startsWith('/'), url).toBe(true);
    expect(css).not.toMatch(/@import|https?:/);
  });

  it('every local link is an anchor, a public file or a known app route', () => {
    const local = [...attrs('href'), ...attrs('src'), ...attrs('poster'), ...attrs('data-src'), ...[...css.matchAll(/url\('?([^')]*)'?\)/g)].map((m) => m[1])];
    for (const url of local) {
      if (url.startsWith('#')) {
        expect(html, url).toContain(`id="${url.slice(1)}"`);
        continue;
      }
      if (!url.startsWith('/')) continue;
      const path = url.split(/[?#]/)[0];
      const ok = APP_ROUTES.includes(path) || isFile(path);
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

  it('the sample figures for owners add up', () => {
    const rupees = (n) => `₹${n.toLocaleString('en-IN')}`;
    const due = attrs('data-amt').map(Number).reduce((a, b) => a + b, 0);
    expect(html).toContain(`<b>${rupees(due)}</b> still to come in`);
    // The calculator's starting answer, as written for a visitor without scripts.
    const start = (id) => Number(html.match(new RegExp(`id="${id}"[^>]*\\svalue="(\\d+)"`))[1]);
    const [fee, leave, keep] = ['wFee', 'wLeave', 'wKeep'].map(start);
    expect(html).toContain(`<p class="worth__keep"><b>${rupees(keep * fee * 12)}</b>`);
    expect(html).toContain(`<p class="worth__lose"><b>${rupees((leave - keep) * fee * 12)}</b>`);
  });

  it('a visitor without scripts gets the plain layout, rule for rule', () => {
    const plain = css.split('\n').filter((l) => l.startsWith('.calm '));
    expect(plain.length).toBeGreaterThan(20);
    for (const rule of plain) expect(html, rule).toContain(rule.replace(/\.calm (?=\.)/g, 'html:not(.js) '));
  });

  it('the sample call exists in both languages, and says it is automated', () => {
    const calls = JSON.parse(readFileSync(join(root, 'site', 'calls.json'), 'utf8'));
    expect(attrs('data-call')).toEqual(Object.keys(calls));
    for (const [lang, { len, loud, say }] of Object.entries(calls)) {
      expect(existsSync(join(publicDir, 'landing', `call-${lang}.mp3`)), lang).toBe(true);
      expect(len).toBeGreaterThan(8); expect(len).toBeLessThan(10.5);
      expect(Math.abs(loud.length - len * 10)).toBeLessThan(2);          // ten a second
      let end = 0;
      for (const [from, to, text] of say) { expect(from, text).toBeGreaterThanOrEqual(end); expect(to, text).toBeGreaterThan(from); end = to; }
      expect(end).toBeLessThanOrEqual(len);
    }
    expect(calls.en.say[1][2]).toMatch(/automated call/);
    expect(calls.hi.say[1][2]).toMatch(/ऑटोमेटेड कॉल/);
    expect(html).toMatch(/AI voice agent <small>In testing<\/small>/);
  });

  it('the film exists in every language and size, with subtitles for each', () => {
    const captions = JSON.parse(readFileSync(join(root, 'site', 'captions.json'), 'utf8'));
    const langs = attrs('data-lang');
    expect(langs).toEqual(['en', 'hi', 'kn']);
    for (const lang of langs) {
      for (const size of [1080, 720]) expect(existsSync(join(publicDir, 'landing', `film-${lang}-${size}.mp4`)), `${lang} ${size}`).toBe(true);
      expect(captions[lang].length).toBeGreaterThan(10);
      let end = 0;
      for (const [from, to, text] of captions[lang]) {
        expect(from, text).toBeGreaterThanOrEqual(end);
        expect(to, text).toBeGreaterThan(from);
        expect(text.trim()).not.toBe('');
        end = to;
      }
      expect(end).toBeLessThanOrEqual(72.5);
    }
  });
});
