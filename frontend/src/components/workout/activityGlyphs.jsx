/** One line glyph per activity, drawn to the rules of glyphs.jsx, so a list
 *  of thirty can be read by its pictures. */
const dot = (x, y, r) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${r * 2} 0 ${r} ${r} 0 1 0-${r * 2} 0`;

const PATHS = {
  run: `${dot(15.4, 4.6, 1.8)}M8.2 10.4 11.8 7.6l3.2 1.6 1.6 2.6h2.8M13 8.4l-2.2 5.2 3.6 2.4-.8 5M10.8 13.6l-1.6 3H5.2`,
  walk: `${dot(12.8, 4.4, 1.8)}M12.4 8.4 11 14l3 2.6 1.2 4.4M11 14l-1.2 3.4L7.6 21M12.4 8.4 9 10.4v3.2M12.6 9l2.2 2.6 2.4.8`,
  bike: `${dot(5.8, 16.2, 3.6)}${dot(18.2, 16.2, 3.6)}M5.8 16.2 9.4 9.4h6.2l2.6 6.8M9.4 9.4l3 6.8H5.8M12.4 16.2l3.2-6.8-.8-3.2h2.6M7.8 7.2h3`,
  row: 'M3 14.4c1.4 3.2 4 4.8 9 4.8s7.6-1.6 9-4.800H3ZM8.2 14.4 17.8 4.800M16 3.800l4.2 4.2',
  ellipse: 'M3.5 15.800a8.5 4.2 0 1 0 17 0 8.5 4.2 0 1 0-17 0M9 15.2 7.2 4.500M15 16.4 17 6',
  stairs: 'M3.5 19.500h4.200v-4.200h4.200v-4.200h4.200V6.900h4.4',
  poles: 'M7.5 3.500v17M16.5 3.500v17M4.8 17h5.400M13.8 17h5.4',
  rope: 'M6 3.500v5.200M18 3.500v5.200M6 8.700c0 16 12 16 12 0',
  waves: 'M3 9c1.5-3.6 3-3.6 4.5 0s3 3.6 4.5 0 3-3.6 4.5 0 3 3.6 4.5 0M3 16c1.5-3.6 3-3.6 4.5 0s3 3.6 4.5 0 3-3.6 4.5 0 3 3.6 4.5 0',
  bolt: 'M13 3 5.2 13.400h5.600L10.3 21l8.2-10.800h-6L13 3Z',
  mountain: 'M3 19 9.3 7.200l3.9 6.7 2.1-3L21 19H3Z',
  swim: `${dot(17.2, 8, 2)}M3 12.6 8.6 7.800l5.6 5M3 17.400c1.5-1.5 3-1.5 4.5 0s3 1.5 4.5 0 3-1.5 4.5 0 3 1.5 4.5 0`,
  shuttle: 'M8.4 12.2 12.6 4M11.8 15.6 20 11.400M10.2 13.8 17.2 6.800M12.6 4c2.2.3 3.5 1.2 4.6 2.800C18.8 7.9 19.7 9.2 20 11.400M8.4 12.200l3.4 3.4-1.9 2.200a2.6 2.6 0 0 1-3.7-3.700l2.2-1.900Z',
  racket: `${dot(14.4, 9.2, 5.6)}M10.4 13.2 4 19.600M11 8l4.6 4.600M13.2 5.800l4.6 4.6`,
  ball: `${dot(12, 12, 8.6)}M12 8.200l3.6 2.6-1.4 4.200H9.800l-1.4-4.200L12 8.200ZM12 8.200V3.600M15.6 10.800l4.5-1.500M14.2 15l2.8 3.800M9.8 15 7 18.800M8.4 10.8 3.9 9.3`,
  hoop: `${dot(12, 12, 8.6)}M12 3.400v17.200M3.4 12h17.200M6 5.900c3 3.6 3 8.6 0 12.200M18 5.900c-3 3.6-3 8.6 0 12.2`,
  bat: `M19.8 4.2 15.4 8.600M13.4 6.800l3.8 3.8-8.6 8.600a1.7 1.7 0 0 1-2.4 0l-1.4-1.400a1.7 1.7 0 0 1 0-2.400l8.6-8.600Z${dot(18.4, 18, 1.8)}`,
  stick: `M17 3.5 11.2 16.400a4.6 4.6 0 0 1-4.2 2.700H5.800a2.1 2.1 0 0 1 0-4.200h2.8${dot(17.6, 18.4, 1.7)}`,
  oval: 'M4.8 19.200C2.8 12 12 2.8 19.2 4.800c2 7.2-7.2 16.4-14.4 14.400ZM9 15l6-6M10 12l2 2M12 10l2 2',
  disc: 'M3 10.200a9 4.2 0 1 0 18 0 9 4.2 0 1 0-18 0M3 10.200v2.600C3 15.1 7 17 12 17s9-1.9 9-4.200v-2.6',
  glove: 'M7.5 20h8.800v-3.400c1.7-1 2.7-2.8 2.7-5V9.200a5 5 0 0 0-5-5h-3a4.7 4.7 0 0 0-4.7 4.700v1.300a2.6 2.6 0 0 0-.3 5.200l1.5.700V20ZM7.5 16.600h8.800M6.3 10.200h4.7',
  belt: 'M3 8.500h7M14 8.500h7M3 12h7M14 12h7M10 7.200h4v6h-4v-6ZM10.8 13.2 8 20M13.2 13.2 16 20',
  clip: 'M7 9.200v-.7a5 5 0 0 1 10 0v7a5 5 0 0 1-10 0v-1.700M7 9.200l2.7 4.4',
  music: `${dot(6.5, 17.3, 2.5)}${dot(16.5, 15.3, 2.5)}M9 17.300V6l10-2.200v11.5`,
  sit: `${dot(12, 5, 2)}M12 9.200v4.600M12 9.200c-2.6.5-4 2.7-4.9 5.200M12 9.200c2.6.5 4 2.7 4.9 5.200M4.2 19c3-3.4 5.2-5 7.8-5s4.8 1.6 7.8 5H4.200Z`,
  flag: `M9 20.200V3.600l8.5 3.900L9 11.400M4.5 20.200h9${dot(18.2, 19, 1.3)}`,
  skate: `M5 4.500h5.200v4.900l6.3 1.900a3 3 0 0 1 2.2 2.900v1.900H5V4.500Z${dot(8, 18.9, 1.5)}${dot(15.6, 18.9, 1.5)}`,
};

const OF = {
  treadmill_run: 'run', incline_walk: 'walk', cycling: 'bike', rowing_machine: 'row', elliptical: 'ellipse', stair_climber: 'stairs', assault_bike: 'bike',
  ski_erg: 'poles', jump_rope: 'rope', battle_ropes: 'waves', sprint_intervals: 'bolt',
  running: 'run', walking: 'walk', road_cycling: 'bike', hiking: 'mountain', swimming: 'swim', stair_climbing_real: 'stairs',
  badminton: 'shuttle', football: 'ball', cricket: 'bat', basketball: 'hoop', tennis: 'racket', table_tennis: 'racket', squash: 'racket', volleyball: 'ball',
  hockey: 'stick', kabaddi: 'run', rugby: 'oval', handball: 'ball', pickleball: 'racket', boxing: 'glove', martial_arts: 'belt', climbing: 'clip',
  dancing: 'music', yoga: 'sit', pilates: 'sit', golf: 'flag', skating: 'skate', ultimate_frisbee: 'disc',
};

export default function ActivityGlyph({ id, size = 21, w = 1.7 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={w} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[OF[id]] || PATHS.run} />
    </svg>
  );
}
