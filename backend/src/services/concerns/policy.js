// ============================================================
// PRIVATE CONCERNS -- THE VISIBILITY TABLE. The single source of truth.
//
// Everything that decides who sees a concern reads this file:
//   * access.js       -- canViewConcern(), and the WHERE clauses the list
//                        endpoints filter with in SQL;
//   * serializers.js  -- which audience gets which fields;
//   * the member UI   -- the privacy line under the form comes from
//                        GET /api/concerns/options, which is built here,
//                        so the words a member reads cannot drift from
//                        what the server actually enforces.
//
//   AUTHOR   their own concerns, every category, full detail.
//   OWNER    every concern of their gym, every category. Author identity
//            unless the concern is anonymous.
//   TRAINER  read-only, ONLY categories in TRAINER_VISIBLE_CATEGORIES,
//            never any author identity, never a status change.
//   ANYONE ELSE  nothing (other members, other gyms, managers, admins,
//            independent clients, signed-out visitors).
//
// THE RULE THAT MATTERS MOST: trainer_feedback is never visible to any
// trainer. It is kept out by an ALLOWLIST, not a blocklist -- a category
// added later is owner-only until someone deliberately adds it below.
// ============================================================

/** @typedef {'equipment_issue' | 'hygiene' | 'trainer_feedback' | 'other'} ConcernCategory */
/** @typedef {'open' | 'in_progress' | 'resolved'} ConcernStatus */
/** @typedef {'client' | 'trainer'} SubmitterKind */

/** @type {readonly ConcernCategory[]} */
export const CONCERN_CATEGORIES = Object.freeze(['equipment_issue', 'hygiene', 'trainer_feedback', 'other']);

/** Categories a trainer of the same gym may READ. Nothing else, ever.
 *  @type {readonly ConcernCategory[]} */
export const TRAINER_VISIBLE_CATEGORIES = Object.freeze(['equipment_issue', 'hygiene']);

/** Categories only a client may raise (a trainer does not give feedback on
 *  a trainer through this).
 *  @type {readonly ConcernCategory[]} */
export const CLIENT_ONLY_CATEGORIES = Object.freeze(['trainer_feedback']);

/** Categories where "send anonymously" is offered.
 *  @type {readonly ConcernCategory[]} */
export const ANONYMOUS_CATEGORIES = Object.freeze(['trainer_feedback']);

/** @type {readonly ConcernStatus[]} */
export const CONCERN_STATUSES = Object.freeze(['open', 'in_progress', 'resolved']);

/** @type {Readonly<Record<ConcernCategory, string>>} */
export const CATEGORY_LABELS = Object.freeze({
  equipment_issue: 'Equipment issue',
  hygiene: 'Hygiene',
  trainer_feedback: 'Trainer feedback',
  other: 'Something else',
});

/** @type {Readonly<Record<ConcernCategory, string>>} */
export const CATEGORY_HINTS = Object.freeze({
  equipment_issue: 'Broken or missing equipment',
  hygiene: 'Cleanliness, washrooms, smell',
  trainer_feedback: 'How a trainer is doing',
  other: 'Anything else',
});

export const MESSAGE_MIN = 10;
export const MESSAGE_MAX = 1000;
export const DAILY_LIMIT = 5;
export const DAILY_WINDOW_MS = 24 * 60 * 60 * 1000;
export const PHOTO_MAX_BYTES = 5 * 1024 * 1024;
/** @type {readonly string[]} */
export const PHOTO_MIME_TYPES = Object.freeze(['image/jpeg', 'image/png', 'image/webp']);

/** @param {string} category */
export function isKnownCategory(category) {
  return /** @type {readonly string[]} */ (CONCERN_CATEGORIES).includes(category);
}

/** The allowlist check. Unknown categories are NOT visible to trainers.
 *  @param {string} category */
export function trainerMayView(category) {
  return /** @type {readonly string[]} */ (TRAINER_VISIBLE_CATEGORIES).includes(category);
}

/** @param {string} category */
export function anonymousAllowed(category) {
  return /** @type {readonly string[]} */ (ANONYMOUS_CATEGORIES).includes(category);
}

/** Categories a submitter of this kind may choose.
 *  @param {SubmitterKind} kind
 *  @returns {ConcernCategory[]} */
export function categoriesFor(kind) {
  return CONCERN_CATEGORIES.filter((c) => kind === 'client' || !/** @type {readonly string[]} */ (CLIENT_ONLY_CATEGORIES).includes(c));
}

/** The privacy line under the form, derived from the table above so it
 *  can only say what the server enforces.
 *  @param {string} category */
export function privacyLine(category) {
  if (trainerMayView(category)) {
    return "Visible to you, the gym owner and the gym's trainers. Your name is shown only to the owner. Other members can't see this.";
  }
  return 'Only you and the gym owner can see this.';
}

/** What the form needs, for one kind of submitter.
 *  @param {SubmitterKind} kind */
export function formOptions(kind) {
  return {
    categories: categoriesFor(kind).map((key) => ({
      key,
      label: CATEGORY_LABELS[key],
      hint: CATEGORY_HINTS[key],
      privacy: privacyLine(key),
      anonymous_allowed: anonymousAllowed(key),
      trainers_can_view: trainerMayView(key),
    })),
    message_min: MESSAGE_MIN,
    message_max: MESSAGE_MAX,
    photo_max_bytes: PHOTO_MAX_BYTES,
    photo_types: [...PHOTO_MIME_TYPES],
    daily_limit: DAILY_LIMIT,
  };
}
