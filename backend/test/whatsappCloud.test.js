// ============================================================
// WHATSAPP FROM THE GYM'S OWN NUMBER -- Meta Cloud API, Embedded Signup,
// the monthly allowance of free fee reminders, and the "Pay now" UPI page.
// docs/WHATSAPP_CLOUD.md has the design. Runs on SQLite by default and on
// Postgres with TEST_DATABASE_URL (helpers/followupsDb.js).
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { memDb } from './helpers/followupsDb.js';
import { seedGym, addMember, enableGym, owner, startApi, noon, K } from './helpers/followupsSeed.js';

const meta = await import('../src/services/followups/providers/meta.js');
const providers = await import('../src/services/followups/providers/index.js');
const wallet = await import('../src/services/followups/wallet.js');
const engine = await import('../src/services/followups/engine.js');
const config = await import('../src/services/followups/config.js');
const pay = await import('../src/services/followups/pay.js');
const { recordConsent } = await import('../src/services/followups/consent.js');
const { encryptSecret } = await import('../src/services/access/secrets.js');

/** Run `fn` with these environment variables, then put the old values back. */
async function withEnv(vars, fn) {
  const old = {};
  for (const k of Object.keys(vars)) { old[k] = process.env[k]; if (vars[k] === null) delete process.env[k]; else process.env[k] = vars[k]; }
  try { return await fn(); } finally { for (const k of Object.keys(vars)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } }
}
const LIVE_META = { META_APP_ID: '1234567890', META_APP_SECRET: 'app-secret-for-tests', PUBLIC_BASE_URL: 'https://www.barbell.example', FOLLOWUP_PROVIDER: null, EXOTEL_SID: null };

/** Replace global fetch for one test; `routes` answers by URL substring. Records every request. */
function stubFetch(routes) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.startsWith('http://127.0.0.1')) return real(url, opts);
    calls.push({ url: u, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null, headers: opts.headers || {} });
    const hit = Object.entries(routes).find(([k]) => u.includes(k));
    const [status, json] = hit ? (typeof hit[1] === 'function' ? hit[1](u, opts) : hit[1]) : [404, { error: { message: 'not stubbed' } }];
    return new Response(JSON.stringify(json), { status, headers: { 'Content-Type': 'application/json' } });
  };
  return { calls, restore: () => { globalThis.fetch = real; } };
}

async function utilityTemplate(db, org, { purpose = 'payment_due', category = 'UTILITY', payButton = 1 } = {}) {
  const ts = new Date().toISOString();
  await db.run(`INSERT INTO followup_templates (id, org_id, group_id, name, purpose, body, language, category, provider_name, status, pay_button, created_at, updated_at)
                VALUES (?, ?, ?, 'Fee due', ?, 'Hi {name}, {amount_due} is pending at {gym}.', 'en', ?, 'fee_due_en', 'approved', ?, ?, ?)`,
    [`t_${org}_${category}`, org, `ftg_${org}_${category}`, purpose, category, payButton, ts, ts]);
  return `ftg_${org}_${category}`;
}

async function feeCampaign(db, org, groupId) {
  const rid = `fr_${org}_${crypto.randomBytes(3).toString('hex')}`;
  const ts = new Date().toISOString();
  await db.run(`INSERT INTO followup_rules (id, org_id, name, kind, status, config_json, sequence_json, per_day, gap_hours, language, template_group_id, created_at, updated_at)
                VALUES (?, ?, 'Fees', 'payment_due', 'active', ?, ?, 1, 1, 'en', ?, ?, ?)`,
    [rid, org, JSON.stringify({ start_after: 0, every: 1, max_contacts: 30 }), JSON.stringify([{ channel: 'whatsapp' }]), groupId, ts, ts]);
  return rid;
}

/* ---------------- the Meta adapter ---------------- */

test('meta: a fee-reminder template is submitted with three quick replies first and a Pay now URL button last', () => {
  const c = meta.templateComponents({
    body: 'Hi {name}, {amount_due} is pending.', examples: { name: 'Rahul', amount_due: '₹1,500' },
    quickReplies: ['Call me', "I'll pay", 'Stop messages'], payButton: { text: 'Pay now', base: 'https://www.barbell.example/pay/', example: 'p1.x.y' },
  });
  assert.equal(c[0].text, 'Hi {{1}}, {{2}} is pending.');
  assert.deepEqual(c[0].example.body_text, [['Rahul', '₹1,500']]);
  const buttons = c[1].buttons;
  assert.deepEqual(buttons.map((b) => b.type), ['QUICK_REPLY', 'QUICK_REPLY', 'QUICK_REPLY', 'URL']);
  assert.equal(buttons[engine.PAY_BUTTON_INDEX].url, 'https://www.barbell.example/pay/{{1}}', 'the member token fills the end of the link');
  assert.equal(buttons[3].example[0], 'https://www.barbell.example/pay/p1.x.y');
});

test('meta: sending goes to the gym\'s own phone number id, with body and button parameters', async () => {
  const f = stubFetch({ '/555000/messages': [200, { messages: [{ id: 'wamid.ABC' }] }] });
  try {
    const r = await meta.sendTemplate({ token: 'tok', phoneNumberId: '555000', to: '+919876543210', templateName: 'fee_due_en', language: 'en', params: ['Rahul', '₹1,500'], buttonParams: { 3: 'p1.c1.mac' } });
    assert.equal(r.ref, 'wamid.ABC');
    const req = f.calls[0];
    assert.match(req.url, /graph\.facebook\.com\/v\d+\.\d+\/555000\/messages$/);
    assert.equal(req.headers.Authorization, 'Bearer tok');
    assert.equal(req.body.to, '919876543210', 'digits only, no +');
    assert.deepEqual(req.body.template.components, [
      { type: 'body', parameters: [{ type: 'text', text: 'Rahul' }, { type: 'text', text: '₹1,500' }] },
      { type: 'button', sub_type: 'url', index: '3', parameters: [{ type: 'text', text: 'p1.c1.mac' }] },
    ]);
  } finally { f.restore(); }
});

test('meta: an error from WhatsApp becomes a readable error, never a silent success', async () => {
  const f = stubFetch({ '/messages': [400, { error: { message: 'Template name does not exist', code: 132001 } }] });
  try {
    await assert.rejects(() => meta.sendTemplate({ token: 't', phoneNumberId: '1', to: '+919876543210', templateName: 'x', language: 'en' }), /code 132001.*does not exist/);
  } finally { f.restore(); }
});

test('meta: the webhook signature is checked over the raw body, and the payload is read into statuses, replies and template verdicts', () => {
  const body = {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WABA1',
      changes: [
        { field: 'messages', value: { metadata: { display_phone_number: '918047000111', phone_number_id: '555' }, statuses: [{ id: 'wamid.1', status: 'delivered' }, { id: 'wamid.2', status: 'failed', errors: [{ title: 'Message undeliverable' }] }],
          messages: [{ from: '919876543210', type: 'button', button: { text: 'Stop messages' } }] } },
        { field: 'message_template_status_update', value: { event: 'APPROVED', message_template_name: 'fee_due_en', message_template_language: 'en', reason: 'NONE' } },
      ],
    }],
  };
  const raw = Buffer.from(JSON.stringify(body));
  const sig = `sha256=${crypto.createHmac('sha256', 's3cret').update(raw).digest('hex')}`;
  assert.equal(meta.verifySignature(raw, sig, 's3cret'), true);
  assert.equal(meta.verifySignature(Buffer.from(`${raw} `), sig, 's3cret'), false, 'one changed byte fails');
  assert.equal(meta.verifySignature(raw, undefined, 's3cret'), false);
  const e = meta.parseWebhook(body);
  assert.deepEqual(e.statuses, [{ ref: 'wamid.1', status: 'delivered', error: null }, { ref: 'wamid.2', status: 'failed', error: 'Message undeliverable' }]);
  assert.deepEqual(e.replies, [{ from: '+919876543210', to: '+918047000111', text: 'Stop messages', wabaId: 'WABA1' }]);
  assert.deepEqual(e.templates, [{ wabaId: 'WABA1', name: 'fee_due_en', language: 'en', status: 'approved', reason: null }]);
  assert.deepEqual(meta.parseWebhook({ junk: true }), { statuses: [], replies: [], templates: [] }, 'unknown shapes are ignored');
});

/* ---------------- readiness: live for WhatsApp alone ---------------- */

test('setup: META_APP_ID + META_APP_SECRET make the server live for WhatsApp without any calling setup; calls stay off', async () => {
  await withEnv(LIVE_META, async () => {
    const s = config.setupStatus();
    assert.equal(s.mode, 'live');
    assert.equal(s.whatsappCloud, true);
    assert.equal(s.calls, false, 'no Exotel: calls cannot be placed');
    assert.equal(providers.channelReady('call', {}), false);
    assert.equal(providers.channelReady('whatsapp', {}), false, 'a gym that has not connected its number cannot send');
  });
});

test('live: a gym that has not connected WhatsApp is held as "whatsapp_not_connected"; once connected it sends from its own number', async () => {
  await withEnv(LIVE_META, async () => {
    const db = await memDb();
    await seedGym(db, 'w1');
    await enableGym(db, 'w1');
    const m = await addMember(db, 'w1', { unpaid: 1, startAgo: 1, consent: ['whatsapp'] });
    await feeCampaign(db, 'w1', await utilityTemplate(db, 'w1'));
    const before = await engine.planOrg(db, 'w1', { at: noon });
    assert.equal(before.queued, 0);
    assert.equal(before.skipped.whatsapp_not_connected, 1);

    await db.run(`UPDATE followup_settings SET wa_provider = 'meta', wa_waba_id = 'WABA1', wa_phone_number_id = '555000', wa_display_phone = '+918047000111', wa_secret = ? WHERE org_id = 'w1'`,
      [encryptSecret(JSON.stringify({ token: 'gym-token', pin: '123456' }))]);
    const s = await engine.getSettings(db, 'w1');
    const adapter = providers.whatsappFor(s);
    assert.equal(adapter.id, 'meta');
    assert.equal(adapter.from, '+918047000111');

    const f = stubFetch({ '/555000/messages': [200, { messages: [{ id: 'wamid.LIVE1' }] }] });
    try {
      assert.equal((await engine.planOrg(db, 'w1', { at: noon })).queued, 1);
      await engine.dispatchOrg(db, 'w1', { at: noon });
    } finally { f.restore(); }
    const job = await db.q1(`SELECT * FROM followup_jobs WHERE client_id = ? AND channel = 'whatsapp'`, [m.cid]);
    assert.equal(job.status, 'sent');
    assert.equal(job.provider, 'meta');
    assert.equal(job.from_number, '+918047000111', 'from the gym\'s own number');
    const sent = f.calls.find((c) => c.url.includes('/messages'));
    assert.equal(sent.headers.Authorization, 'Bearer gym-token', 'with the gym\'s own token');
    const button = sent.body.template.components.find((c) => c.type === 'button');
    assert.equal(config.readPayToken(button.parameters[0].text), m.cid, 'the Pay now button carries this member\'s pay token');
    // A free UTILITY reminder: recorded under the allowance, and costed at Meta's price with no BSP fee.
    const usage = await db.q1(`SELECT * FROM followup_ledger WHERE job_id = ? AND reason = 'usage'`, [job.id]);
    assert.equal(usage.unit, wallet.INCLUDED_UNIT);
    assert.equal(Number(usage.cost_estimate), wallet.whatsappCost(await wallet.getPriceBook(db), { category: 'UTILITY', provider: 'meta' }));
  });
});

/* ---------------- the monthly allowance ---------------- */

// Test mode fakes delivery and fails ~5% of WhatsApp messages at random
// (providers/mock.js), which would make counts flaky. The allowance test runs
// against a connected gym on a stubbed Meta API instead: every send succeeds.
async function connectGym(db, org) {
  await engine.getSettings(db, org);
  await db.run(`UPDATE followup_settings SET wa_provider = 'meta', wa_waba_id = 'WABA_${org}', wa_phone_number_id = '555${org.length}', wa_display_phone = '+918047000111', wa_secret = ? WHERE org_id = ?`,
    [encryptSecret(JSON.stringify({ token: 'gym-token', pin: '123456' })), org]);
}

test('allowance: utility reminders are free up to the monthly limit, then the pack pays; marketing always needs the pack', async () => {
  let n = 0;
  const f = stubFetch({ '/messages': () => [200, { messages: [{ id: `wamid.A${++n}` }] }] });
  try { await withEnv(LIVE_META, () => allowanceScenario()); } finally { f.restore(); }
});

async function allowanceScenario() {
  const db = await memDb();
  await seedGym(db, 'a1');
  await enableGym(db, 'a1');
  await connectGym(db, 'a1');
  // Limit the allowance to 2 this month (price book version 1).
  const book = await wallet.getPriceBook(db);
  await wallet.savePriceBook(db, { ...book, included: { whatsapp_utility: 2 } }, 'founder');
  const members = [];
  for (let i = 0; i < 3; i++) members.push(await addMember(db, 'a1', { unpaid: 1, startAgo: 1, consent: ['whatsapp'] }));
  await feeCampaign(db, 'a1', await utilityTemplate(db, 'a1'));

  // No pack bought: two go free, the third has nothing to pay with.
  const plan = await engine.planOrg(db, 'a1', { at: noon });
  assert.equal(plan.queued, 2);
  assert.equal(plan.skipped.no_capacity, 1);
  await engine.dispatchOrg(db, 'a1', { at: noon });
  const sent = await db.q(`SELECT * FROM followup_jobs WHERE org_id = 'a1' AND channel = 'whatsapp' AND status IN ('sent','delivered','read')`);
  assert.equal(sent.length, 2);
  assert.ok(sent.every((j) => j.unit === wallet.INCLUDED_UNIT && Number(j.units) === 0), 'recorded as included, nothing taken from a balance');
  const inc = await wallet.includedWhatsApp(db, 'a1', await wallet.getPriceBook(db), wallet.monthStartIso(K(0)));
  assert.deepEqual(inc, { limit: 2, used: 2, left: 0 });

  // A pack bought: the third goes, and is charged to the pack.
  await wallet.creditUnits(db, 'a1', { whatsapp: 5 }, { values: { whatsapp: 9 }, reason: 'purchase' });
  assert.equal((await engine.planOrg(db, 'a1', { at: noon })).queued, 1);
  await engine.dispatchOrg(db, 'a1', { at: noon });
  assert.equal((await wallet.getWallet(db, 'a1')).whatsapp, 4, 'beyond the allowance the pack pays');

  // A failed free message gives its place back, once.
  const first = sent[0];
  await engine.applyMessageStatus(db, first, 'failed');
  await engine.applyMessageStatus(db, first, 'failed');
  assert.equal((await wallet.includedWhatsApp(db, 'a1', await wallet.getPriceBook(db), wallet.monthStartIso(K(0)))).used, 1);
  const usage = await wallet.usageSince(db, 'a1', wallet.monthStartIso(K(0)));
  assert.equal(usage[wallet.INCLUDED_UNIT].used, 1, 'the usage report counts included messages');
}

test('allowance: a MARKETING template never uses the free allowance', async () => {
  const db = await memDb();
  await seedGym(db, 'a2');
  await enableGym(db, 'a2');
  await addMember(db, 'a2', { unpaid: 1, startAgo: 1, consent: ['whatsapp'] });
  await feeCampaign(db, 'a2', await utilityTemplate(db, 'a2', { category: 'MARKETING', payButton: 0 }));
  const plan = await engine.planOrg(db, 'a2', { at: noon });
  assert.equal(plan.queued, 0);
  assert.equal(plan.skipped.no_capacity, 1);
});

/* ---------------- members the gym imported ---------------- */

test('a member the gym imported (no Barbell login yet) still gets their fee reminder', async () => {
  const db = await memDb();
  await seedGym(db, 'i1');
  await enableGym(db, 'i1');
  await db.run(`INSERT INTO clients (id, user_id, org_id, display_name, phone, created_at) VALUES ('c_imp', NULL, 'i1', 'Priya Imported', '9812345678', ?)`, [`${K(-1)}T08:00:00Z`]);
  await db.run(`INSERT INTO subscriptions (id, org_id, client_id, plan_name, amount, start_date, end_date, status, payment_status) VALUES ('s_imp', 'i1', 'c_imp', 'Monthly', 1200, ?, ?, 'active', 'pending')`, [K(-1), K(29)]);
  await db.run(`INSERT INTO payment_adjustments (id, org_id, client_id, subscription_id, kind, amount, reason, created_by, created_at) VALUES ('adj1', 'i1', 'c_imp', 's_imp', 'CORRECTION', 200, 'Joining offer', 'owner_i1', ?)`, [new Date().toISOString()]);
  await recordConsent(db, { orgId: 'i1', clientId: 'c_imp', channels: ['whatsapp'], action: 'granted', source: 'owner', evidence: 'Signed membership form', actorId: 'owner_i1' });
  await feeCampaign(db, 'i1', await utilityTemplate(db, 'i1'));
  assert.equal((await engine.planOrg(db, 'i1', { at: noon })).queued, 1);
  const job = await db.q1(`SELECT * FROM followup_jobs WHERE client_id = 'c_imp'`);
  assert.equal(job.to_number, '+919812345678');
  const vars = JSON.parse(job.variables_json);
  assert.equal(vars.name, 'Priya');
  assert.equal(vars.amount_due, 1000, 'payable minus the adjustment, as the desk shows it');
  assert.equal(config.readPayToken(vars.pay_token), 'c_imp');
});

/* ---------------- the pay page ---------------- */

test('pay page: shows the live amount and a UPI link; "I\'ve paid" opens one call back; a forged token is refused', async () => {
  const db = await memDb();
  await seedGym(db, 'p1');
  const m = await addMember(db, 'p1', { name: 'Rahul Sharma', unpaid: 1, startAgo: 1, consent: ['whatsapp'] });
  const token = config.payToken(m.cid);

  let page = await pay.payPage(db, token);
  assert.equal(page.amount, 3000);
  assert.equal(page.name, 'Rahul');
  assert.equal(page.upi, null, 'no UPI id yet: pay at the desk');

  await engine.getSettings(db, 'p1');
  await db.run(`UPDATE followup_settings SET upi_id = 'ironforge@okhdfcbank', upi_name = 'Iron Forge' WHERE org_id = 'p1'`);
  page = await pay.payPage(db, token);
  const u = new URL(page.upi.link.replace('upi://', 'https://upi.local/'));
  assert.equal(u.searchParams.get('pa'), 'ironforge@okhdfcbank');
  assert.equal(u.searchParams.get('am'), '3000.00');
  assert.equal(u.searchParams.get('cu'), 'INR');
  assert.equal(page.phone, undefined, 'the page never carries the member\'s phone');

  await pay.reportPaid(db, token, { reference: '412345678901' });
  await pay.reportPaid(db, token, { reference: '412345678901' });
  const cbs = await db.q(`SELECT * FROM followup_callbacks WHERE client_id = ?`, [m.cid]);
  assert.equal(cbs.length, 1, 'a second tap does not open a second call back');
  assert.match(cbs[0].reason, /₹3,000 by UPI \(UPI ref 412345678901\)/);

  // Once the desk records the payment, the page says nothing is due.
  await db.run(`INSERT INTO payments (id, org_id, client_id, subscription_id, amount, status, paid_at) VALUES ('pay1', 'p1', ?, ?, 3000, 'paid', ?)`, [m.cid, `s_${m.cid}`, new Date().toISOString()]);
  assert.equal((await pay.payPage(db, token)).amount, 0);

  await assert.rejects(() => pay.payPage(db, `p1.${m.cid}.AAAAAAAAAAAAAAAAAAAAAA`), { status: 404 });
  await assert.rejects(() => pay.payPage(db, 'nonsense'), { status: 404 });
  assert.equal(pay.isUpiId('ironforge@okhdfcbank'), true);
  assert.equal(pay.isUpiId('not a upi'), false);
});

/* ---------------- the API ---------------- */

test('api: connect stores the gym\'s token encrypted and shows only the number; the webhook applies statuses and template verdicts', async () => {
  await withEnv({ ...LIVE_META, META_WEBHOOK_VERIFY_TOKEN: 'verify-me' }, async () => {
    const api = await startApi();
    await seedGym(api.db, 'x1');
    const f2 = stubFetch({
      'oauth/access_token': [200, { access_token: 'BUSINESS-TOKEN' }],
      '/90001/subscribed_apps': [200, { success: true }],
      '/777000/register': [200, { success: true }],
      '/777000?fields=': [200, { display_phone_number: '91 80470 00222', verified_name: 'Iron Forge Gym' }],
    });
    try {
      const { db } = api;
      const r = await api.call('POST', '/api/followups/whatsapp/connect', owner('x1'), { code: 'one-time-code-123', waba_id: '90001', phone_number_id: '777000' });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      assert.equal(r.json.connected, true);
      assert.equal(r.json.number, '+918047000222');
      assert.equal(r.json.name, 'Iron Forge Gym');
      assert.ok(!JSON.stringify(r.json).includes('BUSINESS-TOKEN'), 'the token never goes back to the browser');
      const row = await db.q1(`SELECT wa_secret FROM followup_settings WHERE org_id = 'x1'`);
      assert.ok(row.wa_secret && !row.wa_secret.includes('BUSINESS-TOKEN'), 'stored encrypted');
      const reg = f2.calls.find((c) => c.url.includes('/register'));
      assert.match(reg.body.pin, /^\d{6}$/);

      // Another gym cannot take the same number.
      await seedGym(db, 'x2');
      const dup = await api.call('POST', '/api/followups/whatsapp/connect', owner('x2'), { code: 'one-time-code-456', waba_id: '90001', phone_number_id: '777000' });
      assert.equal(dup.status, 409);

      // UPI: a bad id is refused, a good one saved.
      assert.equal((await api.call('PUT', '/api/followups/whatsapp/upi', owner('x1'), { upi_id: 'not a upi id' })).status, 422);
      const up = await api.call('PUT', '/api/followups/whatsapp/upi', owner('x1'), { upi_id: 'ironforge@okaxis', upi_name: 'Iron Forge' });
      assert.equal(up.json.upi_id, 'ironforge@okaxis');

      // Meta's webhook verification handshake.
      const v = await fetch(`http://127.0.0.1:${api.port}/api/followups/hooks/meta/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=42`);
      assert.equal(await v.text(), '42');
      assert.equal((await fetch(`http://127.0.0.1:${api.port}/api/followups/hooks/meta/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=42`)).status, 403);

      // A template verdict and a delivery status, signed.
      const ts = new Date().toISOString();
      await db.run(`INSERT INTO followup_templates (id, org_id, group_id, name, body, language, provider_name, status, created_at, updated_at) VALUES ('tx1', 'x1', 'g', 'Fee', 'Hi {name}', 'en', 'fee_x1_en', 'pending', ?, ?)`, [ts, ts]);
      await db.run(`INSERT INTO followup_jobs (id, org_id, channel, dedupe_key, day_key, status, to_number, provider_ref, created_at, updated_at) VALUES ('fjx', 'x1', 'whatsapp', 'd1', ?, 'sent', '+919876543210', 'wamid.X', ?, ?)`, [K(0), ts, ts]);
      const body = { entry: [{ id: '90001', changes: [
        { field: 'message_template_status_update', value: { event: 'APPROVED', message_template_name: 'fee_x1_en', message_template_language: 'en' } },
        { field: 'messages', value: { metadata: { display_phone_number: '918047000222' }, statuses: [{ id: 'wamid.X', status: 'read' }] } },
      ] }] };
      const raw = JSON.stringify(body);
      const bad = await api.call('POST', '/api/followups/hooks/meta/whatsapp', {}, null, { raw, headers: { 'X-Hub-Signature-256': 'sha256=00' } });
      assert.equal(bad.status, 401, 'an unsigned delivery is refused');
      const sig = `sha256=${crypto.createHmac('sha256', LIVE_META.META_APP_SECRET).update(raw).digest('hex')}`;
      const ok = await api.call('POST', '/api/followups/hooks/meta/whatsapp', {}, null, { raw, headers: { 'X-Hub-Signature-256': sig } });
      assert.equal(ok.status, 200);
      assert.equal((await db.q1(`SELECT status FROM followup_templates WHERE id = 'tx1'`)).status, 'approved', 'approved without anyone pressing Check status');
      assert.equal((await db.q1(`SELECT status FROM followup_jobs WHERE id = 'fjx'`)).status, 'read');

      // Disconnect: keys gone, templates back to draft (they belonged to that WhatsApp account).
      const d = await api.call('DELETE', '/api/followups/whatsapp', owner('x1'));
      assert.equal(d.json.connected, false);
      assert.equal((await db.q1(`SELECT wa_secret FROM followup_settings WHERE org_id = 'x1'`)).wa_secret, null);
      assert.equal((await db.q1(`SELECT status FROM followup_templates WHERE id = 'tx1'`)).status, 'draft');
    } finally { f2.restore(); await api.close(); }
  });
});

test('api: the public pay page answers without a session and reveals only gym, first name and amount', async () => {
  const api = await startApi();
  try {
    const { db } = api;
    await seedGym(db, 'q1');
    const m = await addMember(db, 'q1', { name: 'Asha Verma', unpaid: 1, startAgo: 1 });
    const r = await api.call('GET', `/api/followups/pay/${config.payToken(m.cid)}`);
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.json).sort(), ['amount', 'currency', 'gym', 'name', 'upi']);
    assert.equal(r.json.name, 'Asha');
    assert.equal((await api.call('GET', '/api/followups/pay/p1.nope.AAAAAAAAAAAAAAAAAAAAAA')).status, 404);
    assert.equal((await api.call('POST', `/api/followups/pay/${config.payToken(m.cid)}/paid`, {}, { reference: 'abc' })).status, 200);
  } finally { await api.close(); }
});
