/**
 * AFTER THE LAST SET — the intensity question, then the recap.
 *
 * WHAT THIS REPLACES: one screen that stacked nine text panels on top of
 * each other. Duration/volume/exercises, an intensity question, a calorie
 * range, the model's two-line caveats, a source line, a cardio panel, a
 * totals panel repeating the same two numbers, a PR list, and three
 * full-width buttons. Every one of those facts was true and worth showing.
 * Shown all at once, in prose, they read as a receipt -- and a receipt is
 * the wrong reward for finishing a workout.
 *
 * SO IT IS TWO SCREENS AND FIVE PICTURES.
 *
 * Screen one asks the ONE question the calorie model genuinely needs and
 * nothing else. It is not a blocking gate -- the celebration and the three
 * headline numbers are already on it, and Skip is right there -- but it is
 * the only thing being asked, so it gets answered in a tap instead of
 * being missed under a wall of panels.
 *
 * Screen two is the recap, and every block on it is a shape before it is a
 * sentence: the three numbers, a real object weighing what you moved, a
 * stacked bar of where the work went, a split bar of where the energy
 * went. The numbers are identical to what the old screen printed. The
 * words are not gone either -- they moved behind the (i) buttons, which is
 * where reference material belongs once it has been read once.
 *
 * WHAT IS *NOT* DRAWN, on purpose:
 *
 *   - No muscle split when the exercises carry no muscle data -- the block
 *     is simply absent rather than showing one grey "Other" bar that
 *     pretends to be a chart.
 *   - No calorie card when the model declined. A 422 means skos-cal-v1 was
 *     not willing to estimate this session, and inventing a figure to fill
 *     the space would be the worst thing on the page.
 */
import { useMemo } from 'react';
import Art from '../Art.jsx';
import Icon from '../Icon.jsx';
import Glyph from './glyphs.jsx';
import { Roll, useSeen } from '../../design/motion/roll.jsx';
import './recap.css';
import { regionForMuscle } from '../MuscleMap.jsx';
import InfoDot from '../InfoDot.jsx';
import MassObject, { massEquivalent } from './massObjects.jsx';
import { exerciseLabel, PR_WEIGHT_TYPES } from '../../utils.js';

/* ── colour ────────────────────────────────────────────────────────────
   Six palette tokens, assigned by the muscle region's position in a fixed
   list. Fixed, so the same muscle is the same colour every session; spread
   across the list, so the regions that actually co-occur in one session
   (chest+shoulders+triceps, lats+traps+biceps, quads+hams+glutes+calves)
   land on different colours rather than two neighbours drawing the same
   swatch. --bad is deliberately excluded: red reads as an error in a
   legend, not as a body part. */
const REGION_ORDER = [
  'chest', 'shoulders', 'triceps', 'biceps', 'forearms', 'lats',
  'traps', 'lower_back', 'core', 'quads', 'hamstrings', 'glutes', 'calves',
];
const PALETTE = ['--m-training', '--m-nutrition', '--m-strength', '--m-recovery', '--m-energy', '--m-body'];

function regionColor(region) {
  const i = REGION_ORDER.indexOf(region);
  if (i < 0) return 'var(--faint)';
  return `var(${PALETTE[i % PALETTE.length]})`;
}

const REGION_LABEL = {
  chest: 'Chest', shoulders: 'Shoulders', triceps: 'Triceps', biceps: 'Biceps',
  forearms: 'Forearms', lats: 'Lats', traps: 'Upper back', lower_back: 'Lower back',
  core: 'Core', quads: 'Quads', hamstrings: 'Hamstrings', glutes: 'Glutes', calves: 'Calves',
};

/* ── intensity ─────────────────────────────────────────────────────────
   Three tiers because skos-cal-v1 has three MET tiers; a 1-10 RPE slider
   would ask for a precision the model then throws away. The bars are the
   label -- one, two, three -- so the row is read before any word is. */
const TIERS = [
  { key: 'light', label: 'Light', flames: 1, color: 'var(--m-body)', hint: 'Easy pace, plenty left' },
  { key: 'moderate', label: 'Moderate', flames: 2, color: 'var(--m-strength)', hint: 'Working, but steady' },
  { key: 'hard', label: 'Hard', flames: 3, color: 'var(--m-energy)', hint: 'Near everything you had' },
];

/** One, two or three bars: read as a level before the word is. */
const Level = ({ of }) => <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">{[7, 12, 17].map((h, i) => <rect key={h} x={1.5 + i * 6} y={18.5 - h} width="4.6" height={h} rx="1.8" fill="currentColor" opacity={i < of ? 1 : 0.26} />)}</svg>;

const n0 = (v) => Math.round(v).toLocaleString('en-IN');

/** A bar that fills when it is first seen. */
function Bar({ part, color, i = 0, on }) {
  return <span className="wk-bar" aria-hidden="true" style={{ '--c': color }}><b style={{ transform: `scaleX(${on ? part : 0})`, transitionDelay: `${i * 60}ms` }} /></span>;
}

function Part({ title, info, infoTitle, infoLabel, aside, children }) {
  return (
    <section className="card rc-part">
      <h2>{title}{info && <InfoDot label={infoLabel || title} title={infoTitle}>{info}</InfoDot>}{aside && <small>{aside}</small>}</h2>
      {children}
    </section>
  );
}

/* ══════════════════════════════════════════════════════════════════════ */

export default function SessionRecap({
  result,
  askIntensity = false,
  onPickIntensity,
  onSkipIntensity,
  intensity,
  burn,
  burnLoading = false,
  burnSource,
  cardioResult,
  cardioName = (x) => x,
  u,
  onShareWorkout,
  onShareCommunities,
  onDone,
}) {
  const [fill, seen] = useSeen(0.01);
  const breakdown = result?.breakdown || [];
  const setsDone = Number(result?.setsDone) || 0;
  const setsPlanned = Number(result?.setsPlanned) || 0;

  /* Volume per muscle REGION, largest first. Built from the sets actually
     logged, so an exercise skipped mid-session contributes nothing rather
     than contributing its prescription. */
  const muscleSplit = useMemo(() => {
    const byRegion = new Map();
    let total = 0;
    for (const b of breakdown) {
      const region = regionForMuscle(b.muscle);
      if (!region) continue;               // unknown muscle: excluded, not bucketed as "Other"
      const v = Number(b.volume) || 0;
      if (v <= 0) continue;
      byRegion.set(region, (byRegion.get(region) || 0) + v);
      total += v;
    }
    if (!total) return null;
    return {
      total,
      parts: [...byRegion.entries()]
        .map(([region, volume]) => ({
          region,
          volume,
          pct: volume / total,
          color: regionColor(region),
          label: REGION_LABEL[region] || region,
        }))
        .sort((a, b) => b.volume - a.volume),
    };
  }, [breakdown]);

  const topVolume = useMemo(
    () => breakdown.reduce((m, b) => Math.max(m, Number(b.volume) || 0), 0),
    [breakdown],
  );

  const equiv = useMemo(() => massEquivalent(result?.volume), [result?.volume]);

  const strengthKcal = Number(burn?.kcal) || 0;
  const cardioKcal = Number(cardioResult?.totalCalories) || 0;
  const totalKcal = strengthKcal + cardioKcal;

  const fmtVol = (kg) => `${Math.round(u.weightNum(kg, { decimals: 0 })).toLocaleString()}`;

  const weighed = Number(result?.volume) > 0;
  const facts = [
    result?.durationMin != null && ['Time', n0(result.durationMin), 'min'],
    weighed && ['Volume', fmtVol(result.volume), u.weightUnit],
    setsPlanned ? ['Sets', n0(setsDone), setsPlanned > setsDone ? `of ${setsPlanned}` : ''] : result?.exercises && ['Exercises', n0(result.exercises), ''],
  ].filter(Boolean);

  /* ── the moment, shared by both steps ── */
  const top = (
    <section className="rc-top">
      <div className="rc-glow" aria-hidden="true" />
      <div className="rc-seal" aria-hidden="true">
        <Art name="trophy" size={132} eager />
      </div>
      <p>{result?.name}</p>
      <h1>Workout complete</h1>
      <dl style={{ '--n': facts.length }}>
        {facts.map(([label, value, unit]) => <div key={label}><dt>{label}</dt><dd>{value}{unit && <small>{unit}</small>}</dd></div>)}
      </dl>
    </section>
  );

  /* ═══ STEP 1: one question, asked once ═══ */
  if (askIntensity) {
    return (
      <div className="rc" ref={fill}>
        {top}
        <section className="rc-ask">
          <h2>How hard was that?</h2>
          <p>Your answer sets the calorie estimate.</p>
          <div className="card cl-list">
            {TIERS.map((t) => (
              <button key={t.key} type="button" className="rc-tier" onClick={() => onPickIntensity?.(t.key)}>
                <span className="cl-chip" style={{ '--t': t.color, '--tb': `color-mix(in srgb, ${t.color} 14%, transparent)`, '--s': '44px' }}><Level of={t.flames} /></span>
                <span className="wk-pickrow__say"><b>{t.label}</b><small>{t.hint}</small></span>
                <Glyph name="right" size={17} w={2.2} className="cl-chev" />
              </button>
            ))}
          </div>
          <button type="button" className="rc-skip" onClick={onSkipIntensity}>Skip the calorie estimate</button>
        </section>
      </div>
    );
  }

  const tier = TIERS.find((x) => x.key === intensity);
  /* ═══ STEP 2: the recap ═══ */
  return (
    <div className="rc" ref={fill} data-seen={seen || undefined}>
      {top}

      {!!result?.prs?.length && (
        <Part title={result.prs.length === 1 ? 'A new personal record' : 'New personal records'}>
          <ul className="rc-prs">
            {result.prs.flatMap((p) => (p.records || []).map((r) => {
              const isWeight = PR_WEIGHT_TYPES.has(r.type);
              const show = (v) => (isWeight ? `${u.weightNum(v, { decimals: 1 })} ${u.weightUnit}` : v);
              return (
                <li key={`${p.name}-${r.type}`}>
                  <span className="cl-chip" style={{ '--t': 'var(--gold)', '--tb': 'rgb(var(--gold-rgb) / .13)', '--s': '42px' }}><Icon name="trophy" size={19} /></span>
                  <span className="wk-pickrow__say"><b>{exerciseLabel(p.name)}</b><small>{r.label}{r.previous !== null && r.previous !== undefined ? `, was ${show(r.previous)}` : ''}</small></span>
                  <strong>{show(r.value)}</strong>
                </li>
              );
            }))}
          </ul>
        </Part>
      )}

      {burnLoading && <section className="card rc-part"><h2>Energy burned</h2><div className="skeleton-title" style={{ width: '46%', height: 40, marginTop: 10 }} /></section>}
      {!burnLoading && totalKcal > 0 && (
        <Part
          title="Energy burned"
          aside={tier ? `Rated ${tier.label.toLowerCase()}` : null}
          infoLabel="the calorie estimate"
          infoTitle="About this estimate"
          info={(
            <div className="space-y-2">
              {burn && <p>Best estimate <strong>{burn.kcal} kcal</strong>{burn.lower_kcal && burn.upper_kcal ? <>, likely between <strong>{burn.lower_kcal} and {burn.upper_kcal} kcal</strong></> : null}.</p>}
              {!!burn?.notes?.length && <ul className="space-y-1 list-disc pl-4">{burn.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
              <p style={{ color: 'var(--mute)' }}>Source: {burnSource || 'Estimated by Barbell'}{burn?.model_version ? `, ${burn.model_version}` : ''}</p>
            </div>
          )}
        >
          <p className="rc-num" style={{ '--c': 'var(--m-energy)' }}><Roll value={totalKcal} /><small>kcal</small></p>
          {burn?.lower_kcal && burn?.upper_kcal && <p className="rc-note">Likely between {burn.lower_kcal + cardioKcal} and {burn.upper_kcal + cardioKcal}</p>}
          {/* The split only appears when there genuinely are two parts. */}
          {strengthKcal > 0 && cardioKcal > 0 && (
            <>
              <div className="rc-stack" aria-hidden="true"><i style={{ flexGrow: strengthKcal, background: 'var(--m-training)' }} /><i style={{ flexGrow: cardioKcal, background: 'var(--m-energy)' }} /></div>
              <ul className="rc-key">
                <li><i style={{ background: 'var(--m-training)' }} />Lifting <b>{strengthKcal}</b></li>
                <li><i style={{ background: 'var(--m-energy)' }} />Cardio <b>{cardioKcal}</b></li>
              </ul>
            </>
          )}
          {(cardioResult?.items || []).length > 0 && cardioKcal > 0 && (
            <ol className="wk-lines">
              {cardioResult.items.map((item, i) => (
                <li key={i}><span>{cardioName(item.id)}</span><small>{Math.max(1, Math.round((item.segments || []).reduce((a, s) => a + (s.durationSec || 0), 0) / 60))} min, {item.calories} kcal</small></li>
              ))}
            </ol>
          )}
        </Part>
      )}

      {muscleSplit && (
        <Part
          title="Where the work went"
          infoLabel="the muscle split"
          infoTitle="How this is split"
          info={<>Each exercise&rsquo;s volume is credited to its main muscle, then grouped into body regions. Assisting muscles are not counted twice, so the bar always adds up to all of what you lifted.</>}
        >
          <div className="rc-stack" aria-hidden="true">{muscleSplit.parts.map((p) => <i key={p.region} style={{ flexGrow: p.pct, background: p.color }} />)}</div>
          <ul className="rc-key">{muscleSplit.parts.map((p) => <li key={p.region}><i style={{ background: p.color }} />{p.label} <b>{Math.round(p.pct * 100)}%</b></li>)}</ul>
          {/* Per exercise, against the biggest one: against the session total
              every bar on a four-exercise day would look the same. */}
          <ul className="wk-shares">
            {breakdown.map((b, i) => (
              <li key={b.id || i}>
                <p><b>{exerciseLabel(b.name)}</b><span>{b.volume > 0 ? `${fmtVol(b.volume)} ${u.weightUnit}` : `${b.reps} reps`}</span></p>
                <Bar i={i} on={seen} color={regionColor(regionForMuscle(b.muscle))} part={topVolume > 0 && b.volume > 0 ? Math.max(0.04, b.volume / topVolume) : 0} />
                <small>{b.sets} {b.sets === 1 ? 'set' : 'sets'}, {b.reps} reps</small>
              </li>
            ))}
          </ul>
        </Part>
      )}

      {equiv && (
        <Part
          title="Total weight moved"
          infoLabel="total weight moved"
          infoTitle="Total weight moved"
          info={<>Every set added up: reps &times; weight, across the whole session. It is not what you lifted in one go. It is the total that went through your hands today.</>}
        >
          <div className="rc-mass">
            <div><p className="rc-num"><Roll value={u.weightNum(result.volume, { decimals: 0 })} /><small>{u.weightUnit}</small></p><p className="rc-note">About {equiv.countLabel} × {equiv.label}</p></div>
            <span><MassObject shape={equiv.key} size={52} /></span>
          </div>
        </Part>
      )}

      <div className="rc-do">
        <button type="button" className="btn-primary btn-lg btn-block" onClick={onDone}>Done</button>
        {result?.workoutId && (
          <div>
            <button type="button" className="btn btn-lg" onClick={onShareWorkout}><Glyph name="share" size={18} w={1.9} />Share</button>
            <button type="button" className="btn btn-lg" onClick={onShareCommunities}><Icon name="users" size={18} />Community</button>
          </div>
        )}
      </div>
    </div>
  );
}
