import Icon, { ICON_NAMES } from '../Icon.jsx';
/**
 * COMMUNITY IDENTITY — what a community looks like before you know anything
 * about it.
 *
 * A friend community has no logo and no upload. It has a name, a colour and
 * an optional mark, and that is deliberate: asking eight friends to design a
 * badge before they can start training together is a worse product than
 * giving every group an identity that already looks finished.
 *
 * COLOUR COMES FROM THE SAME METRIC PALETTE the rest of the product uses
 * (theme.css), so every choice is legible on both the light and the dark
 * ground and none of it is a hard-coded hex. That is also why there are six
 * options rather than a colour picker -- a picker can produce a community
 * nobody can read.
 */

export const COMMUNITY_THEMES = {
  ember: { key: 'ember', label: 'Ember', fg: 'var(--m-energy)', bg: 'var(--m-energy-bg)' },
  violet: { key: 'violet', label: 'Violet', fg: 'var(--m-training)', bg: 'var(--m-training-bg)' },
  sage: { key: 'sage', label: 'Sage', fg: 'var(--m-body)', bg: 'var(--m-body-bg)' },
  ocean: { key: 'ocean', label: 'Ocean', fg: 'var(--m-recovery)', bg: 'var(--m-recovery-bg)' },
  champagne: { key: 'champagne', label: 'Champagne', fg: 'var(--m-strength)', bg: 'var(--m-strength-bg)' },
  steel: { key: 'steel', label: 'Steel', fg: 'var(--accent)', bg: 'var(--accent-soft)' },
};

export const THEME_KEYS = Object.keys(COMMUNITY_THEMES);
export const themeOf = (key) => COMMUNITY_THEMES[key] || COMMUNITY_THEMES.ember;

/** The gym community's own colour. Neutral on purpose: the gym is the place
 *  you train, the friend communities are the people you chose. */
export const GYM_THEME = { key: 'gym', label: 'Gym', fg: 'var(--accent)', bg: 'var(--accent-soft)' };

/** Up to two letters, from the first two words. "Beast Squad" -> BS. */
export function initialsOf(name) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  const letters = words.slice(0, 2).map((w) => [...w][0]).join('');
  return letters.toUpperCase();
}

/**
 * The community's avatar: its mark if it has one, otherwise its initials, on
 * a gradient of its own colour.
 */
export function IdentityMark({ name, theme, mark, size = 44, className, style }) {
  const t = theme === 'gym' ? GYM_THEME : themeOf(theme);
  const fontSize = mark ? Math.round(size * 0.46) : Math.round(size * 0.36);
  return (
    <span
      aria-hidden="true"
      className={className}
      style={{
        width: size,
        height: size,
        display: 'grid',
        placeItems: 'center',
        flexShrink: 0,
        borderRadius: Math.max(10, Math.round(size * 0.28)),
        background: `linear-gradient(135deg, color-mix(in srgb, ${t.fg} 38%, transparent), color-mix(in srgb, ${t.fg} 10%, transparent))`,
        border: `1px solid color-mix(in srgb, ${t.fg} 34%, transparent)`,
        color: t.fg,
        fontWeight: 800,
        fontSize,
        letterSpacing: '.02em',
        lineHeight: 1,
        ...style,
      }}
    >
      {/* A stored mark is an ICON NAME now, not an emoji. Emoji were
          different artwork on every platform, ignored the palette, and
          sat on their own baseline -- so one community's chosen mark
          looked like a different mark to each member. Falls back to the
          initials if the name is not one this build knows, which is what
          an older stored emoji will do. */}
      {mark && ICON_NAMES.includes(mark)
        ? <Icon name={mark} size={Math.round(size * 0.5)} strokeWidth={2} />
        : initialsOf(name)}
    </span>
  );
}
