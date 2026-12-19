// ============================================================
// THE VOICE SERVICE (backend/src/voice) -- a call from Plivo's side.
//
// The test plays Plivo: it opens the audio stream, sends `start`, answers
// every checkpoint with `playedStream` like Plivo does, and reads the
// playAudio / clearAudio the service sends. Speech-to-text is a fake
// transcription stream the test drives; text-to-speech returns silence; the
// LLM is a scripted function. The Barbell backend is the REAL one (an
// in-memory database), so consent, bookings, opt-outs and results go through
// the same code as production. No phone call, no provider request.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { seedGym, addMember, enableGym, startApi, today, noon, K } from './helpers/followupsSeed.js';

const mulaw = await import('../src/voice/mulaw.js');
const tts = await import('../src/voice/tts.js');
const { openStt, sttUrl } = await import('../src/voice/stt.js');
const { createVoiceServer } = await import('../src/voice/server.js');
const { makeBarbell } = await import('../src/voice/barbell.js');
const { voiceConfig } = await import('../src/voice/config.js');
const { systemPrompt } = await import('../src/voice/llm.js');
const plivo = await import('../src/services/followups/providers/plivo.js');
const wallet = await import('../src/services/followups/wallet.js');
const recs = await import('../src/services/followups/recordings.js');
const schedule = await import('../src/services/followups/schedule.js');
const { saveAgent } = await import('../src/services/followups/studio.js');
const { jobToken, setupStatus } = await import('../src/services/followups/config.js');
const engine = await import('../src/services/followups/engine.js');
const { usageReport } = await import('../src/services/followups/usageReport.js');
const { owner } = await import('./helpers/followupsSeed.js');

const num = (v) => Number(v || 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 4000, what = 'condition') => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(15);
  }
};
let n = 0;

function wav(secs = 0.5, rate = 16000) {
  const frames = Math.round(rate * secs);
  const data = Buffer.alloc(frames * 2);
  for (let i = 0; i < frames; i++) data.writeInt16LE(Math.round(0.3 * 32767 * Math.sin((2 * Math.PI * 300 * i) / rate)), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii'); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8, 'ascii'); h.write('fmt ', 12, 'ascii');
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36, 'ascii'); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

/* ═══════════════════════ audio building blocks ═══════════════════════ */

test('μ-law: G.711 values, a round trip within μ-law\'s error, and a TTS WAV becomes 8 kHz μ-law', () => {
  assert.equal(mulaw.linearToMulaw(0), 0xff);
  assert.equal(mulaw.linearToMulaw(32767), 0x80);
  assert.equal(mulaw.linearToMulaw(-32768), 0x00);
  for (const v of [-30000, -5000, -300, 300, 5000, 30000]) {
    const back = mulaw.mulawToLinear(mulaw.linearToMulaw(v));
    assert.ok(Math.abs(back - v) / Math.abs(v) < 0.04, `${v} -> ${back}`);
  }
  const pcm = Buffer.alloc(8);
  [100, -100, 2000, -2000].forEach((v, i) => pcm.writeInt16LE(v, i * 2));
  assert.equal(mulaw.pcm16ToMulaw(pcm).length, 4, 'one byte per sample');
  const mu = mulaw.wavToMulaw(wav(0.5, 16000));
  assert.ok(Math.abs(mu.length - 4000) <= 2, `0.5 s at 16 kHz -> 0.5 s at 8 kHz (${mu.length} bytes)`);
  assert.equal(mulaw.mulawMs(8000), 1000);
});

test('TTS: sentences (English and Hindi), μ-law out, characters counted only when Sarvam is asked; fixed lines cached', async () => {
  assert.deepEqual(tts.sentences('Hi Priya! Your membership ended yesterday. Would you like to renew?'), ['Hi Priya!', 'Your membership ended yesterday.', 'Would you like to renew?']);
  assert.deepEqual(tts.sentences('नमस्ते प्रिया। क्या आप रिन्यू करना चाहेंगी?'), ['नमस्ते प्रिया।', 'क्या आप रिन्यू करना चाहेंगी?']);
  tts._clearCache();
  let asked = 0;
  const synthesize = async ({ text, voiceId, language }) => { asked += 1; assert.equal(voiceId, 'priya'); assert.equal(language, 'en'); return { audio: wav(0.25, 8000), model: 'bulbul:v3' }; };
  const a = await tts.synthMulaw({ text: 'Are you still there?', voice: 'priya', cacheable: true, synthesize });
  assert.equal(a.chars, 20);
  assert.ok(a.mulaw.length >= 1990 && a.mulaw.length <= 2010);
  const b = await tts.synthMulaw({ text: 'Are you still there?', voice: 'priya', cacheable: true, synthesize });
  assert.equal(b.chars, 0, 'from the cache: Sarvam not billed');
  assert.equal(b.cached, true);
  assert.equal(asked, 1);
  assert.equal((await tts.synthMulaw({ text: '  ', synthesize })).chars, 0);
});

test('Sarvam STT client: documented URL and header, audio forwarded as-is, events mapped, billed seconds read, reconnects with replay', async () => {
  const server = http.createServer();
  const wss = new WebSocketServer({ server });
  const conns = [];
  wss.on('connection', (ws, req) => {
    const c = { ws, url: req.url, key: req.headers['api-subscription-key'], got: [] };
    conns.push(c);
    ws.on('message', (d) => c.got.push(JSON.parse(String(d))));
  });
  await new Promise((r) => server.listen(0, r));
  const base = `ws://127.0.0.1:${server.address().port}/speech-to-text-realtime/ws`;
  const events = [];
  try {
    const stt = openStt({ key: 'sk_test', url: base, language: 'hi-IN', model: 'saaras:v3-realtime', streamType: 'fast', silenceMs: 500, onEvent: (e) => events.push(e) });
    assert.equal(await stt.ready, true);
    const c = conns[0];
    const q = new URL(c.url, 'http://x').searchParams;
    assert.deepEqual(Object.fromEntries(q), { language_code: 'hi-IN', model: 'saaras:v3-realtime', encoding: 'mulaw', sample_rate: '8000', endpointing: 'vad', stream_type: 'fast', silence_duration_ms: '500', mode: 'transcribe' });
    assert.equal(c.key, 'sk_test', 'the key travels in the header');
    for (let i = 0; i < 50; i++) stt.send(Buffer.from([i]).toString('base64'));
    await until(() => c.got.length === 50, 2000, 'audio frames');
    assert.deepEqual(c.got[3], { event: 'audio_input', audio: Buffer.from([3]).toString('base64') }, 'Plivo\'s μ-law, unchanged');
    assert.equal(stt.sentSecs(), 1, '50 frames of 20 ms');
    for (const e of [{ event: 'vad.speech_start' }, { event: 'transcript.partial', text: 'मैं' }, { event: 'vad.speech_end' }, { event: 'transcript.final', text: 'मैं बुधवार को रिन्यू करूँगा', language: 'hi-IN' }, { event: 'session.end', audio_duration_s: 61.4 }]) c.ws.send(JSON.stringify(e));
    await until(() => events.length >= 4, 2000, 'events');
    assert.deepEqual(events.map((e) => e.type), ['speech_start', 'partial', 'speech_end', 'final']);
    assert.equal(events[3].text, 'मैं बुधवार को रिन्यू करूँगा');
    await until(() => stt.billedSecs() === 61, 2000, 'billed seconds');
    // The socket drops: one reconnect, the last two seconds replayed.
    c.ws.terminate();
    await until(() => conns.length === 2 && conns[1].got.length >= 50, 3000, 'reconnect with replay');
    assert.deepEqual(conns[1].got[0], c.got[0], 'the buffered audio is sent again');
    stt.close();
    await until(() => conns[1].got.some((m) => m.event === 'end'), 2000, 'graceful end');
    // A refused key (1003) is fatal: no retry storm.
    const fatal = [];
    wss.once('connection', (ws) => ws.close(1003, 'invalid key'));
    const bad = openStt({ key: 'bad', url: base, onEvent: (e) => fatal.push(e) });
    await until(() => fatal.length, 2000, 'fatal error');
    assert.deepEqual(fatal[0], { type: 'error', fatal: true, code: 1003 });
    bad.close();
    assert.equal(sttUrl('wss://api.sarvam.ai/speech-to-text-realtime/ws', { language: 'auto', model: 'saaras:v4', streamType: 'balanced', silenceMs: 400 }).includes('language_code=auto'), true);
  } finally {
    for (const c of wss.clients) c.terminate();
    await new Promise((r) => server.close(r));
  }
});

/* ═══════════════════════ calls end to end ═══════════════════════ */

const SECRET = 'voice-test-secret';

/** A renewal gym with a voice-runtime agent, and an AI call in progress. */
async function setupCall(db, org, { name = 'Priya Nair' } = {}) {
  await seedGym(db, org);
  await enableGym(db, org);
  await wallet.creditUnits(db, org, { 'agent:standard': 100 }, { reason: 'purchase' });
  const tone = wav(2, 8000);
  const r1 = await recs.saveRecording(db, org, `owner_${org}`, { buffer: tone, name: 'Seven', language: 'en' });
  const r2 = await recs.saveRecording(db, org, `owner_${org}`, { buffer: wav(3, 8000), name: 'Five', language: 'en' });
  const agent = await saveAgent(db, org, `owner_${org}`, { name: 'Renewals', language: 'en', purpose: 'Help members renew their membership.', voice_id: 'sarvam:priya' });
  const rid = `fr_${org}`;
  const ts = new Date().toISOString();
  await db.run(
    `INSERT INTO followup_rules (id, org_id, name, kind, status, config_json, sequence_json, per_day, gap_hours, language, voice_tier, agent_tier, recording_id, agent_id, purpose, created_at, updated_at)
     VALUES (?, ?, 'Renewal calls', 'membership_ending', 'active', ?, ?, 1, 3, 'en', 'standard', 'standard', ?, ?, 'service', ?, ?)`,
    [rid, org, JSON.stringify(schedule.renewalConfig({ first: { days_before: 7, recording_id: r1.id }, second: { days_before: 5, recording_id: r2.id }, after: { days_after: 1, agent_id: agent.id } })), '[{"channel":"call"}]', r1.id, agent.id, ts, ts]);
  const m = await addMember(db, org, { name, endIn: -1 });
  const jid = `fj_vs_${org}_${++n}`;
  await db.run(
    `INSERT INTO followup_jobs (id, org_id, rule_id, client_id, channel, dedupe_key, cycle_key, step_key, day_key, attempt, language, status, to_number, unit, variables_json, provider, provider_ref, created_at, dialed_at, updated_at)
     VALUES (?, ?, ?, ?, 'agent', ?, ?, 'a1', ?, 1, 'en', 'answered', ?, 'agent:standard', ?, 'voice', 'call-1', ?, ?, ?)`,
    [jid, org, rid, m.cid, jid, `s:s_${m.cid}`, today, m.phone, JSON.stringify({ name: name.split(' ')[0], gym: `Gym ${org}`, end_date: K(-1) }), ts, ts, ts]);
  await wallet.holdUnits(db, org, 'agent:standard', 3, { jobId: jid, ruleId: rid });
  await db.run('UPDATE followup_jobs SET units_held = 3 WHERE id = ?', [jid]);
  return { org, m, jid, token: jobToken(jid), agent };
}

/** The voice service with fakes for Sarvam, the LLM and Plivo's REST hang-up. */
async function startVoice({ backendUrl, chat, cfgOver = {}, sttFail = false, synth = null }) {
  const stts = [];
  const hangups = [];
  const cfg = {
    ...voiceConfig({ FOLLOWUP_VOICE_TOKEN: SECRET, BARBELL_API_URL: backendUrl, SARVAM_API_KEY: 'sk', VOICE_PUBLIC_URL: 'wss://voice.test', PLIVO_AUTH_ID: 'MA', PLIVO_AUTH_TOKEN: '' }),
    silenceSecs: 30, ...cfgOver,
  };
  const deps = {
    barbell: makeBarbell({ baseUrl: backendUrl, token: SECRET }),
    openStt: ({ onEvent, language }) => {
      const s = { onEvent, language, frames: 0, closed: false, send() { s.frames += 1; }, close() { s.closed = true; }, sentSecs: () => Math.round(s.frames * 0.02), billedSecs: () => 42 };
      stts.push(s);
      if (sttFail) setTimeout(() => onEvent({ type: 'error', fatal: true, code: 1011 }), 50);
      return s;
    },
    synth: synth || (async ({ text }) => ({ mulaw: Buffer.alloc(800, 0xff), chars: text.length })),   // 0.1 s of silence per sentence
    chat,
    hangup: async (id) => { hangups.push(id); return true; },
  };
  const svc = createVoiceServer({ cfg, deps, log: () => {} });
  const port = await svc.listen(0);
  return { svc, port, stts, hangups, cfg };
}

/** Plays Plivo: connects, starts the stream, answers checkpoints, records what it hears. */
async function plivoCall(port, token, { headers = {}, autoPlay = true, callId = 'call-1' } = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/stream?j=${encodeURIComponent(token)}`, { headers });
  const heard = [];
  const state = { heard, closed: false, plays: 0, clears: 0 };
  ws.on('message', (d) => {
    const e = JSON.parse(String(d));
    heard.push(e);
    if (e.event === 'playAudio') state.plays += 1;
    if (e.event === 'clearAudio') state.clears += 1;
    if (e.event === 'checkpoint' && autoPlay) setTimeout(() => { if (ws.readyState === 1) ws.send(JSON.stringify({ event: 'playedStream', streamId: e.streamId, name: e.name })); }, 5);
  });
  ws.on('close', () => { state.closed = true; });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); ws.once('unexpected-response', (_req, res) => reject(Object.assign(new Error(`HTTP ${res.statusCode}`), { status: res.statusCode }))); });
  ws.send(JSON.stringify({ event: 'start', sequenceNumber: 0, start: { callId, streamId: 'st-1', accountId: 'MA', tracks: ['inbound'], mediaFormat: { encoding: 'audio/x-mulaw', sampleRate: 8000 } } }));
  for (let i = 0; i < 10; i++) ws.send(JSON.stringify({ event: 'media', media: { payload: Buffer.alloc(160, 0xff).toString('base64'), track: 'inbound' } }));
  return { ws, state };
}

/** The member says something: the fake STT stream reports it. */
function memberSays(stt, text) {
  stt.onEvent({ type: 'speech_start' });
  stt.onEvent({ type: 'speech_end' });
  stt.onEvent({ type: 'final', text });
}

/**
 * A scripted model. `turns` maps a trigger (regex on the latest message)
 * to the JSON reply; the analysis call gets `analysis`.
 */
function scriptedChat(turns, analysis = {}) {
  const calls = [];
  const chat = async (provider, messages, opts) => {
    calls.push({ provider, messages, opts });
    if (/finished phone call/.test(messages[0].content)) return { content: JSON.stringify(analysis), usage: { input: 300, output: 40 }, model: 'm' };
    const last = messages[messages.length - 1].content;
    const hit = turns.find(([re]) => re.test(last));
    if (!hit) return { content: JSON.stringify({ say: 'Okay.', tool: null, end: false, intent: 'other' }), usage: { input: 100, output: 10 }, model: 'm' };
    const reply = typeof hit[1] === 'function' ? hit[1](last) : hit[1];
    if (reply instanceof Error) throw reply;
    return { content: JSON.stringify(reply), usage: { input: 1000, output: 30 }, model: 'm' };
  };
  chat.calls = calls;
  return chat;
}

test('voice call: "I will renew next Wednesday" -> a reminder is OFFERED, booked only after "yes", the call ends politely and is reported', async () => {
  const api = await startApi();
  const prev = process.env.FOLLOWUP_VOICE_TOKEN;
  process.env.FOLLOWUP_VOICE_TOKEN = SECRET;
  let v;
  try {
    const { db, port: bport } = api;
    const c = await setupCall(db, 'vr');
    const chat = scriptedChat([
      [/renew next Wednesday/, { say: '', tool: { name: 'schedule_callback', args: { when_text: 'next Wednesday' } }, end: false, intent: 'will_renew_later' }],
      [/^\[tool\] schedule_callback: .*"status":"offer"/, (m) => ({ say: JSON.parse(m.replace(/^\[tool\] schedule_callback: /, '')).ask, tool: null, end: false, intent: 'will_renew_later' })],
      [/Yes, at 6 PM/, { say: '', tool: { name: 'schedule_callback', args: { when_text: 'next Wednesday at 6 PM', confirmed: true } }, end: false, intent: 'will_renew_later' }],
      [/^\[tool\] schedule_callback: .*"status":"scheduled"/, { say: 'Done. I will call you on Wednesday at 6 PM. Have a great day!', tool: null, end: true, intent: 'will_renew_later' }],
    ], { outcome: 'renewing_later', intent: 'will_renew_later', reason: 'Will renew next Wednesday; agreed to a reminder', renewal_interest: 'yes', understood: true });
    v = await startVoice({ backendUrl: `http://127.0.0.1:${bport}`, chat });
    const { ws, state } = await plivoCall(v.port, c.token);
    await until(() => state.plays >= 1, 3000, 'the greeting');
    const stt = await until(() => v.stts[0], 2000, 'STT opened');
    assert.equal(stt.language, 'en-IN');
    assert.ok(state.heard.some((e) => e.event === 'checkpoint'));

    memberSays(stt, "I'll renew next Wednesday.");
    await until(() => chat.calls.filter((x) => !/finished phone call/.test(x.messages[0].content)).length >= 2, 3000, 'the offer');
    await until(() => state.plays >= 2, 3000, 'the offer spoken');
    assert.equal((await db.q(`SELECT id FROM followup_callbacks WHERE client_id = ? AND mode != 'human'`, [c.m.cid])).length, 0, 'nothing booked before the yes');

    memberSays(stt, 'Yes, at 6 PM please.');
    await until(() => state.closed, 5000, 'the call to end');
    await until(async () => (await db.q1('SELECT status FROM followup_jobs WHERE id = ?', [c.jid])).status === 'completed', 4000, 'the result');

    const cb = await db.q1(`SELECT * FROM followup_callbacks WHERE client_id = ? AND mode != 'human'`, [c.m.cid]);
    assert.equal(cb.status, 'scheduled');
    assert.match(cb.scheduled_local, / 18:00$/);
    const conv = await db.q1('SELECT * FROM followup_conversations WHERE job_id = ?', [c.jid]);
    assert.equal(conv.intent, 'will_renew_later');
    assert.equal(conv.outcome, 'callback_scheduled');
    assert.match(conv.summary, /agreed to a reminder call/);
    assert.deepEqual(JSON.parse(conv.tools_json).map((t) => t.result), ['offer', 'scheduled']);
    const transcript = JSON.parse(conv.transcript_json);
    assert.ok(transcript.some((t) => t.role === 'agent' && /^Would you like me to call you on .*Wednesday.* as a reminder\?/.test(t.text)), 'the exact offer was spoken');
    const j = await db.q1('SELECT * FROM followup_jobs WHERE id = ?', [c.jid]);
    assert.equal(num(j.stt_secs), 42, 'Sarvam\'s billed seconds');
    assert.ok(num(j.tts_chars) > 50);
    assert.ok(num(j.llm_input_tokens) >= 4000 && num(j.llm_output_tokens) > 0);
    assert.deepEqual(v.hangups, ['call-1'], 'the service hung up its own call after the goodbye');
    // Every LLM turn was capped and asked for JSON.
    for (const x of chat.calls) assert.equal(x.opts.json, true);
    assert.ok(chat.calls.filter((x) => !/finished phone call/.test(x.messages[0].content)).every((x) => x.opts.maxTokens === v.cfg.llm.maxTokens));
    ws.close();
  } finally {
    if (v) await v.svc.close();
    await api.close();
    if (prev === undefined) delete process.env.FOLLOWUP_VOICE_TOKEN; else process.env.FOLLOWUP_VOICE_TOKEN = prev;
  }
});

test('voice call: "stop calling me" opts the member out and ends the call; two LLM failures hand the member to a person', async () => {
  const api = await startApi();
  const prev = process.env.FOLLOWUP_VOICE_TOKEN;
  process.env.FOLLOWUP_VOICE_TOKEN = SECRET;
  const started = [];
  try {
    const { db, port: bport } = api;
    const a = await setupCall(db, 'vd');
    const chatA = scriptedChat([
      [/stop calling/i, { say: '', tool: { name: 'stop_calls', args: {} }, end: false, intent: 'do_not_call' }],
      [/^\[tool\] stop_calls/, { say: 'Sorry about that. You will not get these calls again.', tool: null, end: false, intent: 'do_not_call' }],
    ], { outcome: 'opted_out', intent: 'do_not_call', reason: 'Asked not to be called' });
    const va = await startVoice({ backendUrl: `http://127.0.0.1:${bport}`, chat: chatA });
    started.push(va);
    const ca = await plivoCall(va.port, a.token);
    const sttA = await until(() => va.stts[0], 2000, 'STT');
    await until(() => ca.state.plays >= 1, 3000, 'greeting');
    memberSays(sttA, 'Please stop calling me.');
    await until(() => ca.state.closed, 5000, 'end after the apology (the model did not say end: the service did)');
    await until(async () => (await db.q1('SELECT call_opted_out_at FROM followup_member_prefs WHERE client_id = ?', [a.m.cid]))?.call_opted_out_at, 3000, 'opt-out');
    await until(async () => (await db.q1('SELECT outcome FROM followup_conversations WHERE job_id = ?', [a.jid]))?.outcome === 'opted_out', 3000, 'result');

    const b = await setupCall(db, 'vf');
    const chatB = scriptedChat([[/renew/, new Error('provider timeout')]]);
    const vb = await startVoice({ backendUrl: `http://127.0.0.1:${bport}`, chat: chatB });
    started.push(vb);
    const cb = await plivoCall(vb.port, b.token);
    const sttB = await until(() => vb.stts[0], 2000, 'STT');
    await until(() => cb.state.plays >= 1, 3000, 'greeting');
    memberSays(sttB, 'I want to renew');
    await until(() => cb.state.plays >= 2, 3000, '"sorry, could you say that again?"');
    memberSays(sttB, 'I want to renew today');
    await until(() => cb.state.closed, 5000, 'hand-over and end');
    await until(async () => (await db.q1('SELECT status FROM followup_jobs WHERE id = ?', [b.jid])).status === 'completed', 4000, 'result');
    const staff = await db.q(`SELECT * FROM followup_callbacks WHERE client_id = ? AND mode = 'human'`, [b.m.cid]);
    assert.equal(staff.length, 1, 'a person will call back');
    const conv = await db.q1('SELECT * FROM followup_conversations WHERE job_id = ?', [b.jid]);
    assert.equal(conv.outcome, 'person_requested');
    assert.ok(!JSON.parse(conv.transcript_json).some((t) => /booked/i.test(t.text)), 'nothing was promised');
  } finally {
    for (const v of started) await v.svc.close();
    await api.close();
    if (prev === undefined) delete process.env.FOLLOWUP_VOICE_TOKEN; else process.env.FOLLOWUP_VOICE_TOKEN = prev;
  }
});

test('voice call: barge-in clears the AI\'s audio; silence gets one "are you still there?" then a goodbye; STT failure ends politely', async () => {
  const api = await startApi();
  const prev = process.env.FOLLOWUP_VOICE_TOKEN;
  process.env.FOLLOWUP_VOICE_TOKEN = SECRET;
  const started = [];
  try {
    const { db, port: bport } = api;
    // Barge-in: Plivo never confirms playback, so the AI is still "speaking".
    const a = await setupCall(db, 'vb');
    const va = await startVoice({ backendUrl: `http://127.0.0.1:${bport}`, chat: scriptedChat([]) });
    started.push(va);
    const ca = await plivoCall(va.port, a.token, { autoPlay: false });
    const stt = await until(() => va.stts[0], 2000, 'STT');
    await until(() => ca.state.plays >= 1, 3000, 'greeting');
    stt.onEvent({ type: 'speech_start' });
    await until(() => ca.state.clears === 1, 2000, 'clearAudio');
    ca.ws.close();

    // Silence.
    const b = await setupCall(db, 'vs');
    const vb = await startVoice({ backendUrl: `http://127.0.0.1:${bport}`, chat: scriptedChat([]), cfgOver: { silenceSecs: 0.2 } });
    started.push(vb);
    const cb = await plivoCall(vb.port, b.token);
    await until(() => cb.state.closed, 6000, 'the call to end on silence');
    await until(async () => (await db.q1('SELECT status FROM followup_jobs WHERE id = ?', [b.jid])).status === 'completed', 4000, 'result');
    const t = JSON.parse((await db.q1('SELECT transcript_json FROM followup_conversations WHERE job_id = ?', [b.jid])).transcript_json);
    assert.deepEqual(t.map((x) => x.text).slice(1), ['Are you still there?', 'Thank you for your time. Have a great day!']);
    const conv = await db.q1('SELECT status, outcome FROM followup_conversations WHERE job_id = ?', [b.jid]);
    assert.equal(conv.status, 'incomplete', 'never reported as a successful call');

    // Speech-to-text dies.
    const d = await setupCall(db, 'vx');
    const vd = await startVoice({ backendUrl: `http://127.0.0.1:${bport}`, chat: scriptedChat([]), sttFail: true });
    started.push(vd);
    const cd = await plivoCall(vd.port, d.token);
    await until(() => cd.state.closed, 6000, 'end on STT failure');
    await until(async () => (await db.q1('SELECT status FROM followup_jobs WHERE id = ?', [d.jid])).status === 'completed', 4000, 'result');
    assert.match(JSON.parse((await db.q1('SELECT transcript_json FROM followup_conversations WHERE job_id = ?', [d.jid])).transcript_json).at(-1).text, /Someone from the gym will call you back/);
    assert.equal((await db.q(`SELECT id FROM followup_callbacks WHERE client_id = ? AND mode = 'human'`, [d.m.cid])).length, 1, 'the promised call back really exists');
    assert.deepEqual(vd.hangups, ['call-1'], 'a goodbye was said, so the service hangs up itself');
  } finally {
    for (const v of started) await v.svc.close();
    await api.close();
    if (prev === undefined) delete process.env.FOLLOWUP_VOICE_TOKEN; else process.env.FOLLOWUP_VOICE_TOKEN = prev;
  }
});

test('voice service: forged or finished calls get nothing; Plivo\'s signature, capacity and draining are enforced; health and metrics', async () => {
  const api = await startApi();
  const prev = process.env.FOLLOWUP_VOICE_TOKEN;
  process.env.FOLLOWUP_VOICE_TOKEN = SECRET;
  const started = [];
  try {
    const { db, port: bport } = api;
    const c = await setupCall(db, 'vg');
    // A token for a call that is over: Barbell refuses the session; nothing is reported.
    await db.run(`UPDATE followup_jobs SET status = 'completed' WHERE id = ?`, [c.jid]);
    const chat = scriptedChat([]);
    const v = await startVoice({ backendUrl: `http://127.0.0.1:${bport}`, chat, cfgOver: { maxSessions: 1 } });
    started.push(v);
    const done = await plivoCall(v.port, c.token);
    await until(() => done.state.closed, 3000, 'refused session closes the stream');
    assert.equal(done.state.plays, 0, 'nothing was said');
    assert.equal(chat.calls.length, 0, 'no LLM call for a refused session');
    await until(() => v.svc.sessions.size === 0, 2000, 'seat freed');
    // A forged token gets a socket but no session: Barbell refuses it, nothing is said.
    const forged = await plivoCall(v.port, 'forged.token');
    await until(() => forged.state.closed, 3000, 'forged stream closed');
    assert.equal(forged.state.plays, 0);
    await until(() => v.svc.sessions.size === 0, 2000, 'seat freed again');

    // Capacity: one seat.
    await db.run(`UPDATE followup_jobs SET status = 'answered' WHERE id = ?`, [c.jid]);
    const first = await plivoCall(v.port, c.token);
    await until(() => first.state.plays >= 1, 3000, 'first call talking');
    await assert.rejects(plivoCall(v.port, c.token), (e) => e.status === 503, 'no free seat: refused before answering');
    const ready = await fetch(`http://127.0.0.1:${v.port}/readyz`);
    assert.equal(ready.status, 503);
    first.ws.close();

    // Health and metrics.
    assert.equal((await fetch(`http://127.0.0.1:${v.port}/healthz`)).status, 200);
    assert.equal((await fetch(`http://127.0.0.1:${v.port}/metrics`)).status, 401);
    const m = await (await fetch(`http://127.0.0.1:${v.port}/metrics`, { headers: { Authorization: `Bearer ${SECRET}` } })).json();
    assert.ok(m.counters.sessions_started >= 2);
    assert.equal(m.config.sarvam_key, true);
    assert.ok(!JSON.stringify(m).includes('sk'), 'no secret in metrics');

    // Plivo's signature on the handshake, when the auth token is set.
    const vs = await startVoice({ backendUrl: `http://127.0.0.1:${bport}`, chat: scriptedChat([]), cfgOver: { plivo: { authId: 'MA', authToken: 'plivo-tok', signatureMode: 'enforce' } } });
    started.push(vs);
    const c2 = await setupCall(db, 'vg2');
    await assert.rejects(plivoCall(vs.port, c2.token), (e) => e.status === 403);
    const pathQ = `/stream?j=${encodeURIComponent(c2.token)}`;
    const nonce = '424242';
    const sig = plivo.signatureV3(`wss://voice.test${pathQ}`, nonce, 'plivo-tok');
    const ok = await plivoCall(vs.port, c2.token, { headers: { 'X-Plivo-Signature-V3': sig, 'X-Plivo-Signature-V3-Nonce': nonce } });
    await until(() => ok.state.plays >= 1, 3000, 'signed stream accepted');
    ok.ws.close();

    // Draining: new streams refused, readiness false.
    const vdr = await startVoice({ backendUrl: `http://127.0.0.1:${bport}`, chat: scriptedChat([]), cfgOver: { drainSecs: 25 } });
    started.push(vdr);
    const drained = vdr.svc.drain();
    await sleep(50);
    await assert.rejects(plivoCall(vdr.port, c.token), () => true);
    await drained;
  } finally {
    for (const v of started) await v.svc.close().catch(() => {});
    await api.close();
    if (prev === undefined) delete process.env.FOLLOWUP_VOICE_TOKEN; else process.env.FOLLOWUP_VOICE_TOKEN = prev;
  }
});

test('voice service: 20 calls at once stay isolated -- each gets its own prompt, its own tools and its own result', async () => {
  const sessions = new Map();
  const results = [];
  const barbell = {
    async session(token) { return { job_id: token, followup_job: token, language: 'en', voice: 'priya', max_seconds: 120, first_message: `Hello ${token}`, prompt: `You call member ${token}.`, tools: [{ name: 'request_person', description: 'x', parameters: { properties: {} } }], data_collection: { outcome: 'o' }, tool_key: 'k' }; },
    async tool(name, args, { followupJob }) { sessions.set(followupJob, (sessions.get(followupJob) || 0) + 1); return { status: 'recorded' }; },
    async result(body) { results.push(body); return true; },
  };
  const chat = async (provider, messages) => {
    if (/finished phone call/.test(messages[0].content)) return { content: '{"outcome":"other"}', usage: { input: 1, output: 1 } };
    const who = messages[0].content.match(/member (\S+)\./)[1];
    const last = messages[messages.length - 1].content;
    if (last.startsWith('[tool]')) return { content: JSON.stringify({ say: `Bye ${who}`, tool: null, end: true }), usage: { input: 1, output: 1 } };
    return { content: JSON.stringify({ say: '', tool: { name: 'request_person', args: { reason: who } }, end: false }), usage: { input: 1, output: 1 } };
  };
  const stts = [];
  const cfg = { ...voiceConfig({ FOLLOWUP_VOICE_TOKEN: 's', BARBELL_API_URL: 'http://unused', SARVAM_API_KEY: 'k' }), maxSessions: 25, silenceSecs: 30 };
  const svc = createVoiceServer({
    cfg, log: () => {},
    deps: {
      barbell, chat, hangup: async () => true,
      openStt: ({ onEvent }) => { const s = { onEvent, send() {}, close() {}, sentSecs: () => 1, billedSecs: () => null }; stts.push(s); return s; },
      synth: async ({ text }) => ({ mulaw: Buffer.alloc(80, 0xff), chars: text.length }),
    },
  });
  const port = await svc.listen(0);
  try {
    const calls = await Promise.all(Array.from({ length: 20 }, (_, i) => plivoCall(port, `job${i}`)));
    await until(() => stts.length === 20, 4000, '20 STT streams');
    for (const s of stts) memberSays(s, 'I want a person');
    await until(() => results.length === 20, 8000, '20 results');
    const tokens = results.map((r) => r.followup_job).sort();
    assert.deepEqual(tokens, Array.from({ length: 20 }, (_, i) => `job${i}`).sort());
    for (const r of results) {
      const who = r.followup_job;
      assert.ok(r.transcript.every((t) => t.role === 'member' || t.text.includes(who)), `${who} only heard its own lines`);
      assert.equal(sessions.get(who), 1, `${who}'s tool ran once, for itself`);
    }
    for (const c of calls) c.ws.close();
  } finally {
    await svc.close();
  }
});

test('the phone protocol prompt: Barbell\'s own prompt, its tools and the ten intents; the token-limited history', () => {
  const p = systemPrompt({ prompt: 'You are Gym X\'s assistant.', language: 'hi', tools: [{ name: 'schedule_callback', description: 'Book a call back.', parameters: { properties: { followup_job: { type: 'string' }, when_text: { type: 'string', description: 'when' }, confirmed: { type: 'boolean', description: 'yes?' } } } }] });
  assert.match(p, /^You are Gym X's assistant\./);
  assert.match(p, /in Hindi/);
  assert.match(p, /- schedule_callback: Book a call back\. Arguments: when_text \(string\): when; confirmed \(boolean\): yes\?/);
  assert.ok(!/followup_job/.test(p), 'the call reference is added by the service, never by the model');
  for (const i of ['will_renew_now', 'will_renew_later', 'request_callback', 'ask_about_pricing', 'ask_about_membership', 'request_owner_callback', 'not_interested', 'already_renewed', 'do_not_call', 'unclear_response']) assert.ok(p.includes(i), i);
  assert.match(p, /never claim something was booked or done unless the tool said so/);
});


test('voice call: if speech cannot be made, a person is booked and the stream closes so Plivo\'s apology plays (no hang-up of our own)', async () => {
  const api = await startApi();
  const prev = process.env.FOLLOWUP_VOICE_TOKEN;
  process.env.FOLLOWUP_VOICE_TOKEN = SECRET;
  let v;
  try {
    const { db, port: bport } = api;
    const c = await setupCall(db, 'vt');
    let attempts = 0;
    v = await startVoice({ backendUrl: `http://127.0.0.1:${bport}`, chat: scriptedChat([]), synth: async () => { attempts += 1; throw new Error('Sarvam 503'); } });
    const call = await plivoCall(v.port, c.token);
    await until(() => call.state.closed, 6000, 'stream closed');
    await until(async () => (await db.q1('SELECT status FROM followup_jobs WHERE id = ?', [c.jid])).status === 'completed', 4000, 'result');
    assert.equal(attempts, 2, 'one retry, then give up');
    assert.equal(call.state.plays, 0, 'nothing could be said');
    assert.deepEqual(v.hangups, [], 'the stream is closed instead, so Plivo plays its apology');
    assert.equal((await db.q(`SELECT id FROM followup_callbacks WHERE client_id = ? AND mode = 'human'`, [c.m.cid])).length, 1, 'a person will call back');
  } finally {
    if (v) await v.svc.close();
    await api.close();
    if (prev === undefined) delete process.env.FOLLOWUP_VOICE_TOKEN; else process.env.FOLLOWUP_VOICE_TOKEN = prev;
  }
});

test('voice service + real backend: two gyms at once, each call sees and changes only its own gym', async () => {
  const api = await startApi();
  const prev = process.env.FOLLOWUP_VOICE_TOKEN;
  process.env.FOLLOWUP_VOICE_TOKEN = SECRET;
  let v;
  try {
    const { db, port: bport } = api;
    const a = await setupCall(db, 'tna', { name: 'Asha Rao' });
    const b = await setupCall(db, 'tnb', { name: 'Bina Shah' });
    const chat = scriptedChat([
      [/stop calling/i, { say: '', tool: { name: 'stop_calls', args: {} }, end: false, intent: 'do_not_call' }],
      [/^\[tool\] stop_calls/, { say: 'Sorry. You will not get these calls again.', tool: null, end: true, intent: 'do_not_call' }],
      [/next week/, { say: 'Okay, the gym will be ready for you.', tool: null, end: true, intent: 'will_renew_later' }],
    ]);
    v = await startVoice({ backendUrl: `http://127.0.0.1:${bport}`, chat });
    const [ca, cb] = await Promise.all([plivoCall(v.port, a.token, { callId: 'call-a' }), plivoCall(v.port, b.token, { callId: 'call-b' })]);
    await until(() => v.stts.length === 2, 3000, 'two STT streams');
    await until(() => ca.state.plays >= 1 && cb.state.plays >= 1, 3000, 'both greeted');
    memberSays(v.stts[0], 'Please stop calling me.');
    memberSays(v.stts[1], 'I will renew next week.');
    await until(() => ca.state.closed && cb.state.closed, 6000, 'both calls ended');
    await until(async () => (await db.q(`SELECT id FROM followup_jobs WHERE id IN (?, ?) AND status = 'completed'`, [a.jid, b.jid])).length === 2, 4000, 'both results');
    const optedA = (await db.q1('SELECT call_opted_out_at FROM followup_member_prefs WHERE client_id = ?', [a.m.cid]))?.call_opted_out_at;
    const optedB = (await db.q1('SELECT call_opted_out_at FROM followup_member_prefs WHERE client_id = ?', [b.m.cid]))?.call_opted_out_at;
    assert.equal([optedA, optedB].filter(Boolean).length, 1, 'exactly one member opted out: the one who asked');
    // Each conversation is its own gym's, with its own words.
    const convA = await db.q1('SELECT org_id, transcript_json FROM followup_conversations WHERE job_id = ?', [a.jid]);
    const convB = await db.q1('SELECT org_id, transcript_json FROM followup_conversations WHERE job_id = ?', [b.jid]);
    assert.equal(convA.org_id, 'tna');
    assert.equal(convB.org_id, 'tnb');
    assert.match(convA.transcript_json, /Gym tna/);
    assert.ok(!convA.transcript_json.includes('tnb'), "gym A's call never mentions gym B");
    assert.match(convB.transcript_json, /Gym tnb/);
    assert.ok(!convB.transcript_json.includes('tna'), "gym B's call never mentions gym A");
    // The prompts the model saw were each gym's own.
    const prompts = chat.calls.filter((x) => !/finished phone call/.test(x.messages[0].content)).map((x) => x.messages[0].content);
    assert.ok(prompts.every((p) => p.includes('Gym tna') !== p.includes('Gym tnb')), 'no prompt mixes the two gyms');
  } finally {
    if (v) await v.svc.close();
    await api.close();
    if (prev === undefined) delete process.env.FOLLOWUP_VOICE_TOKEN; else process.env.FOLLOWUP_VOICE_TOKEN = prev;
  }
});

test('FULL CHAIN (providers mocked): dispatch -> Plivo -> signed answer hook -> stream XML -> signed WebSocket -> voice service -> tools -> signed result -> signed hangup -> reports', async () => {
  const api = await startApi();
  const { db, port: bport, call: apiCall } = api;
  const PUB = 'https://app.test';
  const WSPUB = 'wss://voice.test';
  const ENV = {
    FOLLOWUP_TELEPHONY: 'plivo', PLIVO_AUTH_ID: 'MAchain', PLIVO_AUTH_TOKEN: 'plivo-chain-token', PLIVO_CALLER_ID: '+918000000000',
    SARVAM_API_KEY: 'sk_chain', PUBLIC_BASE_URL: PUB, FOLLOWUP_VOICE_WS_URL: WSPUB, FOLLOWUP_VOICE_TOKEN: SECRET,
    FOLLOWUP_PROVIDER: undefined, PLIVO_MACHINE_DETECTION: undefined, PLIVO_SIGNATURE_MODE: undefined, FOLLOWUP_AI_MAX_CONCURRENT: '5',
  };
  const prevEnv = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]));
  for (const [k, val] of Object.entries(ENV)) { if (val === undefined) delete process.env[k]; else process.env[k] = val; }
  const realFetch = globalThis.fetch;
  const outbound = [];
  // Only the providers are fake. Requests to Barbell (127.0.0.1) are real.
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith('http://127.0.0.1')) return realFetch(url, init);
    outbound.push({ url: u, body: init?.body ? JSON.parse(init.body) : null, headers: init?.headers || {} });
    if (u.includes('api.plivo.com')) return new Response(JSON.stringify({ message: 'call fired', request_uuid: 'req-chain' }), { status: 201 });
    if (u.endsWith('/text-to-speech')) return new Response(JSON.stringify({ audios: [wav(1, 8000).toString('base64')] }), { status: 200 });
    return new Response('unexpected provider request', { status: 500 });
  };
  // Plivo calls the public https URL; the test terminates TLS like Vercel does.
  const asPlivo = async (publicUrl) => {
    const nonce = String(Math.floor(Math.random() * 1e9));
    const res = await realFetch(publicUrl.replace(PUB, `http://127.0.0.1:${bport}`), {
      headers: { 'X-Plivo-Signature-V3': plivo.signatureV3(publicUrl, nonce, ENV.PLIVO_AUTH_TOKEN), 'X-Plivo-Signature-V3-Nonce': nonce },
    });
    return { status: res.status, text: await res.text() };
  };
  let v;
  try {
    // A renewal gym on the new stack, one member whose membership ended yesterday.
    await seedGym(db, 'fc');
    await enableGym(db, 'fc');
    await wallet.creditUnits(db, 'fc', { 'voice:standard': 50, 'agent:standard': 50 }, { reason: 'purchase' });
    await db.run(`UPDATE followup_settings SET voices_json = ? WHERE org_id = 'fc'`, [JSON.stringify({ en: 'sarvam:priya' })]);
    const r1 = await recs.saveRecording(db, 'fc', 'owner_fc', { buffer: wav(2, 8000), name: 'Seven', language: 'en' });
    const r2 = await recs.saveRecording(db, 'fc', 'owner_fc', { buffer: wav(3, 8000), name: 'Five', language: 'en' });
    const agent = await saveAgent(db, 'fc', 'owner_fc', { name: 'Renewals', language: 'en', purpose: 'Help members renew their membership.', voice_id: 'sarvam:priya' });
    const ts = new Date().toISOString();
    await db.run(
      `INSERT INTO followup_rules (id, org_id, name, kind, status, config_json, sequence_json, per_day, gap_hours, language, voice_tier, agent_tier, recording_id, agent_id, purpose, created_at, updated_at)
       VALUES ('fr_fc', 'fc', 'Renewal calls', 'membership_ending', 'active', ?, '[{"channel":"call"}]', 1, 3, 'en', 'standard', 'standard', ?, ?, 'service', ?, ?)`,
      [JSON.stringify(schedule.renewalConfig({ first: { days_before: 7, recording_id: r1.id }, second: { days_before: 5, recording_id: r2.id }, after: { days_after: 1, agent_id: agent.id } })), r1.id, agent.id, ts, ts]);
    const m = await addMember(db, 'fc', { name: 'Priya Nair', endIn: -1 });
    assert.equal(setupStatus().mode, 'live', 'the backend believes it is live (every provider is mocked)');

    // 1. The scheduler places the stage-3 AI call through Plivo.
    await engine.planOrg(db, 'fc', { at: noon });
    await engine.dispatchOrg(db, 'fc', { at: noon });
    const placed = outbound.find((o) => o.url.includes('api.plivo.com'));
    assert.ok(placed, 'Plivo was asked to call');
    assert.equal(placed.url, 'https://api.plivo.com/v1/Account/MAchain/Call/');
    assert.equal(placed.body.to, m.phone);
    assert.match(placed.body.answer_url, /^https:\/\/app\.test\/api\/followups\/hooks\/plivo\/answer\?j=.+&m=agent$/);
    const job = await db.q1(`SELECT * FROM followup_jobs WHERE org_id = 'fc' AND channel = 'agent'`);
    assert.equal(job.status, 'dialing');
    assert.equal(job.provider, 'voice');

    // 2. The member answers: Plivo asks Barbell what to do (signed).
    const answer = await asPlivo(`${placed.body.answer_url}&CallUUID=call-chain&RequestUUID=req-chain`);
    assert.equal(answer.status, 200);
    const wsUrl = answer.text.match(/<Stream[^>]*>([^<]+)<\/Stream>/)[1].replace(/&amp;/g, '&');
    assert.ok(wsUrl.startsWith(`${WSPUB}/stream?j=`), 'stream to the voice service');
    assert.equal((await db.q1('SELECT provider_ref FROM followup_jobs WHERE id = ?', [job.id])).provider_ref, 'call-chain');

    // 3. Plivo opens the audio stream to the voice service (signed handshake).
    const chat = scriptedChat([
      [/renew next Wednesday/, { say: '', tool: { name: 'schedule_callback', args: { when_text: 'next Wednesday' } }, end: false, intent: 'will_renew_later' }],
      [/^\[tool\] schedule_callback: .*"status":"offer"/, (msg) => ({ say: JSON.parse(msg.replace(/^\[tool\] schedule_callback: /, '')).ask, tool: null, end: false, intent: 'will_renew_later' })],
      [/Yes, at 6 PM/, { say: '', tool: { name: 'schedule_callback', args: { when_text: 'next Wednesday at 6 PM', confirmed: true } }, end: false, intent: 'will_renew_later' }],
      [/^\[tool\] schedule_callback: .*"status":"scheduled"/, { say: 'Done. I will call you then. Have a great day!', tool: null, end: true, intent: 'will_renew_later' }],
    ], { outcome: 'renewing_later', intent: 'will_renew_later', reason: 'Will renew next Wednesday; agreed to a reminder', renewal_interest: 'yes', understood: true });
    v = await startVoice({ backendUrl: `http://127.0.0.1:${bport}`, chat, cfgOver: { publicUrl: WSPUB, plivo: { authId: 'MAchain', authToken: ENV.PLIVO_AUTH_TOKEN, signatureMode: 'enforce' } } });
    const token = new URL(wsUrl.replace(/^wss:/, 'https:')).searchParams.get('j');
    await assert.rejects(plivoCall(v.port, token, { callId: 'call-chain' }), (e) => e.status === 403, 'an unsigned stream is refused');
    const nonce = '777';
    const conn = await plivoCall(v.port, token, { callId: 'call-chain', headers: { 'X-Plivo-Signature-V3': plivo.signatureV3(wsUrl, nonce, ENV.PLIVO_AUTH_TOKEN), 'X-Plivo-Signature-V3-Nonce': nonce } });
    await until(() => conn.state.plays >= 1, 4000, 'the greeting');
    const greet = conn.state.heard.find((e) => e.event === 'playAudio');
    assert.equal(greet.media.contentType, 'audio/x-mulaw');
    assert.equal(greet.media.sampleRate, 8000);
    assert.ok(Buffer.from(greet.media.payload, 'base64').length <= 12000, 'each playAudio stays well under Plivo\'s 64 KB message limit');
    const stt = v.stts[0];

    // 4. The conversation: offer, then a booking only after the yes.
    memberSays(stt, "I'll renew next Wednesday.");
    await until(() => conn.state.plays >= 2, 4000, 'the offer');
    assert.equal((await db.q(`SELECT id FROM followup_callbacks WHERE client_id = ? AND mode != 'human'`, [m.cid])).length, 0);
    memberSays(stt, 'Yes, at 6 PM please.');
    await until(() => conn.state.closed, 6000, 'the goodbye and hang-up');
    await until(async () => (await db.q1('SELECT status FROM followup_jobs WHERE id = ?', [job.id])).status === 'completed', 4000, 'the signed result');
    assert.deepEqual(v.hangups, ['call-chain'], 'the voice service ended its own call after the goodbye');

    // 5. Plivo reports the hang-up with its own price (signed).
    const hang = await asPlivo(`${PUB}/api/followups/hooks/plivo/hangup?j=${encodeURIComponent(token)}&CallUUID=call-chain&RequestUUID=req-chain&CallStatus=completed&Duration=40&BillDuration=60&TotalCost=0.38000&AnswerTime=2026-11-15%2012%3A00%3A00`);
    assert.equal(hang.status, 200);

    // 6. Everything landed where it should.
    const j = await db.q1('SELECT * FROM followup_jobs WHERE id = ?', [job.id]);
    assert.equal(num(j.provider_cost), 0.38, "Plivo's price, as reported");
    assert.equal(num(j.stt_secs), 42);
    assert.ok(num(j.tts_chars) > 0 && num(j.llm_input_tokens) > 0 && num(j.llm_output_tokens) > 0);
    assert.ok(num(j.units) >= 1, 'the gym is charged per started minute');
    const est = await db.q1(`SELECT cost_estimate FROM followup_ledger WHERE job_id = ? AND reason = 'usage'`, [job.id]);
    assert.equal(num(est.cost_estimate), wallet.jobCost(wallet.DEFAULT_PRICE_BOOK, 'agent:standard', {
      secs: num(j.duration_secs), sttSecs: j.stt_secs, ttsChars: j.tts_chars, llmIn: j.llm_input_tokens, llmOut: j.llm_output_tokens,
    }).cost, 'our estimate, from what the call measured');
    const cb = await db.q1(`SELECT * FROM followup_callbacks WHERE client_id = ? AND mode != 'human'`, [m.cid]);
    assert.equal(cb.status, 'scheduled');
    assert.match(cb.scheduled_local, / 18:00$/);
    const conv = await db.q1('SELECT * FROM followup_conversations WHERE job_id = ?', [job.id]);
    assert.equal(conv.intent, 'will_renew_later');
    assert.equal(conv.outcome, 'callback_scheduled');
    // Founder: Plivo's figure next to our estimate for the same call.
    const rep = await usageReport(db, { orgId: 'fc' });
    assert.equal(rep.modes.interactive.measured.provider_reported.calls, 1);
    assert.equal(rep.modes.interactive.measured.provider_reported.cost_inr, 0.38);
    assert.equal(rep.modes.interactive.measured.stt_secs, 42);
    // Owner: calls and charges only, no platform costs.
    const ownerView = (await apiCall('GET', '/api/followups/usage/summary', owner('fc'))).json;
    assert.equal(ownerView.modes.ai.calls, 1);
    assert.ok(!JSON.stringify(ownerView).includes('provider_cost'));
    // No provider was ever really contacted, and nothing but Plivo and Sarvam TTS was even attempted.
    assert.ok(outbound.every((o) => /api\.plivo\.com|\/text-to-speech$/.test(o.url)), outbound.map((o) => o.url).join(' '));
    assert.ok(!outbound.some((o) => /chat\/completions|speech-to-text/.test(o.url)), 'the backend itself never calls STT or an LLM');
    conn.ws.close();
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, val] of Object.entries(prevEnv)) { if (val === undefined) delete process.env[k]; else process.env[k] = val; }
    if (v) await v.svc.close();
    await api.close();
  }
});
