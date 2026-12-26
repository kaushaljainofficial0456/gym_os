// ============================================================
// WEBSITE VISITS: how many people open the site without an account, and
// where they came from. One row per visitor per day in the existing
// `events` table (type 'site_visit'), counted by our own server: no cookie,
// nothing stored on the visitor's device, no outside tracker.
//
// Two page views are the same visitor when network address and browser
// match, on the same Indian day. Only a keyed hash that includes the day is
// kept, never the address, so one day's visitor cannot be matched to the
// next. That makes the count close, not exact: phones sharing one address
// and browser count once, and somebody back tomorrow counts again.
// ============================================================
import crypto from 'node:crypto';
import { config } from '../../config.js';
import { dayKey, dayStartUtc, shiftDayKey } from '../../utils/time.js';
import { clientKind } from '../securityEvents.js';

export const SITE_VISIT = 'site_visit';
const BOT = /bot\b|crawl|spider|slurp|preview|headless|lighthouse|facebookexternalhit|monitor|uptime|curl|wget|python|axios|node-fetch/i;
const APP = /GymOS-Android/; // the Android app shows this same site: not a website visit

const KNOWN = [
  ['instagram', /(^|\.)instagram\.com$|^(instagram|ig)$/], ['facebook', /(^|\.)(facebook\.com|fb\.com|fb\.me)$|^(facebook|fb)$/],
  ['whatsapp', /(^|\.)(whatsapp\.com|wa\.me)$|^whatsapp$/], ['youtube', /(^|\.)(youtube\.com|youtu\.be)$|^youtube$/],
  ['linkedin', /(^|\.)(linkedin\.com|lnkd\.in)$|^linkedin$|^com\.linkedin\.android$/], ['x', /(^|\.)(twitter\.com|x\.com|t\.co)$|^(twitter|x)$/],
  ['google', /(^|\.)google\.[a-z.]+$|^google$|^com\.google\.android/], ['bing', /(^|\.)bing\.com$|^bing$/],
];
const named = (s) => KNOWN.find(([, re]) => re.test(s))?.[0] || s;
const word = (v) => { const s = String(v || '').trim().toLowerCase(); return /^[a-z0-9][a-z0-9._-]{0,59}$/.test(s) ? s : ''; };

/** Where a visitor came from: the link's own label first (utm_source), then
 *  the site that linked here, then the app whose built-in browser this is. */
export function visitSource({ utm, referrer, userAgent = '' } = {}) {
  if (word(utm)) return named(word(utm));
  let host = '';
  try { host = new URL(referrer).hostname.toLowerCase().replace(/^www\./, ''); } catch { /* none */ }
  if (word(host) && !/(^|\.)barbell\.co\.in$/.test(host)) return named(word(host));
  if (/Instagram/.test(userAgent)) return 'instagram';
  if (/FBAN|FBAV/.test(userAgent)) return 'facebook';
  if (/LinkedInApp/.test(userAgent)) return 'linkedin';
  return 'direct';
}

/** Only the first part of the address: what follows can be a private link's
 *  token (/invite/..., /share/...). */
export const visitPage = (path) => {
  const first = String(path || '/').split(/[?#]/)[0].split('/')[1] || '';
  return first === '' ? 'home' : /^[a-z-]{1,30}$/.test(first) ? first : 'other';
};

/** Record a visit; false when it is a robot or our own app. Never throws. */
export async function recordVisit(db, { ip, userAgent = '', path, referrer, utm, at = new Date() }) {
  if (!userAgent || BOT.test(userAgent) || APP.test(userAgent)) return false;
  const day = dayKey(at);
  const who = crypto.createHmac('sha256', config.jwtSecret).update(`site-visit|${day}|${ip}|${userAgent}`).digest('hex').slice(0, 24);
  try {
    // The day's first page view says where they came from; later ones change nothing.
    await db.run(
      `INSERT INTO events (id, org_id, user_id, type, data_json, created_at) VALUES (?, NULL, NULL, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
      [`vis_${day}_${who}`, SITE_VISIT, JSON.stringify({ source: visitSource({ utm, referrer, userAgent }), page: visitPage(path), client: clientKind(userAgent) }), at.toISOString()]);
    return true;
  } catch { return false; }
}

export async function visitSummary(db, { days = 30, at = new Date() } = {}) {
  const today = dayKey(at);
  const span = Math.max(days, 30);
  const keys = Array.from({ length: span }, (_, i) => shiftDayKey(today, i - span + 1));
  const [rows, first] = await Promise.all([
    db.q('SELECT data_json, created_at FROM events WHERE type = ? AND created_at >= ?', [SITE_VISIT, dayStartUtc(keys[0])]),
    db.q1('SELECT MIN(created_at) AS since FROM events WHERE type = ?', [SITE_VISIT]),
  ]);
  const perDay = new Map(keys.map((k) => [k, 0]));
  const shown = new Set(keys.slice(-days));
  const by = { source: {}, page: {}, client: {} };
  for (const r of rows) {
    const day = dayKey(new Date(r.created_at));
    if (!perDay.has(day)) continue;
    perDay.set(day, perDay.get(day) + 1);
    if (!shown.has(day)) continue;
    let d = {};
    try { d = JSON.parse(r.data_json) || {}; } catch { /* counted, not described */ }
    for (const k of Object.keys(by)) by[k][d[k] || 'other'] = (by[k][d[k] || 'other'] || 0) + 1;
  }
  const last = (n) => keys.slice(-n).reduce((sum, k) => sum + perDay.get(k), 0);
  return {
    today: last(1), week: last(7), month: last(30), since: first?.since || null,
    bySource: by.source, byPage: by.page, byDevice: by.client,
    series: [...shown].map((day) => ({ day, visits: perDay.get(day) })),
  };
}
