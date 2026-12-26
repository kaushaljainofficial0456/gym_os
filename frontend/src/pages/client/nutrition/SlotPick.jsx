/** Which meal food goes to. A list behind a word that reads
 *  as part of the sentence: "Add to Lunch". */
import { SLOTS } from '../../../components/nutrition/logger/plate.js';
import { Select } from '../../../components/pick/index.js';

const OPTIONS = SLOTS.map((s) => ({ value: s.key, label: s.label }));

export default function SlotPick({ value, onChange, label = 'Which meal' }) {
  return (
    <Select className="nt-slot" value={value} onChange={onChange} aria-label={label} options={OPTIONS} />
  );
}
