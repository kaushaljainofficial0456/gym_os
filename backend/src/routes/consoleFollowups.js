// ============================================================
// ADMIN CONSOLE -- AI COMMUNICATION (platform operator only).
//
// Mounted from routes/console.js behind its SUPER_ADMIN gate and rate
// limit; every change is written to admin_audit_logs through the same
// writeAuditLog, in the same transaction where the change is one write.
//
//   GET  /pricing                 the current price book + every pack's cost, price, markup
//   GET  /pricing/versions        history (orders keep the version they were sold at)
//   PUT  /pricing                 save a NEW version
//   GET  /gyms                    per gym: balances, unearned value, usage revenue, provider cost, margin
//   GET  /gyms/:orgId             one gym: numbers, line capacity, settings, recent ledger
//   POST /gyms/:orgId/numbers     assign a caller number (rented by the platform)
//   PUT  /numbers/:id             retire / flag / relabel / connect to ElevenLabs
//   PUT  /gyms/:orgId/whatsapp    set the gym's WhatsApp sender
//   POST /gyms/:orgId/adjust      grant or remove units (support, goodwill), with a reason
//   GET/PUT /platform             pause all outbound, or one channel
//   GET  /setup                   provider configuration status and the webhook URLs to paste
//   GET  /health                  queue, scheduler, failures, 24h volumes and money, ledger reconciliation, alerts
//   GET  /reconciliation          every contact whose charge is not certain, one by one; provider health
//   GET  /reconciliation/:id      one item: its events, the contact's ledger rows, the founder's actions
//   POST /reconciliation/:id/resolve   charge (never above the authorised maximum) or write off -- audited
//   POST /providers/:target/reset resume a provider paused for everyone (e.g. after fixing its keys) -- audited
// ============================================================
import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../validate.js';
import { id, now } from '../ids.js';
import { setupStatus, sign, publicBase } from '../services/followups/config.js';
import { getPriceBook, savePriceBook, evaluatePack, unitCosts, getWallet, lineCapacity, creditUnits, usageSince, unitKeys, unearnedValue, settleJob, settleLate, chargeAdjustment, refundJob } from '../services/followups/wallet.js';
import { RECON_KINDS, reconConfig, listItems, itemFor, resolveItem, restoreItem } from '../services/followups/reconcile.js';
import { SERVICES, listHealth, resetProvider } from '../services/followups/health.js';
import { authorisedUnits } from '../services/followups/engine.js';
import { handCallbackToStaff } from '../services/followups/callbacks.js';
import * as providers from '../services/followups/providers/index.js';
import { normalizePhone } from '../services/followups/render.js';
import { recentOwnerChanges } from '../services/followups/audit.js';
import { usageReport, usageTrend } from '../services/followups/usageReport.js';

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export default function consoleFollowupRoutes(db, { writeAuditLog }) {
  const r = Router();

  r.get('/setup', wrap(async (req, res) => {
    const base = publicBase();
    res.json({
      status: setupStatus(),
      capabilities: providers.capabilities(),
      webhooks: {
        exotel_gather: `${base}/api/followups/hooks/exotel/gather`,
        exotel_keypress: `${base}/api/followups/hooks/exotel/keypress`,
        exotel_whatsapp: `${base}/api/followups/hooks/exotel/whatsapp?k=${sign('whatsapp-inbound')}`,
        elevenlabs_post_call: `${base}/api/followups/hooks/elevenlabs`,
        your_agent_server_results: `${base}/api/followups/hooks/agent/http`,
        cron: `${base}/api/followups/cron/tick`,
      },
    });
  }));

  /*
   * OPERATIONS HEALTH -- what is happening right now, without opening the
   * database: queue depth and age, calls that never reported back, failures
   * by reason, the scheduler's heartbeat, the last 24 hours by channel, money
   * in and out, and a reconciliation of every balance against its ledger.
   * Each problem becomes an alert with the action to take. Counts and reasons
   * only: no member names, numbers or message text.
   */
  r.get('/health', wrap(async (req, res) => {
    const nowMs = Date.now();
    const iso = (ms) => new Date(ms).toISOString();
    const since24 = iso(nowMs - 86_400_000);
    const n = (v) => Number(v || 0);
    const [platformRow, queue, stuck, awaiting, byChannel, failures, ticks, money, timing, ledgerSums, balances, recon, health] = await Promise.all([
      db.q1(`SELECT paused, paused_channels FROM followup_platform WHERE id = 'current'`),
      db.q1(`SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM followup_jobs WHERE status = 'queued'`),
      db.q1(`SELECT COUNT(*) AS n FROM followup_jobs WHERE status IN ('dialing','answered') AND dialed_at < ?`, [iso(nowMs - 30 * 60_000)]),
      db.q1(`SELECT COUNT(*) AS n, MIN(ended_at) AS oldest FROM followup_jobs WHERE status = 'completed' AND units_held > 0`),
      db.q(`SELECT channel, status, COUNT(*) AS n FROM followup_jobs WHERE created_at >= ? AND is_test = 0 GROUP BY channel, status`, [since24]),
      db.q(`SELECT error, COUNT(*) AS n FROM followup_jobs WHERE status IN ('failed','skipped') AND created_at >= ? AND error IS NOT NULL GROUP BY error ORDER BY COUNT(*) DESC LIMIT 10`, [since24]),
      db.q1(`SELECT COUNT(*) AS n, MAX(last_tick_at) AS last FROM followup_settings WHERE enabled = 1`),
      db.q(`SELECT reason, SUM(charge_inr) AS v, SUM(COALESCE(cost_estimate, 0)) AS c, COUNT(*) AS n FROM followup_ledger WHERE created_at >= ? AND reason IN ('usage','refund') GROUP BY reason`, [since24]),
      db.q(`SELECT created_at, dialed_at FROM followup_jobs WHERE created_at >= ? AND dialed_at IS NOT NULL AND is_test = 0 ORDER BY created_at DESC LIMIT 2000`, [since24]),
      db.q(`SELECT org_id, unit, SUM(delta) AS s FROM followup_ledger GROUP BY org_id, unit`),
      db.q(`SELECT org_id, unit, balance FROM followup_balances`),
      db.q1(`SELECT COUNT(*) AS n, SUM(COALESCE(est_charge_inr, 0)) AS owed, SUM(CASE WHEN next_check_at IS NULL THEN 1 ELSE 0 END) AS stopped
               FROM followup_reconciliations WHERE status = 'open'`),
      listHealth(db),
    ]);

    const channels = {};
    for (const r of byChannel) { (channels[r.channel] ||= {})[r.status] = n(r.n); }
    const total = (ch, states) => states.reduce((s, st) => s + n(channels[ch]?.[st]), 0);
    const placedCalls = total('call', ['completed', 'no_answer', 'busy', 'failed']) + total('agent', ['completed', 'no_answer', 'busy', 'failed']);
    const failedCalls = total('call', ['failed']) + total('agent', ['failed']);
    const sentMsgs = total('sms', ['sent', 'delivered', 'failed']) + total('whatsapp', ['sent', 'delivered', 'read', 'failed']);
    const failedMsgs = total('sms', ['failed']) + total('whatsapp', ['failed']);
    const usage = money.find((m) => m.reason === 'usage') || {};
    const refund = money.find((m) => m.reason === 'refund') || {};
    const revenue = Math.round((n(usage.v) - n(refund.v)) * 100) / 100;
    const cost = Math.round(n(usage.c) * 100) / 100;
    const waits = timing.map((t) => Date.parse(t.dialed_at) - Date.parse(t.created_at)).filter((ms) => Number.isFinite(ms) && ms >= 0);
    const avgWaitSec = waits.length ? Math.round(waits.reduce((a, b) => a + b, 0) / waits.length / 1000) : null;

    // Every balance must equal the sum of its ledger rows.
    const sums = new Map(ledgerSums.map((r) => [`${r.org_id}|${r.unit}`, n(r.s)]));
    const discrepancies = [];
    for (const b of balances) {
      const k = `${b.org_id}|${b.unit}`;
      const diff = Math.round((n(b.balance) - (sums.get(k) || 0)) * 1000) / 1000;
      if (Math.abs(diff) > 0.001) discrepancies.push({ org_id: b.org_id, unit: b.unit, balance: n(b.balance), ledger: sums.get(k) || 0, diff });
      sums.delete(k);
    }
    for (const [k, s] of sums) if (Math.abs(s) > 0.001) { const [orgId, unit] = k.split('|'); discrepancies.push({ org_id: orgId, unit, balance: 0, ledger: s, diff: -s }); }

    const status = setupStatus();
    const tickAgeMin = ticks?.last ? Math.round((nowMs - Date.parse(ticks.last)) / 60_000) : null;
    const queueAgeMin = queue?.oldest ? Math.round((nowMs - Date.parse(queue.oldest)) / 60_000) : null;
    const credentialErrors = failures.filter((f) => /\b(401|403)\b|not configured|unauthori[sz]ed|authentication|invalid (api )?key/i.test(String(f.error))).reduce((s, f) => s + n(f.n), 0);
    const openItems = n(recon?.n);
    const paused = health.filter((h) => h.state !== 'healthy');
    const alerts = [];
    const alert = (level, code, text, action) => alerts.push({ level, code, text, action });
    if (n(platformRow?.paused)) alert('info', 'platform_paused', 'All automated contact is paused by the platform switch.', 'Turn it off in Setup when the incident is over.');
    if (discrepancies.length) alert('critical', 'credit_discrepancy', `${discrepancies.length} balance${discrepancies.length === 1 ? ' does' : 's do'} not match the ledger.`, 'Do not adjust by hand. Compare the gym\'s ledger with its balances and the audit log; a mismatch means a write happened outside wallet.js.');
    if (n(ticks?.n) > 0 && status.mode !== 'off' && (tickAgeMin === null || tickAgeMin > 15)) alert('critical', 'scheduler_stopped', tickAgeMin === null ? 'Gyms are switched on but the scheduler has never run.' : `The scheduler last ran ${tickAgeMin} minutes ago.`, 'Check the job that calls GET /api/followups/cron/tick every 5 minutes with the CRON_SECRET bearer token.');
    if (credentialErrors > 0) alert('critical', 'provider_credentials', `${credentialErrors} contact${credentialErrors === 1 ? '' : 's'} failed on provider authentication or configuration in the last 24 hours.`, 'Check the provider keys in the environment (Setup lists what is missing) and the provider dashboards.');
    if (n(stuck?.n) > 0) alert('warning', 'jobs_stuck', `${n(stuck.n)} call${n(stuck.n) === 1 ? ' has' : 's have'} not reported back for over 30 minutes.`, 'The sweep reconciles these from the provider every 5 minutes. If the number keeps growing, check the status callback URL in the Exotel flow.');
    if (n(awaiting?.n) > 0 && awaiting.oldest && nowMs - Date.parse(awaiting.oldest) > 60 * 60_000) alert('warning', 'duration_missing', `${n(awaiting.n)} answered call${n(awaiting.n) === 1 ? ' is' : 's are'} still waiting for the provider to report a duration.`, 'They are charged the 1-minute minimum after an hour. If this is frequent, confirm Exotel sends ConversationDuration or that the Call Details API is reachable.');
    // Every provider paused for all gyms, each on its own line: credentials
    // refused never recover by themselves.
    for (const h of paused) {
      if (h.reason === 'auth') alert('critical', 'provider_paused', `${h.service}: the provider refused our credentials. Every gym's ${h.service.split(':')[1]} contact is paused.`, 'Fix the key in the environment (a new key is tried once automatically), or resume it from Reconciliation once fixed.');
      else alert('warning', 'provider_paused', `${h.service}: the provider is failing (${h.failures} in a row). Every gym's ${h.service.split(':')[1]} contact waits; one trial request goes after the cooldown.`, 'Usually clears by itself. Check the provider\'s status page if it does not.');
    }
    // ONE contact whose charge is not certain is already worth seeing.
    if (openItems > 0) {
      alert(n(recon.stopped) > 0 ? 'critical' : 'warning', 'reconciliation_open',
        `${openItems} contact${openItems === 1 ? '' : 's'} with a charge that is not certain (up to Rs ${Math.round(n(recon.owed) * 100) / 100} may be owed)${n(recon.stopped) ? `; ${n(recon.stopped)} need${n(recon.stopped) === 1 ? 's' : ''} your decision` : ''}.`,
        'Open Reconciliation: each contact shows what the provider said, what it may owe, and lets you charge or write it off. Provider webhooks that never arrive show up here too.');
    }
    if (n(queue?.n) > 500 || (queueAgeMin !== null && queueAgeMin > 45)) alert('warning', 'queue_backlog', `${n(queue.n)} contacts queued; the oldest has waited ${queueAgeMin} minutes.`, 'Dispatch places 25 per gym per tick. A long backlog means ticks are failing or a gym has far more due members than one window allows.');
    if (placedCalls >= 20 && failedCalls / placedCalls > 0.2) alert('warning', 'call_failures', `${Math.round((failedCalls / placedCalls) * 100)}% of calls failed in the last 24 hours.`, 'See the failure reasons below; a sudden rise usually means a provider outage or a blocked caller line.');
    if (sentMsgs >= 20 && failedMsgs / sentMsgs > 0.2) alert('warning', 'message_failures', `${Math.round((failedMsgs / sentMsgs) * 100)}% of messages failed in the last 24 hours.`, 'Failed messages are refunded automatically. Check template approval and DLT registration.');

    res.json({
      at: iso(nowMs), mode: status.mode,
      platform: { paused: !!n(platformRow?.paused), channels: platformRow?.paused_channels ? JSON.parse(platformRow.paused_channels) : [] },
      queue: { queued: n(queue?.n), oldest_minutes: queueAgeMin, stuck: n(stuck?.n), awaiting_duration: n(awaiting?.n), avg_wait_seconds: avgWaitSec },
      scheduler: { gyms_on: n(ticks?.n), last_tick: ticks?.last || null, minutes_ago: tickAgeMin },
      last_24h: {
        channels, failures: failures.map((f) => ({ reason: f.error, count: n(f.n) })),
        calls: { placed: placedCalls, completed: total('call', ['completed']) + total('agent', ['completed']), failed: failedCalls },
        messages: { sent: sentMsgs, delivered: total('sms', ['delivered']) + total('whatsapp', ['delivered', 'read']), failed: failedMsgs },
        revenue, cost, margin: Math.round((revenue - cost) * 100) / 100, cost_per_contact: (placedCalls + sentMsgs) ? Math.round((cost / (placedCalls + sentMsgs)) * 100) / 100 : null,
      },
      discrepancies: discrepancies.slice(0, 20),
      reconciliation: { open: openItems, potential_owed_inr: Math.round(n(recon?.owed) * 100) / 100, needs_decision: n(recon?.stopped) },
      providers: health,
      alerts: alerts.sort((a, b) => ['critical', 'warning', 'info'].indexOf(a.level) - ['critical', 'warning', 'info'].indexOf(b.level)),
    });
  }));

  r.get('/pricing', wrap(async (req, res) => {
    const book = await getPriceBook(db);
    res.json({ book, unit_costs: unitCosts(book), packs: book.packs.map((p) => ({ ...p, economics: evaluatePack(p, book) })), tiers_live: Object.fromEntries(['voice', 'agent'].map((pr) => [pr, (book.tiers[pr] || []).map((t) => ({ id: t.id, available: providers.tierAvailable(pr, t) }))])) });
  }));
  r.get('/pricing/versions', wrap(async (req, res) => {
    res.json({ versions: (await db.q('SELECT v.version, v.created_at, u.name AS created_by FROM followup_price_versions v LEFT JOIN users u ON u.id = v.created_by ORDER BY v.version DESC LIMIT 100')) });
  }));
  r.put('/pricing', wrap(async (req, res) => {
    const before = await getPriceBook(db);
    try {
      const book = await savePriceBook(db, req.body, req.user.sub);
      await writeAuditLog(db, req, { action: 'ai_comms_pricing_saved', entityType: 'followup_price_versions', entityId: String(book.version), before: { version: before.version }, after: { version: book.version, margin_pct: book.margin_pct } });
      res.json({ book, packs: book.packs.map((p) => ({ ...p, economics: evaluatePack(p, book) })) });
    } catch (e) {
      res.status(e.status || 500).json({ error: e.status ? e.message : 'Could not save' });
    }
  }));

  r.get('/gyms', wrap(async (req, res) => {
    const since = String(req.query.since || new Date(Date.now() - 30 * 86_400_000).toISOString());
    const gyms = await db.q(`SELECT o.id, o.name FROM organizations o WHERE o.id IN (SELECT org_id FROM followup_settings UNION SELECT org_id FROM followup_balances UNION SELECT org_id FROM followup_numbers) ORDER BY o.name`);
    const book = await getPriceBook(db);
    const out = [];
    for (const g of gyms) {
      const w = await getWallet(db, g.id, book);
      const usage = await usageSince(db, g.id, since, book);
      const sales = await db.q1(`SELECT SUM(amount) AS gross, SUM(tax_amount) AS tax, COUNT(*) AS n FROM followup_orders WHERE org_id = ? AND status = 'SUCCESS' AND created_at >= ?`, [g.id, since]);
      const revenue = Object.values(usage).reduce((s, u) => s + u.spent, 0);
      const cost = Object.values(usage).reduce((s, u) => s + u.cost, 0);
      const numbers = await db.q1(`SELECT COUNT(*) AS n FROM followup_numbers WHERE org_id = ? AND status = 'active'`, [g.id]);
      const cap = await lineCapacity(db, g.id);
      const s = await db.q1('SELECT enabled FROM followup_settings WHERE org_id = ?', [g.id]);
      out.push({
        id: g.id, name: g.name, enabled: !!Number(s?.enabled),
        balances: w,
        unearned: await unearnedValue(db, g.id),
        sales_gross: Number(sales?.gross || 0), sales_tax: Number(sales?.tax || 0), purchases: Number(sales?.n || 0),
        usage_revenue: Math.round(revenue * 100) / 100, provider_cost: Math.round(cost * 100) / 100, contribution: Math.round((revenue - cost) * 100) / 100,
        numbers_active: Number(numbers?.n || 0), lines_paid: cap.lines, lines_until: cap.until,
      });
    }
    const totals = out.reduce((t, g) => ({
      sales_gross: t.sales_gross + g.sales_gross, sales_tax: t.sales_tax + g.sales_tax, usage_revenue: t.usage_revenue + g.usage_revenue,
      provider_cost: t.provider_cost + g.provider_cost, unearned: t.unearned + g.unearned,
    }), { sales_gross: 0, sales_tax: 0, usage_revenue: 0, provider_cost: 0, unearned: 0 });
    totals.contribution = Math.round((totals.usage_revenue - totals.provider_cost) * 100) / 100;
    res.json({ since, gyms: out, totals });
  }));

  // Usage by calling mode, campaign, gym and month; call-back counts.
  // ?period=YYYY-MM (default this month), ?org=<id> for one gym.
  r.get('/usage', wrap(async (req, res) => {
    const orgId = req.query.org ? String(req.query.org) : null;
    res.json({ report: await usageReport(db, { orgId, period: req.query.period }), trend: await usageTrend(db, { orgId, months: 6 }) });
  }));

  r.get('/gyms/:orgId', wrap(async (req, res) => {
    const org = await db.q1('SELECT id, name FROM organizations WHERE id = ?', [req.params.orgId]);
    if (!org) return res.status(404).json({ error: 'Gym not found' });
    res.json({
      usage: await usageReport(db, { orgId: org.id, period: req.query.period }),
      gym: org,
      wallet: await getWallet(db, org.id, await getPriceBook(db)),
      lines: await lineCapacity(db, org.id),
      numbers: await db.q('SELECT * FROM followup_numbers WHERE org_id = ? ORDER BY is_primary DESC, created_at', [org.id]),
      settings: await db.q1('SELECT enabled, whatsapp_from, sms_header, dlt_entity_id, compliance_json FROM followup_settings WHERE org_id = ?', [org.id]),
      ledger: await db.q(`SELECT unit, delta, reason, charge_inr, cost_estimate, pricing_version, note, created_at FROM followup_ledger WHERE org_id = ? ORDER BY created_at DESC LIMIT 100`, [org.id]),
      orders: await db.q(`SELECT id, pack_id, quantity, amount, tax_amount, pricing_version, status, invoice_number, created_at FROM followup_orders WHERE org_id = ? ORDER BY created_at DESC LIMIT 50`, [org.id]),
      owner_changes: await recentOwnerChanges(db, org.id, 50),
    });
  }));

  r.post('/gyms/:orgId/numbers', validate(z.object({
    number: z.string().min(6).max(20), label: z.string().max(40).optional(), number_type: z.string().max(30).optional(),
    agent_phone_id: z.string().max(80).optional(), branch_id: z.string().max(40).nullable().optional(), is_primary: z.boolean().optional(),
  })), wrap(async (req, res) => {
    const org = await db.q1('SELECT id FROM organizations WHERE id = ?', [req.params.orgId]);
    if (!org) return res.status(404).json({ error: 'Gym not found' });
    const number = req.body.number.startsWith('+') ? normalizePhone(req.body.number) : (normalizePhone(req.body.number) || req.body.number.replace(/\s/g, ''));
    if (!number) return res.status(422).json({ error: 'Enter the number in full' });
    const other = await db.q1('SELECT org_id FROM followup_numbers WHERE number = ? AND org_id != ? AND status = ?', [number, org.id, 'active']);
    if (other) return res.status(409).json({ error: 'This number is already in use by another gym' });
    const nid = id('fn');
    const ts = now();
    await db.tx(async (tx) => {
      if (req.body.is_primary) await tx.run('UPDATE followup_numbers SET is_primary = 0 WHERE org_id = ?', [org.id]);
      await tx.run(`INSERT INTO followup_numbers (id, org_id, branch_id, number, label, number_type, agent_phone_id, is_primary, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [nid, org.id, req.body.branch_id || null, number, req.body.label || null, req.body.number_type || null, req.body.agent_phone_id || null, req.body.is_primary ? 1 : 0, ts, ts]);
      await writeAuditLog(tx, req, { action: 'ai_comms_number_assigned', entityType: 'followup_numbers', entityId: nid, after: { orgId: org.id, number } });
    });
    res.json({ number: await db.q1('SELECT * FROM followup_numbers WHERE id = ?', [nid]) });
  }));

  r.put('/numbers/:id', validate(z.object({
    status: z.enum(['active', 'retired']).optional(), health: z.enum(['ok', 'flagged']).optional(), label: z.string().max(40).nullable().optional(),
    agent_phone_id: z.string().max(80).nullable().optional(), number_type: z.string().max(30).nullable().optional(),
  })), wrap(async (req, res) => {
    const n = await db.q1('SELECT * FROM followup_numbers WHERE id = ?', [req.params.id]);
    if (!n) return res.status(404).json({ error: 'Number not found' });
    const cols = Object.keys(req.body).filter((k) => req.body[k] !== undefined);
    if (!cols.length) return res.json({ number: n });
    await db.tx(async (tx) => {
      await tx.run(`UPDATE followup_numbers SET ${cols.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, [...cols.map((k) => req.body[k]), now(), n.id]);
      // A retired or flagged line: its members are re-matched to another line on their next call.
      if (req.body.status === 'retired' || req.body.health === 'flagged') await tx.run('UPDATE followup_member_prefs SET number_id = NULL WHERE number_id = ?', [n.id]);
      await writeAuditLog(tx, req, { action: 'ai_comms_number_updated', entityType: 'followup_numbers', entityId: n.id, before: { status: n.status, health: n.health }, after: req.body });
    });
    res.json({ number: await db.q1('SELECT * FROM followup_numbers WHERE id = ?', [n.id]) });
  }));

  r.put('/gyms/:orgId/whatsapp', validate(z.object({ whatsapp_from: z.string().max(20).nullable() })), wrap(async (req, res) => {
    const org = await db.q1('SELECT id FROM organizations WHERE id = ?', [req.params.orgId]);
    if (!org) return res.status(404).json({ error: 'Gym not found' });
    const exists = await db.q1('SELECT org_id FROM followup_settings WHERE org_id = ?', [org.id]);
    if (!exists) await db.run('INSERT INTO followup_settings (org_id, updated_at) VALUES (?, ?)', [org.id, now()]);
    await db.run('UPDATE followup_settings SET whatsapp_from = ?, updated_at = ? WHERE org_id = ?', [req.body.whatsapp_from ? normalizePhone(req.body.whatsapp_from) || req.body.whatsapp_from : null, now(), org.id]);
    await writeAuditLog(db, req, { action: 'ai_comms_whatsapp_sender', entityType: 'organizations', entityId: org.id, after: req.body });
    res.json({ ok: true });
  }));

  r.post('/gyms/:orgId/adjust', validate(z.object({
    unit: z.string().min(2).max(40), delta: z.number().int().min(-100000).max(100000).refine((v) => v !== 0), reason: z.string().trim().min(5).max(200),
  })), wrap(async (req, res) => {
    const org = await db.q1('SELECT id FROM organizations WHERE id = ?', [req.params.orgId]);
    if (!org) return res.status(404).json({ error: 'Gym not found' });
    const book = await getPriceBook(db);
    if (!unitKeys(book).includes(req.body.unit)) return res.status(422).json({ error: 'Unknown product' });
    const w = await getWallet(db, org.id, book);
    if (req.body.delta < 0 && w[req.body.unit] + req.body.delta < 0) return res.status(422).json({ error: 'That would take the balance below zero' });
    await db.tx(async (tx) => {
      await creditUnits(db, org.id, { [req.body.unit]: req.body.delta }, { reason: 'adjustment', note: req.body.reason, tx });
      await writeAuditLog(tx, req, { action: 'ai_comms_adjustment', entityType: 'followup_balances', entityId: org.id, before: { [req.body.unit]: w[req.body.unit] }, after: req.body });
    }, { orgId: org.id });
    res.json({ wallet: await getWallet(db, org.id, book) });
  }));

  r.get('/platform', wrap(async (req, res) => {
    const row = await db.q1(`SELECT * FROM followup_platform WHERE id = 'current'`);
    res.json({ paused: !!Number(row?.paused), paused_channels: row?.paused_channels ? JSON.parse(row.paused_channels) : [], promo_enabled: !!Number(row?.promo_enabled) });
  }));
  // promo_enabled is optional so an older admin screen that sends only the
  // pause switches never turns promotional contact off (or on) by accident.
  r.put('/platform', validate(z.object({ paused: z.boolean(), paused_channels: z.array(z.enum(['call', 'agent', 'sms', 'whatsapp'])).max(4), promo_enabled: z.boolean().optional() })), wrap(async (req, res) => {
    const row = await db.q1(`SELECT * FROM followup_platform WHERE id = 'current'`);
    const promo = req.body.promo_enabled === undefined ? Number(row?.promo_enabled) || 0 : (req.body.promo_enabled ? 1 : 0);
    if (row) await db.run(`UPDATE followup_platform SET paused = ?, paused_channels = ?, promo_enabled = ?, updated_by = ?, updated_at = ? WHERE id = 'current'`, [req.body.paused ? 1 : 0, JSON.stringify(req.body.paused_channels), promo, req.user.sub, now()]);
    else await db.run(`INSERT INTO followup_platform (id, paused, paused_channels, promo_enabled, updated_by, updated_at) VALUES ('current', ?, ?, ?, ?, ?)`, [req.body.paused ? 1 : 0, JSON.stringify(req.body.paused_channels), promo, req.user.sub, now()]);
    await writeAuditLog(db, req, { action: 'ai_comms_platform_switch', entityType: 'followup_platform', entityId: 'current', before: row ? { paused: !!Number(row.paused), promo_enabled: !!Number(row.promo_enabled) } : null, after: { ...req.body, promo_enabled: !!promo } });
    res.json({ ok: true });
  }));

  /*
   * RECONCILIATION -- every contact whose charge is not certain, each on its
   * own (reconcile.js): placements whose outcome is unknown, results that
   * never came, failed look-ups, missing or impossible durations, results
   * that named another call. With what each may owe (its authorised maximum
   * at the value it was held at), what the provider may have cost us, the
   * look-ups so far, late results and adjustments, AI calls that connected
   * but kept no transcript, and the provider health every gym shares.
   * Nothing here charges by itself: the founder charges or writes off.
   * Counts, references and amounts only: no member names, numbers or text.
   */
  const r2 = (v) => Math.round(Number(v || 0) * 100) / 100;
  r.get('/reconciliation', wrap(async (req, res) => {
    const status = ['open', 'resolved', 'written_off', 'all'].includes(String(req.query.status)) ? String(req.query.status) : 'open';
    const orgId = req.query.org ? String(req.query.org) : null;
    const n = (v) => Number(v || 0);
    const since7 = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const byOrg = (alias = '') => (orgId ? ` AND ${alias}org_id = ?` : '');
    const withOrg = (...p) => (orgId ? [...p, orgId] : p);
    const [items, open, late, adjustments, transcripts, health] = await Promise.all([
      listItems(db, { status, orgId, limit: req.query.limit }),
      db.q(`SELECT kind, COUNT(*) AS n, SUM(COALESCE(est_charge_inr, 0)) AS owed, SUM(COALESCE(est_cost_inr, 0)) AS cost,
                   SUM(CASE WHEN next_check_at IS NULL THEN 1 ELSE 0 END) AS stopped, SUM(CASE WHEN hold_released_at IS NOT NULL THEN 1 ELSE 0 END) AS released
              FROM followup_reconciliations WHERE status = 'open'${byOrg()} GROUP BY kind`, withOrg()),
      db.q1(`SELECT COUNT(*) AS n FROM followup_reconciliations WHERE resolution = 'auto:late_result' AND resolved_at >= ?${byOrg()}`, withOrg(since7)),
      db.q1(`SELECT COUNT(*) AS n, SUM(-delta) AS units, SUM(charge_inr) AS v FROM followup_ledger WHERE reason = 'adjustment' AND job_id IS NOT NULL AND created_at >= ?${byOrg()}`, withOrg(since7)),
      // Connected AI calls with no transcript, at a gym that keeps them: the
      // provider's result came without one (or never came).
      db.q(`SELECT c.job_id, c.org_id, o.name AS gym_name, c.status, c.provider, c.provider_ref, COALESCE(c.ended_at, c.updated_at) AS ended_at
              FROM followup_conversations c
              JOIN followup_settings s ON s.org_id = c.org_id
              LEFT JOIN organizations o ON o.id = c.org_id
             WHERE c.simulated = 0 AND c.status = 'completed' AND c.transcript_json IS NULL AND c.transcript_expires_at IS NULL
               AND COALESCE(s.keep_transcripts, 1) != 0 AND COALESCE(c.ended_at, c.updated_at) >= ?${byOrg('c.')}
             ORDER BY COALESCE(c.ended_at, c.updated_at) DESC LIMIT 50`, withOrg(since7)),
      listHealth(db),
    ]);
    const byKind = Object.fromEntries(RECON_KINDS.map((k) => [k, 0]));
    const t = { open: 0, owed: 0, cost: 0, stopped: 0, released: 0 };
    for (const row of open) {
      byKind[row.kind] = n(row.n);
      t.open += n(row.n); t.owed += n(row.owed); t.cost += n(row.cost); t.stopped += n(row.stopped); t.released += n(row.released);
    }
    const cfg = reconConfig();
    res.json({
      summary: {
        open: t.open, by_kind: byKind, potential_owed_inr: r2(t.owed), est_provider_cost_inr: r2(t.cost),
        holds_released: t.released, needs_decision: t.stopped,
        unknown_outcomes: byKind.unknown_outcome, lookup_failures: byKind.lookup_failed, unsettled: byKind.result_missing + byKind.duration_missing + byKind.duration_rejected,
        late_results_7d: n(late?.n), adjustments_7d: { count: n(adjustments?.n), units: n(adjustments?.units), inr: r2(adjustments?.v) },
        missing_transcripts_7d: transcripts.length,
      },
      policy: { window_hours: cfg.windowMs / 3600_000, lookups_stop_hours: cfg.maxMs / 3600_000, not_found_after_minutes: cfg.consistencyMs / 60_000, duration_grace_secs: cfg.graceSecs },
      // max_units: the most the founder may charge for it (the same cap /resolve enforces).
      items: items.map((i) => ({ ...i, max_units: authorisedUnits({ channel: i.channel, max_secs: i.max_secs, segments: i.segments }, i.units_used) })),
      missing_transcripts: transcripts, providers: health,
    });
  }));

  /** One item: its history, the contact's ledger rows, and what the founder did. */
  r.get('/reconciliation/:id', wrap(async (req, res) => {
    const [full] = await listItems(db, { status: 'all', itemId: String(req.params.id), limit: 1 });
    if (!full) return res.status(404).json({ error: 'Item not found' });
    res.json({
      item: full,
      ledger: await db.q(`SELECT unit, delta, reason, charge_inr, cost_estimate, provider_ref, pricing_version, note, created_at FROM followup_ledger WHERE job_id = ? ORDER BY created_at`, [full.job_id]),
      conversation: await db.q1(`SELECT status, outcome, duration_secs, provider, provider_ref, simulated, ended_at, CASE WHEN transcript_json IS NULL THEN 0 ELSE 1 END AS has_transcript FROM followup_conversations WHERE job_id = ?`, [full.job_id]),
      actions: await db.q(`SELECT a.action, a.before_json, a.after_json, a.created_at, u.name AS by_name FROM admin_audit_logs a LEFT JOIN users u ON u.id = a.admin_id
                            WHERE a.entity_type = 'followup_reconciliations' AND a.entity_id = ? ORDER BY a.created_at`, [full.id]),
    });
  }));

  /*
   * The founder settles an item. CHARGE: `units` is what the contact cost in
   * total -- never above its authorised maximum (a call's allowed minutes, a
   * message's segments); what was already charged counts towards it, so a
   * second click or a late result arriving meanwhile can never charge twice.
   * WRITE OFF: nothing more is charged and any hold or unconfirmed message
   * charge goes back to the gym; a charge already settled from the provider's
   * own record stands. The item is claimed first (only one decision wins),
   * the contact leaves the sweep's queue, and both are audited.
   */
  r.post('/reconciliation/:id/resolve', validate(z.object({
    action: z.enum(['charge', 'write_off']), units: z.number().int().min(1).max(1000).optional(), note: z.string().trim().min(5).max(300),
  })), wrap(async (req, res) => {
    const item = await db.q1('SELECT * FROM followup_reconciliations WHERE id = ?', [req.params.id]);
    if (!item) return res.status(404).json({ error: 'Item not found' });
    if (item.status !== 'open') return res.status(409).json({ error: 'This item is already settled' });
    const job = await db.q1('SELECT * FROM followup_jobs WHERE id = ? AND org_id = ?', [item.job_id, item.org_id]);
    if (!job) return res.status(404).json({ error: 'The contact behind this item no longer exists' });
    const { action, note } = req.body;
    const used = await db.q1(`SELECT SUM(-delta) AS n FROM followup_ledger WHERE job_id = ? AND reason = 'usage'`, [job.id]);
    const most = authorisedUnits(job, used?.n);
    if (action === 'charge') {
      if (!req.body.units) return res.status(422).json({ error: 'Say how many units this contact used' });
      if (req.body.units > most) return res.status(422).json({ error: `At most ${most} unit${most === 1 ? '' : 's'} can be charged for this contact (its authorised maximum)` });
    }
    const before = { status: item.status, kind: item.kind, job_status: job.status, units_charged: Number(job.units) || 0, units_held: Number(job.units_held) || 0 };
    const by = req.user.sub;
    if (!(await resolveItem(db, job.id, { status: action === 'charge' ? 'resolved' : 'written_off', resolution: `founder:${action}`, by, event: { type: `founder_${action}`, units: req.body.units ?? null, note } }))) {
      return res.status(409).json({ error: 'This item was settled meanwhile' });
    }
    let charged = 0;
    try {
      // A call back still waiting on this call goes to the gym's staff: never placed again automatically.
      await handCallbackToStaff(db, job.id, { by, note: 'Barbell settled this automated call by hand after reconciliation. Please call the member yourself if they still need it.' });
      if (action === 'charge') {
        const book = await getPriceBook(db);
        const unitCost = unitCosts(book)[job.unit] || 0;
        const fresh = await db.q1('SELECT * FROM followup_jobs WHERE id = ?', [job.id]);
        const label = `Charged by Barbell after reconciliation: ${note}`.slice(0, 200);
        if (Number(fresh.units_held) > 0) {
          charged = await settleJob(db, fresh, { used: req.body.units, cost: req.body.units * unitCost, provider: fresh.provider, providerRef: fresh.provider_ref, pricingVersion: book.version });
        } else {
          const late = await settleLate(db, fresh, { used: req.body.units, cost: req.body.units * unitCost, provider: fresh.provider, providerRef: fresh.provider_ref, pricingVersion: book.version, note: label });
          if (late !== null) charged = late;
          else {
            // Already charged something (a minimum, a message refunded at the
            // window): only the difference, as one adjustment.
            const now2 = await db.q1('SELECT units FROM followup_jobs WHERE id = ?', [job.id]);
            const extra = req.body.units - (Number(now2?.units) || 0);
            if (extra > 0) {
              const adj = await chargeAdjustment(db, fresh, extra, { note: label, cost: extra * unitCost, pricingVersion: book.version });
              if (adj === null) throw Object.assign(new Error('This contact already has an adjustment; change it with a gym adjustment instead'), { status: 409 });
              charged = adj;
            }
          }
        }
        // Charged means it happened: a call connected, a message went out.
        const status = ['call', 'agent'].includes(job.channel)
          ? (['dialing', 'answered', 'failed'].includes(job.status) ? 'completed' : job.status)
          : (['dialing', 'failed'].includes(job.status) ? 'sent' : job.status);
        await db.run('UPDATE followup_jobs SET status = ?, error = ?, ended_at = COALESCE(ended_at, ?), updated_at = ? WHERE id = ?', [status, label.slice(0, 300), now(), now(), job.id]);
      } else {
        const fresh = await db.q1('SELECT * FROM followup_jobs WHERE id = ?', [job.id]);
        if (Number(fresh.units_held) > 0) await settleJob(db, fresh, { used: 0 });
        else if (!['call', 'agent'].includes(fresh.channel) && Number(fresh.units) > 0 && !['sent', 'delivered', 'read'].includes(fresh.status)) await refundJob(db, fresh, 'Written off by Barbell after reconciliation');
        const label = `Written off by Barbell after reconciliation: ${note}`.slice(0, 300);
        await db.run('UPDATE followup_jobs SET status = ?, error = ?, ended_at = COALESCE(ended_at, ?), updated_at = ? WHERE id = ?',
          [['dialing', 'answered'].includes(job.status) ? 'failed' : job.status, label, now(), now(), job.id]);
      }
    } catch (e) {
      await restoreItem(db, job.id, { type: 'founder_action_failed', detail: String(e.message).slice(0, 200) });
      return res.status(e.status || 500).json({ error: e.status ? e.message : 'Could not settle this item; it is open again. Check its ledger before retrying.' });
    }
    await writeAuditLog(db, req, {
      action: action === 'charge' ? 'ai_comms_reconciliation_charge' : 'ai_comms_reconciliation_write_off', entityType: 'followup_reconciliations', entityId: item.id,
      before, after: { org_id: item.org_id, job_id: job.id, action, units: req.body.units ?? null, charged, note },
    });
    res.json({ item: await itemFor(db, job.id), charged });
  }));

  /*
   * Resume a provider paused for every gym -- after fixing refused
   * credentials, or to end an outage's cooldown early. `target` is a
   * provider ("exotel": every service) or one service ("exotel:call").
   */
  r.post('/providers/:target/reset', wrap(async (req, res) => {
    const target = String(req.params.target);
    const [provider, service] = target.split(':');
    if (!SERVICES[provider] || (service !== undefined && !SERVICES[provider].includes(service))) return res.status(404).json({ error: 'Unknown provider service' });
    const before = (await listHealth(db)).filter((h) => h.provider === provider && (!service || h.service === target));
    const reset = await resetProvider(db, target, { by: req.user.sub });
    await writeAuditLog(db, req, {
      action: 'ai_comms_provider_reset', entityType: 'followup_provider_health', entityId: target,
      before: before.map((h) => ({ service: h.service, state: h.state, reason: h.reason, failures: h.failures })), after: { state: 'healthy', services: reset },
    });
    res.json({ providers: await listHealth(db) });
  }));

  return r;
}
