/**
 * Jarvis's own control glyphs. The shared Icon set (components/Icon.jsx)
 * covers the module icons; these are the few controls only this screen
 * uses, kept here so they ship in Jarvis's lazy chunk and nowhere else.
 * Same grammar as Icon.jsx: 24px grid, round line ends, currentColor.
 */
const P = {
  send: 'M12 19V5M5 12l7-7 7 7',
  stop: 'M7 7h10v10H7z',
  mic: 'M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3ZM19 11a7 7 0 0 1-14 0M12 18v3',
  micOff: 'M3 3l18 18M9 9v3a3 3 0 0 0 5.1 2.1M15 9.3V6a3 3 0 0 0-5.7-1.3M19 11a7 7 0 0 1-1.3 4.1M5 11a7 7 0 0 0 10.6 6M12 18v3',
  volume: 'M11 5 6 9H3v6h3l5 4zM15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13',
  volumeOff: 'M11 5 6 9H3v6h3l5 4zM22 9l-6 6M16 9l6 6',
  history: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2',
  plus: 'M12 5v14M5 12h14',
  close: 'M18 6 6 18M6 6l12 12',
  check: 'M20 6 9 17l-5-5',
  alert: 'M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z',
  undo: 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
  open: 'M7 17 17 7M8 7h9v9',
  activity: 'M3 12h4l3-8 4 16 3-8h4',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  dot: 'M12 12h.01',
  skip: 'M5 12h14',
  ban: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM5.6 5.6l12.8 12.8',
  sliders: 'M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M14 4v4M8 10v4M16 16v4',
  loop: 'M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 0 1-3 3H3',
  power: 'M12 3v8M6.4 7.4a8 8 0 1 0 11.2 0',
  chat: 'M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z',
  chevronDown: 'M6 9l6 6 6-6',
};

export default function JIcon({ name, size = 18, strokeWidth = 1.9, className }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth}
      strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true" focusable="false">
      <path d={P[name] || P.dot} />
    </svg>
  );
}

/** The shared Icon name for each registry module. */
export const MODULE_ICON = {
  members: 'users',
  memberships: 'card',
  payments: 'rupee',
  finance: 'chart',
  trainers: 'whistle',
  attendance: 'calendar',
  messages: 'chat',
  followups: 'phone',
  insights: 'trending',
  plans: 'receipt',
  settings: 'settings',
  staff: 'users',
  leads: 'inbox',
  nav: 'grid',
  help: 'sparkle',
  analytics: 'trending',
  notifications: 'bell',
  lists: 'clipboard',
  workflows: 'bolt',
  navigation: 'grid',
  ai_communication: 'chat',
};

/** Muted hue per module, as a CSS colour on the dark stage. Never neon. */
export const MODULE_HUE = {
  members: '#8DB7D6',
  memberships: '#B7A6D9',
  payments: '#8FC4A4',
  finance: '#8FC4A4',
  trainers: '#B7A6D9',
  attendance: '#D9B48A',
  messages: '#86BFC2',
  followups: '#B7A6D9',
  insights: '#C9A98F',
  plans: '#D9B48A',
  settings: '#A7B0BD',
  staff: '#A7B0BD',
  leads: '#D9A3A3',
  nav: '#A7B0BD',
  help: '#8DB7D6',
  analytics: '#C9A98F',
  notifications: '#86BFC2',
  lists: '#8DB7D6',
  workflows: '#B7A6D9',
  navigation: '#A7B0BD',
  ai_communication: '#B7A6D9',
};
