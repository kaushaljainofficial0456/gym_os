/**
 * UnitSwitch — the small "ft/in · cm" or "kg · lb" toggle above the height
 * and weight wheels in onboarding.
 *
 * It used to be two `flex-1` buttons in a container only as wide as the
 * wheel, so "ft / in" wrapped onto two lines in an 11px pill. This is one
 * centred segmented control with room for its labels, and it says which
 * unit is on (aria-pressed) rather than only showing it in colour.
 */
export default function UnitSwitch({ options, value, onChange, label, t }) {
  return (
    <div className="flex justify-center mb-4">
      <div
        role="group"
        aria-label={label}
        className="inline-flex p-1 rounded-full"
        style={{ border: `1px solid ${t.border}` }}
      >
        {options.map(([u, text]) => {
          const on = value === u;
          return (
            <button
              key={u}
              type="button"
              aria-pressed={on}
              onClick={() => { if (!on) onChange(u); }}
              className="min-w-[64px] px-4 rounded-full font-grotesk text-[13px] font-semibold whitespace-nowrap transition-colors"
              style={{
                minHeight: 34,
                background: on ? t.accent : 'transparent',
                color: on ? 'var(--bg)' : t.mute,
              }}
            >
              {text}
            </button>
          );
        })}
      </div>
    </div>
  );
}
