// ============================================================
// THE STANDARD LIABILITY WAIVER -- Barbell's starting wording for a gym's
// waiver, created as an ordinary gym document (docs/GYM_OPERATIONS.md §14).
//
// This is the liability part of the waiver the health-declaration feature
// used to carry inside its own table. It now lives in the document system
// like any other waiver: versioned, published, signed with evidence, and
// editable by the owner (a new version). The health form links to it via
// gym_settings.health_waiver_document_id; nothing else about it is special.
//
// Defaults keep both features' behaviour: every member is asked to sign it,
// it lapses after 12 months (as the health form did), and it does NOT gate
// booking or QR check-in until the owner turns that on.
//
// The wording is general and is not legal advice: gyms should have it
// checked by their own lawyer (docs/MANAGER_PORTAL.md).
// ============================================================
import { createDocument } from './documents.js';
import { normalizeBodyText, sha256 } from './status.js';

export const STANDARD_WAIVER_TITLE = 'Liability waiver';

/** The waiver text with the gym's name filled in. */
export function standardWaiverText(gymName) {
  const gym = String(gymName || 'the gym').trim() || 'the gym';
  return [
    `I am joining ${gym} of my own free will and I understand that exercise and the use of gym equipment involve some risk of injury.`,
    `I agree to follow the gym's rules and the instructions of its staff, and to use equipment only in the way I have been shown. I accept responsibility for exercising within my own limits.`,
    `Nothing in this waiver limits ${gym}'s responsibility for injury caused by its own negligence, or any right I have under the law.`,
  ].join('\n\n');
}

/** Create and publish the standard waiver for a gym. Returns { id, versionId }. */
export async function createStandardWaiver(tx, { orgId, actor, ip, gymName }) {
  const bodyText = normalizeBodyText(standardWaiverText(gymName));
  return createDocument(tx, {
    orgId, actor, ip,
    input: {
      kind: 'WAIVER', title: STANDARD_WAIVER_TITLE,
      description: 'Signed with the health declaration before training.',
      requirement: 'ALL_MEMBERS', requiredForBooking: false, requiredForCheckin: false,
      renewalMonths: 12, branchId: null, publish: true,
    },
    content: { format: 'TEXT', bodyText, fileKey: null, fileName: null, fileSize: null, contentSha256: sha256(bodyText) },
  });
}
