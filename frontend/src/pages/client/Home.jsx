/**
 * CLIENT HOME — rebuilt on the design system.
 *
 * WHAT CHANGED AND WHY, because "make it premium" is not a spec:
 *
 * 1. FIVE STACKED CARDS -> THREE BANDS. The old screen was five `card p-5`
 *    boxes in a column, each with its own uppercase micro-label. When every
 *    block has identical weight, nothing is primary and the eye has to read
 *    all five to find the one thing it came for. Now: a hero band (what am I
 *    doing today), a fuel band (how is my eating), and a quiet pair of
 *    tiles. Same information, one obvious entry point.
 *
 * 2. EMOJI REMOVED. The old primary button read "🔥 START WORKOUT" and rest
 *    day read "Rest day 🛌". Emoji in a product surface renders differently
 *    on every platform, cannot be colour-managed against the palette, and is
 *    the single fastest way to make an interface look improvised.
 *
 * 3. THE HERO NUMBER IS THE SESSION, NOT A METRIC. Users open this screen to
 *    act, not to audit. So the largest type is the workout name, and the
 *    primary action sits directly under it.
 *
 * 4. 3D IS SCOPED TO THE HERO ONLY. One ambient field behind the top band,
 *    faded out before the content starts. 3D behind a list of macros would
 *    cost battery to make numbers harder to read.
 *
 * ACCESSIBILITY NOTE: every animation here comes from the design system's
 * primitives, which check `prefers-reduced-motion` themselves and render
 * final state when it is set. There is no bare CSS transition in this file
 * that would survive that preference.
 */
import { Fragment, lazy, Suspense, useState } from 'react';
import { Link, useNavigate, useOutletContext } from 'react-router-dom';
import { api } from '../../api.js';
import { useUnits } from '../../unitsContext.jsx';
import { useFetch } from '../../utils.js';
import { ChevronRightIcon, ErrorState, Ring, Bar } from '../../components/UI.jsx';
import GymCrowdDetail from '../../components/GymCrowdDetail.jsx';
import { sumEatenTotals } from '../../nutritionCalc.js';
import { fitRingNumber } from '../../components/nutrition/ringLabel.js';
import { burnSourceLabel } from '../../healthProviderLabels.js';
import { resolveDashboard, parseDashboardPrefs } from '../../dashboardCards.js';
import ActivityRings from '../../components/ActivityRings.jsx';
import Art from '../../components/Art.jsx';
import {
  Reveal, Stagger, Tilt, Pressable, AnimatedNumber, motion,
} from '../../design/index.js';
import './Home.css';

/** "UPPER CHEST" -> "Upper chest": the API sends muscle names in capitals. */
const sentence = (s) => { const t = String(s || '').toLowerCase(); return t.charAt(0).toUpperCase() + t.slice(1); };

/** "2026-12-26", one day ahead -> "Tomorrow". The weekday is read from the
 *  calendar date itself, so the phone's own timezone cannot shift it. */
const dayWord = ({ date, inDays }) => {
  if (inDays === 1) return 'Tomorrow';
  const day = new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, { weekday: 'long', timeZone: 'UTC' });
  return inDays === 7 ? `Next ${day}` : day;
};

/** Who and when, in one quiet line. It used to be a full date over a serif
 *  greeting: two lines to read before the one that matters. */
function Hello({ name }) {
  return (
    <p className="home-hello">
      <span>Hi {name.split(' ')[0]}</span>
      <time>{new Date().toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}</time>
    </p>
  );
}

/** What a session is, at a glance: the muscles as chips (what you train),
 *  then one line for how much of it. The same for today's session and, on a
 *  rest day, the next one. */
function SessionFacts({ focus = [], exercises, minutes }) {
  return (
    <>
      {!!focus.length && (
        <div className="mt-5 flex flex-wrap gap-1.5">
          {focus.slice(0, 4).map((f) => (
            <span key={f.muscle} className="home-muscle">{sentence(f.muscle)}</span>
          ))}
        </div>
      )}
      <div className="mt-3 flex items-center gap-2 text-[14px] tabular-nums" style={{ color: 'var(--mute)' }}>
        <span>{exercises} {exercises === 1 ? 'exercise' : 'exercises'}</span>
        {!!minutes && (
          <>
            <span aria-hidden="true" style={{ color: 'var(--faint)' }}>·</span>
            <span>about {minutes} min</span>
          </>
        )}
      </div>
    </>
  );
}

// Loaded after the page, never with it: a side feature must not hold up Home.
const TournamentPulse = lazy(() => import('../../components/TournamentPulse.jsx').catch(() => ({ default: () => null })));

// Same rounding convention used everywhere else this app shows a macro
// total (MyDietCard.jsx, Nutrition.jsx, CustomizeMealSheet.jsx all define
// this identically).
const r1 = (n) => Math.round((n || 0) * 10) / 10;

/* The two tiles that are half a row wide. Everything else spans the
   full column, so the layout only has to solve for pairing these. */
const HALF_WIDTH = new Set(['goal', 'crowd']);

/**
 * Crowd levels. The old version mapped LOW and MODERATE to the SAME hex
 * (#8C6A4D) — two distinct states rendering identically, which makes the
 * colour pure decoration. They now differ, and the values are tokens so
 * they follow the theme.
 */
/* Severity -> colour token. This used to be a map from the legacy
   LOW/MODERATE/HIGH/VERY_HIGH status to a label AND a colour -- i.e. a
   second copy of the thresholds, sitting next to the copy in the crowd
   detail screen. A gym that raised its capacity got a card and a detail
   view that disagreed about how busy it was.

   The server now decides (services/crowdStatus.js): it sends the label,
   the description and a severity, respecting the gym's own configured
   bands. All that is left here is turning a severity into a token, so a
   threshold change never needs a frontend edit. */
const CROWD_TONE = {
  none: 'var(--faint)',
  info: 'var(--accent)',
  low: 'var(--good)',
  medium: 'var(--warn)',
  high: 'var(--gold)',
  critical: 'var(--bad)',
};

/* The local `Label` this file used to define is gone: it was a fourth
   private copy of the same uppercase micro-label that Nutrition, Progress
   and Workout each also redefined, and they had already drifted to three
   different sizes. `.t-micro` in theme.css is now the single definition. */

/** One chevron shape for every "this row goes somewhere" affordance on the
 *  screen, instead of the '→' text glyph that used to sit here — a glyph
 *  picks up the body font's weight and baseline, so it never optically
 *  matched the SVG icons beside it. */
function Chevron() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
      className="shrink-0" style={{ color: 'var(--faint)' }}>
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}

function CommunityCard() {
  const nav = useNavigate();
  // One call for every kind of community this member belongs to -- their
  // gym's, their private ones, and any invitation waiting on them.
  const fetch = useFetch(() => api('/communities'), [], { keep: '/communities' });
  const data = fetch.data;
  if (fetch.loading || fetch.error || !data) return null;

  const gymJoined = !!(data.gym?.available && data.gym.joined);
  const friendCount = data.communities?.length || 0;
  const total = friendCount + (gymJoined ? 1 : 0);
  const invites = data.invites?.length || 0;
  // Nothing to show is nothing to show -- no card advertising a feature
  // to someone who has not joined anything.
  if (!total && !invites) return null;

  const title = invites
    ? (invites === 1 ? 'You have an invitation' : `${invites} invitations`)
    : total === 1
      ? (gymJoined ? data.gym.name : data.communities[0].name)
      : 'Your communities';
  const sub = invites
    ? 'Tap to accept or decline'
    : total === 1
      ? 'Leaderboards, challenges and shared workouts'
      : `${total} communities`;

  return (
    <Reveal delay={260}>
      <Tilt max={4}>
        <button onClick={() => nav('/app/client/community')}
          className="card p-4 w-full text-left flex items-center gap-3.5 active:scale-[.98] transition-all">
          {/* Was bg-gold/border-gold — a bright amber (#FBBF24) from an
              earlier palette, the only place on this screen that colour
              still appeared. */}
          <div className="w-10 h-10 grid place-items-center shrink-0"
            style={{ borderRadius: 'var(--r-md)', background: 'rgb(var(--accent-rgb) / .10)', border: '1px solid rgb(var(--accent-rgb) / .22)' }}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M17 21v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM21 21v-2a4 4 0 0 0-3-3.87M15 3.13a4 4 0 0 1 0 7.75"/>
            </svg>
          </div>
          <div className="flex-1 min-w-0">
            <div className="font-grotesk text-[13px] font-semibold truncate" style={{ color: 'var(--ink)' }}>{title}</div>
            <div className="text-[12px] mt-0.5" style={{ color: 'var(--faint)' }}>{sub}</div>
          </div>
          {invites > 0 && (
            <span
              aria-hidden="true"
              className="shrink-0 rounded-full"
              style={{ width: 8, height: 8, background: 'var(--accent)' }}
            />
          )}
          <Chevron />
        </button>
      </Tilt>
    </Reveal>
  );
}

/** Loading state shaped like the screen it becomes, so nothing jumps when
 *  the data lands. A centred spinner on a page with this much structure
 *  guarantees a layout shift on every single load. */
function HomeSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading your day">
      <div className="pt-4">
        <div className="skeleton-text" style={{ width: '38%' }} />
        <div className="skeleton mt-3" style={{ height: 34, width: '72%', borderRadius: 'var(--r-sm)' }} />
        <div className="skeleton-text mt-3" style={{ width: '52%' }} />
        <div className="skeleton mt-5" style={{ height: 50, borderRadius: 'var(--r-pill)' }} />
      </div>
      <div className="card p-5 flex items-center gap-5">
        <div className="skeleton shrink-0" style={{ width: 104, height: 104, borderRadius: '50%' }} />
        <div className="flex-1 space-y-3">
          <div className="skeleton-text" /><div className="skeleton-text" /><div className="skeleton-text" />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <div className="skeleton" style={{ height: 108, borderRadius: 'var(--r-lg)' }} />
        <div className="skeleton" style={{ height: 108, borderRadius: 'var(--r-lg)' }} />
      </div>
    </div>
  );
}

export default function Home() {
  const units = useUnits();
  // Already fetched once by the persistent ClientLayout — reuse it instead
  // of re-fetching /tracking/me/home on every mount (see ClientLayout.jsx).
  const home = useOutletContext();
  const nav = useNavigate();
  const crowdFetch = useFetch(() => api('/me/crowd'), [], { keep: '/me/crowd' });
  const [crowdOpen, setCrowdOpen] = useState(false);
  // SK OS Health Intelligence Engine -- a SEPARATE, independent fetch from
  // the shared homeCtx above, deliberately: /tracking/me/home is the
  // already-optimized, single-fetched-per-navigation hot path (see
  // ClientLayout.jsx's own comment on why it's fetched once and shared),
  // and this must never be added to it or gate its render. This card's
  // own loading/absence never blocks or slows down the rest of Home --
  // it simply doesn't render until (and unless) it resolves. The daily
  // intelligence result itself is cached server-side after first compute
  // (health_daily_summaries), so repeat loads the same day are a single
  // indexed read, not a live recomputation.
  const health = useFetch(() => api('/health/daily-intelligence'), [], { keep: '/health/daily-intelligence' });
  /* The customiser's saved layout. Its own fetch, for the same reason as
     the health call above: it must never gate or slow the hot path. While
     it is in flight resolveDashboard() returns the default order, so the
     screen renders the standard dashboard immediately and only rearranges
     if this person actually changed something. */
  const dashFetch = useFetch(() => api('/me/dashboard'), [], { keep: '/me/dashboard' });
  const dashPrefs = parseDashboardPrefs(dashFetch.data?.prefs);

  const data = home.data;
  const meals = data?.nutrition?.meals || [];
  // Shared with Nutrition.jsx (nutritionCalc.js's own comment explains why
  // this isn't a second inline reduce) -- was previously duplicated here
  // with no rounding at all, which is what produced values like
  // "252.29999999999998 / 800 g" on screen: plain IEEE754 float addition
  // across several meals' carbs, interpolated straight into a template
  // string with nothing rounding it first. r1() below is applied at
  // display time, matching every other macro total in this app.
  const eatenRaw = sumEatenTotals(meals);
  const eaten = { calories: Math.round(eatenRaw.calories), protein: r1(eatenRaw.protein), carbs: r1(eatenRaw.carbs), fat: r1(eatenRaw.fat) };

  if (home.loading) return <HomeSkeleton />;
  if (home.error) return <ErrorState error={home.error} onRetry={home.reload} />;

  const c = data.client;
  const plan = data.nutrition.plan;
  const today = data.todayWorkout;
  const doneEx = today ? today.exercises.filter((e) => e.done).length : 0;
  const totalEx = today?.exercises.length || 0;
  // A finished session is finished even if an exercise was skipped or
  // taken out of it -- today's session is the completed one until another
  // is planned (see ensureTodayWorkout).
  const complete = today?.status === 'completed' || (totalEx > 0 && doneEx === totalEx);

  // On a rest day, the session that comes next (null when none is planned).
  const next = data.nextWorkout;

  /* Goal progress used to be `(start - current) / (start - target)` guarded
     by `span > 0`, which only describes CUTTING. A client bulking from 68kg
     toward 76kg has a negative span, fell into the else branch, and saw a
     permanent "0%" no matter how much they gained. Distance-to-target works
     in both directions and needs no special case. */
  const span = Math.abs(c.startWeight - c.targetWeight);
  const moved = Math.abs(c.startWeight - c.currentWeight);
  const overshot = span > 0 && Math.sign(c.currentWeight - c.startWeight) !== Math.sign(c.targetWeight - c.startWeight);
  const goalPct = span > 0 && !overshot ? Math.min(100, (moved / span) * 100) : 0;
  const crowd = crowdFetch.data;
  // Over target says so, the same way the Nutrition dial does -- a ring
  // reading "0 left" at 340 over hid the one thing worth knowing.
  const kcalDiff = (plan?.calories || 0) - eaten.calories;
  const kcalOver = !!plan?.calories && kcalDiff < 0;
  const kcalShown = Math.abs(Math.round(kcalDiff));
  // Sized to the ring's hole (104 px ring, 8 px stroke), not a fixed 22 px
  // that filled the ring edge to edge at four digits.
  const kcalPx = fitRingNumber(kcalShown.toLocaleString(), { holeRadius: (104 - 2 * 8) / 2, belowPx: 15, max: 20 });

  /* ── WHICH CARDS, IN WHICH ORDER ───────────────────────────────────
     Read from the preference the Profile customiser writes. Until this
     existed the customiser was a form attached to nothing: it saved an
     order and a hidden set that Home never opened. See
     dashboardCards.js for why the catalogue is shared rather than
     duplicated in both screens. */
  const dash = resolveDashboard(dashPrefs.order, dashPrefs.hidden);

  /* Goal and crowd are half-width tiles. Two adjacent halves pair into
     one row; a half left on its own takes the full width rather than
     sitting beside a hole -- which is what reordering or hiding one of
     the pair would otherwise produce. */
  const rows = [];
  for (let i = 0; i < dash.visible.length; i += 1) {
    const key = dash.visible[i];
    if (HALF_WIDTH.has(key) && HALF_WIDTH.has(dash.visible[i + 1])) {
      rows.push([key, dash.visible[i + 1]]);
      i += 1;
    } else {
      rows.push([key]);
    }
  }

  /* The object beside the headline says what kind of day it is before a
     word is read: iron on a training day (the kettlebell for legs and
     core), the cup once it is done, the moon when it is a rest day, a
     calendar when nothing is planned at all. */
  const heroArt = !today ? (next ? 'moon' : 'calendar') : complete ? 'trophy' : /leg|lower|core|abs|glute|full/i.test(today.name) ? 'kettlebell' : 'dumbbell';

  const workoutBlock = today ? (
    <Stagger step={70} className="mt-3">
      <h1 className="home-title">
        {today.name}
      </h1>

      <SessionFacts focus={today.focus} exercises={totalEx} minutes={today.meta?.estMinutes} />

      {/* Progress. Rendered only mid-session: a 0/6 bar before you
          start is a reminder of nothing, and a full bar after you
          finish is better said in words. */}
      {doneEx > 0 && !complete && (
        <div className="mt-4 flex items-center gap-3">
          <div className="flex-1 h-[3px] rounded-full overflow-hidden"
               style={{ background: 'var(--line)' }}>
            <motion.div
              className="h-full rounded-full"
              style={{ background: 'var(--accent-grad)' }}
              initial={{ width: 0 }}
              animate={{ width: `${(doneEx / totalEx) * 100}%` }}
              transition={{ duration: 0.9, ease: [0.22, 0.8, 0.3, 1] }}
            />
          </div>
          <span className="text-[12px] tabular-nums whitespace-nowrap"
                style={{ color: 'var(--mute)' }}>
            {doneEx} of {totalEx}
          </span>
        </div>
      )}

      <Pressable
        as={Link}
        to="/app/client/workout"
        className="btn-primary btn-lg home-cta mt-5 btn-block"
      >
        {complete ? 'Review session' : doneEx > 0 ? 'Resume workout' : 'Start workout'}
      </Pressable>
    </Stagger>
  ) : (
    <Stagger step={70} className="mt-3">
      {/* A rest day answers the question a training day does: what am I
          training, and how long will it take? It is just the next session
          instead of today's. This was a line of advice about sleep. */}
      <h1 className="home-title">{next ? 'Rest day' : 'No workout today'}</h1>
      <div className="home-next">
        {next
          ? <><span>{dayWord(next)}:</span> {next.name}</>
          : <span>Nothing planned for the week ahead</span>}
      </div>
      {next && <SessionFacts focus={next.focus} exercises={next.meta.exerciseCount} minutes={next.meta.estMinutes} />}
      <Pressable
        as={Link}
        to="/app/client/workout"
        className="btn btn-lg home-cta mt-5 btn-block"
      >
        {next ? 'View training week' : 'Open workouts'}
      </Pressable>
    </Stagger>
  );

  /* Each card renders itself or returns null when it has nothing honest
     to say. A visibility preference says "show me this when there is
     something to show" -- it does not override the data gate that keeps
     an empty burn card or a dead crowd feed off the screen. */
  const CARD = {
    workout: () => (
      /* `-mx-4 px-4` lets the light bleed to the device edges while the
         text stays on the page's normal gutter. `.home-aurora` (Home.css)
         masks itself out on every side, so there is no seam where it stops. */
      <section data-tour="home-hero" className="relative -mx-4 -mt-2 px-4 pt-6 pb-5 overflow-hidden">
        <div className="home-aurora" aria-hidden="true" />
        <Art key={heroArt} name={heroArt} size={136} eager className="home-art" />
        <div className="relative">
          <Reveal><Hello name={c.name} /></Reveal>
          {workoutBlock}
        </div>
      </section>
    ),

    fuel: () => (
      <Tilt max={4}>
        <div data-tour="home-fuel" className="card p-5">
          <div className="section-head !mb-0">
            <span className="t-micro">Fuel today</span>
            {plan && (
              <span className="text-[12px] tabular-nums" style={{ color: 'var(--faint)' }}>
                {plan.calories.toLocaleString()} kcal target
              </span>
            )}
          </div>

          {/* Without a plan the ring divided by a fake max of 1 and the
              bars read "0 / 0 g" — three rows of zeroes that look like a
              broken screen rather than an un-started one. Say what's
              missing and offer the one action that fixes it. */}
          {plan ? (
            <div className="mt-4 flex items-center gap-5">
              <Ring
                value={eaten.calories}
                max={plan.calories || 1}
                size={104}
                stroke={8}
                label={
                  <span className="font-black tracking-[-.02em] tabular-nums"
                        style={{ color: kcalOver ? 'var(--bad)' : 'var(--ink)', fontSize: kcalPx }}>
                    <AnimatedNumber value={kcalShown} />
                  </span>
                }
                sub={<span className="text-[12px]"
                           style={{ color: 'var(--faint)' }}>{kcalOver ? 'kcal over' : 'kcal left'}</span>}
              />
              <div className="flex-1 space-y-3">
                <Bar label="Protein" value={eaten.protein} max={plan.protein || 1} color="var(--accent)"
                     right={`${eaten.protein} / ${plan.protein || 0} g`} height="h-1.5" />
                <Bar label="Carbs" value={eaten.carbs} max={plan.carbs || 1} color="var(--warn)"
                     right={`${eaten.carbs} / ${plan.carbs || 0} g`} height="h-1.5" />
                <Bar label="Fat" value={eaten.fat} max={plan.fat || 1} color="var(--good)"
                     right={`${eaten.fat} / ${plan.fat || 0} g`} height="h-1.5" />
              </div>
            </div>
          ) : (
            <div className="mt-3">
              <p className="t-sub" style={{ maxWidth: '36ch' }}>
                Set calorie and macro targets to track your meals.
              </p>
              <Pressable as={Link} to="/app/client/nutrition" className="btn-secondary btn-sm mt-3 inline-flex">
                Set my targets
              </Pressable>
            </div>
          )}
        </div>
      </Tilt>
    ),

    /* Renders only once there's something real to say (an active
       canonical energy figure or logged workout minutes) -- an empty,
       zero-evidence card would just be noise for a day nothing has
       happened yet. Was once gated on active energy alone, which hid the
       card -- and with it the only route to the burn breakdown -- on
       every rest day. Resting energy is a real, always-available number
       for a complete profile. */
    burn: () => {
      const intel = health.data?.intelligence;
      if (health.loading || !intel) return null;
      if (!(intel.active_energy > 0 || intel.workout_minutes > 0 || intel.total_energy > 0)) return null;
      return (
        <Tilt max={4}>
          <button
            type="button"
            onClick={() => nav('/app/client/burn')}
            className="card p-5 w-full text-left"
            aria-label="Open today's burn breakdown"
          >
            <div className="section-head !mb-0">
              <span className="t-micro">Today's burn</span>
              <span className="inline-flex items-center gap-0.5 text-[12px]" style={{ color: 'var(--faint)' }}>Breakdown <ChevronRightIcon /></span>
            </div>

            <div className="mt-3 flex items-center gap-4">
              {/* The rings carry the glance; the numbers carry the detail. */}
              <ActivityRings
                size={92}
                showLegend={false}
                values={{
                  move: { value: intel.active_energy ?? null, goal: 500 },
                  exercise: { value: intel.workout_minutes || null, goal: 30 },
                  steps: { value: intel.steps ?? null, goal: 10000 },
                }}
              />

              <div className="min-w-0 flex-1">
                {/* TOTAL is the headline (resting + active), with active
                    underneath -- 'active only' was being read as a whole-day
                    figure, which it never was. */}
                {intel.total_energy != null ? (
                  <>
                    <div className="flex items-baseline gap-2">
                      <span className="font-black text-[28px] tracking-[-.02em] tabular-nums" style={{ color: 'var(--ink)' }}>
                        <AnimatedNumber value={Math.round(intel.total_energy)} />
                      </span>
                      <span className="text-[12px] font-medium" style={{ color: 'var(--mute)' }}>kcal total</span>
                    </div>
                    <div className="mt-0.5 text-[12px] tabular-nums" style={{ color: 'var(--faint)' }}>
                      {Math.round(intel.active_energy || 0)} active ·{' '}
                      {Math.round(intel.resting_energy || 0)} resting
                    </div>
                  </>
                ) : (
                  <>
                    <div className="flex items-baseline gap-2">
                      <span className="font-black text-[28px] tracking-[-.02em] tabular-nums" style={{ color: 'var(--ink)' }}>
                        <AnimatedNumber value={Math.round(intel.active_energy || 0)} />
                      </span>
                      <span className="text-[12px] font-medium" style={{ color: 'var(--mute)' }}>kcal active</span>
                    </div>
                    <div className="mt-0.5 text-[12px]" style={{ color: 'var(--faint)' }}>
                      Complete your profile for a full-day total
                    </div>
                  </>
                )}
                <div className="mt-1.5 text-[12px]" style={{ color: 'var(--faint)' }}>
                  {burnSourceLabel(intel.source_summary)}
                </div>
              </div>
            </div>
          </button>
        </Tilt>
      );
    },

    goal: () => (
      <Tilt max={5} className="h-full">
        <div className="card p-4 h-full flex flex-col">
          <span className="t-micro">Goal</span>
          <div className="mt-2 flex items-baseline gap-1">
            <span className="font-black text-[26px] tracking-[-.03em]"
                  style={{ color: 'var(--ink)' }}>
              <AnimatedNumber value={Math.round(goalPct)} />
            </span>
            <span className="text-[13px] font-medium" style={{ color: 'var(--mute)' }}>%</span>
          </div>
          <div className="mt-auto pt-3">
            <div className="h-[3px] rounded-full overflow-hidden"
                 style={{ background: 'var(--line)' }}>
              <motion.div
                className="h-full rounded-full"
                style={{ background: 'var(--accent-grad)' }}
                initial={{ width: 0 }}
                animate={{ width: `${goalPct}%` }}
                transition={{ duration: 1, ease: [0.22, 0.8, 0.3, 1], delay: 0.2 }}
              />
            </div>
            <div className="mt-2 text-[12px] tabular-nums" style={{ color: 'var(--faint)' }}>
              {units.fmtWeight(c.currentWeight, { unit: false })} → {units.fmtWeight(c.targetWeight)}
            </div>
          </div>
        </div>
      </Tilt>
    ),

    crowd: () => (crowd?.enabled ? (
      <Tilt max={5} className="h-full">
        <Pressable
          as="button"
          onClick={() => setCrowdOpen(true)}
          className="card p-4 h-full w-full text-left flex flex-col"
        >
          <span className="t-micro">Gym now</span>
          {/* Count, capacity and percentage all come from the server's
              crowd status, which omits the head-count entirely when the
              gym has chosen not to publish it and omits the percentage
              when no capacity is configured. Neither is reconstructed
              here -- a bar drawn from an absent percentage is how this
              card previously rendered `width: undefined%`. */}
          {/* A closed gym shows when it opens, not a head-count. "1/150"
              over the words "Gym closed" reads as a contradiction, and the
              1 is a staff member or a session nobody scanned out of --
              neither is what a member is asking. */}
          {crowd.crowd?.status === 'closed' ? (
            <div className="mt-2">
              <span className="font-black text-[22px] tracking-[-.03em]" style={{ color: 'var(--ink)' }}>Closed</span>
              {crowd.hours?.open && (
                <div className="text-[12px] mt-0.5" style={{ color: 'var(--mute)' }}>Opens {crowd.hours.open}</div>
              )}
            </div>
          ) : (
            <div className="mt-2 flex items-baseline gap-1">
              <span className="font-black text-[26px] tracking-[-.03em]"
                    style={{ color: 'var(--ink)' }}>
                {crowd.crowd?.occupancyCount != null
                  ? <AnimatedNumber value={crowd.crowd.occupancyCount} />
                  : (crowd.crowd?.occupancyPercentage != null ? `${crowd.crowd.occupancyPercentage}%` : '—')}
              </span>
              {crowd.crowd?.occupancyCount != null && crowd.crowd?.capacity != null && (
                <span className="text-[13px] font-medium" style={{ color: 'var(--mute)' }}>
                  /{crowd.crowd.capacity}
                </span>
              )}
            </div>
          )}
          <div className="mt-auto pt-3">
            {crowd.crowd?.occupancyPercentage != null && (
              <div className="h-[3px] rounded-full overflow-hidden"
                   style={{ background: 'var(--line)' }}>
                <motion.div
                  className="h-full rounded-full"
                  style={{ background: CROWD_TONE[crowd.crowd?.severity] || 'var(--accent)' }}
                  initial={{ width: 0 }}
                  animate={{ width: `${Math.min(100, crowd.crowd.occupancyPercentage)}%` }}
                  transition={{ duration: 1, ease: [0.22, 0.8, 0.3, 1], delay: 0.26 }}
                />
              </div>
            )}
            {/* The closed card already says "Closed" in large type; the
                label would repeat the same word underneath it. */}
            {crowd.crowd?.status !== 'closed' && (
              <div className="mt-2 text-[12px] font-medium"
                   style={{ color: CROWD_TONE[crowd.crowd?.severity] || 'var(--mute)' }}>
                {crowd.crowd?.label || '—'}
              </div>
            )}
            {/* "Live" is never the default. The server reports how old the
                figure is and this shows the word only when it is true. */}
            {crowd.crowd?.status !== 'closed' && crowd.freshness && !crowd.freshness.isLive && (
              <div className="mt-0.5 text-[12px]" style={{ color: 'var(--faint)' }}>
                {crowd.freshness.label}
              </div>
            )}
          </div>
        </Pressable>
      </Tilt>
    ) : (
      /* Weight trend stands in when the gym has no live feed, so the
         grid never renders a lone orphaned tile. */
      <Tilt max={5} className="h-full">
        <div className="card p-4 h-full flex flex-col">
          <span className="t-micro">Weight</span>
          <div className="mt-2 flex items-baseline gap-1">
            <span className="font-black text-[26px] tracking-[-.03em]"
                  style={{ color: 'var(--ink)' }}>
              <AnimatedNumber value={units.weightNum(c.currentWeight, { decimals: 1 }) ?? 0} decimals={1} />
            </span>
            <span className="text-[13px] font-medium" style={{ color: 'var(--mute)' }}>{units.weightUnit}</span>
          </div>
          <div className="mt-auto pt-3 text-[12px] tabular-nums"
               style={{ color: 'var(--faint)' }}>
            started at {units.fmtWeight(c.startWeight)}
          </div>
        </div>
      </Tilt>
    )),

    community: () => <CommunityCard />,
  };

  /* A tournament that is on gets its own row, under the food card: near the
     top, but no longer a badge sitting on the hero's picture. */
  const pulseRow = Math.max(0, rows.findIndex((row) => row.includes('fuel')));
  const renderRow = (row, i) => {
    // Stagger follows POSITION, not a hardcoded per-card delay: a
    // card moved to the top should not still wait for whatever used
    // to sit above it.
    const delay = i === 0 ? 0 : 60 + i * 40;
    const rendered = row.map((key) => [key, CARD[key]()]).filter(([, node]) => node);
    if (!rendered.length) return null;
    if (rendered.length === 1 && !HALF_WIDTH.has(rendered[0][0])) return <Reveal delay={delay}>{rendered[0][1]}</Reveal>;
    return (
      <div className={rendered.length > 1 ? 'grid grid-cols-2 gap-4' : ''}>
        {rendered.map(([key, node], j) => (
          <Reveal key={key} delay={delay + j * 60}>{node}</Reveal>
        ))}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* The greeting is not a card and cannot be hidden -- but it lives
          inside the workout band when that band is on screen, so it is
          only rendered on its own once the band is gone. */}
      {!dash.isVisible('workout') && (
        <Reveal>
          <div className="pt-1"><Hello name={c.name} /></div>
        </Reveal>
      )}

      {rows.map((row, i) => (
        <Fragment key={row.join('-')}>
          {renderRow(row, i)}
          {i === pulseRow && <Suspense fallback={null}><TournamentPulse home /></Suspense>}
        </Fragment>
      ))}

      {/* Hiding everything is a state the customiser can produce, so the
          screen has to say so and offer the way back rather than
          rendering as a blank page. */}
      {!dash.visible.length && (
        <div className="card p-5 text-center">
          <div className="text-[13px] font-semibold" style={{ color: 'var(--ink)' }}>
            Your dashboard is empty
          </div>
          <p className="mt-1 t-sub">Every card is hidden. Turn some back on whenever you like.</p>
          <Pressable as={Link} to="/app/client/profile" className="btn-secondary btn-sm mt-3 inline-flex">
            Customise dashboard
          </Pressable>
        </div>
      )}

      <GymCrowdDetail open={crowdOpen} onClose={() => setCrowdOpen(false)} crowd={crowd} />
    </div>
  );
}
