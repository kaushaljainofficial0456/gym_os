/**
 * Jarvis hearing check, step 3: plays each scene into Jarvis mode in the
 * real app, in installed Google Chrome or Microsoft Edge (--channel msedge),
 * with that browser's real speech service,
 * and scores what reached Jarvis by what the server would do with it.
 *
 *   node scripts/jarvis-hearing/run.mjs [clean] [quiet] [noisy] [--dir <folder>] [--url http://localhost:5173]
 *     [--channel chrome|msedge] [--log]
 *
 * Needs: the app running at --url with its API (the seeded owner signs
 * in), Google Chrome installed, and the scenes from make-voices.ps1 and
 * make-scenes.py. Jarvis's answers are stubbed ("Okay.") so only hearing
 * is measured; its voice is silent but takes as long as speaking would.
 *
 * The microphone is the scene's recording, never the room's: a speech
 * recogniser started without the recorded track is refused.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';
import { markFirstRunSeen, signInAndLand } from '../../e2e/fixtures.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BACKEND = path.resolve(HERE, '../../../backend/src');
const { plan } = await import(pathToFileURL(path.join(BACKEND, 'services/jarvis/planner.js')).href);
const { ALL_PERMISSIONS } = await import(pathToFileURL(path.join(BACKEND, 'services/manager/permissions.js')).href);
const { dayKey } = await import(pathToFileURL(path.join(BACKEND, 'utils/time.js')).href);

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args.splice(i, 2)[1] : d; };
const dir = opt('--dir', path.join(os.tmpdir(), 'jarvis-hearing'));
const baseURL = opt('--url', 'http://localhost:5173');
const channel = opt('--channel', 'chrome');
const showLog = args.includes('--log');
const scenes = args.filter((a) => !a.startsWith('--'));

const env = { today: dayKey(new Date(), 'Asia/Kolkata'), tz: 'Asia/Kolkata' };
const actionsOf = async (text, alts) => {
  const p = await plan(text, { cfg: { llmProvider: 'none' }, env, portal: { permissions: ALL_PERMISSIONS }, context: {}, alts });
  return (p.steps || []).map((s) => s.action);
};

async function runScene(name) {
  const wav = path.join(dir, `scene_${name}.wav`);
  const meta = JSON.parse(fs.readFileSync(wav.replace(/\.wav$/, '.json'), 'utf8'));
  const browser = await chromium.launch({
    channel,
    headless: true,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}%noloop`, '--autoplay-policy=no-user-gesture-required'],
  });
  const context = await browser.newContext({ baseURL });
  await context.addInitScript(markFirstRunSeen);
  await context.addInitScript(() => {
    const H = (window.__hear = { log: [], t0: 0 });
    const now = () => (H.t0 ? (performance.now() - H.t0) / 1000 : -1);
    const md = navigator.mediaDevices;
    const gum = md.getUserMedia.bind(md);
    md.getUserMedia = async (c) => { const s = await gum(c); if (!H.t0) H.t0 = performance.now(); return s; };
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const start = SR.prototype.start;
    SR.prototype.start = function startOnRecording(track) {
      if (!track) { H.log.push({ t: now(), ev: 'refused a start without the recording' }); throw new DOMException('hearing check: the recording only', 'InvalidStateError'); }
      const onr = this.onresult;
      this.onresult = (e) => {
        const out = [];
        for (let i = e.resultIndex; i < e.results.length; i += 1) out.push(`${i}${e.results[i].isFinal ? 'F' : ''}:${e.results[i][0].transcript}`);
        H.log.push({ t: now(), ev: `heard ${out.join(' / ')}` });
        return onr?.call(this, e);
      };
      const one = this.onerror;
      this.onerror = (e) => { H.log.push({ t: now(), ev: `error ${e.error}` }); return one?.call(this, e); };
      return start.call(this, track);
    };
    // Jarvis's voice: silent, as long as speaking it would take
    const synth = window.speechSynthesis;
    let speaking = [];
    synth.speak = (u) => {
      speaking.push(u);
      setTimeout(() => u.onstart?.(), 10);
      setTimeout(() => { if (speaking.includes(u)) { speaking = speaking.filter((x) => x !== u); u.onend?.(); } }, Math.max(400, u.text.length * 60));
    };
    synth.cancel = () => { const was = speaking; speaking = []; was.forEach((u) => u.onerror?.({ error: 'interrupted' })); };
    window.addEventListener('jarvis:mode', (e) => H.log.push({ t: now(), ev: `mode ${e.detail.state}` }));
  });
  const page = await context.newPage();
  const sent = [];
  await page.route('**/api/jarvis/chat', async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    const t = await page.evaluate(() => (window.__hear.t0 ? (performance.now() - window.__hear.t0) / 1000 : -1));
    sent.push({ t, text: body.text, addressed: body.addressed !== false, alts: body.alts || [] });
    await route.fulfill({ json: { conversationId: 'hearing-check', reply: { text: 'Okay.', speak: 'Okay.', items: [], ask: null, pending: null } } });
  });
  await signInAndLand(page, 'owner').catch(() => signInAndLand(page, 'owner')); // a busy computer: once more
  await page.locator('.ws-jmode').click();
  await page.waitForFunction(() => window.__hear.t0 > 0, null, { timeout: 15_000 });
  await page.waitForTimeout((meta.seconds + 8) * 1000);
  const log = await page.evaluate(() => window.__hear.log);
  await browser.close();

  let pass = 0;
  const rows = [];
  for (const [i, r] of meta.timeline.entries()) {
    const until = (meta.timeline[i + 1]?.start ?? r.end + 12) + 1;
    const got = sent.filter((c) => c.t >= r.start - 0.5 && c.t < until);
    for (const c of got) c.actions = await actionsOf(c.text, c.alts);
    const hit = r.action ? got.find((c) => c.actions.includes(r.action)) : null;
    const ok = r.action ? Boolean(hit) : !got.some((c) => c.addressed || c.actions.length);
    if (ok) pass += 1;
    const said = r.said.replace(/<[^>]+>/g, ' … ');
    const what = got.map((c) => `"${c.text}"${c.addressed ? '' : ' (maybe for Jarvis)'} -> ${c.actions.join(' + ') || 'nothing'}`).join('; ') || 'nothing reached Jarvis';
    const speed = hit ? ` [${(hit.t - r.end).toFixed(1)} s after the words ended]` : '';
    const heard = log.filter((l) => l.t >= r.start - 0.2 && l.t < until && /\dF:/.test(l.ev)).map((l) => l.ev.replace(/^heard /, '')).join(' / ');
    rows.push(`${ok ? 'PASS' : 'MISS'} ${r.id} ${said}\n       ${what}${speed}${ok ? '' : `\n       The browser heard: ${heard || '(no words)'}`}`);
  }
  const refused = log.filter((l) => /^refused/.test(l.ev)).length;
  console.log(`\n${name}: ${pass}/${meta.timeline.length}${refused ? ` (${refused} starts refused for not using the recording)` : ''}`);
  console.log(rows.join('\n'));
  if (showLog) console.log(log.map((l) => `${l.t.toFixed(1).padStart(6)} ${l.ev}`).join('\n'));
  return { name, pass, total: meta.timeline.length };
}

const results = [];
for (const name of scenes.length ? scenes : ['clean', 'quiet', 'noisy']) results.push(await runScene(name));
console.log(`\n${results.map((r) => `${r.name} ${r.pass}/${r.total}`).join(' · ')}`);
