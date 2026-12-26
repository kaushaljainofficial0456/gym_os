/**
 * DATE AND TIME in one field, set one after the other: the day first, then
 * its time. The two readings at the top say what is set and go back to
 * either. Answers like <input type="datetime-local">: "YYYY-MM-DDTHH:MM".
 */
import { useRef, useState } from 'react';
import { DayPane } from './DateField.jsx';
import Field from './Field.jsx';
import Popup from './Popup.jsx';
import { Readout, TimeDrums } from './TimeField.jsx';
import { clamp, dayLabel, isDay, parseTime, timeKey, timeLabel, todayKey } from './dates.js';
import { CalendarGlyph } from './glyphs.jsx';

/** The next whole hour: the likeliest answer to "when?" with none given. */
const soon = () => timeKey((new Date().getHours() + 1) % 24, 0);

export default function DateTimeField({ value, onChange, min, max, step = 5, required, title, placeholder = 'Choose a day and time', name, id, 'aria-label': label, ...rest }) {
  const field = useRef(null);
  const [open, setOpen] = useState(false);
  const [part, setPart] = useState(0);
  const [draft, setDraft] = useState({ day: '', time: '' });
  const set = isDay(value) ? { day: String(value).slice(0, 10), time: parseTime(String(value).slice(11)) ? String(value).slice(11, 16) : '00:00' } : null;
  const show = () => { setDraft(set || { day: clamp(todayKey(), min, max), time: soon() }); setPart(0); setOpen((o) => !o); };
  const hold = (v) => (min && v < min.slice(0, 16) ? min.slice(0, 16) : max && v > max.slice(0, 16) ? max.slice(0, 16) : v);
  const give = (v) => {
    setOpen(false);
    if (v !== (set ? `${set.day}T${set.time}` : '')) onChange?.({ target: { value: v, name, id }, currentTarget: { value: v, name, id } });
  };
  const done = <button type="button" className="pk-done" onClick={() => give(hold(`${draft.day}T${draft.time}`))}>Done</button>;
  const clear = !required && set && <button type="button" className="pk-chip is-quiet" onClick={() => give('')}>Clear</button>;
  return (
    <>
      <Field {...rest} ref={field} id={id} name={name} label={label} text={set ? `${dayLabel(set.day)}, ${timeLabel(set.time)}` : ''} placeholder={placeholder} open={open} onOpen={show} glyph={<CalendarGlyph />} />
      <Popup anchor={field} open={open} onClose={() => setOpen(false)} title={title || label} fallback="Choose a day and time">
        <div className="pk-tabs" role="tablist" style={{ '--at': part }}>
          <i aria-hidden="true" />
          <button type="button" role="tab" aria-selected={part === 0} onClick={() => setPart(0)}>{dayLabel(draft.day)}</button>
          <button type="button" role="tab" aria-selected={part === 1} onClick={() => setPart(1)}>{timeLabel(draft.time)}</button>
        </div>
        {part === 0 ? (
          <DayPane value={draft.day} min={min} max={max} end={done} onPick={(day) => { setDraft((d) => ({ ...d, day })); setPart(1); }}>{clear || null}</DayPane>
        ) : (
          <>
            <div className="pk-view is-drums">
              <Readout value={draft.time} />
              <TimeDrums value={draft.time} step={step} onChange={(time) => setDraft((d) => ({ ...d, time }))} />
              <div aria-hidden="true" />
            </div>
            <div className="pk-foot"><div>{clear}</div>{done}</div>
          </>
        )}
      </Popup>
    </>
  );
}
