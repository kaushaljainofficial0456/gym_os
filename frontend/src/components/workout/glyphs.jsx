/** The small line glyphs the workout screens share, drawn to the same rules
 *  as components/Icon.jsx (24px grid, round ends). */
const PATHS = {
  tick: 'm5 12.6 4.6 4.6L19.4 7',
  minus: 'M6 12h12',
  plus: 'M12 5.5v13M5.5 12h13',
  close: 'M7 7l10 10M17 7 7 17',
  right: 'm9 18 6-6-6-6',
  down: 'm6 9 6 6 6-6',
  grip: 'M5 8.5h14M5 15.5h14',
  drop: 'm4 7 6 6 3.5-3.5L20 16m0-5v5h-5',
  link: 'M9.5 14.5 14.5 9.5M10.5 6.8l1.7-1.7a4.4 4.4 0 0 1 6.2 6.2l-1.7 1.7M13.5 17.2l-1.7 1.7a4.4 4.4 0 0 1-6.2-6.2l1.7-1.7',
  swap: 'M4 8h14m-3.5-3.5L18 8l-3.5 3.5M20 16H6m3.5 3.5L6 16l3.5-3.5',
  share: 'M12 15V3.5M8 7l4-3.8L16 7M5 12v6.5A2.5 2.5 0 0 0 7.5 21h9a2.5 2.5 0 0 0 2.5-2.5V12',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM20 20l-4-4',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 11v5M12 8h.01',
  edit: 'M4 20h4L19.2 8.8a2.4 2.4 0 0 0 0-3.4l-.6-.6a2.4 2.4 0 0 0-3.4 0L4 16v4ZM13.5 6.5l4 4',
  bin: 'M4 7h16M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7M6 7l.9 11.2A2 2 0 0 0 8.9 20h6.2a2 2 0 0 0 2-1.8L18 7',
};

export default function Glyph({ name, size = 18, w = 2, className }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={w} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
