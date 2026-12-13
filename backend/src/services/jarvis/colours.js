/**
 * Colours as owners say them -- "royal and white", "black and yellow",
 * "lal aur kala", "#F5C518" -- for the gym's two brand colours.
 * Fixed hex values: the same words always give the same colour, and
 * the owner sees them on the preview before anything changes.
 */

// Longest names first, so "royal blue" wins over "blue" and "sky blue" over "sky".
const COLOURS = [
  ['royal blue', '#1D4ED8'], ['navy blue', '#1E3A8A'], ['sky blue', '#38BDF8'], ['light blue', '#60A5FA'], ['dark blue', '#1E3A8A'],
  ['dark green', '#166534'], ['light green', '#4ADE80'], ['olive green', '#6B8E23'], ['bottle green', '#0B5D3B'],
  ['dark red', '#991B1B'], ['wine red', '#722F37'], ['dark grey', '#374151'], ['dark gray', '#374151'], ['light grey', '#D1D5DB'], ['light gray', '#D1D5DB'],
  ['royal', '#1D4ED8'], ['navy', '#1E3A8A'], ['blue', '#2563EB'], ['sky', '#38BDF8'], ['teal', '#0D9488'], ['turquoise', '#14B8A6'], ['cyan', '#06B6D4'],
  ['green', '#16A34A'], ['olive', '#6B8E23'], ['mint', '#34D399'], ['lime', '#84CC16'],
  ['red', '#DC2626'], ['crimson', '#B91C1C'], ['maroon', '#7F1D1D'], ['wine', '#722F37'], ['burgundy', '#800020'],
  ['orange', '#F97316'], ['saffron', '#F4A300'], ['yellow', '#FACC15'], ['gold', '#D4A017'], ['golden', '#D4A017'], ['amber', '#F59E0B'], ['mustard', '#D4A72C'],
  ['purple', '#7C3AED'], ['violet', '#8B5CF6'], ['lavender', '#A78BFA'], ['pink', '#EC4899'], ['magenta', '#D946EF'], ['peach', '#FDBA74'],
  ['brown', '#8B5A2B'], ['beige', '#E8D9B5'], ['cream', '#F5F0E1'], ['silver', '#C0C0C0'], ['grey', '#6B7280'], ['gray', '#6B7280'],
  ['black', '#111111'], ['white', '#FFFFFF'],
  // Hindi, as speech gives it
  ['lal', '#DC2626'], ['laal', '#DC2626'], ['kala', '#111111'], ['kaala', '#111111'], ['kaale', '#111111'], ['neela', '#2563EB'], ['nila', '#2563EB'],
  ['hara', '#16A34A'], ['peela', '#FACC15'], ['pila', '#FACC15'], ['safed', '#FFFFFF'], ['sufed', '#FFFFFF'], ['sunehra', '#D4A017'], ['narangi', '#F97316'],
  ['gulabi', '#EC4899'], ['baingani', '#7C3AED'], ['jamuni', '#7C3AED'], ['bhura', '#8B5A2B'], ['aasmani', '#38BDF8'],
];
const BY_HEX = new Map();
for (const [name, hex] of COLOURS) if (!BY_HEX.has(hex)) BY_HEX.set(hex, name);
const NAMES = COLOURS.map(([n]) => n.replace(/ /g, '\\s+')).join('|');
const ANY = new RegExp(`#[0-9a-f]{6}\\b|#[0-9a-f]{3}\\b|\\b(?:${NAMES})\\b`, 'gi');
const TO = new RegExp(`\\b(?:to|into|in|as|with)\\s+(?:a\\s+|the\\s+)?(?=#[0-9a-f]{3}|(?:${NAMES})\\b)`, 'i');

const hexOf = (word) => {
  const w = word.toLowerCase().replace(/\s+/g, ' ');
  if (w.startsWith('#')) return (w.length === 4 ? `#${[...w.slice(1)].map((c) => c + c).join('')}` : w).toUpperCase();
  return COLOURS.find(([n]) => n === w)?.[1] || null;
};

/** The colours named in `text`, in the order said: [{ name, hex }]. */
export function coloursIn(text) {
  const t = String(text || '');
  // "from black and red to royal and white": only the colours after "to"
  const to = t.match(TO);
  const from = to ? t.slice(to.index) : t;
  const out = [];
  for (const m of from.matchAll(ANY)) {
    const hex = hexOf(m[0]);
    if (hex && !out.some((x) => x.hex === hex)) out.push({ name: m[0].toLowerCase().replace(/\s+/g, ' '), hex });
  }
  return out;
}

/** "#1D4ED8" -> "royal blue"; an unnamed colour stays its code. */
export function colourName(hex) {
  if (!hex) return '';
  const name = BY_HEX.get(String(hex).toUpperCase());
  return name ? (name === 'royal' ? 'royal blue' : name) : String(hex).toUpperCase();
}

/** "red and black" for the preview and the reply. */
export const pairName = (a, b) => (a && b ? `${colourName(a)} and ${colourName(b)}` : 'the Barbell look');
