// ============================================================
// PRIVATE CONCERNS -- one serializer per audience.
//
// Each builds its output field by field from an explicit list. None of
// them spreads the row, so a column added to the table later reaches no
// response until someone writes it in here on purpose.
//
//   toAuthor   the author's own view: everything about the concern,
//              "Sent anonymously" flag, and whether there is an update
//              they have not seen. No author identity is needed -- it is
//              them.
//   toOwner    the gym owner: the concern plus the author (id, name,
//              email, phone, avatar) -- unless is_anonymous, in which case
//              the author block is null and NOTHING identifying is read
//              from the row at all.
//   toTrainer  read-only: category, message, photo, date, status. This
//              function has no parameter that could carry an author --
//              it physically cannot include one.
//
// The photo is never a storage path: only the authorized endpoint
// /api/concerns/:id/photo, which re-runs the same access check.
// ============================================================
import { CATEGORY_LABELS, isKnownCategory } from './policy.js';

/** @typedef {import('./access.js').ConcernRow} ConcernRow */

/**
 * @typedef {object} AuthorIdentity
 * @property {string} id
 * @property {string | null} name
 * @property {string | null} email
 * @property {string | null} phone
 * @property {string | null} avatar
 */

/** @param {string} category */
const label = (category) => (isKnownCategory(category) ? CATEGORY_LABELS[/** @type {keyof typeof CATEGORY_LABELS} */ (category)] : 'Other');

/** @param {ConcernRow} row */
const photoUrl = (row) => (row.photo_key ? `/api/concerns/${encodeURIComponent(row.id)}/photo` : null);

/** Fields every audience may see.
 *  @param {ConcernRow} row */
function base(row) {
  return {
    id: row.id,
    category: row.category,
    category_label: label(row.category),
    message: row.message,
    photo_url: photoUrl(row),
    has_photo: !!row.photo_key,
    status: row.status,
    created_at: row.created_at,
    status_updated_at: row.status_updated_at,
  };
}

/** @param {ConcernRow} row */
export function toAuthor(row) {
  return {
    ...base(row),
    is_anonymous: !!Number(row.is_anonymous),
    has_unseen_update: !!Number(row.author_unseen_update),
  };
}

/**
 * @param {ConcernRow} row
 * @param {AuthorIdentity | null} author  looked up by the caller; ignored when anonymous
 */
export function toOwner(row, author) {
  const anonymous = !!Number(row.is_anonymous);
  return {
    ...base(row),
    is_anonymous: anonymous,
    author: anonymous || !author ? null : {
      id: author.id,
      name: author.name ?? null,
      email: author.email ?? null,
      phone: author.phone ?? null,
      avatar: author.avatar ?? null,
    },
    author_label: anonymous ? 'Anonymous member' : (author?.name || 'A member'),
  };
}

/** @param {ConcernRow} row */
export function toTrainer(row) {
  return {
    ...base(row),
    author_label: 'A member',
  };
}
