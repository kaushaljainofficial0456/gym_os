/**
 * The one exercise picker -- search + muscle/equipment chips + results.
 * The workout builder and the in-session "Add exercise" both use it, so
 * they share the same alias-aware search (GET /workouts/exercises). With
 * no text and no filter it shows `fallback` (the cached full library).
 *
 * Each row has two controls: the name opens the exercise's detail (demo,
 * muscles, form cue) through `onPick`, and the round "+" adds it straight
 * away through `onQuickAdd`, without leaving the search. Without
 * `onQuickAdd` a row is a single button that picks.
 *
 * "By muscle" swaps the search for the 3D body: turn it, tap a muscle,
 * and the list underneath is that muscle's exercises (MusclePicker).
 */
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api.js';
import { exerciseLabel } from '../../utils.js';
import Icon from '../Icon.jsx';
import Glyph from './glyphs.jsx';

const REGIONS = [['chest', 'Chest'], ['back', 'Back'], ['shoulders', 'Shoulders'], ['arms', 'Arms'], ['legs', 'Legs'], ['core', 'Core']];
const EQUIP = [['barbell', 'Barbell'], ['dumbbell', 'Dumbbell'], ['machine', 'Machine'], ['cable', 'Cable'], ['bodyweight', 'Bodyweight'], ['kettlebell', 'Kettlebell'], ['bands', 'Bands']];

const pretty = (s) => String(s || '').replace(/_/g, ' ').toLowerCase();

// The picker (and with it the muscle map) loads only when "By muscle" is
// opened; the 3D body inside it is lazier still.
const MusclePicker = lazy(() => import('../anatomy/MusclePicker.jsx'));
const MUSCLE_ALIASES = {
  CHEST: ['CHEST', 'UPPER CHEST', 'LOWER CHEST'],
  'FRONT DELTS': ['FRONT DELTS', 'SHOULDERS'],
  'SIDE DELTS': ['SIDE DELTS', 'SHOULDERS'],
  'REAR DELTS': ['REAR DELTS', 'SHOULDERS'],
  'LOWER BACK': ['LOWER BACK', 'POSTERIOR CHAIN'],
  HAMSTRINGS: ['HAMSTRINGS', 'POSTERIOR CHAIN'],
  ABS: ['ABS', 'CORE'],
};
const GROUP_LABEL = {
  CHEST: 'Chest', 'FRONT DELTS': 'Front delts', 'SIDE DELTS': 'Side delts', 'REAR DELTS': 'Rear delts', TRAPS: 'Traps',
  'UPPER BACK': 'Upper back', LATS: 'Lats', BICEPS: 'Biceps', TRICEPS: 'Triceps', FOREARMS: 'Forearms', ABS: 'Abs',
  CORE: 'Core', 'LOWER BACK': 'Lower back', GLUTES: 'Glutes', QUADS: 'Quads', HAMSTRINGS: 'Hamstrings', CALVES: 'Calves',
};

function ChipRow({ options, value, onChange, label }) {
  return (
    <div className="wk-fchips no-scrollbar" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={v} type="button" className="wk-fchip" aria-pressed={value === v}
          onClick={() => onChange(v === value ? '' : v)}>
          {text}
        </button>
      ))}
    </div>
  );
}

/**
 * MULTI-SELECT (`selected` + `onToggle`): a row tap selects or deselects,
 * the circle on the left shows the order the exercises will be added in,
 * and the "i" opens the detail (`onPick`). The session uses this, so a
 * member can pick several exercises in one go instead of re-opening the
 * search for each.
 */
export default function ExerciseSearchList({ fallback, addedIds, onPick, onQuickAdd, selected, onToggle, placeholder = 'Search exercises' }) {
  const [mode, setMode] = useState('search'); // search | body
  const [muscle, setMuscle] = useState(null);
  const [q, setQ] = useState('');
  const [region, setRegion] = useState('');
  const [equip, setEquip] = useState('');
  const [results, setResults] = useState(null); // null => show fallback
  const [loading, setLoading] = useState(false);
  const cache = useRef(new Map());

  useEffect(() => {
    const active = q.trim() || region || equip;
    if (!active) { setResults(null); setLoading(false); return undefined; }
    const key = `${q.trim().toLowerCase()}|${region}|${equip}`;
    if (cache.current.has(key)) { setResults(cache.current.get(key)); return undefined; }
    setLoading(true);
    const h = setTimeout(async () => {
      try {
        const p = new URLSearchParams();
        if (q.trim()) p.set('q', q.trim());
        if (region) p.set('region', region);
        if (equip) p.set('equipment', equip);
        const r = await api(`/workouts/exercises?${p.toString()}`);
        const list = r.exercises || [];
        cache.current.set(key, list);
        setResults(list);
      } catch { setResults([]); } finally { setLoading(false); }
    }, 250);
    return () => clearTimeout(h);
  }, [q, region, equip]);

  const byMuscle = useMemo(() => {
    if (!muscle) return [];
    const want = new Set(MUSCLE_ALIASES[muscle] || [muscle]);
    return (fallback || []).filter((x) => want.has(String(x.primary_muscle || '').toUpperCase()));
  }, [muscle, fallback]);

  const list = mode === 'body' ? byMuscle : (results ?? (fallback || []));
  const say = (x) => [pretty(x.primary_muscle), pretty(x.equipment)].filter(Boolean).join(', ').replace(/^./, (c) => c.toUpperCase());
  const none = mode === 'body'
    ? muscle && fallback && 'No exercises for this muscle in your library yet.'
    : !loading && (results != null || fallback != null) && (q.trim() ? `Nothing called “${q.trim()}” here.` : 'Nothing matches these filters.');
  return (
    <div className="wk-sheet">
      <div className="segmented wk-modes" role="tablist" aria-label="Find exercises">
        <button type="button" role="tab" className="segmented-item flex-1" aria-selected={mode === 'search'} onClick={() => setMode('search')}>Search</button>
        <button type="button" role="tab" className="segmented-item flex-1" aria-selected={mode === 'body'} onClick={() => setMode('body')}>By muscle</button>
      </div>
      {mode === 'search' ? (
        <>
          <label className="wk-search"><Glyph name="search" size={19} /><input className="input" type="search" aria-label="Search exercises" placeholder={placeholder} value={q} onChange={(e) => setQ(e.target.value)} /></label>
          <div className="wk-filters">
            <ChipRow options={REGIONS} value={region} onChange={setRegion} label="Filter by muscle group" />
            <ChipRow options={EQUIP} value={equip} onChange={setEquip} label="Filter by equipment" />
          </div>
        </>
      ) : (
        <>
          <Suspense fallback={<div className="wk-bodywait" aria-hidden="true" />}>
            <MusclePicker selected={muscle} onSelect={setMuscle} />
          </Suspense>
          <p className="wk-musclehead" aria-live="polite">
            {muscle
              ? <><b>{GROUP_LABEL[muscle] || pretty(muscle)}</b> {fallback ? `${byMuscle.length} ${byMuscle.length === 1 ? 'exercise' : 'exercises'}` : 'loading'}</>
              : 'Tap a muscle to see its exercises'}
          </p>
        </>
      )}
      <div className="wk-found" aria-busy={loading || undefined} data-old={loading || undefined}>
        {fallback == null && results == null && <div className="wk-waiting" aria-label="Loading the library">{[0, 1, 2, 3, 4].map((i) => <span key={i} className="skeleton" />)}</div>}
        {!list.length && none && <p className="wk-none">{none}</p>}
        {list.length > 0 && (
          <ul className="card cl-list wk-picks">
            {list.slice(0, 40).map((x) => {
              const name = exerciseLabel(x.name);
              const added = addedIds?.has(x.id);
              const meta = added ? 'In your workout' : say(x);
              const order = onToggle && selected ? selected.indexOf(x.id) : -1;
              const on = order >= 0;
              if (onToggle) {
                return (
                  <li key={x.id} className="wk-pickrow" data-on={on || undefined} data-has={added || undefined}>
                    <button type="button" className="wk-pickrow__main" aria-pressed={on} disabled={added}
                      aria-label={added ? `${name}, already in your workout` : on ? `${name}, selected ${order + 1}. Tap to remove` : `Select ${name}`}
                      onClick={() => onToggle(x)}>
                      <span className="wk-pickrow__tick" aria-hidden="true">{added ? <Glyph name="tick" size={16} w={2.8} /> : on ? <b key={order}>{order + 1}</b> : null}</span>
                      <span className="wk-pickrow__say"><b>{name}</b><small>{meta}</small></span>
                    </button>
                    {onPick && <button type="button" className="wk-plus is-quiet" aria-label={`About ${name}`} onClick={() => onPick(x)}><Glyph name="info" size={20} w={1.8} /></button>}
                  </li>
                );
              }
              return (
                <li key={x.id} className="wk-pickrow" data-has={added || undefined}>
                  <button type="button" className="wk-pickrow__main" disabled={!onQuickAdd && added} onClick={() => onPick(x)}>
                    <span className="wk-pickrow__say"><b>{name}</b><small>{meta}</small></span>
                    {!onQuickAdd && added && <Icon name="check" size={17} strokeWidth={2.4} />}
                  </button>
                  {onQuickAdd && (
                    <button type="button" className="wk-plus" disabled={added} aria-label={added ? `${name} added` : `Add ${name}`} onClick={() => onQuickAdd(x)}>
                      <Glyph key={added} name={added ? 'tick' : 'plus'} size={19} w={2.4} />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
