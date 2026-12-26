/**
 * TIME. Says it as people do ("7:30 AM"); opens drums for the hour, the
 * minute and AM or PM. Done keeps it. So does tapping away, once a drum has
 * been turned; Escape does not.
 *
 * It answers like <input type="time">: onChange({ target: { value } }) with
 * "HH:MM" on a 24-hour clock, or "" when cleared.
 */
import { useMemo, useRef, useState } from 'react';
import Field from './Field.jsx';
import Popup from './Popup.jsx';
import Wheel, { Drums } from './Wheel.jsx';
import { minuteChoices, parseTime, timeKey, timeLabel } from './dates.js';
import { ClockGlyph } from './glyphs.jsx';

const HOURS = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const HALVES = ['AM', 'PM'];
const two = (n) => String(n).padStart(2, '0');
const nowKey = () => { const d = new Date(); return timeKey(d.getHours(), d.getMinutes()); };
const hold = (t, min, max) => (min && t < min ? min : max && t > max ? max : t);

export function TimeDrums({ value, step = 5, min, max, onChange }) {
  const { hour, minute } = parseTime(value);
  // The list keeps the minute it opened with, so 7:33 stays there to go back to.
  const odd = useRef(minute);
  if (minute % step) odd.current = minute;
  const minutes = useMemo(() => minuteChoices(step, odd.current), [step, odd.current]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (h, m) => onChange(hold(timeKey(h, m), min, max));
  return (
    <Drums label="Hour and minute">
      <Wheel label="Hour" items={HOURS} index={hour % 12} onChange={(i) => set(i + (hour < 12 ? 0 : 12), minute)} autoFocus />
      <Wheel label="Minute" items={minutes} index={Math.max(0, minutes.indexOf(minute))} format={two} onChange={(i) => set(hour, minutes[i])} />
      <Wheel label="AM or PM" items={HALVES} index={hour < 12 ? 0 : 1} onChange={(i) => set((hour % 12) + i * 12, minute)} />
    </Drums>
  );
}

export function Readout({ value }) {
  const [clock, half] = timeLabel(value).split(' ');
  return <p className="pk-read" aria-live="polite">{clock}<small>{half}</small></p>;
}

export default function TimeField({ value, onChange, min, max, step = 5, required, now, title, placeholder = 'Choose a time', name, id, 'aria-label': label, start = '09:00', bare, ...rest }) {
  const field = useRef(null);
  const [open, setOpen] = useState(false);
  const time = parseTime(value) ? String(value).slice(0, 5) : '';
  const [draft, setDraft] = useState(null);
  const turned = useRef(false);
  const show = () => { setDraft(hold(time || start, min, max)); turned.current = false; setOpen((o) => !o); };
  const give = (v) => {
    setOpen(false);
    if (v !== time) onChange?.({ target: { value: v, name, id }, currentTarget: { value: v, name, id } });
  };
  return (
    <>
      <Field {...rest} ref={field} id={id} name={name} label={label} text={timeLabel(time)} placeholder={placeholder} open={open} onOpen={show} glyph={!bare && <ClockGlyph />} />
      <Popup anchor={field} open={open} onClose={(how) => { if (how !== 'escape' && turned.current) give(draft); else setOpen(false); }} title={title || label} fallback="Choose a time">
        {draft && (
          <>
            <Readout value={draft} />
            <TimeDrums value={draft} step={step} min={min} max={max} onChange={(t) => { turned.current = true; setDraft(t); }} />
            {(min || max) && <p className="pk-note">Between {timeLabel(min || '00:00')} and {timeLabel(max || '23:59')}.</p>}
            <div className="pk-foot">
              <div>
                {now && <button type="button" className="pk-chip" onClick={() => give(hold(nowKey(), min, max))}>Now</button>}
                {!required && time && <button type="button" className="pk-chip is-quiet" onClick={() => give('')}>Clear</button>}
              </div>
              <button type="button" className="pk-done" onClick={() => give(draft)}>Done</button>
            </div>
          </>
        )}
      </Popup>
    </>
  );
}
