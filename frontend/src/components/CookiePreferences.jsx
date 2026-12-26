// The cookie preferences window (opened from the cookie bar, or a member's
// Settings). Loaded when it is opened: see CookieConsent.jsx.
import { useState } from 'react';
import { useDialog } from './UI.jsx';

export default function CookiePreferencesModal({ onClose, onSave, current }) {
  const panelRef = useDialog(true, onClose);
  const [prefs, setPrefs] = useState({
    essential: true,
    preferences: current?.preferences ?? false,
    analytics: current?.analytics ?? false,
    marketing: current?.marketing ?? false,
  });

  const toggle = (key) => {
    if (key === 'essential') return; // cannot toggle
    setPrefs((p) => ({ ...p, [key]: !p[key] }));
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}
      role="dialog" aria-modal="true" aria-labelledby="cookie-prefs-title">
      <div className="scrim !z-0 anim-fadeIn" />

      <div
        ref={panelRef}
        className="relative w-full sm:max-w-lg max-h-[85vh] flex flex-col sheet anim-scaleIn"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-handle sm:hidden" />
        <div className="sheet-header">
          <h2 id="cookie-prefs-title" className="t-card flex-1">Cookie preferences</h2>
          {/* Was '✕' — a text glyph that inherits the body font's weight,
              so it never optically matched the SVG icons elsewhere. */}
          <button onClick={onClose} className="chrome-btn btn-icon justify-center" aria-label="Close">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Categories */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          <CategoryCard
            title="Essential"
            required
            description="Keeps you signed in and the app working. Always on."
            enabled
            locked
          />
          <CategoryCard
            title="Preferences"
            description="Remembers choices like whether you've seen the app tour."
            enabled={prefs.preferences}
            onToggle={() => toggle('preferences')}
          />
          <CategoryCard
            title="Analytics"
            description="Lets us count visits to our website. We do this without cookies."
            enabled={prefs.analytics}
            onToggle={() => toggle('analytics')}
          />
          <CategoryCard
            title="Marketing"
            description="For marketing. None are in use today."
            enabled={prefs.marketing}
            onToggle={() => toggle('marketing')}
          />
        </div>

        {/* Footer */}
        <div className="px-5 py-4 flex gap-2" style={{ borderTop: '1px solid var(--line)', paddingBottom: 'calc(16px + env(safe-area-inset-bottom, 0px))' }}>
          <button onClick={onClose} className="btn flex-1">Cancel</button>
          <button onClick={() => onSave(prefs)} className="btn-primary flex-1">Save preferences</button>
        </div>
      </div>
    </div>
  );
}

function CategoryCard({ title, description, enabled, onToggle, required, locked }) {
  return (
    <div className="p-4 space-y-2"
      style={{ borderRadius: 'var(--r-md)', border: '1px solid var(--line)', background: 'var(--bg2)' }}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <h3 className="font-grotesk text-[13px] font-bold" style={{ color: 'var(--ink)' }}>{title}</h3>
          {required && <span className="badge badge-plain">Required</span>}
        </div>
        {!locked && (
          <button
            onClick={onToggle}
            className="relative inline-flex h-[22px] w-10 items-center shrink-0 transition-colors"
            style={{
              borderRadius: 'var(--r-pill)',
              background: enabled ? 'var(--accent)' : 'rgb(var(--tint-rgb) / .18)',
              transitionDuration: 'var(--dur-base)',
            }}
            role="switch"
            aria-checked={enabled}
            aria-label={`${title} cookies`}
          >
            <span
              className="inline-block h-4 w-4 rounded-full"
              style={{
                background: enabled ? 'var(--accent-contrast)' : 'var(--panel)',
                boxShadow: '0 1px 2px rgba(0,0,0,.25)',
                transform: enabled ? 'translateX(21px)' : 'translateX(3px)',
                transition: 'transform var(--dur-base) var(--ease-out), background-color var(--dur-base) ease',
              }}
            />
          </button>
        )}
      </div>
      <p className="t-sub" style={{ fontSize: '.75rem' }}>{description}</p>
    </div>
  );
}
