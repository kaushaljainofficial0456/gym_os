// ============================================================
// HEALTH DECLARATION AND WAIVER -- one set of rules for both places a member
// can sign: their own app (/api/me/health-declaration) and the gym's front
// desk (/api/manager/members/:id/health).
//
// WHAT IT IS. A short yes/no health screen before training, plus the gym's
// liability waiver, signed by typing the member's full name. Any "yes" flags
// the member so staff know to ask for a doctor's clearance and to take care
// on the floor. It does not diagnose anything and nothing is decided for the
// member: the flag is information for the people supervising them.
//
// THE QUESTIONS are Barbell's own plain wording of the topics standard
// pre-exercise screening covers (heart, chest pain, dizziness, long-term
// conditions, medication, joints, pregnancy, recent surgery). Their ids are
// stored with each answer and must never be renumbered; add new ids instead.
//
// THE WAIVER is a standard text with the gym's name filled in. Each
// signature stores the exact words shown and WAIVER_VERSION, so changing the
// text later never changes what someone already agreed to. Gyms should have
// the wording checked by their own lawyer; see docs/MANAGER_PORTAL.md.
//
// HOW LONG IT LASTS. A declaration is current for VALID_DAYS after signing,
// and only while its waiver version is the current one. After that the
// member is asked again, because health changes.
// ============================================================

export const WAIVER_VERSION = 'v1';
export const VALID_DAYS = 365;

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

/** The waiver as shown to the member, with the gym's name filled in. */
export function waiverText(gymName) {
  const gym = String(gymName || 'the gym').trim() || 'the gym';
  return [
    `I am joining ${gym} of my own free will and I understand that exercise and the use of gym equipment involve some risk of injury.`,
    'I confirm that my answers to the health questions are true and complete to the best of my knowledge. I will tell the gym staff if my health changes, and I will stop exercising and ask for help if I feel unwell.',
    'Where I answered "yes" to any question, I will get advice from a doctor before starting or increasing exercise.',
    `I agree to follow the gym's rules and the instructions of its staff, and to use equipment only in the way I have been shown. I accept responsibility for exercising within my own limits.`,
    `Nothing in this declaration limits ${gym}'s responsibility for injury caused by its own negligence, or any right I have under the law.`,
  ].join('\n\n');
}

/** What either signing screen needs to draw the form. */
export function formFor(gymName) {
  return { version: WAIVER_VERSION, questions: QUESTIONS, waiver: waiverText(gymName), validDays: VALID_DAYS };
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
  if (body.agree !== true) return { error: 'Tick the box to agree to the waiver.' };
  const signedName = typeof body.signedName === 'string' ? body.signedName.trim().replace(/\s+/g, ' ') : '';
  if (signedName.length < 2 || signedName.length > 120) return { error: 'Type your full name to sign.' };
  if (body.version !== WAIVER_VERSION) return { error: 'The waiver has changed since this page was opened. Reload and try again.' };
  return { value: { answers: clean, flagged, details: details || null, signedName } };
}

/** Store one signature. `tx` must already be scoped to the gym. */
/** True for an account closed by POST /api/me/delete-account, which renames
 *  its email to deleted-<id>@deleted.invalid (routes/me.js). */
export const isDeletedAccount = (email) => /^deleted-.+@deleted\.invalid$/i.test(String(email || ''));

export async function recordDeclaration(tx, { id, now, orgId, clientId, gymName, value, source, recordedBy, ip }) {
  const row = {
    id, org_id: orgId, client_id: clientId, answers_json: JSON.stringify(value.answers), details: value.details,
    flagged: value.flagged ? 1 : 0, waiver_version: WAIVER_VERSION, waiver_text: waiverText(gymName),
    signed_name: value.signedName, source, recorded_by: recordedBy || null, ip: ip || null, created_at: now,
  };
  await tx.run(
    `INSERT INTO health_declarations (id, org_id, client_id, answers_json, details, flagged, waiver_version, waiver_text,
       signed_name, source, recorded_by, ip, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [row.id, row.org_id, row.client_id, row.answers_json, row.details, row.flagged, row.waiver_version, row.waiver_text,
      row.signed_name, row.source, row.recorded_by, row.ip, row.created_at]);
  return row;
}

/** The newest declaration for a member of this gym, or null. */
export function latestDeclaration(q, orgId, clientId) {
  return q.q1(
    `SELECT h.*, u.name AS recorded_by_name FROM health_declarations h LEFT JOIN users u ON u.id = h.recorded_by
      WHERE h.org_id = ? AND h.client_id = ? ORDER BY h.created_at DESC, h.id DESC LIMIT 1`, [orgId, clientId]);
}

/** CURRENT, EXPIRED (too old, or an older waiver) or NONE. */
export function declarationStatus(row, nowMs = Date.now()) {
  if (!row) return 'NONE';
  if (row.waiver_version !== WAIVER_VERSION) return 'EXPIRED';
  const signed = Date.parse(row.created_at);
  if (!Number.isFinite(signed) || nowMs - signed > VALID_DAYS * 86_400_000) return 'EXPIRED';
  return 'CURRENT';
}

function parseAnswers(json) {
  try { const a = JSON.parse(json); return a && typeof a === 'object' ? a : {}; } catch { return {}; }
}

/**
 * The summary staff and the member see. `full` adds the answers, the
 * details and the waiver text that was signed.
 */
export function declarationView(row, { full = false, nowMs } = {}) {
  const status = declarationStatus(row, nowMs);
  if (!row) return { status, flagged: false };
  const base = {
    status, flagged: !!Number(row.flagged), signedAt: row.created_at, signedName: row.signed_name,
    source: row.source, recordedBy: row.recorded_by_name || null,
    expiresAt: new Date(Date.parse(row.created_at) + VALID_DAYS * 86_400_000).toISOString(),
  };
  if (!full) return base;
  const answers = parseAnswers(row.answers_json);
  return {
    ...base,
    answers: QUESTIONS.map((q) => ({ id: q.id, text: q.text, yes: answers[q.id] === true })),
    details: row.details || null,
    waiverVersion: row.waiver_version,
    waiverText: row.waiver_text,
  };
}
