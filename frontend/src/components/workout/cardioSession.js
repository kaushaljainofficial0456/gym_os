/**
 * A LIVE CARDIO SESSION, worked out away from the page.
 *
 * Changing the speed closes the piece you were on and starts another, so a
 * run that went from 8 to 10 km/h is costed as both. `segments` are the
 * closed pieces: [{ params, durationSec }].
 */
import { activityFields, metFor } from '../../cardioActivities.js';

const KG = 70;
const burn = (item, params, seconds, kg) => {
  if (!(seconds > 0)) return 0;
  const weight = Number(kg) || KG;
  // Body mass reaches metFor so the ergometer equations (watts -> oxygen
  // cost) can run; without it a ride with power entered fell back to the
  // generic effort table.
  return Math.round(metFor(item.id, params, item.effort, weight) * 3.5 * weight / 200 * (seconds / 60));
};

export const secondsOf = (item) => (item?.segments || []).reduce((s, x) => s + (Number(x.durationSec) || 0), 0);

/** What one activity burned: its closed pieces, each at its own settings. */
export const kcalOf = (item, kg) => (item?.segments || []).reduce((s, x) => s + burn(item, x.params, Math.max(6, x.durationSec || 0), kg), 0);

/** Everything so far, with the piece still running `seconds` long. */
export const kcalSoFar = (items, activeId, seconds, kg) => items.reduce((s, it) => s + kcalOf(it, kg) + (it.id === activeId ? burn(it, it.currentParams, seconds, kg) : 0), 0);

/** The running piece, closed at `seconds`. */
export const closePiece = (items, activeId, seconds, nextParams) => items.map((it) => (it.id !== activeId ? it : {
  ...it,
  segments: [...(it.segments || []), { params: { ...it.currentParams }, durationSec: seconds }],
  ...(nextParams ? { currentParams: { ...nextParams } } : {}),
}));

/** Ready to run: nothing done yet, at the settings it was added with. */
export const begin = (items, id) => items.map((it) => (it.id === id ? { ...it, segments: [], currentParams: { ...it.params } } : it));

/** What was done, for the summary and for the server. An activity that never
 *  got going is left out of both. */
export const finished = (items, kg) => items.filter((it) => secondsOf(it) > 0).map((it) => ({ ...it, calories: kcalOf(it, kg) }));

/** A machine's settings to start from. An optional one (its power) stays
 *  empty: it would outrank the resistance the member did set. */
export const defaultParams = (id) => Object.fromEntries(activityFields(id).filter((f) => f.placeholder && !f.optional).map((f) => [f.key, f.placeholder]));

/** "10 km/h, 1% incline" */
export function settingsText(params, id) {
  if (!params) return '';
  // Skipping counts turns of the rope, everything else with a speed is km/h.
  const turns = activityFields(id).some((f) => f.key === 'speed' && f.unit === 'RPM');
  const say = [
    params.speed && (turns ? `${params.speed} a minute` : `${params.speed} km/h`), params.incline && `${params.incline}% incline`, params.watts && `${params.watts} W`,
    params.resistance && `resistance ${params.resistance}`, params.level && `level ${params.level}`,
    params.distance && `${params.distance} km`, params.pace,
  ].filter(Boolean).join(', ');
  return say.charAt(0).toUpperCase() + say.slice(1);
}

/** How far one tap moves a setting. */
export const stepFor = (field) => ({ speed: field.unit === 'RPM' ? 5 : 0.5, watts: 10, distance: 0.5, incline: 0.5 }[field.key] || 1);
