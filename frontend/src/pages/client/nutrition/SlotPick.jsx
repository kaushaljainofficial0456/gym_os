/** Which meal food goes to. The phone's own picker, over a word that reads
 *  as part of the sentence: "Add to Lunch". */
import { Glyph } from '../../../components/nutrition/logger/glyphs.jsx';
import { SLOTS, slotLabel } from '../../../components/nutrition/logger/plate.js';

export default function SlotPick({ value, onChange, label = 'Which meal' }) {
  return (
    <span className="nt-slot">
      <span aria-hidden="true">{slotLabel(value)}<Glyph name="down" size={15} sw={2.4} /></span>
      <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
        {SLOTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
      </select>
    </span>
  );
}
