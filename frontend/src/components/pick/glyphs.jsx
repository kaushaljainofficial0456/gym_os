/** The few drawings the pickers need, kept here so the folder stands alone. */
const G = ({ size = 18, w = 2, children }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={w} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);
const WAY = { down: 'm6 9 6 6 6-6', left: 'm15 6-6 6 6 6', right: 'm9 6 6 6-6 6' };
export const Chevron = ({ way = 'down', size = 18 }) => <G size={size} w={2.3}><path d={WAY[way]} /></G>;
export const CalendarGlyph = () => <G w={1.8}><rect x="3.5" y="5" width="17" height="15.5" rx="3.5" /><path d="M3.5 10h17M8 3v4M16 3v4" /></G>;
export const ClockGlyph = () => <G w={1.8}><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></G>;
export const CheckGlyph = ({ size = 18 }) => <G size={size} w={2.5}><path d="m5 12.5 4.5 4.5L19 7.5" /></G>;
export const SearchGlyph = () => <G w={2}><circle cx="11" cy="11" r="6.5" /><path d="m20 20-4.2-4.2" /></G>;
