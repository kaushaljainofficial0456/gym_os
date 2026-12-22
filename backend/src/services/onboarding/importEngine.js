// ============================================================
// IMPORTING A GYM'S EXISTING MEMBERS -- upload, check, import.
//
//   createBatch   stores the uploaded rows as they are (nothing created yet)
//   validateBatch applies the column mapping, checks every row, finds
//                 duplicates in the file and against the gym's members,
//                 and records each row's status and problems
//   importChunk   creates members for up to `limit` ready rows and reports
//                 progress; the screen calls it until nothing is left, so a
//                 300- or 3,000-row import is many short requests, never one
//                 long one that a serverless platform times out
//
// SAFE TO RETRY. Each row is imported in its own transaction and records
// the member it became (member_import_rows.client_id, and
// clients.import_row_id under a UNIQUE index). A row that already became a
// member is never imported again, so pressing "Import" again after a
// failure -- or two people pressing it at once -- cannot create a member
// twice. Duplicates against existing members are checked again inside each
// row's transaction, not only at preview time.
//
// NO LOGIN ACCOUNTS. An imported member is a clients row with no users row
// (see scripts/lib/memberOnboardingSchema.js). No password, no unverified
// account, no email squatted: the person claims the record later.
// ============================================================
import { id, now } from '../../ids.js';
import { normalizeRow, detectDateOrder, FIELD_KEYS } from './normalize.js';
import { toPaise, toRupees, planDuration, paymentStateFor, legacyPaymentStatus } from '../manager/memberships.js';
import { audit } from '../manager/audit.js';
import { terminalConnections, mapOnTerminal, takenNumbers } from '../access/identity.js';

const CHUNK = 200;
const parse = (s, fallback) => { try { return s ? JSON.parse(s) : fallback; } catch { return fallback; } };
const last10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);

export async function createBatch(db, { orgId, source, fileName, sha256, headers, rows, createdBy }) {
  const batchId = id('mib');
  const ts = now();
  await db.tx(async (tx) => {
    await tx.run(
      `INSERT INTO member_import_batches (id, org_id, source, file_name, file_sha256, status, headers_json, total_rows, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'UPLOADED', ?, ?, ?, ?, ?)`,
      [batchId, orgId, source, fileName || null, sha256 || null, JSON.stringify(headers), rows.length, createdBy, ts, ts]);
    for (let i = 0; i < rows.length; i += CHUNK) {
      const part = rows.slice(i, i + CHUNK);
      const values = part.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ');
      const params = part.flatMap((r, k) => [id('mir'), batchId, orgId, i + k + 2, JSON.stringify(r), 'PENDING', ts]);
      await tx.run(`INSERT INTO member_import_rows (id, batch_id, org_id, row_number, raw_json, status, updated_at) VALUES ${values}`, params);
    }
  }, { orgId });
  return batchId;
}

/** The gym's members as the duplicate check sees them: phone keys and emails,
 *  whether the person has a Barbell account yet or not. */
async function existingMembers(q, orgId) {
  const rows = await q.q(
    `SELECT c.id, COALESCE(u.name, c.display_name) AS name, COALESCE(u.phone, c.phone) AS phone, COALESCE(u.email, c.email) AS email
       FROM clients c LEFT JOIN users u ON u.id = c.user_id WHERE c.org_id = ?`, [orgId]);
  const byPhone = new Map();
  const byEmail = new Map();
  for (const r of rows) {
    const k = last10(r.phone);
    if (k.length === 10 && !byPhone.has(k)) byPhone.set(k, r);
    if (r.email) byEmail.set(String(r.email).toLowerCase(), r);
  }
  return { byPhone, byEmail };
}

async function gymContext(q, orgId) {
  const [plans, trainers] = await Promise.all([
    q.q(`SELECT * FROM packages WHERE org_id = ? AND LOWER(COALESCE(status, 'active')) <> 'archived'`, [orgId]),
    q.q(`SELECT id, name, email FROM users WHERE org_id = ? AND role = 'TRAINER' AND active = 1`, [orgId]),
  ]);
  return {
    plans: plans.map((p) => { const d = planDuration(p); return { id: p.id, name: p.name, price: Number(p.amount) || 0, durationCount: d.count, durationUnit: d.unit }; }),
    trainers,
  };
}

/**
 * Which connection the list's Employee Nos. belong to: the one chosen, or
 * the gym's only one. None yet is fine: the numbers stay on the rows and are
 * mapped once a terminal is connected (Access > Members).
 */
async function employeeNoConnection(q, orgId, chosenId) {
  const all = await terminalConnections(q, orgId);
  if (chosenId) return { provider: all.find((p) => p.id === chosenId) || null, bad: !all.some((p) => p.id === chosenId) };
  if (all.length > 1) return { provider: null, choose: true };
  return { provider: all[0] || null };
}

/** Problems with one row's Employee No.: two people cannot share a number.
 *  `seen` Map(number -> row number) in this list; `taken` Map(number -> name)
 *  already on the connection. */
function employeeNoIssue(data, seen, taken) {
  if (!data.employeeNo) return null;
  if (taken.has(data.employeeNo)) return { level: 'error', field: 'employeeNo', message: `Employee No. ${data.employeeNo} already belongs to ${taken.get(data.employeeNo)} on this connection. Correct it, or clear it and map them later.` };
  if (seen.has(data.employeeNo)) return { level: 'error', field: 'employeeNo', message: `Same Employee No. as row ${seen.get(data.employeeNo)}. Each person has their own number on the terminal.` };
  return null;
}

/**
 * Check every row of a batch against a column mapping.
 *   mapping  { field: header }   (validated by the route)
 *   options  { defaultPlanId, allowSharedPhones, dateOrder, accessProviderId }
 * Returns { counts, dateOrder }.
 */
export async function validateBatch(db, { orgId, batchId, mapping, options = {}, today }) {
  const batch = await db.q1('SELECT * FROM member_import_batches WHERE id = ? AND org_id = ?', [batchId, orgId]);
  if (!batch) return { error: 'not_found' };
  if (batch.status === 'IMPORTING' || batch.status === 'IMPORTED') return { error: 'already_imported' };
  const headers = parse(batch.headers_json, []);
  const idx = Object.fromEntries(Object.entries(mapping).filter(([f, h]) => FIELD_KEYS.has(f) && headers.includes(h)).map(([f, h]) => [f, headers.indexOf(h)]));
  const rows = await db.q('SELECT id, row_number, raw_json FROM member_import_rows WHERE batch_id = ? AND org_id = ? ORDER BY row_number', [batchId, orgId]);
  const ctx = await gymContext(db, orgId);
  if (options.defaultPlanId && !ctx.plans.some((p) => p.id === options.defaultPlanId)) return { error: 'bad_plan' };
  let provider = null;
  // Asked only when the list really has numbers (typed-in lists always have the column).
  if (idx.employeeNo != null && rows.some((r) => String(parse(r.raw_json, [])[idx.employeeNo] ?? '').trim())) {
    const c = await employeeNoConnection(db, orgId, options.accessProviderId);
    if (c.bad) return { error: 'bad_connection' };
    if (c.choose) return { error: 'choose_connection' };
    provider = c.provider;
  }
  options = { ...options, accessProviderId: provider?.id || null };
  const taken = provider ? await takenNumbers(db, { orgId, provider }) : new Map();
  const seenNo = new Map();

  // Day-first or month-first, decided from all the date columns together.
  const dateCells = [];
  for (const r of rows) {
    const raw = parse(r.raw_json, []);
    for (const f of ['startDate', 'endDate', 'joinedDate', 'dateOfBirth', 'paymentDate']) if (idx[f] != null) dateCells.push(raw[idx[f]]);
  }
  const dateOrder = options.dateOrder === 'DMY' || options.dateOrder === 'MDY' ? options.dateOrder : detectDateOrder(dateCells);

  const existing = await existingMembers(db, orgId);
  const seenPhone = new Map();
  const seenEmail = new Map();
  const out = [];
  for (const r of rows) {
    const raw = parse(r.raw_json, []);
    const cells = Object.fromEntries(Object.entries(idx).map(([f, i]) => [f, raw[i]]));
    const { data, issues } = normalizeRow(cells, { ...ctx, today, dateOrder, defaultPlanId: options.defaultPlanId || null, hasPaidColumn: idx.amountPaid != null });
    let status = issues.some((x) => x.level === 'error') ? 'ERROR' : issues.length ? 'WARNING' : 'READY';
    if (status !== 'ERROR') {
      // Already a member of this gym (by phone or email): never touched.
      const hit = (data.phoneKey && existing.byPhone.get(data.phoneKey)) || (data.email && existing.byEmail.get(data.email));
      if (hit) {
        status = 'EXISTING';
        issues.push({ level: 'error', field: hit.email && data.email === String(hit.email).toLowerCase() ? 'email' : 'phone', message: `Already a member here: ${hit.name}. Left unchanged.` });
      } else {
        const dupEmail = data.email && seenEmail.get(data.email);
        const dupPhone = data.phoneKey && seenPhone.get(data.phoneKey);
        const sameName = dupPhone && dupPhone.name.toLowerCase() === data.name.toLowerCase();
        if (dupEmail) {
          status = 'DUPLICATE';
          issues.push({ level: 'error', field: 'email', message: `Same email as row ${dupEmail.row}. Only the first is imported.` });
        } else if (dupPhone && (sameName || !options.allowSharedPhones)) {
          status = 'DUPLICATE';
          issues.push({ level: 'error', field: 'phone', message: sameName
            ? `Same person as row ${dupPhone.row}. Only the first is imported.`
            : `Same phone as row ${dupPhone.row} (${dupPhone.name}). If family members share a phone, tick "Family members share phone numbers".` });
        } else if (dupPhone) {
          issues.push({ level: 'warning', field: 'phone', message: `Shares a phone number with row ${dupPhone.row} (${dupPhone.name}).` });
          status = 'WARNING';
        }
      }
      if (status === 'READY' || status === 'WARNING') {
        const clash = employeeNoIssue(data, seenNo, taken);
        if (clash) { issues.push(clash); status = 'ERROR'; }
      }
      if (status === 'READY' || status === 'WARNING') {
        if (data.employeeNo) seenNo.set(data.employeeNo, r.row_number);
        if (data.phoneKey && !seenPhone.has(data.phoneKey)) seenPhone.set(data.phoneKey, { row: r.row_number, name: data.name });
        if (data.email) seenEmail.set(data.email, { row: r.row_number, name: data.name });
      }
    }
    out.push({ id: r.id, status, data, issues });
  }

  // An email that already has a Barbell account somewhere: imported as a
  // gym record all the same, flagged so the desk knows linking needs the
  // member to sign in with that account.
  const emails = [...new Set(out.filter((o) => o.data.email && (o.status === 'READY' || o.status === 'WARNING')).map((o) => o.data.email))];
  const accounts = new Set();
  for (let i = 0; i < emails.length; i += 500) {
    const part = emails.slice(i, i + 500);
    const found = await db.q(`SELECT email FROM users WHERE email IN (${part.map(() => '?').join(',')})`, part);
    for (const f of found) accounts.add(String(f.email).toLowerCase());
  }
  for (const o of out) {
    if (o.data.email && accounts.has(o.data.email) && (o.status === 'READY' || o.status === 'WARNING')) {
      o.data.hasBarbellAccount = true;
      o.issues.push({ level: 'warning', field: 'email', message: 'This email already has a Barbell account. The member is imported as a gym member, but the invite cannot be claimed with that email yet.' });
      o.status = 'WARNING';
    }
  }

  const ts = now();
  await db.tx(async (tx) => {
    for (const o of out) {
      await tx.run('UPDATE member_import_rows SET status = ?, data_json = ?, issues_json = ?, updated_at = ? WHERE id = ? AND org_id = ? AND client_id IS NULL',
        [o.status, JSON.stringify(o.data), JSON.stringify(o.issues), ts, o.id, orgId]);
    }
    const counts = countOf(out.map((o) => o.status), out);
    await tx.run(`UPDATE member_import_batches SET status = 'VALIDATED', mapping_json = ?, options_json = ?, counts_json = ?, updated_at = ? WHERE id = ? AND org_id = ?`,
      [JSON.stringify(mapping), JSON.stringify({ ...options, dateOrder }), JSON.stringify(counts), ts, batchId, orgId]);
  }, { orgId });
  return { counts: countOf(out.map((o) => o.status), out), dateOrder };
}

function countOf(statuses, rows = []) {
  const c = { total: statuses.length, ready: 0, warning: 0, error: 0, duplicate: 0, existing: 0, imported: 0, failed: 0, withMembership: 0, expired: 0, withPayment: 0, noEmail: 0, barbellAccounts: 0, withEmployeeNo: 0 };
  for (const s of statuses) {
    if (s === 'READY') c.ready += 1; else if (s === 'WARNING') c.warning += 1; else if (s === 'ERROR') c.error += 1;
    else if (s === 'DUPLICATE') c.duplicate += 1; else if (s === 'EXISTING') c.existing += 1; else if (s === 'IMPORTED') c.imported += 1;
    else if (s === 'FAILED') c.failed += 1;
  }
  for (const r of rows) {
    if (!['READY', 'WARNING'].includes(r.status)) continue;
    if (r.data?.membership) c.withMembership += 1;
    if (r.data?.membership?.expired) c.expired += 1;
    if (r.data?.payment) c.withPayment += 1;
    if (!r.data?.email) c.noEmail += 1;
    if (r.data?.hasBarbellAccount) c.barbellAccounts += 1;
    if (r.data?.employeeNo) c.withEmployeeNo += 1;
  }
  c.toImport = c.ready + c.warning;
  return c;
}

export async function batchCounts(db, orgId, batchId) {
  const rows = await db.q('SELECT status, COUNT(*) AS n FROM member_import_rows WHERE batch_id = ? AND org_id = ? GROUP BY status', [batchId, orgId]);
  const c = { total: 0 };
  for (const r of rows) { c[r.status] = Number(r.n); c.total += Number(r.n); }
  return c;
}

/** Create one member from one checked row, inside `tx`. */
export const memberWriteLockKey = (orgId) => `member-write:${orgId}`;
/** One gym's "is this person already a member? -> add them" steps, one at a
 *  time. Without it two uploads of the same list imported at the same
 *  moment both see "not a member yet" and both insert: measured on
 *  PostgreSQL, 60 of 60 people were duplicated. The lock lasts until the
 *  row's transaction ends (a few milliseconds). SQLite already allows only
 *  one writer at a time. */
export async function lockMemberWrites(tx, orgId) {
  if (tx.driver === 'postgres') await tx.q1('SELECT pg_advisory_xact_lock(hashtext(?))', [memberWriteLockKey(orgId)]);
}

async function importRow(tx, { orgId, row, data, batch, actor, ip }) {
  await lockMemberWrites(tx, orgId);
  // Checked again here, inside the transaction: someone may have registered
  // this person at the desk since the preview.
  const already = await tx.q1('SELECT id FROM clients WHERE import_row_id = ?', [row.id]);
  if (already) return { status: 'IMPORTED', clientId: already.id };
  const byEmail = data.email ? await tx.q1(
    `SELECT c.id FROM clients c LEFT JOIN users u ON u.id = c.user_id WHERE c.org_id = ? AND LOWER(COALESCE(u.email, c.email, '')) = ?`,
    [orgId, data.email]) : null;
  const byPhone = data.phoneKey && !batch.allowSharedPhones ? await tx.q1(
    `SELECT c.id FROM clients c LEFT JOIN users u ON u.id = c.user_id
      WHERE c.org_id = ? AND REPLACE(REPLACE(REPLACE(COALESCE(u.phone, c.phone, ''), ' ', ''), '-', ''), '+', '') LIKE ?`,
    [orgId, `%${data.phoneKey}`]) : null;
  if (byEmail || byPhone) return { status: 'EXISTING', message: 'Already a member here (registered after the preview). Left unchanged.' };
  const ts = now();
  const clientId = id('cli');
  await tx.run(
    `INSERT INTO clients (id, user_id, org_id, trainer_id, status, goal, sex, date_of_birth, address, emergency_contact_name, emergency_contact_phone,
                          registration_notes, registered_by, created_at, display_name, phone, email, import_row_id)
     VALUES (?, NULL, ?, ?, 'ON_TRACK', 'GENERAL', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [clientId, orgId, data.trainerId || null, data.gender, data.dateOfBirth, data.address, data.emergencyContactName, data.emergencyContactPhone,
      data.notes, actor.id, ts, data.name, data.phone, data.email, row.id]);
  await tx.run('INSERT INTO client_profiles (client_id, meals_per_day, sleep_target_h, water_target_l) VALUES (?, 5, 8, 3)', [clientId]);
  const joinedAt = data.joinedDate ? `${data.joinedDate}T00:00:00.000Z` : (data.membership ? `${data.membership.start}T00:00:00.000Z` : ts);
  await tx.run('INSERT INTO client_gym_periods (id, client_id, org_id, joined_at, created_at) VALUES (?, ?, ?, ?, ?)', [id('cgp'), clientId, orgId, joinedAt, ts]);

  let subId = null;
  if (data.membership) {
    subId = id('sub');
    const m = data.membership;
    const plan = data.planId ? await tx.q1('SELECT * FROM packages WHERE id = ? AND org_id = ?', [data.planId, orgId]) : null;
    // Payable is what the sheet says was charged -- only when it has an
    // "amount paid" column. Otherwise 0: no dues are invented.
    const payablePaise = batch.hasPaidColumn ? toPaise(data.fee || 0) : 0;
    const paidPaise = data.payment ? toPaise(data.payment.amount) : 0;
    const state = paymentStateFor(payablePaise, paidPaise);
    const lifecycle = m.expired ? 'EXPIRED' : 'ACTIVE';
    const listPrice = data.fee != null ? data.fee : (plan ? Number(plan.amount) || 0 : 0);
    const note = `Imported from ${batch.fileName || 'a member list'}${batch.hasPaidColumn ? '' : '; payment history was not in the import'}.${m.startDerived ? ' Start date worked out from the plan length.' : ''}`;
    await tx.run(
      `INSERT INTO subscriptions (id, org_id, client_id, package_id, plan_name, amount, currency, start_date, end_date, renewal_date,
                                  status, payment_status, lifecycle_status, list_price, discount_amount, kind, created_by, created_at, notes, idempotency_key)
       VALUES (?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?, ?, 0, 'IMPORTED', ?, ?, ?, ?)`,
      [subId, orgId, clientId, plan?.id || null, data.planName || plan?.name || 'Membership', toRupees(payablePaise), m.start, m.end, m.end,
        m.expired ? 'expired' : 'active', legacyPaymentStatus(state), lifecycle, listPrice, actor.id, ts, note, `import:${row.id}`]);
    await tx.run(
      `INSERT INTO membership_status_history (id, subscription_id, org_id, previous_status, new_status, reason, changed_by, created_at)
       VALUES (?, ?, ?, NULL, ?, 'Imported from the gym''s member list', ?, ?)`, [id('msh'), subId, orgId, lifecycle, actor.id, ts]);
    if (data.payment && paidPaise > 0) {
      await tx.run(
        `INSERT INTO payments (id, org_id, client_id, subscription_id, amount, currency, method, status, paid_at, recorded_by, reference, notes, created_at, idempotency_key)
         VALUES (?, ?, ?, ?, ?, 'INR', ?, 'paid', ?, ?, NULL, ?, ?, ?)`,
        [id('pay'), orgId, clientId, subId, toRupees(paidPaise), data.payment.method, `${data.payment.paidOn}T12:00:00.000Z`, actor.id,
          `Imported payment record (${batch.fileName || 'member list'})`, ts, `import:${row.id}:payment`]);
    }
  }
  // The member and their number on the terminal, together or not at all. A
  // number taken since the preview does not lose the member: they come in
  // unmapped and the row says so.
  let note = null;
  if (data.employeeNo && batch.provider) {
    const m = await mapOnTerminal(tx, {
      orgId, provider: batch.provider, externalUserId: data.employeeNo, clientId, actorUserId: actor.id, actorRole: actor.role, via: 'member_import',
    });
    if (m.status === 'conflict') note = `Employee No. ${data.employeeNo} was given to ${m.holder} after the preview. The member was added without it: map them under Biometric access.`;
  }
  await audit(tx, { orgId, actor, action: 'member.imported', entityType: 'member', entityId: clientId, ip,
    after: { batchId: batch.id, row: row.row_number, name: data.name, phone: data.phone, email: data.email, membershipId: subId, start: data.membership?.start || null, end: data.membership?.end || null, paid: data.payment?.amount || 0 } });
  return { status: 'IMPORTED', clientId, note };
}

/**
 * Import up to `limit` rows that are ready. Returns progress; call again
 * until `done`. Rows that already became members are skipped.
 */
export async function importChunk(db, { orgId, batchId, actor, ip, limit = 100 }) {
  const b = await db.q1('SELECT * FROM member_import_batches WHERE id = ? AND org_id = ?', [batchId, orgId]);
  if (!b) return { error: 'not_found' };
  if (b.status === 'UPLOADED') return { error: 'not_validated' };
  const mapping = parse(b.mapping_json, {});
  const options = parse(b.options_json, {});
  const batch = { id: b.id, fileName: b.file_name, hasPaidColumn: !!mapping.amountPaid, allowSharedPhones: !!options.allowSharedPhones };
  // Looked up again: it may have been disconnected since the preview.
  batch.provider = options.accessProviderId ? (await terminalConnections(db, orgId)).find((p) => p.id === options.accessProviderId) || null : null;
  if (b.status === 'VALIDATED') {
    await db.run(`UPDATE member_import_batches SET status = 'IMPORTING', updated_at = ? WHERE id = ? AND org_id = ? AND status = 'VALIDATED'`, [now(), batchId, orgId]);
  }
  const rows = await db.q(
    `SELECT id, row_number, data_json, issues_json FROM member_import_rows
      WHERE batch_id = ? AND org_id = ? AND status IN ('READY','WARNING') AND client_id IS NULL ORDER BY row_number LIMIT ?`,
    [batchId, orgId, Math.max(1, Math.min(250, limit))]);
  let imported = 0; let skipped = 0; let failed = 0;
  for (const row of rows) {
    const data = { ...parse(row.data_json, {}), sharedPhoneAllowed: batch.allowSharedPhones };
    try {
      const res = await db.tx(async (tx) => {
        const r = await importRow(tx, { orgId, row, data, batch, actor, ip });
        if (r.status === 'IMPORTED') {
          const won = await tx.run(`UPDATE member_import_rows SET status = 'IMPORTED', client_id = ?, updated_at = ? WHERE id = ? AND client_id IS NULL`, [r.clientId, now(), row.id]);
          if (won.changes !== 1) throw Object.assign(new Error('row already imported'), { alreadyDone: true });
          if (r.note) {
            await tx.run('UPDATE member_import_rows SET issues_json = ? WHERE id = ?',
              [JSON.stringify([...parse(row.issues_json, []), { level: 'warning', field: 'employeeNo', message: r.note }]), row.id]);
          }
        } else {
          await tx.run(`UPDATE member_import_rows SET status = ?, issues_json = ?, updated_at = ? WHERE id = ?`,
            [r.status, JSON.stringify([{ level: 'error', field: 'phone', message: r.message }]), now(), row.id]);
        }
        return r;
      }, { orgId });
      if (res.status === 'IMPORTED') imported += 1; else skipped += 1;
    } catch (e) {
      const isDup = e?.alreadyDone || e?.code === '23505' || /UNIQUE constraint|duplicate key/i.test(String(e?.message || ''));
      if (isDup) { skipped += 1; continue; } // another request imported this row: nothing to do
      failed += 1;
      await db.run(`UPDATE member_import_rows SET status = 'FAILED', issues_json = ?, updated_at = ? WHERE id = ? AND client_id IS NULL`,
        [JSON.stringify([{ level: 'error', field: null, message: 'Could not be imported. Press Import again to retry this row.' }]), now(), row.id]);
      console.error('[import] row failed:', e?.message || e);
    }
  }
  const left = await db.q1(`SELECT COUNT(*) AS n FROM member_import_rows WHERE batch_id = ? AND org_id = ? AND status IN ('READY','WARNING') AND client_id IS NULL`, [batchId, orgId]);
  const remaining = Number(left?.n || 0);
  const counts = await batchCounts(db, orgId, batchId);
  if (!remaining) {
    await db.run(`UPDATE member_import_batches SET status = 'IMPORTED', committed_at = COALESCE(committed_at, ?), updated_at = ? WHERE id = ? AND org_id = ?`, [now(), now(), batchId, orgId]);
    await audit(db, { orgId, actor, action: 'members.import_completed', entityType: 'import', entityId: batchId, ip, after: counts }).catch(() => {});
  }
  return { imported, skipped, failed, remaining, done: remaining === 0, counts };
}

/**
 * FIX ONE ROW from the screen, instead of editing the file and uploading it
 * again. The corrected cells go through exactly the same checks as the
 * whole file: the same normalising, the gym's existing members, and the
 * other rows of this list (ready or already imported). A row that is now
 * ready goes back in the queue; the screen then presses Import as usual.
 * Rows that already became members cannot be edited here (edit the member).
 */
export const FIXABLE = ['ERROR', 'DUPLICATE', 'EXISTING', 'FAILED'];
export async function fixRow(db, { orgId, batchId, rowNumber, raw, today, actor, ip }) {
  return db.tx(async (tx) => {
    const b = await tx.q1('SELECT * FROM member_import_batches WHERE id = ? AND org_id = ?', [batchId, orgId]);
    if (!b) return { error: 'not_found' };
    if (b.status === 'UPLOADED') return { error: 'not_validated' };
    const row = await tx.q1('SELECT * FROM member_import_rows WHERE batch_id = ? AND org_id = ? AND row_number = ?', [batchId, orgId, rowNumber]);
    if (!row) return { error: 'row_not_found' };
    if (row.client_id || !FIXABLE.includes(row.status)) return { error: 'not_fixable' };
    const headers = parse(b.headers_json, []);
    const mapping = parse(b.mapping_json, {});
    const options = parse(b.options_json, {});
    const cellsIn = headers.map((_, i) => String(raw[i] ?? '').trim().slice(0, 500));
    const idx = Object.fromEntries(Object.entries(mapping).filter(([f, h]) => FIELD_KEYS.has(f) && headers.includes(h)).map(([f, h]) => [f, headers.indexOf(h)]));
    const cells = Object.fromEntries(Object.entries(idx).map(([f, i]) => [f, cellsIn[i]]));
    const ctx = await gymContext(tx, orgId);
    const { data, issues } = normalizeRow(cells, { ...ctx, today, dateOrder: options.dateOrder || 'DMY', defaultPlanId: options.defaultPlanId || null, hasPaidColumn: idx.amountPaid != null });
    let status = issues.some((x) => x.level === 'error') ? 'ERROR' : issues.length ? 'WARNING' : 'READY';
    if (status !== 'ERROR') {
      const existing = await existingMembers(tx, orgId);
      // Same rule as the whole-file check above.
      const hit = (data.phoneKey && existing.byPhone.get(data.phoneKey)) || (data.email && existing.byEmail.get(data.email));
      if (hit) {
        status = 'EXISTING';
        issues.push({ level: 'error', field: data.email && hit.email && data.email === String(hit.email).toLowerCase() ? 'email' : 'phone', message: `Already a member here: ${hit.name}. Left unchanged.` });
      } else {
        const others = await tx.q(`SELECT row_number, data_json FROM member_import_rows WHERE batch_id = ? AND org_id = ? AND id <> ? AND status IN ('READY','WARNING','IMPORTED')`, [batchId, orgId, row.id]);
        for (const o of others) {
          const d = parse(o.data_json, {});
          if (data.email && d.email === data.email) { status = 'DUPLICATE'; issues.push({ level: 'error', field: 'email', message: `Same email as row ${o.row_number}. Only one is imported.` }); break; }
          if (data.phoneKey && d.phoneKey === data.phoneKey) {
            const same = String(d.name || '').toLowerCase() === data.name.toLowerCase();
            if (same || !options.allowSharedPhones) { status = 'DUPLICATE'; issues.push({ level: 'error', field: 'phone', message: same ? `Same person as row ${o.row_number}. Only one is imported.` : `Same phone as row ${o.row_number} (${d.name}).` }); break; }
            issues.push({ level: 'warning', field: 'phone', message: `Shares a phone number with row ${o.row_number} (${d.name}).` });
            status = 'WARNING';
          }
        }
        if (status !== 'DUPLICATE' && data.employeeNo) {
          const seen = new Map(others.map((o) => [parse(o.data_json, {}).employeeNo, o.row_number]));
          const provider = options.accessProviderId ? (await terminalConnections(tx, orgId)).find((p) => p.id === options.accessProviderId) : null;
          const clash = employeeNoIssue(data, seen, provider ? await takenNumbers(tx, { orgId, provider }) : new Map());
          if (clash) { status = 'ERROR'; issues.push(clash); }
        }
      }
    }
    const ts = now();
    await tx.run('UPDATE member_import_rows SET raw_json = ?, data_json = ?, issues_json = ?, status = ?, updated_at = ? WHERE id = ? AND client_id IS NULL',
      [JSON.stringify(cellsIn), JSON.stringify(data), JSON.stringify(issues), status, ts, row.id]);
    // Back in the queue: an import that had finished has one more row to do.
    if ((status === 'READY' || status === 'WARNING') && b.status === 'IMPORTED') {
      await tx.run(`UPDATE member_import_batches SET status = 'IMPORTING', updated_at = ? WHERE id = ? AND org_id = ?`, [ts, batchId, orgId]);
    }
    // The file's summary ("N with membership dates", "N without email") was
    // counted when it was checked; count it again with this row fixed.
    // Rows already imported count as they were checked.
    const all = await tx.q('SELECT status, data_json FROM member_import_rows WHERE batch_id = ? AND org_id = ?', [batchId, orgId]);
    const asChecked = all.map((x) => ({ status: x.status === 'IMPORTED' ? 'READY' : x.status, data: parse(x.data_json, null) }));
    await tx.run('UPDATE member_import_batches SET counts_json = ?, updated_at = ? WHERE id = ? AND org_id = ?',
      [JSON.stringify(countOf(asChecked.map((x) => x.status), asChecked)), ts, batchId, orgId]);
    await audit(tx, { orgId, actor, action: 'members.import_row_fixed', entityType: 'import', entityId: batchId, ip, after: { row: rowNumber, status } });
    return { row: rowNumber, status, issues };
  }, { orgId });
}

/** Make FAILED rows importable again (the "retry" button). */
export async function retryFailed(db, { orgId, batchId }) {
  const r = await db.run(`UPDATE member_import_rows SET status = 'READY', updated_at = ? WHERE batch_id = ? AND org_id = ? AND status = 'FAILED' AND client_id IS NULL`, [now(), batchId, orgId]);
  if (r.changes) await db.run(`UPDATE member_import_batches SET status = 'IMPORTING', updated_at = ? WHERE id = ? AND org_id = ?`, [now(), batchId, orgId]);
  return r.changes;
}
