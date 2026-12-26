/**
 * HOME: what today asks of you, and one tap to do it.
 *
 *   The stage   today's session, with the week it sits in (home/Stage.jsx)
 *   Food        what is left to eat, and water you can add from here
 *   Small cards burned, the way to the goal, how busy the gym is
 *   People      a tournament that is on, your communities
 *
 * It is drawn from the answer the layout already has (/tracking/me/home), so
 * the page is whole on its first frame. Everything else (the week, burn, the
 * gym, communities) asks for itself, keeps its last answer, and never holds
 * the page up. A card that has nothing true to say is not there, and the
 * others close the gap (model.js spans()).
 *
 * Which cards, and in which order, is the member's (dashboardCards.js).
 */
import { Suspense, useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { api } from '../../api.js';
import { useUnits } from '../../unitsContext.jsx';
import { useFetch } from '../../utils.js';
import { lazyWithReload as lazy } from '../../lazyWithReload.js';
import { ErrorState } from '../../components/UI.jsx';
import { usePulse } from '../../components/tournaments/pulse.js';
import { resolveDashboard, parseDashboardPrefs } from '../../dashboardCards.js';
import { useGlide } from '../../design/motion/glide.js';
import Stage, { Hello } from './home/Stage.jsx';
import { Fuel, Water } from './home/Fuel.jsx';
import { Burn, Goal, Gym, TileWaiting } from './home/Tiles.jsx';
import Row, { communityRow, tournamentRow } from './home/Around.jsx';
import { spans } from './home/model.js';
import './home/home.css';

const GymCrowdDetail = lazy(() => import('../../components/GymCrowdDetail.jsx'));

/** Shaped like the page it becomes, so nothing jumps when the day lands. */
function Waiting() {
  return (
    <div className="hm" aria-busy="true" aria-label="Loading your day">
      {[['stage', 2, 7, 392], ['fuel', 2, 5, 330], ['a', 1, 3, 164], ['b', 1, 3, 164], ['c', 1, 3, 164], ['d', 1, 3, 164]].map(([key, p, w, h]) => (
        <div key={key} className="hm-cell" style={{ '--p': p, '--w': w }}><div className="skeleton" style={{ height: h, borderRadius: 22 }} /></div>
      ))}
    </div>
  );
}

export default function Home() {
  const units = useUnits();
  // Fetched once by the layout and shared by every page (ClientLayout.jsx).
  const home = useOutletContext();
  const week = useFetch(() => api('/tracking/me/week-glance'), [home.data], { keep: '/tracking/me/week-glance' });
  const health = useFetch(() => api('/health/daily-intelligence'), [], { keep: '/health/daily-intelligence' });
  const crowd = useFetch(() => api('/me/crowd'), [], { keep: '/me/crowd' });
  const people = useFetch(() => api('/communities'), [], { keep: '/communities' });
  const prefs = useFetch(() => api('/me/dashboard'), [], { keep: '/me/dashboard' });
  const pulse = usePulse();
  const glide = useGlide();
  const [gym, setGym] = useState(null);   // null until first opened, then true or false

  if (home.loading) return <Waiting />;
  if (home.error) return <ErrorState error={home.error} onRetry={home.reload} />;

  const { data } = home;
  const saved = parseDashboardPrefs(prefs.data?.prefs);
  const dash = resolveDashboard(saved.order, saved.hidden);
  const intel = health.data?.intelligence;
  const burned = intel && (intel.active_energy > 0 || intel.workout_minutes > 0 || intel.total_energy > 0);
  const tournament = tournamentRow(pulse);
  const community = communityRow(people.data);

  /* Each card is there only when it has something honest to say. A choice to
     show it means "when there is something to show". */
  const CARDS = {
    workout: () => [{ key: 'stage', phone: 2, wide: 7, node: <Stage data={data} glance={week.data} units={units} /> }],
    fuel: () => [
      { key: 'fuel', phone: 2, wide: 5, node: <Fuel nutrition={data.nutrition} /> },
      // On, and near the top; by name, never as a badge on the picture above.
      tournament && { key: 'tournament', phone: 2, wide: 6, node: <Row {...tournament} /> },
      { key: 'water', phone: 1, wide: 3, node: <Water home={home} /> },
    ],
    burn: () => [
      burned ? { key: 'burn', phone: 1, wide: 3, node: <Burn intel={intel} /> }
        : health.loading && { key: 'burn', phone: 1, wide: 3, node: <TileWaiting /> },
    ],
    goal: () => [{ key: 'goal', phone: 1, wide: 3, node: <Goal client={data.client} units={units} /> }],
    crowd: () => [
      crowd.data?.enabled ? { key: 'gym', phone: 1, wide: 3, node: <Gym crowd={crowd.data} onOpen={() => setGym(true)} /> }
        : crowd.loading && { key: 'gym', phone: 1, wide: 3, node: <TileWaiting /> },
    ],
    community: () => [community && { key: 'community', phone: 2, wide: 6, node: <Row {...community} /> }],
  };
  const cards = dash.visible.flatMap((key) => CARDS[key]?.() || []).filter(Boolean);
  if (tournament && !dash.isVisible('fuel')) cards.push({ key: 'tournament', phone: 2, wide: 6, node: <Row {...tournament} /> });
  const width = spans(cards);

  return (
    <>
      {/* The greeting lives on the stage, and stands alone without it. */}
      {!dash.isVisible('workout') && <><h1 className="sr-only">Home</h1><div className="pt-2 pb-3"><Hello name={data.client.name} /></div></>}
      <div className="hm" ref={glide}>
        {cards.map((c, i) => (
          <div key={c.key} className="hm-cell" data-card={c.key} data-glide style={{ '--p': width[i].phone, '--w': width[i].wide }}>{c.node}</div>
        ))}
      </div>

      {/* Hiding everything is something the customiser can do, so the screen
          says so and offers the way back. */}
      {!dash.visible.length && (
        <div className="card p-6 text-center mt-3">
          <h2 className="text-[16px] font-semibold" style={{ color: 'var(--ink)' }}>Every card is hidden</h2>
          <p className="mt-1 t-sub">Turn some back on whenever you like.</p>
          <Link to="/app/client/profile?section=dashboard" className="btn mt-4">Choose cards</Link>
        </div>
      )}

      {gym !== null && <Suspense fallback={null}><GymCrowdDetail open={gym} onClose={() => setGym(false)} crowd={crowd.data} /></Suspense>}
    </>
  );
}
