// ============================================================
// /api/manager/onboarding -- bringing a gym's EXISTING members onto Barbell.
//
// Mounted by routes/manager.js AFTER its sign-in and portal gates, so every
// route here already knows: a signed-in owner or active manager of THIS gym
// (req.orgId, from the verified token -- never the request), and their
// permissions (req.portal). On PostgreSQL reads and writes run inside
// db.tx() with that org, so row-level security backs up every org filter.
//
//   imports    upload a CSV/Excel file or type rows, map columns, preview
//              every problem, import in short chunks, download what failed
//   invites    send/resend by email, SMS (when configured), WhatsApp, a
//              copyable link or a QR code -- one member or many
//   summary    how many members are already on Barbell, how many are not,
//              pending and expired invitations; list and filter by status
// ============================================================
import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../validate.js';
import { rateLimit } from '../rateLimit.js';
import { readSheet, SheetError, csvLine } from '../services/onboarding/sheet.js';
import { FIELDS, FIELD_KEYS, suggestMapping } from '../services/onboarding/normalize.js';
import { createBatch, validateBatch, importChunk, retryFailed, batchCounts, fixRow } from '../services/onboarding/importEngine.js';
import {
  issueMemberInvite, sendMemberInviteEmail, inviteMessage, onboardingStatus, ONBOARDING_STATUSES, CHANNELS,
} from '../services/onboarding/memberInvites.js';
import { audit } from '../services/manager/audit.js';
import { connectorConnections } from '../services/access/identity.js';
import { computeSetup, saveStep, STEP_KEYS } from '../services/onboarding/setup.js';
import { now } from '../ids.js';

const parse = (s, f) => { try { return s ? JSON.parse(s) : f; } catch { return f; } };
const waDigits = (phone) => {
  const d = String(phone || '').replace(/\D/g, '');
  if (d.length === 10) return `91${d}`;
  return d;
};

/** SMS is offered only when a provider is actually configured. Barbell has
 *  no SMS sender on this branch, so this is honest: "not configured". */
export const smsConfigured = () => false;

export default function memberOnboardingRoutes(db, { can, scoped, write, actorOf, today }) {
  const r = Router();
  const importLimit = rateLimit({ windowMs: 60_000, max: 120, keyFn: (req) => `imp:${req.user?.sub || 'anon'}` });
  const inviteLimit = rateLimit({ windowMs: 60_000, max: 30, keyFn: (req) => `minv:${req.user?.sub || 'anon'}` });

  /* ───────────────────────── imports ───────────────────────── */

  r.get('/fields', can('members.import'), async (req, res) => {
    const connections = await scoped(req, (q) => connectorConnections(q, req.orgId));
    res.json({
      fields: FIELDS.map(({ key, label }) => ({ key, label })), smsConfigured: smsConfigured(),
      // Where the Employee No. column can go. Names only.
      hikvisionConnections: connections.map((c) => ({ id: c.id, name: c.display_name })),
    });
  });

  r.get('/imports/template.csv', can('members.import'), (req, res) => {
    const head = ['Name', 'Phone', 'Email', 'Gender', 'Date of birth', 'Plan', 'Start date', 'Expiry date', 'Membership fee', 'Amount paid', 'Payment date', 'Payment method', 'Trainer', 'Emergency contact name', 'Emergency contact phone', 'Notes', 'Hikvision Employee No.'];
    const sample = ['Riya Sharma', '9876543210', 'riya@example.com', 'Female', '14/02/1995', 'Quarterly', '01/11/2026', '31/01/2027', '3000', '3000', '01/11/2026', 'UPI', '', 'Amit Sharma', '9876500000', '', '1001'];
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', 'attachment; filename="barbell-member-import-template.csv"');
    res.send(`﻿${csvLine(head)}\r\n${csvLine(sample)}\r\n`);
  });

  r.post('/imports/upload', importLimit, can('members.import'), validate(z.object({
    fileName: z.string().trim().min(1).max(200),
    contentBase64: z.string().min(4).max(7_200_000),
  })), async (req, res) => {
    const buf = Buffer.from(req.body.contentBase64, 'base64');
    let sheet;
    try { sheet = readSheet(buf, req.body.fileName); } catch (e) {
      if (e instanceof SheetError) return res.status(422).json({ error: e.message });
      throw e;
    }
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    // The same file again: allowed (duplicates are skipped row by row), but said.
    const earlier = await scoped(req, (q) => q.q1(
      `SELECT id, created_at, status FROM member_import_batches WHERE org_id = ? AND file_sha256 = ? AND status = 'IMPORTED' ORDER BY created_at DESC LIMIT 1`,
      [req.orgId, sha256]));
    const batchId = await createBatch(db, { orgId: req.orgId, source: 'file', fileName: req.body.fileName, sha256, headers: sheet.headers, rows: sheet.rows, createdBy: req.user.sub });
    await audit(db, { orgId: req.orgId, actor: actorOf(req), action: 'members.import_uploaded', entityType: 'import', entityId: batchId, ip: req.ip,
      after: { fileName: req.body.fileName, rows: sheet.rows.length } }).catch(() => {});
    res.status(201).json({
      batchId, headers: sheet.headers, totalRows: sheet.rows.length, sample: sheet.rows.slice(0, 5),
      suggestedMapping: suggestMapping(sheet.headers),
      alreadyImported: earlier ? { batchId: earlier.id, at: earlier.created_at } : null,
    });
  });

  const manualRow = z.object(Object.fromEntries(FIELDS.map((f) => [f.key, z.string().max(500).optional().nullable()])));
  r.post('/imports/manual', importLimit, can('members.import'), validate(z.object({ rows: z.array(manualRow).min(1).max(500) })), async (req, res) => {
    const keys = FIELDS.map((f) => f.key);
    const rows = req.body.rows
      .map((row) => keys.map((k) => String(row[k] ?? '').trim().slice(0, 500)))
      .filter((cells) => cells.some((c) => c));
    if (!rows.length) return res.status(422).json({ error: 'Fill in at least one member.' });
    const batchId = await createBatch(db, { orgId: req.orgId, source: 'manual', fileName: 'Typed in', headers: keys, rows, createdBy: req.user.sub });
    res.status(201).json({ batchId, headers: keys, totalRows: rows.length, suggestedMapping: Object.fromEntries(keys.map((k) => [k, k])) });
  });

  r.get('/imports', can('members.import'), async (req, res) => {
    const rows = await scoped(req, (q) => q.q(
      `SELECT b.id, b.source, b.file_name, b.status, b.total_rows, b.created_at, b.committed_at, u.name AS created_by_name
         FROM member_import_batches b LEFT JOIN users u ON u.id = b.created_by
        WHERE b.org_id = ? ORDER BY b.created_at DESC LIMIT 50`, [req.orgId]));
    res.json({ imports: rows.map((b) => ({ id: b.id, source: b.source, fileName: b.file_name, status: b.status, totalRows: Number(b.total_rows), createdAt: b.created_at, importedAt: b.committed_at, by: b.created_by_name || null })) });
  });

  const rowOut = (x) => {
    const d = parse(x.data_json, null);
    return {
      row: Number(x.row_number), status: x.status, issues: parse(x.issues_json, []), memberId: x.client_id || null,
      raw: parse(x.raw_json, []),
      member: d ? { name: d.name, phone: d.phone, email: d.email, plan: d.planName, start: d.membership?.start || null, end: d.membership?.end || null, expired: !!d.membership?.expired, paid: d.payment?.amount ?? null, employeeNo: d.employeeNo || null } : null,
    };
  };

  r.get('/imports/:id', can('members.import'), async (req, res) => {
    const status = String(req.query.status || '');
    const pageSize = Math.min(200, Math.max(1, parseInt(req.query.pageSize, 10) || 50));
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const out = await scoped(req, async (q) => {
      const b = await q.q1('SELECT * FROM member_import_batches WHERE id = ? AND org_id = ?', [req.params.id, req.orgId]);
      if (!b) return null;
      const statuses = status === 'PROBLEMS' ? ['ERROR', 'DUPLICATE', 'EXISTING', 'FAILED', 'WARNING'] : status ? [status] : null;
      const where = statuses ? `AND status IN (${statuses.map(() => '?').join(',')})` : '';
      const params = [req.params.id, req.orgId, ...(statuses || [])];
      const [rows, total] = await Promise.all([
        q.q(`SELECT * FROM member_import_rows WHERE batch_id = ? AND org_id = ? ${where} ORDER BY row_number LIMIT ? OFFSET ?`, [...params, pageSize, (page - 1) * pageSize]),
        q.q1(`SELECT COUNT(*) AS n FROM member_import_rows WHERE batch_id = ? AND org_id = ? ${where}`, params),
      ]);
      return { b, rows, total: Number(total?.n || 0), byStatus: await batchCounts(q, req.orgId, req.params.id) };
    });
    if (!out) return res.status(404).json({ error: 'Import not found' });
    const { b } = out;
    res.json({
      batch: { id: b.id, source: b.source, fileName: b.file_name, status: b.status, totalRows: Number(b.total_rows), headers: parse(b.headers_json, []), mapping: parse(b.mapping_json, null), options: parse(b.options_json, {}), counts: parse(b.counts_json, null), createdAt: b.created_at, importedAt: b.committed_at },
      byStatus: out.byStatus,
      rows: out.rows.map(rowOut), total: out.total, page, pageSize,
    });
  });

  r.post('/imports/:id/validate', importLimit, can('members.import'), validate(z.object({
    mapping: z.record(z.string(), z.string().max(200)),
    options: z.object({
      defaultPlanId: z.string().max(60).optional().nullable(),
      allowSharedPhones: z.boolean().optional().default(false),
      dateOrder: z.enum(['DMY', 'MDY', 'AUTO']).optional().default('AUTO'),
      accessProviderId: z.string().max(60).optional().nullable(),
    }).optional().default({}),
  })), async (req, res) => {
    const mapping = Object.fromEntries(Object.entries(req.body.mapping).filter(([k, v]) => FIELD_KEYS.has(k) && v));
    if (!mapping.name && !mapping.firstName) return res.status(422).json({ error: 'Choose which column has the member\'s name.' });
    if (!mapping.phone && !mapping.email) return res.status(422).json({ error: 'Choose which column has the phone number (or email).' });
    const out = await validateBatch(db, { orgId: req.orgId, batchId: req.params.id, mapping, options: req.body.options, today: today(req) });
    if (out.error === 'not_found') return res.status(404).json({ error: 'Import not found' });
    if (out.error === 'already_imported') return res.status(409).json({ error: 'This list has already been imported. Upload it again to import it a second time (members already here are skipped).' });
    if (out.error === 'bad_connection') return res.status(422).json({ error: 'That Hikvision connection is no longer connected. Choose another one.' });
    if (out.error === 'choose_connection') return res.status(422).json({ error: 'Choose which Hikvision connection the Employee Nos. belong to.' });
    if (out.error === 'bad_plan') return res.status(422).json({ error: 'Choose a plan from this gym.' });
    res.json(out);
  });

  r.post('/imports/:id/import', importLimit, can('members.import'), validate(z.object({ limit: z.number().int().min(1).max(250).optional() }).optional().default({})), async (req, res) => {
    const out = await importChunk(db, { orgId: req.orgId, batchId: req.params.id, actor: actorOf(req), ip: req.ip, limit: req.body?.limit || 100 });
    if (out.error === 'not_found') return res.status(404).json({ error: 'Import not found' });
    if (out.error === 'not_validated') return res.status(409).json({ error: 'Check the list first (map the columns and preview).' });
    res.json(out);
  });

  // Correct one problem row on screen (same checks as the whole file).
  r.put('/imports/:id/rows/:row', importLimit, can('members.import'), validate(z.object({
    cells: z.array(z.string().max(500)).max(60),
  })), async (req, res) => {
    const rowNumber = parseInt(req.params.row, 10);
    if (!Number.isInteger(rowNumber) || rowNumber < 1) return res.status(404).json({ error: 'Row not found' });
    const out = await fixRow(db, { orgId: req.orgId, batchId: req.params.id, rowNumber, raw: req.body.cells, today: today(req), actor: actorOf(req), ip: req.ip });
    if (out.error === 'not_found' || out.error === 'row_not_found') return res.status(404).json({ error: out.error === 'not_found' ? 'Import not found' : 'Row not found' });
    if (out.error === 'not_validated') return res.status(409).json({ error: 'Check the list first (map the columns and preview).' });
    if (out.error === 'not_fixable') return res.status(409).json({ error: 'This row is already a member (edit them from Members), or has nothing to fix.' });
    res.json(out);
  });

  r.post('/imports/:id/retry', importLimit, can('members.import'), async (req, res) => {
    const n = await retryFailed(db, { orgId: req.orgId, batchId: req.params.id });
    res.json({ retrying: n });
  });

  r.get('/imports/:id/errors.csv', can('members.import'), async (req, res) => {
    const out = await scoped(req, async (q) => {
      const b = await q.q1('SELECT * FROM member_import_batches WHERE id = ? AND org_id = ?', [req.params.id, req.orgId]);
      if (!b) return null;
      const rows = await q.q(`SELECT * FROM member_import_rows WHERE batch_id = ? AND org_id = ? AND status IN ('ERROR','DUPLICATE','EXISTING','FAILED','WARNING') ORDER BY row_number`, [req.params.id, req.orgId]);
      return { b, rows };
    });
    if (!out) return res.status(404).json({ error: 'Import not found' });
    const headers = parse(out.b.headers_json, []);
    const label = { ERROR: 'Not imported - fix and re-upload', DUPLICATE: 'Not imported - duplicate in file', EXISTING: 'Not imported - already a member', FAILED: 'Not imported - retry', WARNING: 'Imported with a note' };
    const lines = [csvLine(['Row', 'Result', 'Problems', ...headers])];
    for (const x of out.rows) {
      const issues = parse(x.issues_json, []).map((i) => i.message).join(' | ');
      const result = x.status === 'WARNING' && !x.client_id ? 'Ready - with a note' : label[x.status];
      lines.push(csvLine([x.row_number, result, issues, ...parse(x.raw_json, [])]));
    }
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', `attachment; filename="import-problems-${req.params.id}.csv"`);
    res.setHeader('cache-control', 'no-store');
    res.send(`﻿${lines.join('\r\n')}\r\n`);
  });

  /* ───────────────────────── who is on Barbell ───────────────────────── */

  async function onboardingRows(q, req) {
    const [members, invites, legacy] = await Promise.all([
      q.q(`SELECT c.id, c.user_id, c.created_at, c.import_row_id, c.onboarding_declined_at, c.status AS client_status,
                  COALESCE(u.name, c.display_name) AS name, COALESCE(u.phone, c.phone) AS phone, COALESCE(u.email, c.email) AS email,
                  u.email_verified, u.terms_accepted_at, c.registered_by, u.active AS user_active
             FROM clients c LEFT JOIN users u ON u.id = c.user_id WHERE c.org_id = ?`, [req.orgId]),
      q.q('SELECT client_id, status, channel, expires_at, opened_at, code_requested_at, created_at, consumed_at FROM member_invites WHERE org_id = ? ORDER BY created_at', [req.orgId]),
      q.q(`SELECT user_id, status, expires_at, created_at FROM account_invites WHERE org_id = ? AND kind = 'MEMBER' ORDER BY created_at`, [req.orgId]),
    ]);
    const lastInvite = new Map();
    for (const i of invites) lastInvite.set(i.client_id, i);
    const lastLegacy = new Map();
    for (const i of legacy) lastLegacy.set(i.user_id, i);
    const t = now();
    return members.map((m) => {
      const invite = lastInvite.get(m.id) || null;
      const status = onboardingStatus({
        // The member's own account: the same rule as the member page's email
        // lock -- a verified address, terms accepted at their first sign-in,
        // or an account they made themselves (accounts from before sign-up
        // codes existed are not "verified" but are theirs all the same).
        hasUser: !!m.user_id, verified: !!(Number(m.email_verified) || m.terms_accepted_at || !m.registered_by), declinedAt: m.onboarding_declined_at,
        invite, legacyInvite: m.user_id ? lastLegacy.get(m.user_id) : null,
      }, t);
      return {
        id: m.id, name: m.name, phone: m.phone, email: m.email, imported: !!m.import_row_id, registeredAt: m.created_at,
        deactivated: m.user_id ? Number(m.user_active) === 0 : m.client_status === 'INACTIVE',
        onboarding: status,
        invite: invite ? { channel: invite.channel, status: invite.status, sentAt: invite.created_at, expiresAt: invite.expires_at, openedAt: invite.opened_at || null } : null,
        canInvite: !m.user_id,
      };
    });
  }

  const summarise = (rows) => {
    const by = Object.fromEntries(ONBOARDING_STATUSES.map((s) => [s, 0]));
    for (const r of rows) by[r.onboarding] += 1;
    return {
      total: rows.length,
      onBarbell: by.ACTIVE,
      notOnBarbell: rows.length - by.ACTIVE,
      invitationsPending: by.INVITATION_SENT + by.PENDING_VERIFICATION,
      invitationsExpired: by.INVITATION_EXPIRED,
      neverInvited: by.IMPORTED,
      declined: by.DECLINED,
      byStatus: by,
    };
  };

  r.get('/summary', can('members.view'), async (req, res) => {
    const rows = await scoped(req, (q) => onboardingRows(q, req));
    res.json({ ...summarise(rows), smsConfigured: smsConfigured() });
  });

  r.get('/members', can('members.view'), async (req, res) => {
    let rows = await scoped(req, (q) => onboardingRows(q, req));
    const counts = summarise(rows);
    const status = String(req.query.status || '');
    if (status === 'NOT_ON_BARBELL') rows = rows.filter((x) => x.onboarding !== 'ACTIVE');
    else if (status === 'PENDING') rows = rows.filter((x) => x.onboarding === 'INVITATION_SENT' || x.onboarding === 'PENDING_VERIFICATION');
    else if (ONBOARDING_STATUSES.includes(status)) rows = rows.filter((x) => x.onboarding === status);
    const text = String(req.query.q || '').trim().toLowerCase();
    const digits = text.replace(/\D/g, '');
    if (text) rows = rows.filter((m) => (m.name || '').toLowerCase().includes(text) || (m.email || '').toLowerCase().includes(text) || (digits.length >= 3 && String(m.phone || '').replace(/\D/g, '').includes(digits)));
    rows.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
    const pageSize = Math.min(200, Math.max(1, parseInt(req.query.pageSize, 10) || 50));
    const pages = Math.max(1, Math.ceil(rows.length / pageSize));
    const page = Math.min(pages, Math.max(1, parseInt(req.query.page, 10) || 1));
    res.json({ members: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, page, pages, pageSize, counts });
  });

  r.get('/members/:id/invites', can('members.view'), async (req, res) => {
    const out = await scoped(req, async (q) => {
      const c = await q.q1('SELECT id FROM clients WHERE id = ? AND org_id = ?', [req.params.id, req.orgId]);
      if (!c) return null;
      return q.q(`SELECT i.channel, i.purpose, i.sent_to, i.delivered, i.status, i.expires_at, i.opened_at, i.code_requested_at, i.consumed_at, i.created_at, u.name AS by_name
                    FROM member_invites i LEFT JOIN users u ON u.id = i.created_by WHERE i.client_id = ? AND i.org_id = ? ORDER BY i.created_at DESC LIMIT 20`, [req.params.id, req.orgId]);
    });
    if (!out) return res.status(404).json({ error: 'Member not found' });
    res.json({ invites: out.map((i) => ({ channel: i.channel, purpose: i.purpose || 'claim', sentTo: i.sent_to, delivered: !!Number(i.delivered), status: i.status, expired: i.status === 'AVAILABLE' && i.expires_at < now(), expiresAt: i.expires_at, openedAt: i.opened_at, codeRequestedAt: i.code_requested_at, claimedAt: i.status === 'CONSUMED' ? i.consumed_at : null, declinedAt: i.status === 'DECLINED' ? i.consumed_at : null, sentAt: i.created_at, by: i.by_name || null })) });
  });

  /* ───────────────────────── invitations ─────────────────────────
     channel email     sent now (needs an email on file and a real provider)
     channel sms       refused honestly unless an SMS provider is configured
     channel whatsapp  returns a wa.me link with the message typed -- the
                       desk presses send on their own phone
     channel link/qr   returns the link to copy or show as a QR code
     Each call makes a NEW link (older ones stop working): links are stored
     only as hashes, so an old one can never be shown again. */
  r.post('/invites', inviteLimit, can('members.edit', 'members.create'), validate(z.object({
    memberIds: z.array(z.string().min(1).max(60)).min(1).max(200),
    channel: z.enum(CHANNELS),
    // 'link': "Link Existing Barbell Account" on the member's page. Staff
    // only choose how the invitation travels (to the contact the gym has);
    // they never choose an account: the account holder signs in and accepts.
    purpose: z.enum(['claim', 'link']).optional().default('claim'),
  })), async (req, res) => {
    const { channel, purpose } = req.body;
    if (channel === 'sms' && !smsConfigured()) {
      return res.status(422).json({ error: 'SMS is not set up for this gym yet. Use email, WhatsApp or a link instead.', code: 'sms_not_configured' });
    }
    const ids = [...new Set(req.body.memberIds)];
    const members = await scoped(req, (q) => q.q(
      `SELECT c.id, c.user_id, c.display_name, c.phone, c.email, c.status FROM clients c WHERE c.org_id = ? AND c.id IN (${ids.map(() => '?').join(',')})`,
      [req.orgId, ...ids]));
    const org = await db.q1('SELECT name FROM organizations WHERE id = ?', [req.orgId]);
    const gymName = org?.name || 'your gym';
    const found = new Map(members.map((m) => [m.id, m]));
    const results = [];
    for (const memberId of ids) {
      const m = found.get(memberId);
      if (!m) { results.push({ memberId, result: 'skipped', reason: 'Not a member of this gym.' }); continue; }
      const base = { memberId, name: m.display_name, phone: m.phone };
      if (m.user_id) { results.push({ ...base, result: 'skipped', reason: 'Already on Barbell.' }); continue; }
      if (channel === 'email' && !m.email) { results.push({ ...base, result: 'skipped', reason: 'No email on file. Use WhatsApp or a link.' }); continue; }
      if (channel === 'whatsapp' && String(m.phone || '').replace(/\D/g, '').length < 10) { results.push({ ...base, result: 'skipped', reason: 'No phone number on file.' }); continue; }
      const sentTo = channel === 'email' ? m.email : channel === 'whatsapp' ? m.phone : null;
      const inv = await write(req, (tx) => issueMemberInvite(tx, { orgId: req.orgId, clientId: m.id, channel, sentTo, createdBy: req.user.sub, purpose }));
      const text = inviteMessage({ name: m.display_name, gymName, link: inv.link, purpose });
      if (channel === 'email') {
        const sent = await sendMemberInviteEmail({ to: m.email, name: m.display_name, gymName, link: inv.link, purpose });
        if (sent.delivered) await db.run('UPDATE member_invites SET delivered = 1 WHERE id = ?', [inv.id]);
        results.push({ ...base, result: sent.delivered ? 'sent' : 'not_sent', expiresAt: inv.expiresAt,
          reason: sent.delivered ? null : sent.provider === 'mock' ? 'Email is not configured on this server, so nothing was sent. Use WhatsApp or copy the link.' : (sent.error || 'The email could not be sent.'),
          // A link the desk can still share when the email did not go out.
          link: sent.delivered ? undefined : inv.link });
      } else {
        results.push({ ...base, result: 'link', link: inv.link, message: text, expiresAt: inv.expiresAt,
          whatsappUrl: channel === 'whatsapp' ? `https://wa.me/${waDigits(m.phone)}?text=${encodeURIComponent(text)}` : undefined });
      }
      await audit(db, { orgId: req.orgId, actor: actorOf(req), action: purpose === 'link' ? 'member.link_invite_created' : 'member.invite_created', entityType: 'member', entityId: m.id, ip: req.ip,
        after: { channel, purpose, delivered: results[results.length - 1].result === 'sent' } }).catch(() => {});
    }
    const tally = (k) => results.filter((x) => x.result === k).length;
    res.json({ results, sent: tally('sent'), links: tally('link'), notSent: tally('not_sent'), skipped: tally('skipped') });
  });

  /* ───────────────────────── set-up checklist ───────────────────────── */
  r.get('/setup', can('dashboard.view'), async (req, res) => {
    res.json(await scoped(req, (q) => computeSetup(q, req.orgId)));
  });

  r.put('/setup/:step', importLimit, validate(z.object({ state: z.enum(['DONE', 'SKIPPED', 'TODO']) })), async (req, res) => {
    if (req.portal.role !== 'GYM_OWNER') return res.status(403).json({ error: 'Only the gym owner can change the set-up checklist.' });
    const step = req.params.step;
    if (!STEP_KEYS.has(step)) return res.status(404).json({ error: 'No such step' });
    const before = await scoped(req, (q) => computeSetup(q, req.orgId));
    if (step === 'launch' && req.body.state === 'DONE' && !before.canLaunch) {
      const names = before.steps.filter((s) => before.blocking.includes(s.key)).map((s) => s.title.toLowerCase());
      return res.status(422).json({ error: `Finish ${names.join(' and ')} before launching.`, blocking: before.blocking });
    }
    const req0 = before.steps.find((s) => s.key === step);
    if (req.body.state === 'SKIPPED' && req0.required) return res.status(422).json({ error: 'This step is needed to run the front desk and cannot be skipped.' });
    await write(req, async (tx) => {
      await saveStep(tx, { orgId: req.orgId, step, state: req.body.state, userId: req.user.sub });
      await audit(tx, { orgId: req.orgId, actor: actorOf(req), action: step === 'launch' ? 'gym.launched' : 'setup.step_updated', entityType: 'setup', entityId: step, after: { state: req.body.state }, ip: req.ip });
    });
    res.json(await scoped(req, (q) => computeSetup(q, req.orgId)));
  });

  return r;
}
