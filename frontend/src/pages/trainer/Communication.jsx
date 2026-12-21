/**
 * AI COMMUNICATION -- automated follow-ups by AI voice call, AI
 * conversation, SMS and WhatsApp, bought separately from the gym's
 * capacity. One tab with sections; ?tab= opens a section directly.
 *
 * Every section is its own lazily loaded file under
 * components/trainer/comms/, so the overview is quick to open.
 */
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useQueryAction } from '../../components/trainer/useQueryAction.js';
import { Spinner } from '../../components/UI.jsx';
import { Pill, prefetch } from '../../components/trainer/comms/shared.jsx';
import Overview from '../../components/trainer/comms/Overview.jsx';

// Each section's code, loadable ahead of time so a tab opens without a spinner.
const load = {
  campaigns: () => import('../../components/trainer/comms/Campaigns.jsx'),
  messages: () => import('../../components/trainer/comms/Studio.jsx'),
  voices: () => import('../../components/trainer/comms/VoicesAgents.jsx'),
  members: () => import('../../components/trainer/comms/People.jsx'),
  history: () => import('../../components/trainer/comms/Activity.jsx'),
  plans: () => import('../../components/trainer/comms/Billing.jsx'),
  settings: () => import('../../components/trainer/comms/Settings.jsx'),
};
load.callbacks = load.members;
const Campaigns = lazy(load.campaigns);
const Studio = lazy(load.messages);
const VoicesAgents = lazy(load.voices);
const People = lazy(load.members);
const Activity = lazy(load.history);
const Billing = lazy(load.plans);
const Settings = lazy(load.settings);
// The data the main tabs open with, fetched while the owner reads Home.
const WARM = ['/followups/rules', '/followups/members', '/followups/settings', '/followups/whatsapp', '/followups/voices', '/followups/templates'];
const idle = (fn) => (window.requestIdleCallback ? window.requestIdleCallback(fn, { timeout: 2000 }) : setTimeout(fn, 600));

// The four things an owner does every week, then everything else under More.
const MAIN = [['overview', 'Home'], ['campaigns', 'Reminders'], ['members', 'Members'], ['settings', 'Settings']];
const MORE = [['callbacks', 'Call backs'], ['messages', 'Message templates'], ['history', 'History'], ['plans', 'Plans & usage'], ['voices', 'Voices & AI calls']];
const TABS = [...MAIN, ...MORE];

export default function Communication() {
  const [tab, setTab] = useState('overview');
  const nav = useNavigate();
  const loc = useLocation();
  useQueryAction('tab', (v) => { if (TABS.some(([k]) => k === v)) setTab(v); });
  const top = useRef(null);
  const go = (t) => {
    if (t === tab) return;
    setTab(t);
    nav(`${loc.pathname}?tab=${t}`, { replace: true });
    // Back to the tabs only if they scrolled out of view; no jump otherwise.
    const y = top.current?.getBoundingClientRect().top ?? 0;
    if (y < 0) top.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  // Once Home is up, quietly load the other sections and their data.
  useEffect(() => {
    const id = idle(() => {
      Object.values(load).forEach((f) => f().catch(() => {}));
      WARM.forEach(prefetch);
    });
    return () => (window.cancelIdleCallback && typeof id === 'number' ? window.cancelIdleCallback(id) : clearTimeout(id));
  }, []);

  const Body = { overview: Overview, campaigns: Campaigns, messages: Studio, voices: VoicesAgents, members: People, callbacks: People, history: Activity, plans: Billing, settings: Settings }[tab];

  const inMore = MORE.some(([k]) => k === tab);
  const [moreOpen, setMoreOpen] = useState(false);
  const showMore = moreOpen || inMore;

  return (
    <div className="space-y-5">
      <div ref={top} style={{ scrollMarginTop: 72 }}>
        <h1 className="t-title">AI Communication</h1>
        <p className="text-[15px] mt-1" style={{ color: 'var(--mute)' }}>Fee and renewal reminders go to your members on WhatsApp, automatically.</p>
      </div>
      <div className="space-y-2">
        <nav aria-label="AI Communication sections" className="flex items-center gap-1.5 flex-wrap">
          {MAIN.map(([k, label]) => <Pill key={k} on={tab === k} onClick={() => go(k)} onPointerEnter={() => load[k]?.()} aria-current={tab === k ? 'page' : undefined}>{label}</Pill>)}
          <Pill on={inMore} onClick={() => setMoreOpen((o) => !o)} aria-expanded={showMore}>More {showMore ? '▴' : '▾'}</Pill>
        </nav>
        {showMore && (
          <nav aria-label="More AI Communication sections" className="cm-reveal flex items-center gap-x-4 gap-y-1 flex-wrap pl-1">
            {MORE.map(([k, label]) => (
              <button key={k} type="button" onClick={() => go(k)} aria-current={tab === k ? 'page' : undefined}
                className="text-[14px] py-1.5" style={{ color: tab === k ? 'var(--ink)' : 'var(--mute)', fontWeight: tab === k ? 700 : 500, textDecoration: tab === k ? 'underline' : 'none', textUnderlineOffset: 4 }}>
                {label}
              </button>
            ))}
          </nav>
        )}
      </div>
      <Suspense fallback={<Spinner label="Loading" />}>
        <div key={tab} className="cm-fade">
          <Body go={go} view={tab} />
        </div>
      </Suspense>
    </div>
  );
}
