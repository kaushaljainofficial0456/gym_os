/** Taken today or not, one tap each. Kept on this phone (day.js takenOn). */
import { memo, useState } from 'react';
import { Glyph } from '../../../components/nutrition/logger/glyphs.jsx';
import { saveTaken, takenOn } from './day.js';

export default memo(function Supplements({ clientId, today, list }) {
  const [taken, setTaken] = useState(() => takenOn(clientId, today));
  if (!list?.length) return null;
  const flip = (id) => setTaken((cur) => {
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    saveTaken(clientId, today, next);
    return next;
  });
  return (
    <section className="card nt-sup" aria-label="Supplements today">
      <h2><span>Supplements</span><span>{list.filter((s) => taken.includes(s.id)).length} of {list.length} taken</span></h2>
      <div>
        {list.map((s) => {
          const on = taken.includes(s.id);
          return (
            <button key={s.id} type="button" aria-pressed={on} onClick={() => flip(s.id)}>
              <i aria-hidden="true">{on && <Glyph name="check" size={13} sw={3} />}</i>{s.name}{s.dose && <small>{s.dose}</small>}
            </button>
          );
        })}
      </div>
    </section>
  );
});
