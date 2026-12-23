import { useState, useEffect, useRef, createContext, useContext, useCallback } from 'react';

// Cookie categories that the app actually uses:
//   Essential  — auth tokens (pos_token, sk_token, pos_user). Cannot reject.
//   Preferences — App Tour completion (localStorage UX state).
//   Analytics   — None currently loaded. Reserved for future.
//   Marketing   — None currently loaded. Reserved for future.
const COOKIE_POLICY_VERSION = '1.0';
const STORAGE_KEY = 'sk_cookie_consent';

const CookieCtx = createContext(null);

export function useCookieConsent() {
  return useContext(CookieCtx);
}

/**
 * CookieConsentProvider wraps the app and provides:
 *  - consent state (which categories are accepted)
 *  - Banner (renders itself when consent hasn't been given)
 *  - openPreferences() to re-open the preferences modal
 */
export function CookieConsentProvider({ children }) {
  const [consent, setConsent] = useState(null);
  const [showBanner, setShowBanner] = useState(false);
  // The preferences window, once it has been asked for. Few people ever open
  // it, so its code is not part of everyone's first download.
  const [PrefsModal, setPrefsModal] = useState(null);

  // Load stored consent on mount
  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const stored = JSON.parse(raw);
        if (stored.version === COOKIE_POLICY_VERSION) {
          setConsent(stored);
          setShowBanner(false);
          return;
        }
      }
    } catch { /* ignore */ }
    // No valid consent found — show banner
    setShowBanner(true);
  }, []);

  const save = useCallback((categories) => {
    const data = { version: COOKIE_POLICY_VERSION, categories, acceptedAt: new Date().toISOString() };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    setConsent(data);
    setShowBanner(false);
    setPrefsModal(null);
  }, []);

  const acceptAll = useCallback(() => {
    save({ essential: true, preferences: true, analytics: true, marketing: true });
  }, [save]);

  const rejectOptional = useCallback(() => {
    save({ essential: true, preferences: false, analytics: false, marketing: false });
  }, [save]);

  const openPreferences = useCallback(() => {
    import('./CookiePreferences.jsx')
      .then((m) => setPrefsModal(() => m.default))
      .catch(() => { /* no connection: the banner and its buttons are still there */ });
  }, []);

  const value = {
    consent,
    categories: consent?.categories || { essential: true, preferences: false, analytics: false, marketing: false },
    hasDecided: !!consent,
    acceptAll,
    rejectOptional,
    openPreferences,
    save,
  };

  return (
    <CookieCtx.Provider value={value}>
      {children}
      {showBanner && <CookieBanner onAcceptAll={acceptAll} onRejectOptional={rejectOptional} onManage={openPreferences} />}
      {PrefsModal && <PrefsModal onClose={() => setPrefsModal(null)} onSave={save} current={consent?.categories} />}
    </CookieCtx.Provider>
  );
}

/**
 * The banner used to be a tall block of legal prose pinned over the bottom
 * of the screen — it covered the entire tab bar, so the first thing a new
 * user saw was an app they couldn't navigate. It is now a compact bar with
 * the two decisions side by side, sitting ABOVE the tab bar rather than on
 * top of it, and it says what it does in one line instead of five.
 */
function CookieBanner({ onAcceptAll, onRejectOptional, onManage }) {
  /* THE OFFSET HAS TO COME FROM WHETHER A TAB BAR IS ACTUALLY THERE.
   *
   * This was a hardcoded 64px, which is the client tab bar's height --
   * correct inside the app, and wrong everywhere else. On the login and
   * signup pages there is no tab bar, so the banner floated 64px up into
   * the middle of the form and sat on top of the buttons it was covering.
   * Measured, so it is right on every screen and stays right if the bar's
   * height ever changes. */
  const [lift, setLift] = useState(0);
  const boxRef = useRef(null);
  useEffect(() => {
    // The bar floats, so what it costs is the distance from its top edge
    // to the bottom of the screen -- home-indicator inset included.
    const measure = () => {
      const bar = document.querySelector('.gtb__track');
      setLift(bar ? Math.max(0, Math.round(window.innerHeight - bar.getBoundingClientRect().top)) : 0);
    };
    measure();
    window.addEventListener('resize', measure);
    // The bar mounts with the layout, which can be a frame after this.
    const t = setTimeout(measure, 300);
    return () => { window.removeEventListener('resize', measure); clearTimeout(t); };
  }, []);

  /* A FIXED BANNER HAS TO PAY FOR ITS OWN SPACE.
   *
   * Sitting at the bottom stopped it floating over the middle of the
   * login form, but it still covered whatever the page ends with -- on
   * login, the Privacy Policy and refund links. Reserving its height as
   * page padding means that content can still be scrolled clear of it
   * rather than being permanently underneath. Removed when the banner
   * goes, so nothing is left behind once a choice is made. */
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return undefined;
    const apply = () => {
      const h = Math.round(el.getBoundingClientRect().height);
      document.body.style.setProperty('padding-bottom', `calc(${h + lift + 20}px + env(safe-area-inset-bottom, 0px))`);
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => { ro.disconnect(); document.body.style.removeProperty('padding-bottom'); };
  }, [lift]);

  return (
    <div
      className="fixed inset-x-0 z-50 px-3 anim-fadeUp"
      role="region"
      aria-label="Cookie choices"
      style={{ animationDuration: '0.35s', bottom: lift ? `${lift + 10}px` : 'calc(10px + env(safe-area-inset-bottom, 0px))' }}
    >
      {/* Narrower and shorter than it was: this is a notice, not a
          dialog, and at full width with a three-line paragraph it read
          as the main content of the page it was covering. */}
      <div ref={boxRef} className="max-w-md mx-auto px-3.5 py-3"
        style={{ background: 'var(--panel)', border: '1px solid var(--line)', borderRadius: 'var(--r-lg)', boxShadow: 'var(--e-3)' }}>
        <p className="text-[11.5px] leading-snug" style={{ color: 'var(--ink)' }}>
          We use cookies to keep you signed in. Analytics and marketing cookies are optional.
        </p>
        <div className="flex items-center gap-1.5 mt-2.5">
          <button onClick={onAcceptAll} className="btn-primary btn-sm flex-1 !text-[11.5px]">Accept all</button>
          <button onClick={onRejectOptional} className="btn btn-sm flex-1 !text-[11.5px]">Reject optional</button>
          <button onClick={onManage} className="btn-ghost btn-sm !text-[11.5px] shrink-0">Manage</button>
        </div>
      </div>
    </div>
  );
}
