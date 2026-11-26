import LegalPage, { Section, LegalLink } from '../../components/LegalPage.jsx';
import { SUPPORT_EMAIL, BRAND } from '../../data/legal.js';

/**
 * ACCOUNT DELETION -- the public page Google Play asks every app that lets
 * people create an account to have: how to delete a Barbell account, from
 * the app or without it, and what is deleted and what is kept.
 *
 * Kept in step with the server: what is deleted and kept here is what
 * POST /me/delete-account (backend/src/routes/me.js) actually does, and the
 * owner/trainer path matches the reason that route gives them. Reachable
 * without signing in, and linked from the app for owners and trainers.
 */
const REQUEST_SUBJECT = encodeURIComponent(`Delete my ${BRAND} account`);

export default function AccountDeletion() {
  return (
    <LegalPage title={`Delete your ${BRAND} account`}>
      <p>
        You can delete your {BRAND} account and the personal data in it at any time. This applies to the{' '}
        {BRAND} Android app and the {BRAND} website, which share one account.
      </p>

      <Section num={1} title="Members: delete it in the app">
        <ol className="list-decimal pl-5 space-y-1">
          <li>Open {BRAND} and sign in.</li>
          <li>Go to <strong className="text-[var(--ink)]">Settings</strong>, then <strong className="text-[var(--ink)]">Your data</strong>.</li>
          <li>Tap <strong className="text-[var(--ink)]">Delete account</strong> and type your account email to confirm.</li>
        </ol>
        <p>Deletion is immediate and signs you out. You can download a copy of your data first from the same screen.</p>
      </Section>

      <Section num={2} title="Gym owners and trainers">
        <p>
          A gym owner&rsquo;s account holds the whole gym, and a trainer&rsquo;s account belongs to the gym that
          added them, so these are deleted on request rather than with one tap. Email{' '}
          <a href={`mailto:${SUPPORT_EMAIL}?subject=${REQUEST_SUBJECT}`} className="text-[var(--accent)] underline underline-offset-2 break-all">
            {SUPPORT_EMAIL}
          </a>{' '}
          from the email address on the account, with the subject &ldquo;Delete my {BRAND} account&rdquo;.
          An owner can ask for the gym to be closed or handed to someone else first. A trainer can also ask
          their gym owner to remove them.
        </p>
      </Section>

      <Section num={3} title="Can't sign in?">
        <p>
          Email{' '}
          <a href={`mailto:${SUPPORT_EMAIL}?subject=${REQUEST_SUBJECT}`} className="text-[var(--accent)] underline underline-offset-2 break-all">
            {SUPPORT_EMAIL}
          </a>{' '}
          from the address you signed up with, and we will delete the account for you once we have confirmed it is yours.
        </p>
      </Section>

      <Section num={4} title="What is deleted">
        <ul className="list-disc pl-5 space-y-1">
          <li>Your name, email address, phone number and profile photo.</li>
          <li>Your health and fitness logs: weight, body measurements, meals, water, sleep, supplements, goals and personal records.</li>
          <li>Your progress photos, including the stored image files.</li>
          <li>Your messages, community posts, comments and reactions, and the meals and workouts you shared.</li>
          <li>Data from connected devices and apps (such as WHOOP or Oura), and your notifications.</li>
          <li>Your sign-in, including Google sign-in. The account can no longer be used.</li>
        </ul>
      </Section>

      <Section num={5} title="What is kept">
        <ul className="list-disc pl-5 space-y-1">
          <li>Payment, invoice and membership records your gym or {BRAND} must keep by law, without your name or contact details.</li>
          <li>Completed workouts and past tournament places, without your name, workout notes or body weight, so your gym&rsquo;s history and old leaderboards still add up.</li>
          <li>Deleted data can remain in backups for a limited period before it is removed.</li>
        </ul>
        <p>
          The <LegalLink to="/privacy">Privacy Policy</LegalLink> explains how we handle data in full.
        </p>
      </Section>
    </LegalPage>
  );
}
