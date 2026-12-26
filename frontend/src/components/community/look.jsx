/** A group's colour and mark, chosen the same way when it is made and later. */
import { Choice } from './bits.jsx';
import { THEME_KEYS, themeOf } from './identity.jsx';

export const MARKS = [
  ['flame', 'Flame'], ['bolt', 'Lightning'], ['bicep', 'Arm'], ['strength', 'Dumbbell'], ['run', 'Running'], ['bike', 'Bike'], ['medal', 'Medal'], ['target', 'Target'], ['mountain', 'Mountain'], ['sunrise', 'Sunrise'],
];

export default function Look({ theme, mark, onTheme, onMark }) {
  return (
    <>
      <Choice label="Colour" options={THEME_KEYS.map((k) => ({ value: k, swatch: themeOf(k).fg, said: themeOf(k).label }))} value={theme} onChange={onTheme} />
      <Choice label="Mark" options={[{ value: null, label: 'Aa', said: 'Initials' }, ...MARKS.map(([k, said]) => ({ value: k, icon: k, said }))]} value={MARKS.some(([k]) => k === mark) ? mark : null} onChange={onMark} />
    </>
  );
}
