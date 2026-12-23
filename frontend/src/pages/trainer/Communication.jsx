/**
 * AI REMINDERS (was "AI Communication") -- the gym reminds members by AI
 * call, WhatsApp or SMS, by itself.
 *
 * One simple screen (comms/Home.jsx). Everything deeper is a page of its
 * own with a way back, opened with ?tab=, so the phone's Back button and
 * old links keep working. Each is its own lazily loaded file.
 */
import { lazy, Suspense } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ChevronLeft } from 'lucide-react';
import { Spinner } from '../../components/UI.jsx';
import Home, { NavRow } from '../../components/trainer/comms/Home.jsx';

const Campaigns = lazy(() => import('../../components/trainer/comms/Campaigns.jsx'));
const Studio = lazy(() => import('../../components/trainer/comms/Studio.jsx'));
const VoicesAgents = lazy(() => import('../../components/trainer/comms/VoicesAgents.jsx'));
const People = lazy(() => import('../../components/trainer/comms/People.jsx'));
const Activity = lazy(() => import('../../components/trainer/comms/Activity.jsx'));
const Billing = lazy(() => import('../../components/trainer/comms/Billing.jsx'));
const Settings = lazy(() => import('../../components/trainer/comms/Settings.jsx'));

function Advanced({ go }) {
  return (
    <div className="ws-group">
      <NavRow icon="chat" tone="body" title="WhatsApp and SMS messages" sub="Write them and get them approved" onClick={() => go('messages')} />
      <NavRow icon="wave" tone="training" title="Voices and AI agents" sub="Who the calls sound like" onClick={() => go('voices')} />
      <NavRow icon="clipboard" tone="strength" title="All reminders in detail" sub="Order, tries, budgets and end dates" onClick={() => go('campaigns')} />
      <NavRow icon="settings" tone="recovery" title="Expert settings" sub="Limits, call wording, SMS registration" onClick={() => go('expert')} />
    </div>
  );
}

/* [title, one line saying what it is for, the screen, where Back goes] */
const PAGES = {
  callbacks: ['Want to talk to you', 'Automatic reminders pause for them until you mark them done.', People],
  history: ['History', 'Every call and message, and who is next.', Activity],
  members: ['Who can be contacted', 'Only members who agreed hear from you. They can also change this in their own app.', People],
  plans: ['Balance', 'Buy call minutes and messages. They never expire.', Billing],
  settings: ['Calling hours and language', '', Settings],
  advanced: ['Advanced', 'You never need these for everyday reminders.', Advanced],
  messages: ['WhatsApp and SMS messages', '', Studio, 'advanced'],
  voices: ['Voices and AI agents', '', VoicesAgents, 'advanced'],
  campaigns: ['All reminders in detail', '', Campaigns, 'advanced'],
  expert: ['Expert settings', 'The standard values suit most gyms.', Settings, 'advanced'],
};

export default function Communication() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab');
  const go = (t) => { setParams(t && t !== 'overview' ? { tab: t } : {}); window.scrollTo({ top: 0 }); };
  const at = PAGES[tab];

  if (!at) {
    return (
      <div className="space-y-5">
        <div>
          <h1 className="t-title">AI reminders</h1>
          <p className="t-sub mt-1.5">Your members get called and messaged for you.</p>
        </div>
        <Home go={go} />
      </div>
    );
  }
  const [title, sub, Body, back] = at;
  return (
    <div className="space-y-5">
      <div>
        <button type="button" className="ws-back" onClick={() => go(back)}><ChevronLeft size={20} strokeWidth={2.2} aria-hidden="true" />{back ? PAGES[back][0] : 'AI reminders'}</button>
        <h1 className="t-title">{title}</h1>
        {sub && <p className="t-sub mt-1.5">{sub}</p>}
      </div>
      <Suspense fallback={<Spinner label="Loading" />}>
        <Body key={tab} go={go} view={tab} />
      </Suspense>
    </div>
  );
}
