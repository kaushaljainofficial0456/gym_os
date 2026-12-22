import { BRAND } from '../../data/legal.js';
import LegalPage, { Section, LegalLink } from '../../components/LegalPage.jsx';

const FEATURES = [
  'Front desk: member registration, payments, receipts and renewals',
  'Owner dashboard: collections, dues, and members at risk of leaving',
  'Trainer tools: workout and meal plans, with adherence tracked',
  'Member app: workouts, nutrition with an Indian food log, and progress',
  'Live gym crowd level, tournaments and communities',
  'Reminders, and a health declaration signed in the app',
];

export default function About() {
  return (
    <LegalPage
      title="About Us"
      path="/about"
      description="Barbell is gym management software built in Bengaluru for gyms in India: front desk, fees and renewals, a member app, and a list of members who are slipping."
    >
      <p>
        {BRAND} is gym management software built in Bengaluru for gyms in India. It runs the front
        desk, keeps track of fees and renewals, gives members an app, and shows owners which members
        are slipping, and why.
      </p>

      <Section title={`What ${BRAND} brings together`}>
        <ul className="list-disc pl-5 mt-2 space-y-1">
          {FEATURES.map((f) => <li key={f}>{f}</li>)}
        </ul>
      </Section>

      <Section title="Our goal">
        <p>
          To give gym owners one system for running the gym day to day, and to help them keep the
          members they have already won.
        </p>
      </Section>

      <Section title="Get in touch">
        <p>
          Have questions about {BRAND}? Visit the <LegalLink to="/contact">Contact Us</LegalLink> page
          or read our <LegalLink to="/terms">Terms &amp; Conditions</LegalLink> and{' '}
          <LegalLink to="/privacy">Privacy Policy</LegalLink>.
        </p>
      </Section>
    </LegalPage>
  );
}
