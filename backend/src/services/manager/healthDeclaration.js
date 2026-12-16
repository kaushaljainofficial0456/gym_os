// ============================================================
// HEALTH DECLARATION -- one set of rules for both places a member can
// complete it: their own app (/api/me/health-declaration) and the gym's
// front desk (/api/manager/members/:id/health).
//
// WHAT IT IS. A short yes/no health screen before training. Any "yes" flags
// the member so staff with health access know to ask for a doctor's
// clearance and to take care on the floor. It does not diagnose anything and
// it never blocks booking, check-in or door access.
//
// THE QUESTIONS are Barbell's own plain wording of the topics standard
// pre-exercise screening covers (heart, chest pain, dizziness, long-term
// conditions, medication, joints, pregnancy, recent surgery). Their ids are
// stored with each answer and must never be renumbered; add new ids instead.
//
// THE WAIVER IS NOT HERE (docs/GYM_OPERATIONS.md §14). The gym's liability
// waiver is a gym document in Person 3's document system (versioned,
// signed, evidence-hashed), named by gym_settings.health_waiver_document_id.
// What the member signs HERE is the attestation: that their answers are
// true and that they will tell staff if their health changes. Each row
// stores the exact attestation text and its version.
//
// OLDER ROWS. Declarations written before the waiver moved (if a database
// has any) carry waiver_version / waiver_text instead of an attestation.
// They are kept exactly as they are -- historical records, never converted
// into document signatures -- and still count as a health declaration
// until they lapse.
//
// PRIVACY. Answers, details and the health flag are visible only to staff
// with health.view (and to the member). Everyone else sees only whether the
// form is CURRENT, DUE or NONE. Nothing health-related goes into the audit
// log, notifications, emails or application logs.
//
// HOW LONG IT LASTS. A declaration is current for VALID_DAYS after it is
// completed, and only while its form version is the current one.
// ============================================================

export const ATTESTATION_VERSION = 'a1';
/** Versions of the old combined form (declaration + waiver) that still
 *  count as a health declaration until they lapse. */
const LEGACY_FORM_VERSIONS = new Set(['v1']);
export const VALID_DAYS = 365;

/** Audit actions that reveal that a member completed a health form. Feeds
 *  show them only to staff with health.view. */
export const HEALTH_AUDIT_ACTIONS = Object.freeze(['member.health_declared']);

export const QUESTIONS = Object.freeze([
  { id: 'heart', text: 'Has a doctor ever told you that you have a heart condition or high blood pressure?' },
  { id: 'chest_pain', text: 'Do you get pain or tightness in your chest, at rest or when you are active?' },
  { id: 'dizziness', text: 'Have you fainted, or lost your balance because of dizziness, in the last 12 months?' },
  { id: 'condition', text: 'Are you being treated for any other long-term condition, such as diabetes, asthma or epilepsy?' },
  { id: 'medication', text: 'Do you take prescribed medicine for a long-term condition?' },
  { id: 'joints', text: 'Do you have a bone, joint or muscle problem (for example back, knee or shoulder) that exercise could make worse?' },
  { id: 'pregnancy', text: 'Are you pregnant, or have you given birth in the last 6 months?' },
  { id: 'surgery', text: 'Have you had surgery or a serious injury in the last 12 months?' },
]);
const QUESTION_IDS = QUESTIONS.map((q) => q.id);

/** What the member confirms by signing the declaration. */
export function attestationText() {
  return [
    'I confirm that my answers to the health questions are true and complete to the best of my knowledge.',
    'I will tell the gym staff if my health changes, and I will stop exercising and ask for help if I feel unwell.',
    'Where I answered "yes" to any question, I will get advice from a doctor before starting or increasing exercise.',
  ].join('\n\n');
}

/** What either screen needs to draw the form (no member data in it). */
export function formFor() {
  return { version: ATTESTATION_VERSION, questions: QUESTIONS, attestation: attestationText(), validDays: VALID_DAYS };
}

/**
 * Check a submitted declaration. Returns { error } or { value } where value
 * is ready to store. Every question must be answered yes or no -- a blank is
 * not a "no". A "yes" needs a few words of detail, because a flag nobody can
 * explain helps nobody on the gym floor.
 */
export function checkSubmission(body) {
  const answers = body?.answers;
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return { error: 'Answer every question.' };
  const clean = {};
  for (const qid of QUESTION_IDS) {
    if (typeof answers[qid] !== 'boolean') return { error: 'Answer every question with yes or no.' };
    clean[qid] = answers[qid];
  }
  const flagged = QUESTION_IDS.some((qid) => clean[qid]);
  const details = typeof body.details === 'string' ? body.details.trim().slice(0, 1000) : '';
  if (flagged && details.length < 3) return { error: 'You answered yes to a question. Tell us a little about it.' };
  if (body.agree !== true) return { error: 'Tick the box to confirm your answers.' };
  const signedName = typeof body.signedName === 'string' ? body.signedName.trim().replace(/\s+/g, ' ') : '';
  if (signedName.length < 2 || signedName.length > 120) return { error: 'Type your full name to sign.' };
  if (body.version !== ATTESTATION_VERSION) return { error: 'The form has changed since this page was opened. Reload and try again.' };
  return { value: { answers: clean, flagged, details: details || null, signedName } };
}

/** True for an account closed by POST /api/me/delete-account, which renames
 *  its email to deleted-<id>@deleted.invalid (routes/me.js). */
export const isDeletedAccount = (email) => /^deleted-.+@deleted\.invalid$/i.test(String(email || ''));

/** Store one declaration. `tx` must already be scoped to the gym. */
export async function recordDeclaration(tx, { id, now, orgId, clientId, value, source, recordedBy, ip }) {
  const row = {
    id, org_id: orgId, client_id: clientId, answers_json: JSON.stringify(value.answers), details: value.details,
    flagged: value.flagged ? 1 : 0, waiver_version: null, waiver_text: null,
    attestation_version: ATTESTATION_VERSION, attestation_text: attestationText(),
    signed_name: value.signedName, source, recorded_by: recordedBy || null, ip: ip || null, created_at: now,
  };
  await tx.run(
    `INSERT INTO health_declarations (id, org_id, client_id, answers_json, details, flagged, attestation_version, attestation_text,
       signed_name, source, recorded_by, ip, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [row.id, row.org_id, row.client_id, row.answers_json, row.details, row.flagged, row.attestation_version, row.attestation_text,
      row.signed_name, row.source, row.recorded_by, row.ip, row.created_at]);
  return row;
}

/** The newest declaration for a member of this gym, or null. */
export function latestDeclaration(q, orgId, clientId) {
  return q.q1(
    `SELECT h.*, u.name AS recorded_by_name FROM health_declarations h LEFT JOIN users u ON u.id = h.recorded_by
      WHERE h.org_id = ? AND h.client_id = ? ORDER BY h.created_at DESC, h.id DESC LIMIT 1`, [orgId, clientId]);
}

/** Written before the waiver moved to gym documents? */
export const isLegacyRow = (row) => !!row && !row.attestation_version && !!row.waiver_version;

/** Does this row's form version still count? */
const currentForm = (row) => row.attestation_version === ATTESTATION_VERSION
  || (isLegacyRow(row) && LEGACY_FORM_VERSIONS.has(row.waiver_version));

/** CURRENT, DUE (too old, or an older form) or NONE. */
export function declarationStatus(row, nowMs = Date.now()) {
  if (!row) return 'NONE';
  if (!currentForm(row)) return 'DUE';
  const done = Date.parse(row.created_at);
  if (!Number.isFinite(done) || nowMs - done > VALID_DAYS * 86_400_000) return 'DUE';
  return 'CURRENT';
}

/** Every member's status at a gym, from one query: Map(clientId -> status).
 *  Reads only dates and versions -- never answers or flags. */
export async function healthStatusMap(q, orgId, nowMs = Date.now()) {
  const rows = await q.q(
    `SELECT client_id, created_at, id, attestation_version, waiver_version FROM health_declarations
      WHERE org_id = ? ORDER BY client_id, created_at DESC, id DESC`, [orgId]);
  const out = new Map();
  for (const r of rows) if (!out.has(r.client_id)) out.set(r.client_id, declarationStatus(r, nowMs));
  return out;
}

function parseAnswers(json) {
  try { const a = JSON.parse(json); return a && typeof a === 'object' ? a : {}; } catch { return {}; }
}

/**
 * What a reader may see of a declaration:
 *   'status'  -- { status } only: CURRENT, DUE or NONE. Staff without health.view.
 *   'summary' -- + the flag, who signed, when and where. health.view.
 *   'full'    -- + answers, details and the words signed. health.view, or
 *                the member reading their own.
 */
export function declarationView(row, { level = 'status', nowMs } = {}) {
  const status = declarationStatus(row, nowMs);
  if (level === 'status') return { status };
  if (!row) return { status, flagged: false };
  const base = {
    status, flagged: !!Number(row.flagged), signedAt: row.created_at, signedName: row.signed_name,
    source: row.source, recordedBy: row.recorded_by_name || null, legacy: isLegacyRow(row),
    expiresAt: new Date(Date.parse(row.created_at) + VALID_DAYS * 86_400_000).toISOString(),
  };
  if (level !== 'full') return base;
  const answers = parseAnswers(row.answers_json);
  return {
    ...base,
    answers: QUESTIONS.map((q) => ({ id: q.id, text: q.text, yes: answers[q.id] === true })),
    details: row.details || null,
    formVersion: row.attestation_version || row.waiver_version || null,
    attestationText: row.attestation_text || null,
    // Historical rows only: the old combined form's waiver words, as signed.
    legacyWaiverText: isLegacyRow(row) ? row.waiver_text : null,
  };
}

/** May this portal user see health information (flags, answers, history)? */
export const canSeeHealth = (portal) => !!portal?.permissions?.includes('health.view');
