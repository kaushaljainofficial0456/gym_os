/**
 * DATE. Says the day in words; opens a month to tap or swipe. One tap picks
 * the day and closes. The month's name flips to three drums for a day far
 * away, and `far` (a birthday) opens on them.
 *
 * It answers like the <input type="date"> it stands in for:
 * onChange({ target: { value } }) with "YYYY-MM-DD", or "" when cleared.
 *
 *   required    no Clear
 *   min, max    days outside cannot be picked
 *   bare        no drawing beside the words, for a tight row
 */
import { useMemo, useRef, useState } from 'react';
import Calendar from './Calendar.jsx';
import Field from './Field.jsx';
import Popup from './Popup.jsx';
import Wheel, { Drums } from './Wheel.jsx';
import { MONTHS, addDays, clamp, dayKey, dayLabel, dayName, daysIn, isDay, monthName, monthOf, parts, todayKey, within } from './dates.js';
import { CalendarGlyph, Chevron } from './glyphs.jsx';

const range = (from, to) => Array.from({ length: Math.max(1, to - from + 1) }, (_, i) => from + i);

/** Day, month and year on drums. Reports the day in the middle. */
export function DayDrums({ value, min, max, onChange }) {
  const { year, month, day } = parts(value);
  const now = parts(todayKey()).year;
  const years = useMemo(() => range(min ? parts(min).year : now - 100, max ? parts(max).year : now + 10), [min, max, now]);
  const days = useMemo(() => range(1, daysIn(year, month)), [year, month]);
  const months = useMemo(() => range(1, 12), []);
  const set = (y, m, d) => onChange(clamp(dayKey(y, m, Math.min(d, daysIn(y, m))), min, max));
  return (
    <Drums label="Day, month and year">
      <Wheel label="Day" items={days} index={day - 1} onChange={(i) => set(year, month, i + 1)} autoFocus />
      <Wheel label="Month" items={months} index={month - 1} format={(m) => MONTHS[m - 1]} wide onChange={(i) => set(year, i + 1, day)} />
      <Wheel label="Year" items={years} index={Math.max(0, years.indexOf(year))} onChange={(i) => set(years[i], month, day)} />
    </Drums>
  );
}

/** The month, and behind its name the drums. */
export function DayPane({ value, min, max, far, onPick, end, children }) {
  const today = todayKey();
  const [drums, setDrums] = useState(!!far);
  const [draft, setDraft] = useState(() => clamp(value || (far ? addDays(today, -365 * 25) : today), min, max));
  if (drums) {
    return (
      <>
        <div className="pk-view is-drums">
          <div className="pk-cal-head">
            <button type="button" className="pk-title" aria-expanded="true" onClick={() => setDrums(false)} aria-label={`${monthName(monthOf(draft))}. Show the month`}>
              <span>{monthName(monthOf(draft))}</span><Chevron />
            </button>
          </div>
          <DayDrums value={draft} min={min} max={max} onChange={setDraft} />
          <div aria-hidden="true" />
        </div>
        <div className="pk-foot">
          <div>{children}</div>
          <button type="button" className="pk-done" onClick={() => onPick(draft)} aria-label={`Done: ${dayName(draft)}`}>Done</button>
        </div>
      </>
    );
  }
  return (
    <>
      <div className="pk-view">
        <Calendar value={value} start={draft} onPick={onPick} min={min} max={max} today={today} titleOpen={false}
          onTitle={(shown) => { setDraft(shown); setDrums(true); }} />
      </div>
      {(children || end) && <div className="pk-foot"><div>{children}</div>{end}</div>}
    </>
  );
}

/** The days people mean most, if they can be picked at all. */
export function DayChips({ value, min, max, onPick }) {
  const today = todayKey();
  return [['Yesterday', -1], ['Today', 0], ['Tomorrow', 1]].map(([name, n]) => {
    const key = addDays(today, n);
    if (!within(key, min, max)) return null;
    // Looking back or ahead, never both: a birthday has no "Tomorrow".
    if (n === 1 && max && max.slice(0, 10) <= today) return null;
    if (n === -1 && min && min.slice(0, 10) >= today) return null;
    return <button key={name} type="button" className="pk-chip" aria-pressed={value === key} onClick={() => onPick(key)}>{name}</button>;
  });
}

export default function DateField({ value, onChange, min, max, required, far, title, placeholder = 'Choose a date', name, id, 'aria-label': label, chips = !far, bare, ...rest }) {
  const field = useRef(null);
  const [open, setOpen] = useState(false);
  const day = isDay(value) ? String(value).slice(0, 10) : '';
  const give = (v) => {
    setOpen(false);
    if (v !== day) onChange?.({ target: { value: v, name, id }, currentTarget: { value: v, name, id } });
  };
  return (
    <>
      <Field {...rest} ref={field} id={id} name={name} label={label} text={dayLabel(day)} placeholder={placeholder} open={open} onOpen={() => setOpen((o) => !o)} glyph={!bare && <CalendarGlyph />} />
      <Popup anchor={field} open={open} onClose={() => setOpen(false)} title={title || label} fallback="Choose a date">
        <DayPane value={day} min={min || undefined} max={max || undefined} far={far} onPick={give}>
          {(chips || (!required && day)) && (
            <>
              {chips && <DayChips value={day} min={min} max={max} onPick={give} />}
              {!required && day && <button type="button" className="pk-chip is-quiet" onClick={() => give('')}>Clear</button>}
            </>
          )}
        </DayPane>
      </Popup>
    </>
  );
}
