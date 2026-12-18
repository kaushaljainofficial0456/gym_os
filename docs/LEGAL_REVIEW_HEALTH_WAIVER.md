# Health declaration and waiver: technical audit and pack for legal review

**Status: NOT LEGALLY APPROVED.** The wording below is live in production as written by
engineering (waiver version `v1`). Nothing in this document changes it. Counsel should
review it before gyms rely on it. Any change to the wording ships as a new `WAIVER_VERSION`
(see "Changing the wording" below), never as an edit to `v1`.

## Where the wording lives

| What | File |
|---|---|
| The 8 health questions, the waiver text, the version (`v1`) and validity (365 days) | `backend/src/services/manager/healthDeclaration.js` (`QUESTIONS`, `waiverText()`, `WAIVER_VERSION`, `VALID_DAYS`) |
| The form members and the desk see | `frontend/src/components/HealthDeclarationForm.jsx` (renders the server's text; it has no wording of its own) |
| Member-side prompt in the app | `frontend/src/components/HealthDeclarationGate.jsx` (only when the gym turns on "health form in the app") |
| Desk-side view and signing | `frontend/src/pages/manager/HealthModal.jsx` |

## What a signature records (checked in code and tests)

Each signing **adds a new row** to `health_declarations`. Nothing updates or overwrites an
earlier row (there is no `UPDATE health_declarations` anywhere in the backend), so history is
kept and the newest row is the one that counts.

| Field | Meaning |
|---|---|
| `answers_json`, `details` | The yes/no answers and the member's own words about any "yes" |
| `waiver_version`, `waiver_text` | The version **and the exact words shown**, with the gym's name filled in |
| `signed_name` | The full name the member typed as their signature |
| `created_at` | When it was signed (server time, UTC) |
| `source`, `recorded_by` | `MEMBER` (own app) or `DESK` (on the gym's device, and which staff member handed it over) |
| `ip` | The IP address of the request |

The server refuses a submission unless every question is answered, every "yes" is explained,
the agree box is ticked, a name is typed, and the version on the page is still the current one.

A declaration is **CURRENT** for 365 days and only while its version is the current version,
**EXPIRED** after that, and **NONE** if never signed. A member who deletes their Barbell
account has their declarations deleted with it.

## Who can see the medical answers (changed in this release)

- **The gym owner:** always.
- **A manager:** only with the new **`health.view`** permission, which the owner grants person by
  person. It is not a default, and `members.view` does not include it. Every time someone opens
  the answers, the audit log records who did it and when, but never what the answers say.
- **Taking a declaration at the desk** is its own permission, **`health.record`**. The member
  fills it in themselves; staff hand over the device.
- **Other gyms:** never. This is enforced by the server and by PostgreSQL row-level security.
- **Logs:** the answers never go into the audit log, server logs or error messages. This is covered
  by tests.

## Points for counsel

1. **Enforceability of the waiver.** The fifth paragraph keeps the gym liable for its own
   negligence and preserves statutory rights. This was a deliberate choice, because broad
   exclusions of negligence liability are often unenforceable and can be unfair contract terms.
   Please confirm the wording suits each state the gyms operate in.
2. **Consent to process health data (DPDP Act 2023).** Health answers are sensitive personal
   data. The form asks the member to confirm their answers are true. It does **not** yet
   separately state:
   - the purpose: safety on the gym floor;
   - who can see the answers: the owner and the staff the owner allows;
   - how long they are kept;
   - how to withdraw consent or ask for deletion.

   A draft notice is below.
3. **Typed-name signature.** Typing a name and ticking a box creates the record. Please confirm
   this is adequate as an electronic signature here, or say what else is needed, such as an OTP.
4. **Minors.** There is no guardian flow. Confirm whether gyms may take members under 18, and if
   so what a guardian must sign.
5. **The "yes, see a doctor" sentence.** The waiver says the member *will* get medical advice. It
   doesn't say the gym may refuse entry until they do. Confirm the gym's position.
6. **Validity period.** 365 days is an engineering default. Confirm it, or give the period to use.

## Draft consent notice for review (NOT live)

> **How we use your answers.** {Gym} asks these questions to keep you safe while you train.
> Your answers are seen only by {Gym}'s owner and the staff they allow to read them, and by
> no one else at Barbell or at any other gym. They are kept while you are a member and for
> [period] after, unless you delete your Barbell account, which deletes them. You can ask
> {Gym} to correct them at any time by filling in the form again. By signing, you agree to
> {Gym} using your health information for this purpose.

## Changing the wording (for engineering, after approval)

1. Edit `QUESTIONS` and/or `waiverText()` and set `WAIVER_VERSION = 'v2'`.
2. Every existing declaration then shows as **EXPIRED**, and members are asked to sign the new
   one. The old rows keep the exact `v1` text they signed.
3. A wording change needs no database migration. It is a normal code deploy, but it needs
   **explicit sign-off**, because it changes what members agree to.
