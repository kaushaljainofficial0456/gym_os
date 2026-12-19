// ============================================================
// PLIVO + the Barbell voice runtime, on the BACKEND side.
//
// No real call and no real provider request: every Plivo, Sarvam and LLM
// request is answered by a stubbed fetch, and the request Barbell would have
// sent is checked against the providers' documented contracts. That proves
// the plumbing, not that a live account accepts it (see
// docs/AI_COMMUNICATION_TESTING_GUIDE.md for the first owner test call).
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { memDb } from './helpers/followupsDb.js';
import { seedGym, addMember, enableGym, startApi, today, noon, K } from './helpers/followupsSeed.js';

const plivo = await import('../src/services/followups/providers/plivo.js');
const voice = await import('../src/services/followups/providers/voice.js');
const providers = await import('../src/services/followups/providers/index.js');
const engine = await import('../src/services/followups/engine.js');
const wallet = await import('../src/services/followups/wallet.js');
const conv = await import('../src/services/followups/conversations.js');
const recs = await import('../src/services/followups/recordings.js');
const schedule = await import('../src/services/followups/schedule.js');
const { setupStatus } = await import('../src/services/followups/config.js');
const { saveAgent } = await import('../src/services/followups/studio.js');
const { jobToken } = await import('../src/services/followups/config.js');

const num = (v) => Number(v || 0);
let n = 0;

async function withEnv(vars, body) {
  const prev = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { return await body(); } finally { for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}
async function withFetch(fake, body) {
  const prev = globalThis.fetch;
  globalThis.fetch = fake;
  try { return await body(); } finally { globalThis.fetch = prev; }
}
const jsonRes = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const PLIVO = { PLIVO_AUTH_ID: 'MAtest', PLIVO_AUTH_TOKEN: 'tok_test' };

function tone(secs = 1, rate = 8000) {
  const frames = rate * secs;
  const data = Buffer.alloc(frames * 2);
  for (let i = 0; i < frames; i++) data.writeInt16LE(Math.round(0.4 * 32767 * Math.sin((2 * Math.PI * 440 * i) / rate)), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii'); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8, 'ascii'); h.write('fmt ', 12, 'ascii');
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36, 'ascii'); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

/** A gym whose renewal workflow uses the voice runtime's AI tier. */
async function voiceGym(db, org) {
  await seedGym(db, org);
  await enableGym(db, org);
  await wallet.creditUnits(db, org, { 'voice:standard': 200, 'agent:standard': 200 }, { reason: 'purchase' });
  const r1 = await recs.saveRecording(db, org, `owner_${org}`, { buffer: tone(2), name: 'Seven days', language: 'en' });
  const r2 = await recs.saveRecording(db, org, `owner_${org}`, { buffer: tone(3), name: 'Five days', language: 'en' });
  const agent = await saveAgent(db, org, `owner_${org}`, { name: 'Renewals', language: 'en', purpose: 'Help members renew their membership.', voice_id: 'sarvam:priya' });
  const config = schedule.renewalConfig({ first: { days_before: 7, recording_id: r1.id }, second: { days_before: 5, recording_id: r2.id }, after: { days_after: 1, agent_id: agent.id } });
  const rid = `fr_${org}_${++n}`;
  const ts = new Date().toISOString();
  await db.run(
    `INSERT INTO followup_rules (id, org_id, name, kind, status, config_json, sequence_json, per_day, gap_hours, language, voice_tier, agent_tier, recording_id, agent_id, purpose, created_at, updated_at)
     VALUES (?, ?, 'Renewal calls', 'membership_ending', 'active', ?, ?, 1, 3, 'en', 'standard', 'standard', ?, ?, 'service', ?, ?)`,
    [rid, org, JSON.stringify(config), JSON.stringify([{ channel: 'call' }]), r1.id, agent.id, ts, ts]);
  return { org, rid, agent, r1, r2 };
}

async function agentJob(db, g, m, { status = 'dialing', ref = 'req-1' } = {}) {
  const jid = `fj_v_${g.org}_${++n}`;
  const ts = new Date().toISOString();
  await db.run(
    `INSERT INTO followup_jobs (id, org_id, rule_id, client_id, channel, dedupe_key, cycle_key, step_key, day_key, attempt, language, status, to_number, unit, variables_json, provider, provider_ref, created_at, dialed_at, updated_at)
     VALUES (?, ?, ?, ?, 'agent', ?, ?, 'a1', ?, 1, 'en', ?, ?, 'agent:standard', ?, 'voice', ?, ?, ?, ?)`,
    [jid, g.org, g.rid, m.cid, jid, `s:s_${m.cid}`, today, status, m.phone, JSON.stringify({ name: 'Priya', gym: `Gym ${g.org}`, end_date: K(-1) }), ref, ts, ts, ts]);
  await wallet.holdUnits(db, g.org, 'agent:standard', 3, { jobId: jid, ruleId: g.rid });
  await db.run('UPDATE followup_jobs SET units_held = 3 WHERE id = ?', [jid]);
  return db.q1('SELECT * FROM followup_jobs WHERE id = ?', [jid]);
}

async function callJob(db, org, m, { audio = true } = {}) {
  const jid = `fj_p_${org}_${++n}`;
  const ts = new Date().toISOString();
  const aud = (id, secs) => db.run(`INSERT INTO followup_audio (id, org_id, hash, voice_id, chars, data_b64, bytes, created_at, last_used_at) VALUES (?, ?, ?, 'sarvam:priya', 10, ?, ?, ?, ?)`,
    [id, org, crypto.randomBytes(8).toString('hex'), tone(secs).toString('base64'), 44 + secs * 16000, ts, ts]);
  const ids = { main: `fa_m${n}`, menu: `fa_n${n}`, after: { 1: `fa_1${n}`, 2: `fa_2${n}`, 9: `fa_9${n}` } };
  if (audio) { await aud(ids.main, 9); await aud(ids.menu, 3); for (const k of ['1', '2', '9']) await aud(ids.after[k], 1); }
  await db.run(
    `INSERT INTO followup_jobs (id, org_id, client_id, channel, dedupe_key, day_key, attempt, status, to_number, unit, provider, provider_ref, audio_json, created_at, dialed_at, updated_at)
     VALUES (?, ?, ?, 'call', ?, ?, 1, 'dialing', ?, 'voice:standard', 'plivo', 'req-call', ?, ?, ?, ?)`,
    [jid, org, m.cid, jid, today, m.phone, audio ? JSON.stringify(ids) : null, ts, ts, ts]);
  await wallet.holdUnits(db, org, 'voice:standard', 1, { jobId: jid });
  await db.run('UPDATE followup_jobs SET units_held = 1 WHERE id = ?', [jid]);
  return { job: await db.q1('SELECT * FROM followup_jobs WHERE id = ?', [jid]), ids };
}

/* ═══════════════════════ the adapter (stubbed network) ═══════════════════════ */

test('Plivo: a prerecorded call and an AI call are requested exactly as documented; errors are readable', async () => {
  await withEnv(PLIVO, async () => {
    const seen = [];
    await withFetch(async (url, init) => { seen.push({ url: String(url), init, body: JSON.parse(init.body) }); return jsonRes({ message: 'call fired', request_uuid: 'req-123', api_id: 'a1' }, 201); }, async () => {
      assert.deepEqual(await plivo.placeMessageCall({ to: '+919876500001', callerId: '+918000000000', token: 'fj_1.mac', publicBase: 'https://app.example' }), { ref: 'req-123' });
      assert.deepEqual(await plivo.placeAgentCall({ to: '+919876500001', callerId: '+918000000000', token: 'fj_2.mac', publicBase: 'https://app.example', maxSecs: 180 }), { ref: 'req-123' });
    });
    const [msg, ai] = seen;
    assert.equal(msg.url, 'https://api.plivo.com/v1/Account/MAtest/Call/');
    assert.equal(msg.init.method, 'POST');
    assert.equal(msg.init.headers.Authorization, `Basic ${Buffer.from('MAtest:tok_test').toString('base64')}`);
    assert.equal(msg.body.from, '+918000000000');
    assert.equal(msg.body.to, '+919876500001');
    assert.equal(msg.body.answer_url, 'https://app.example/api/followups/hooks/plivo/answer?j=fj_1.mac');
    assert.equal(msg.body.answer_method, 'GET');
    assert.equal(msg.body.hangup_url, 'https://app.example/api/followups/hooks/plivo/hangup?j=fj_1.mac');
    assert.equal(msg.body.machine_detection, undefined, 'a reminder may play to voicemail');
    assert.match(ai.body.answer_url, /answer\?j=fj_2\.mac&m=agent$/);
    assert.equal(ai.body.machine_detection, undefined, 'machine detection is opt-in: it can delay the greeting');
    assert.equal(ai.body.time_limit, 210, 'the call cannot outlive the agent limit by more than 30 s');
    assert.ok(msg.init.signal, 'every request has a timeout');
    assert.ok(!msg.init.body.includes('tok_test'), 'the token travels only in the auth header');

    await withEnv({ PLIVO_MACHINE_DETECTION: 'hangup' }, async () => {
      await withFetch(async (url, init) => { seen.push({ body: JSON.parse(init.body) }); return jsonRes({ request_uuid: 'r' }, 201); }, async () => {
        await plivo.placeAgentCall({ to: '+919876500001', callerId: '+918000000000', token: 't', publicBase: 'https://a', maxSecs: 120 });
      });
      assert.equal(seen.at(-1).body.machine_detection, 'hangup', 'opt-in: the AI never talks to a voicemail');
    });
    await withFetch(async () => jsonRes({ error: 'Authentication credentials invalid' }, 401), async () => {
      await assert.rejects(plivo.placeMessageCall({ to: '+91', callerId: '+91', token: 'x', publicBase: 'https://a' }), (e) => /Placing the call failed \(401\): Authentication credentials invalid/.test(e.message) && e.status === 502);
    });
    await withFetch(async () => jsonRes({ message: 'call fired' }, 201), async () => {
      await assert.rejects(plivo.placeMessageCall({ to: '+91', callerId: '+91', token: 'x', publicBase: 'https://a' }), /no request id/);
    });
    await withFetch(async () => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); }, async () => {
      await assert.rejects(plivo.placeMessageCall({ to: '+91', callerId: '+91', token: 'x', publicBase: 'https://a' }), /timeout/);
    });
  });
  await withEnv({ PLIVO_AUTH_ID: undefined, PLIVO_AUTH_TOKEN: undefined }, async () => {
    await assert.rejects(plivo.placeMessageCall({ to: '+91', callerId: '+91', token: 'x', publicBase: 'https://a' }), /not configured/);
  });
});

test('Plivo: callbacks and call details map to job statuses; a missing duration is unknown, not zero', async () => {
  const p = plivo.parseCallStatus;
  assert.deepEqual(p({ CallUUID: 'c1', RequestUUID: 'r1', CallStatus: 'completed', Duration: '61', BillDuration: '90', TotalCost: '0.57000', AnswerTime: '2026-11-15 10:00:00', HangupCauseName: 'Normal Hangup' }),
    { ref: 'c1', requestRef: 'r1', status: 'completed', duration: 61, billedSecs: 90, price: 0.57, answered: true, cause: 'Normal Hangup' });
  assert.equal(p({ CallStatus: 'busy' }).status, 'busy');
  assert.equal(p({ CallStatus: 'no-answer' }).status, 'no_answer');
  assert.equal(p({ CallStatus: 'timeout' }).status, 'no_answer');
  assert.equal(p({ CallStatus: 'completed', HangupCauseName: 'Machine Detected', Duration: '4' }).status, 'no_answer', 'voicemail is not a conversation');
  assert.equal(p({ CallStatus: 'failed' }).status, 'failed');
  assert.equal(p({ CallStatus: 'cancel' }).status, 'failed');
  assert.equal(p({ CallStatus: 'ringing' }).status, null);
  assert.equal(p({ CallStatus: 'completed' }).duration, null, 'not reported: unknown');
  assert.equal(p({ CallStatus: 'completed', TotalCost: 'n/a' }).price, null);
  assert.equal(plivo.parseDigits('1'), '1');
  assert.equal(plivo.parseDigits('#9'), '9');
  assert.equal(plivo.parseDigits(''), null);
  await withEnv(PLIVO, async () => {
    let u = '';
    await withFetch(async (url) => { u = String(url); return jsonRes({ call_uuid: 'c1', call_duration: 61, bill_duration: 90, total_amount: '0.57000', hangup_cause_name: 'Normal Hangup' }); }, async () => {
      assert.deepEqual(await plivo.fetchCall('c1'), { status: 'completed', duration: 61, price: 0.57 });
    });
    assert.equal(u, 'https://api.plivo.com/v1/Account/MAtest/Call/c1/');
    await withFetch(async () => new Response('', { status: 404 }), async () => { assert.equal(await plivo.fetchCall('gone'), null); });
    let method = '';
    await withFetch(async (url, init) => { method = init.method; return new Response(null, { status: 204 }); }, async () => { assert.equal(await plivo.hangupCall('c1'), true); });
    assert.equal(method, 'DELETE');
  });
});

test('Plivo XML: the keypad message, the thank-you line, and the AI stream with its safety net', () => {
  const x = plivo.messageXml({ mainUrl: 'https://a/x.wav?t=1&u=2', menuUrl: 'https://a/m.wav', digitsUrl: 'https://a/d?j=t', mainSecs: 9 });
  assert.match(x, /^<\?xml version="1\.0" encoding="UTF-8"\?><Response>/);
  assert.match(x, /<GetInput action="https:\/\/a\/d\?j=t" method="GET" inputType="dtmf" numDigits="1" digitEndTimeout="5" executionTimeout="15" redirect="true"><Play>https:\/\/a\/x\.wav\?t=1&amp;u=2<\/Play><\/GetInput>/, 'keys work during the message; & escaped');
  assert.match(x, /<GetInput[^>]*executionTimeout="8"[^>]*><Play>https:\/\/a\/m\.wav<\/Play><\/GetInput><\/Response>$/, 'the menu once more');
  assert.match(plivo.messageXml({ mainUrl: 'u', digitsUrl: 'd', mainSecs: 600 }), /executionTimeout="60"/, 'capped at Plivo\'s 60 s');
  assert.equal(plivo.afterXml('https://a/t.wav'), '<?xml version="1.0" encoding="UTF-8"?><Response><Play>https://a/t.wav</Play></Response>');
  const s = plivo.streamXml({ wsUrl: 'wss://voice.example/stream?j=fj_1.mac&x=1', maxSecs: 180, language: 'en' });
  assert.match(s, /<Stream bidirectional="true" keepCallAlive="true" contentType="audio\/x-mulaw;rate=8000" streamTimeout="195">wss:\/\/voice\.example\/stream\?j=fj_1\.mac&amp;x=1<\/Stream>/);
  assert.match(s, /<\/Stream><Speak language="en-IN">Sorry, we could not continue this call\.[^<]*<\/Speak><Hangup\/><\/Response>$/, 'if the stream dies: an apology, then hang up');
  assert.match(plivo.streamXml({ wsUrl: 'wss://v/s', language: 'hi' }), /<Speak language="hi-IN">/);
});

test('Plivo signatures (V3): HMAC-SHA256 over the sorted URL and nonce; any of several tokens; tampering fails', () => {
  const url = 'https://app.example/api/followups/hooks/plivo/answer?j=fj_1.mac&CallUUID=c1&From=%2B9198&To=%2B9180';
  assert.equal(plivo.signedUrlForGet(url), 'https://app.example/api/followups/hooks/plivo/answer?CallUUID=c1&From=+9198&To=+9180&j=fj_1.mac', 'keys sorted, values decoded');
  const want = crypto.createHmac('sha256', 'tok').update(`${plivo.signedUrlForGet(url)}.12345`).digest('base64');
  assert.equal(plivo.signatureV3(url, '12345', 'tok'), want);
  assert.equal(plivo.verifyV3({ url, nonce: '12345', signature: want, authToken: 'tok' }), true);
  assert.equal(plivo.verifyV3({ url, nonce: '12345', signature: `bogus,${want}`, authToken: 'tok' }), true, 'one of several signatures');
  assert.equal(plivo.verifyV3({ url: url.replace('c1', 'c2'), nonce: '12345', signature: want, authToken: 'tok' }), false);
  assert.equal(plivo.verifyV3({ url, nonce: '99999', signature: want, authToken: 'tok' }), false);
  assert.equal(plivo.verifyV3({ url, nonce: '12345', signature: want, authToken: 'other' }), false);
  assert.equal(plivo.verifyV3({ url, nonce: '', signature: want, authToken: 'tok' }), false);
  assert.equal(plivo.signedUrlForGet('wss://voice.example/stream?j=a'), 'wss://voice.example/stream?j=a', 'the stream handshake URL too');
});

/* ═══════════════════════ hooks through the API ═══════════════════════ */

test('Plivo hooks: answer plays the message, a key is recorded, hangup settles once; unsigned callbacks are refused', async () => {
  const api = await startApi();
  try {
    const { db, call, port } = api;
    await seedGym(db, 'ph');
    await wallet.creditUnits(db, 'ph', { 'voice:standard': 10 }, { reason: 'purchase' });
    const m = await addMember(db, 'ph', { endIn: 7 });
    const { job, ids } = await callJob(db, 'ph', m);
    const tok = jobToken(job.id);
    const base = `http://127.0.0.1:${port}`;
    await withEnv({ PUBLIC_BASE_URL: base, ...PLIVO }, async () => {
      const get = async (path, params = {}, signed = true) => {
        const q = new URLSearchParams({ j: tok, ...params }).toString();
        const full = `${base}/api/followups/hooks/plivo/${path}?${q}`;
        const nonce = String(Date.now());
        const headers = signed ? { 'X-Plivo-Signature-V3': plivo.signatureV3(full, nonce, PLIVO.PLIVO_AUTH_TOKEN), 'X-Plivo-Signature-V3-Nonce': nonce } : {};
        const res = await fetch(full, { headers });
        return { status: res.status, text: await res.text(), type: res.headers.get('content-type') };
      };
      assert.equal((await get('answer', { CallUUID: 'call-1' }, false)).status, 403, 'no Plivo signature: refused');
      const a = await get('answer', { CallUUID: 'call-1', RequestUUID: 'req-call' });
      assert.equal(a.status, 200);
      assert.match(a.type, /xml/);
      assert.match(a.text, new RegExp(`<Play>${base.replace(/[.]/g, '\\.')}/api/followups/audio/${ids.main}\\.wav\\?t=`), 'plays the prepared message');
      assert.match(a.text, /executionTimeout="15"/, 'the 9 s message plus time to press');
      let j = await db.q1('SELECT * FROM followup_jobs WHERE id = ?', [job.id]);
      assert.equal(j.provider_ref, 'call-1', 'now known by its call uuid');
      assert.equal(j.status, 'answered');

      const d = await get('digits', { Digits: '9', CallUUID: 'call-1' });
      assert.match(d.text, new RegExp(`audio/${ids.after[9]}\\.wav`));
      j = await db.q1('SELECT * FROM followup_jobs WHERE id = ?', [job.id]);
      assert.equal(j.digits, '9');
      assert.equal(j.outcome, 'opted_out');
      assert.ok((await db.q1('SELECT call_opted_out_at FROM followup_member_prefs WHERE client_id = ?', [m.cid])).call_opted_out_at);

      const hang = { CallUUID: 'call-1', RequestUUID: 'req-call', CallStatus: 'completed', Duration: '31', BillDuration: '60', TotalCost: '0.38000', AnswerTime: 'x' };
      assert.equal((await get('hangup', hang)).status, 200);
      assert.equal((await get('hangup', hang)).status, 200, 'Plivo may send it twice');
      j = await db.q1('SELECT * FROM followup_jobs WHERE id = ?', [job.id]);
      assert.equal(j.status, 'completed');
      assert.equal(num(j.duration_secs), 31);
      assert.equal(num(j.units), 1, 'one started minute for the gym');
      assert.equal(num(j.billed_secs), 60, 'two 30 s pulses');
      assert.equal(num(j.provider_cost), 0.38, "Plivo's own price, kept apart");
      assert.equal((await db.q(`SELECT id FROM followup_ledger WHERE job_id = ? AND reason = 'usage'`, [job.id])).length, 1, 'settled once');

      // Another call's hangup cannot touch this job.
      const other = await callJob(db, 'ph', await addMember(db, 'ph', { endIn: 7 }));
      const forged = await fetch(`${base}/api/followups/hooks/plivo/hangup?j=${encodeURIComponent(jobToken(other.job.id))}&CallUUID=call-1&CallStatus=completed&Duration=500`, {
        headers: { 'X-Plivo-Signature-V3': 'x', 'X-Plivo-Signature-V3-Nonce': '1' },
      });
      assert.equal(forged.status, 403);
    });
  } finally { await api.close(); }
});

test('Plivo hooks: an AI call is streamed to the voice service; one nobody answered is settled by its hangup', async () => {
  const api = await startApi();
  try {
    const { db, port } = api;
    const g = await voiceGym(db, 'pa');
    const m = await addMember(db, 'pa', { endIn: -1 });
    const base = `http://127.0.0.1:${port}`;
    await withEnv({ PUBLIC_BASE_URL: base, FOLLOWUP_VOICE_WS_URL: 'wss://voice.example', PLIVO_AUTH_ID: undefined, PLIVO_AUTH_TOKEN: undefined }, async () => {
      const job = await agentJob(db, g, m);
      const tok = encodeURIComponent(jobToken(job.id));
      const a = await (await fetch(`${base}/api/followups/hooks/plivo/answer?j=${tok}&m=agent&CallUUID=call-ai`)).text();
      assert.match(a, new RegExp(`<Stream bidirectional="true" keepCallAlive="true" contentType="audio/x-mulaw;rate=8000" streamTimeout="195">wss://voice\\.example/stream\\?j=${tok.replace(/\./g, '\\.')}</Stream>`));
      assert.equal((await db.q1('SELECT provider_ref FROM followup_jobs WHERE id = ?', [job.id])).provider_ref, 'call-ai');

      const unanswered = await agentJob(db, g, await addMember(db, 'pa', { endIn: -1 }), { ref: 'req-x' });
      await fetch(`${base}/api/followups/hooks/plivo/hangup?j=${encodeURIComponent(jobToken(unanswered.id))}&CallUUID=call-x&RequestUUID=req-x&CallStatus=no-answer&Duration=0`);
      const j = await db.q1('SELECT * FROM followup_jobs WHERE id = ?', [unanswered.id]);
      assert.equal(j.status, 'no_answer');
      assert.equal(num(j.units), 0, 'nothing charged');
      assert.equal((await wallet.getWallet(db, 'pa'))['agent:standard'], 200 - 3, 'only the live call still holds minutes');
      const c = await db.q1('SELECT status FROM followup_conversations WHERE job_id = ?', [unanswered.id]);
      assert.equal(c.status, 'no_answer');
    });
  } finally { await api.close(); }
});

test('live agent tools: a member\'s yes reaches the booking through the HTTP tool route (it was dropped before)', async () => {
  const api = await startApi();
  try {
    const { db, port } = api;
    const g = await voiceGym(db, 'pt');
    const m = await addMember(db, 'pt', { endIn: -1 });
    const job = await agentJob(db, g, m);
    await conv.ensureConversation(db, job, { agentId: g.agent.id, provider: 'voice' });
    const { toolKey } = await import('../src/services/followups/config.js');
    const post = (body) => fetch(`http://127.0.0.1:${port}/api/followups/hooks/tools/schedule_callback`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Barbell-Tool-Key': toolKey() }, body: JSON.stringify({ followup_job: jobToken(job.id), ...body }),
    }).then((r) => r.json());
    const offer = await post({ when_text: 'next Wednesday at 6 pm' });
    assert.equal(offer.status, 'offer', 'no yes: nothing booked');
    const yes = await post({ when_text: 'next Wednesday at 6 pm', confirmed: true });
    assert.equal(yes.status, 'scheduled', 'with the member\'s yes it is booked');
    assert.equal((await db.q(`SELECT id FROM followup_callbacks WHERE client_id = ? AND mode != 'human' AND status = 'scheduled'`, [m.cid])).length, 1);
    const wrongKey = await fetch(`http://127.0.0.1:${port}/api/followups/hooks/tools/stop_calls`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Barbell-Tool-Key': 'nope' }, body: JSON.stringify({ followup_job: jobToken(job.id) }) });
    assert.equal(wrongKey.status, 401);
  } finally { await api.close(); }
});

test('voice session + result endpoints: signed only, AI calls in progress only, and the result is applied once with what the call used', async () => {
  const api = await startApi();
  try {
    const { db, port } = api;
    const g = await voiceGym(db, 'ps');
    const m = await addMember(db, 'ps', { name: 'Priya Nair', endIn: -1 });
    const job = await agentJob(db, g, m);
    const secret = 'voice-secret';
    await withEnv({ FOLLOWUP_VOICE_TOKEN: secret }, async () => {
      const signedPost = (path, body, key = secret) => {
        const raw = JSON.stringify(body);
        return fetch(`http://127.0.0.1:${port}/api/followups/hooks/agent/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Followup-Signature': voice.signBody(raw, key) }, body: raw });
      };
      assert.equal((await signedPost('voice/session', { followup_job: jobToken(job.id) }, 'wrong')).status, 401);
      const r = await signedPost('voice/session', { followup_job: jobToken(job.id) });
      assert.equal(r.status, 200);
      const s = await r.json();
      assert.equal(s.language, 'en');
      assert.equal(s.voice, 'priya', 'the Sarvam speaker');
      assert.equal(s.max_seconds, 180);
      assert.match(s.first_message, /Priya/, 'the greeting has the member\'s name filled in');
      assert.ok(!/\{\{/.test(s.prompt), 'no unfilled placeholders');
      assert.deepEqual(s.tools.map((t) => t.name).sort(), ['request_person', 'schedule_callback', 'stop_calls', 'wrong_number']);
      assert.ok(s.tool_key && s.data_collection.intent, 'the tool key and the analysis fields');
      assert.ok(!JSON.stringify(s).includes(m.phone), 'the member\'s number is never sent to the voice service');

      const prerecorded = await callJob(db, 'ps', await addMember(db, 'ps', { endIn: 7 }));
      assert.equal((await signedPost('voice/session', { followup_job: jobToken(prerecorded.job.id) })).status, 409, 'not an AI call');
      assert.equal((await signedPost('voice/session', { followup_job: 'forged.token' })).status, 404);

      const result = {
        followup_job: jobToken(job.id), call_id: 'call-ai', status: 'completed', duration_secs: 95,
        outcome: 'renewing', intent: 'will_renew_now', summary: 'Will renew this week',
        transcript: [{ role: 'agent', text: 'Hi Priya', secs: 0 }, { role: 'member', text: 'I will renew this week', secs: 4 }],
        stt_secs: 95, tts_chars: 600, llm_input_tokens: 7200, llm_output_tokens: 480, llm_model: 'sarvam-105b-conversations',
        latency: { response_p50_ms: 1400, turns: 3 },
      };
      assert.equal((await signedPost('voice', result, 'wrong')).status, 401);
      assert.equal((await signedPost('voice', result)).status, 200);
      assert.equal((await signedPost('voice', result)).status, 200, 'a retry is harmless');
      const j = await db.q1('SELECT * FROM followup_jobs WHERE id = ?', [job.id]);
      assert.equal(j.status, 'completed');
      assert.equal(num(j.units), 2, '95 s = 2 started minutes for the gym');
      assert.equal(num(j.stt_secs), 95);
      assert.equal(num(j.tts_chars), 600);
      assert.equal(num(j.llm_input_tokens), 7200);
      assert.equal(num(j.llm_output_tokens), 480);
      assert.equal(num(j.llm_tokens), 7680);
      assert.equal((await db.q(`SELECT id FROM followup_ledger WHERE job_id = ? AND reason = 'usage'`, [job.id])).length, 1);
      const ledger = await db.q1(`SELECT cost_estimate FROM followup_ledger WHERE job_id = ? AND reason = 'usage'`, [job.id]);
      const book = wallet.DEFAULT_PRICE_BOOK;
      assert.equal(num(ledger.cost_estimate), wallet.jobCost(book, 'agent:standard', { secs: 95, sttSecs: 95, ttsChars: 600, llmIn: 7200, llmOut: 480 }).cost, 'priced from what it used');
      const c = await db.q1('SELECT * FROM followup_conversations WHERE job_id = ?', [job.id]);
      assert.equal(c.intent, 'will_renew_now');
      assert.equal(c.outcome, 'renewing');
      assert.match(c.cost_json, /response_p50_ms/, 'latency kept with the conversation');
    });
  } finally { await api.close(); }
});

/* ═══════════════════════ live selection (no network) ═══════════════════════ */

const LIVE = {
  FOLLOWUP_TELEPHONY: 'plivo', ...PLIVO, PLIVO_CALLER_ID: '+918000000000', SARVAM_API_KEY: 'sk_test',
  PUBLIC_BASE_URL: 'https://app.example', FOLLOWUP_VOICE_WS_URL: 'wss://voice.example', FOLLOWUP_VOICE_TOKEN: 'v', FOLLOWUP_PROVIDER: undefined,
};

test('live selection: Plivo places calls, the voice service runs AI calls, messaging stays on Exotel', async () => {
  await withEnv(LIVE, async () => {
    const s = setupStatus();
    assert.equal(s.mode, 'live');
    assert.equal(s.telephony, 'plivo');
    assert.equal(s.voiceService, true);
    assert.equal(s.agentCalls, true);
    assert.equal(s.platformLine, true);
    assert.equal(providers.telephony().id, 'plivo');
    assert.equal(providers.defaultConversationId(), 'voice');
    assert.equal(providers.conversationProvider('voice').id, 'voice');
    assert.equal(providers.tierAvailable('agent', wallet.DEFAULT_PRICE_BOOK.tiers.agent.find((t) => t.id === 'standard')), true);
    assert.equal(providers.capabilities().telephony, 'plivo');
    assert.equal(providers.capabilities().messaging, 'exotel');
  });
  await withEnv({ ...LIVE, FOLLOWUP_VOICE_WS_URL: 'http://not-secure' }, async () => {
    assert.equal(setupStatus().voiceService, false, 'the stream must be wss');
  });
  await withEnv({ ...LIVE, FOLLOWUP_TELEPHONY: undefined, FOLLOWUP_PROVIDER: undefined }, async () => {
    assert.notEqual(setupStatus().mode, 'live', 'no carrier chosen: never live');
    assert.match(setupStatus().missing.join(' '), /FOLLOWUP_TELEPHONY/);
  });
  await withEnv({ FOLLOWUP_TELEPHONY: undefined, FOLLOWUP_PROVIDER: 'exotel' }, async () => {
    const { telephonyId } = await import('../src/services/followups/config.js');
    assert.equal(telephonyId(), 'exotel', 'older deployments keep Exotel');
  });
});

test('live dispatch: stages 1-2 make speech once per gym and never touch speech-to-text or an LLM; stage 3 goes to the voice service, capped', async () => {
  const db = await memDb();
  const g = await voiceGym(db, 'pl');
  await db.run(`UPDATE followup_settings SET voices_json = ? WHERE org_id = 'pl'`, [JSON.stringify({ en: 'sarvam:priya' })]);
  const m7a = await addMember(db, 'pl', { endIn: 7 });
  const m7b = await addMember(db, 'pl', { endIn: 7 });
  const mA = await addMember(db, 'pl', { endIn: -1 });
  const mB = await addMember(db, 'pl', { endIn: -1 });
  const calls = [];
  const fake = async (url, init) => {
    const u = String(url);
    calls.push({ url: u, body: init?.body ? JSON.parse(init.body) : null });
    if (u.includes('api.plivo.com')) return jsonRes({ message: 'call fired', request_uuid: `req-${calls.length}` }, 201);
    if (u.endsWith('/text-to-speech')) return jsonRes({ audios: [tone(1).toString('base64')] });
    return new Response('unexpected', { status: 500 });
  };
  await withEnv({ ...LIVE, FOLLOWUP_AI_MAX_CONCURRENT: '1' }, async () => {
    await withFetch(fake, async () => {
      const plan = await engine.planOrg(db, 'pl', { at: noon });
      assert.equal(plan.queued, 4);
      await engine.dispatchOrg(db, 'pl', { at: noon });
    });
  });
  const jobs = await db.q(`SELECT * FROM followup_jobs WHERE org_id = 'pl' ORDER BY created_at`);
  const by = Object.fromEntries(jobs.map((j) => [j.client_id, j]));
  // Stage 1: Plivo, our answer hook, recorded audio made before dialling.
  for (const cid of [m7a.cid, m7b.cid]) {
    assert.equal(by[cid].provider, 'plivo');
    assert.equal(by[cid].status, 'dialing');
    assert.ok(JSON.parse(by[cid].audio_json).main, 'audio ready before the call');
    assert.match(by[cid].provider_ref, /^req-/);
  }
  const tts = calls.filter((c) => c.url.endsWith('/text-to-speech'));
  assert.ok(tts.length > 0 && num(by[m7a.cid].tts_chars) + num(by[m7b.cid].tts_chars) > 0, 'the fixed lines were spoken once');
  assert.equal(num(by[m7a.cid].tts_chars) > 0 && num(by[m7b.cid].tts_chars) > 0, false, 'the second member\'s call reused them: no new speech');
  assert.ok(!calls.some((c) => /speech-to-text|chat\/completions/.test(c.url)), 'no speech-to-text, no LLM for a prerecorded call');
  const placed = calls.filter((c) => c.url.includes('api.plivo.com'));
  const reminder = placed.find((c) => !/m=agent/.test(c.body.answer_url));
  assert.match(reminder.body.answer_url, /^https:\/\/app\.example\/api\/followups\/hooks\/plivo\/answer\?j=/);
  assert.equal(reminder.body.from, '+918000000000', 'the platform line');
  // Stage 3: the voice service, at most FOLLOWUP_AI_MAX_CONCURRENT at once.
  const ai = [by[mA.cid], by[mB.cid]];
  assert.equal(ai.filter((j) => j.status === 'dialing').length, 1, 'one AI call placed');
  assert.equal(ai.filter((j) => j.status === 'queued').length, 1, 'the other waits for a free seat');
  const aiCall = placed.find((c) => /m=agent/.test(c.body.answer_url));
  assert.equal(aiCall.body.machine_detection, undefined, 'off unless PLIVO_MACHINE_DETECTION is set');
  assert.equal(ai.find((j) => j.status === 'dialing').provider, 'voice');
  assert.ok(await db.q1('SELECT id FROM followup_conversations WHERE job_id = ?', [ai.find((j) => j.status === 'dialing').id]));
  assert.equal(await engine.aiCallsInProgress(db), 1);
});

/* ═══════════════════════ the LLM adapter ═══════════════════════ */

test('LLM chatRaw: Sarvam\'s chat API with JSON mode, a token cap, low reasoning and reported usage; paid AI stays opt-in', async () => {
  // A fresh module instance, so ALLOW_PAID_AI is read with the value set here.
  await withEnv({ ALLOW_PAID_AI: 'true', SARVAM_API_KEY: 'sk_test' }, async () => {
    const ai = await import(`../src/services/intelligence/aiProvider.js?paid=${Date.now()}`);
    let seen;
    await withFetch(async (url, init) => {
      seen = { url: String(url), headers: init.headers, body: JSON.parse(init.body) };
      return jsonRes({ model: 'sarvam-105b-conversations', choices: [{ message: { content: '{"say":"Hello","tool":null,"end":false,"intent":"other"}' } }], usage: { prompt_tokens: 812, completion_tokens: 21 } });
    }, async () => {
      const r = await ai.chatRaw('sarvam', [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }], { json: true, maxTokens: 160, timeoutMs: 4000 });
      assert.deepEqual(r.usage, { input: 812, output: 21 });
      assert.equal(r.model, 'sarvam-105b-conversations');
      assert.match(r.content, /Hello/);
    });
    assert.equal(seen.url, 'https://api.sarvam.ai/v1/chat/completions');
    assert.equal(seen.headers.Authorization, 'Bearer sk_test');
    assert.equal(seen.headers['api-subscription-key'], 'sk_test');
    assert.equal(seen.body.model, 'sarvam-105b-conversations');
    assert.deepEqual(seen.body.response_format, { type: 'json_object' });
    assert.equal(seen.body.max_tokens, 160);
    assert.equal(seen.body.reasoning_effort, 'low');
    await withFetch(() => new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), 20)), async () => {
      await assert.rejects(ai.chatRaw('sarvam', [], { timeoutMs: 10 }), /timed out/);
    });
    await withFetch(async () => new Response('rate limited', { status: 429 }), async () => {
      await assert.rejects(ai.chatRaw('sarvam', []), /sarvam 429/);
    });
  });
  await withEnv({ ALLOW_PAID_AI: undefined, SARVAM_API_KEY: 'sk_test' }, async () => {
    const ai = await import(`../src/services/intelligence/aiProvider.js?free=${Date.now()}`);
    await assert.rejects(ai.chatRaw('sarvam', []), /Zero-cost policy/);
  });
});

test('an owner test AI call (no campaign) gets its session from the agent on its conversation, with nothing bookable', async () => {
  const db = await memDb();
  const g = await voiceGym(db, 'po');
  const jid = 'fj_owner_test';
  const ts = new Date().toISOString();
  await db.run(
    `INSERT INTO followup_jobs (id, org_id, rule_id, client_id, channel, is_test, dedupe_key, day_key, attempt, language, status, to_number, unit, variables_json, created_at, dialed_at, updated_at)
     VALUES (?, 'po', NULL, NULL, 'agent', 1, ?, ?, 1, 'en', 'dialing', '+919876500000', 'agent:standard', ?, ?, ?, ?)`,
    [jid, `test:${jid}`, today, JSON.stringify({ name: 'Rahul', gym: 'Gym po', test_kind: 'membership_ending' }), ts, ts, ts]);
  const job = await db.q1('SELECT * FROM followup_jobs WHERE id = ?', [jid]);
  assert.deepEqual(await engine.voiceSession(db, jid), { error: 'no_agent' }, 'no conversation yet: nothing to say');
  await conv.ensureConversation(db, job, { agentId: g.agent.id, provider: 'voice' });
  const s = await engine.voiceSession(db, jid);
  assert.equal(s.error, undefined);
  assert.match(s.first_message, /Rahul/);
  const r = await conv.handleTool(db, { tool: 'schedule_callback', token: s.followup_job, args: { when_text: 'tomorrow at 6 pm', confirmed: true } });
  assert.match(r.say, /test call, so nothing was booked/);
});
