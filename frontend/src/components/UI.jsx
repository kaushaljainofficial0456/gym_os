import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useCountUp } from '../utils.js';
import { cls } from '../utils.js';
import Icon from './Icon.jsx';
import Art from './Art.jsx';

/**
 * SHARED UI PRIMITIVES
 *
 * Every export here keeps its original prop signature — these are consumed
 * by ~40 pages and a rename would be a refactor, not a redesign. What
 * changed in the design pass is what they RENDER: sizes now come from the
 * type scale in theme.css, colour from tokens, and states (loading,
 * disabled, error, empty) from the shared component classes rather than
 * per-component one-offs. New capability is added as OPTIONAL props so
 * existing call sites are untouched.
 */

export function Card({ children, className, style, hover }) {
  return <div className={cls('card p-5', hover && 'card-hover', className)} style={style}>{children}</div>;
}

/**
 * `eyebrow` / `onBack` are optional additions: a page that sits one level
 * down in a stack (Part 9's navigation rule) can now show where it came
 * from without every page hand-rolling its own back affordance.
 */
export function PageHeader({ title, sub, right, className, eyebrow, onBack }) {
  return (
    <div className={cls('flex items-end justify-between flex-wrap gap-3', className)}>
      <div className="min-w-0">
        {onBack && (
          <button type="button" onClick={onBack} className="ws-back">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 18l-6-6 6-6" /></svg>
            Back
          </button>
        )}
        {eyebrow && <div className="t-micro mb-1.5" style={{ color: 'var(--accent)' }}>{eyebrow}</div>}
        <h1 className="t-title">{title}</h1>
        {sub && <p className="t-sub mt-1">{sub}</p>}
      </div>
      {right}
    </div>
  );
}

/**
 * `size` accepts either Tailwind classes ('w-10 h-10', the original
 * signature every existing caller passes) or a number of pixels, because
 * chrome avatars need sizes that aren't on Tailwind's 4px scale (30px in
 * the header) and `w-[30px]` in a dozen call sites is worse than one
 * branch here.
 *
 * `src` renders an uploaded profile photo. ClientLayout was hand-rolling
 * its own avatar markup purely because this component couldn't show one,
 * which is how the header ended up with a stale gradient of its own.
 */
export function Avatar({ name, src: srcProp, size = 'w-10 h-10', className, glow }) {
  const numeric = typeof size === 'number';
  const initial = name?.[0]?.toUpperCase() || '?';
  // A photo that cannot load (blocked, expired, offline) falls back to the
  // initial, not to an empty circle -- Google profile photos were blocked
  // by the site's CSP and every Google user's avatar rendered blank.
  const [failed, setFailed] = useState(null);
  const src = srcProp && failed !== srcProp ? srcProp : null;
  return (
    <div className={cls('rounded-full grid place-items-center font-grotesk font-bold border shrink-0 overflow-hidden',
      !numeric && size, glow && 'shadow-glow', className)}
      /* Was a hardcoded TEAL gradient in dark mode (rgba(10,138,133,…)) —
         a leftover from a palette two repaints ago, so every avatar in the
         dark app was rendering in a colour the design system no longer
         contains. Token-driven now, so it follows the accent like
         everything else. */
      style={{
        background: src ? 'none' : 'linear-gradient(135deg, rgb(var(--accent-rgb) / .28), rgb(var(--accent-deep-rgb) / .12))',
        borderColor: 'rgb(var(--accent-rgb) / .22)',
        color: 'var(--ink)',
        ...(numeric ? { width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.4)) } : { fontSize: '.875rem' }),
      }}
      aria-hidden="true">
      {src ? <img src={src} alt="" className="w-full h-full object-cover" referrerPolicy="no-referrer" onError={() => setFailed(src)} /> : initial}
    </div>
  );
}

/** Heights match the type scale, so a skeleton occupies exactly the space
 *  its resolved content will (no layout shift when data lands). */
export function Skeleton({ className, lines = 1 }) {
  return (
    <div className={cls('space-y-2', className)} aria-hidden="true">
      {Array.from({ length: lines }).map((_, i) => (
        <div key={i}
          className={i === 0 && lines > 1 ? 'skeleton-title' : 'skeleton-text'}
          style={{ width: lines === 1 ? '100%' : i === lines - 1 ? '60%' : '100%' }} />
      ))}
    </div>
  );
}

export function Kicker({ children, tone }) {
  return <div className={cls('kicker', tone)}>{children}</div>;
}

/**
 * `dot` is a small colour swatch for tiles that need a glance-able "this
 * one wants action" signal; omitted for neutral tiles so the ones that do
 * carry colour actually stand out.
 *
 * `trend` (optional, new) renders a signed delta next to the value —
 * direction is carried by an arrow glyph as well as colour, so it survives
 * greyscale (Part 33).
 */
export function Kpi({ label, value, prefix = '', suffix = '', dec = 0, tone, sub, dot, trend }) {
  const v = useCountUp(value, 1000, dec);
  const up = typeof trend === 'number' && trend > 0;
  const down = typeof trend === 'number' && trend < 0;
  return (
    <div className="card p-4">
      <div className="flex items-center gap-1.5 mb-2">
        {dot && <span className={cls('w-1.5 h-1.5 rounded-full shrink-0', dot)} />}
        <span className="stat-label">{label}</span>
      </div>
      <div className="flex items-baseline gap-2">
        <div className={cls('font-grotesk tabular-nums leading-none', tone)}
          style={{ fontSize: '1.625rem', fontWeight: 800, letterSpacing: '-.03em', color: tone ? undefined : 'var(--ink)' }}>
          {prefix}{v.toLocaleString('en-IN', { maximumFractionDigits: dec })}{suffix}
        </div>
        {(up || down) && (
          <span className="font-grotesk tabular-nums shrink-0" style={{ fontSize: '.75rem', fontWeight: 650, color: up ? 'rgb(var(--good-rgb))' : 'rgb(var(--bad-rgb))' }}>
            {up ? '↑' : '↓'} {Math.abs(trend)}%
          </span>
        )}
      </div>
      {sub && <div className="t-sub mt-1.5" style={{ fontSize: '.75rem' }}>{sub}</div>}
    </div>
  );
}

export function Ring({ value, max, size = 170, stroke = 12, color, label, sub }) {
  const frac = max > 0 ? Math.min(1, value / max) : 0;
  const C = 2 * Math.PI * ((size - stroke) / 2);
  const gradId = useId();
  const strokeColor = color || `url(#${gradId})`;
  return (
    <div className="relative" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" style={{ stopColor: 'var(--accent-deep, var(--accent))' }} />
            <stop offset="100%" style={{ stopColor: 'var(--accent)' }} />
          </linearGradient>
        </defs>
        <circle cx={size / 2} cy={size / 2} r={(size - stroke) / 2} fill="none" stroke="var(--line)" strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={(size - stroke) / 2} fill="none" stroke={strokeColor} strokeWidth={stroke}
          strokeLinecap="round" strokeDasharray={C} strokeDashoffset={C * (1 - frac)}
          style={{ transition: 'stroke-dashoffset .8s var(--ease-out)' }} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <div className="font-grotesk tabular-nums leading-none" style={{ fontSize: size < 90 ? (size - stroke * 2) * 0.33 : 26, fontWeight: 800, letterSpacing: '-.03em', color: 'var(--ink)' }}>{label}</div>
        {sub && <div className="t-micro mt-1.5">{sub}</div>}
      </div>
    </div>
  );
}

export function Bar({ value, max, color, label, right, height = 'h-2' }) {
  const frac = max > 0 ? Math.min(1, value / max) : 0;
  // Not --accent-grad: that is the BUTTON fill, and in the dark theme it is
  // a near-black grey within a shade of the --line track, so every bar
  // without its own colour looked empty however full it was.
  const barColor = color || 'var(--accent)';
  return (
    <div>
      {(label || right) && (
        <div className="flex justify-between items-baseline mb-1.5">
          <span className="font-grotesk" style={{ fontSize: '.8125rem', fontWeight: 600, color: 'var(--ink)' }}>{label}</span>
          <span className="font-grotesk tabular-nums" style={{ fontSize: '.75rem', color: 'var(--mute)' }}>{right}</span>
        </div>
      )}
      <div className={cls('rounded-full overflow-hidden', height)} style={{ background: 'var(--line)' }}>
        <div data-fill className="h-full rounded-full" style={{ width: `${frac * 100}%`, background: barColor, transition: 'width .7s var(--ease-out)' }} />
      </div>
    </div>
  );
}

/** Status carries a dot AND a label (never colour alone) — see `.badge`. */
export function StatusChip({ status }) {
  const meta = {
    ON_TRACK: ['On track', 'badge-good'],
    NEEDS_ATTENTION: ['Needs attention', 'badge-warn'],
    AT_RISK: ['At risk', 'badge-bad'],
    INACTIVE: ['Inactive', ''],
    // Imported by the gym, no Barbell account yet: the app has no data on them.
    NO_ACCOUNT: ['Not on Barbell yet', ''],
  }[status] || [String(status || '').replace(/_/g, ' ').toLowerCase(), ''];
  return <span className={cls('badge', meta[1])}>{meta[0]}</span>;
}

/** A true segmented control (track + thumb), not free-floating pills —
 *  these are alternative views of one thing, not separate destinations. */
/**
 * A segmented control with Apple's sliding selection: one raised thumb
 * that glides to the option you pick (measured from the option itself, so
 * options of different widths work), instead of the highlight blinking
 * from one to the next.
 */
export function Seg({ options, value, onChange, label }) {
  const track = useRef(null);
  const [thumb, setThumb] = useState(null);
  useLayoutEffect(() => {
    const place = () => {
      const el = track.current?.querySelector('[aria-selected="true"]');
      if (!el) { setThumb(null); return; }
      setThumb({ left: el.offsetLeft, width: el.offsetWidth });
    };
    place();
    if (typeof ResizeObserver === 'undefined' || !track.current) return undefined;
    const ro = new ResizeObserver(place);
    ro.observe(track.current);
    return () => ro.disconnect();
  }, [value, options.length]);
  return (
    <div className={`segmented${thumb ? ' has-thumb' : ''}`} role="tablist" aria-label={label} ref={track}>
      {thumb && <span className="segmented-thumb" aria-hidden="true" style={{ transform: `translateX(${thumb.left}px)`, width: thumb.width }} />}
      {options.map((o) => (
        <button key={o.value} role="tab" aria-selected={value === o.value}
          className="segmented-item" onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * DIALOG BEHAVIOUR — the one implementation of what every modal surface in
 * the app must do, whatever it looks like.
 *
 * Before this, Escape handling was hand-written in nine places, focus was
 * managed in none, and scroll lock existed in two. So a keyboard or
 * screen-reader user who opened any dialog stayed focused on the page
 * BEHIND it -- Tab walked through controls hidden under the scrim -- and on
 * close landed at the top of the document instead of on the button they
 * pressed. And because every dialog listened to Escape independently, one
 * keypress closed a confirmation AND the sheet under it.
 *
 *   const panelRef = useDialog(open, onClose);
 *   <div ref={panelRef}>…the dialog's own content…</div>
 *
 * While open:
 *   · focus moves inside (left alone if an autoFocus field already took it)
 *   · Tab and Shift+Tab wrap within the panel
 *   · Escape closes the TOPMOST open dialog only
 *   · the page behind cannot scroll (reference-counted, so nesting is safe)
 * On close, focus returns to whatever had it before opening.
 *
 * Pass `onClose` as null when the dialog owns a multi-step Escape of its own;
 * it still gets the rest.
 *
 * Deliberately Tab-boundary wrapping, not a focusin trap: a focusin trap
 * would pull focus back out of third-party iframes opened over a dialog
 * (Razorpay checkout), breaking payment.
 */
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
const openDialogs = [];
let scrollLocks = 0;
let overflowBeforeLock = '';

export function useDialog(open, onClose) {
  const panelRef = useRef(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; });

  useEffect(() => {
    if (!open) return undefined;
    const token = {};
    openDialogs.push(token);
    const isTop = () => openDialogs[openDialogs.length - 1] === token;
    const restoreTo = document.activeElement;

    if (scrollLocks++ === 0) {
      overflowBeforeLock = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }

    // checkVisibility skips controls inside collapsed or display:none parts
    // of the panel; where it is unsupported every candidate counts.
    // FOCUSABLE also matches controls the browser's Tab order skips: a
    // disabled button that carries a tabindex (framer-motion adds
    // tabindex="0" to anything with whileTap) and anything set to tabindex="-1". When one of those
    // was "last", focus never landed on it, the wrap below never fired, and
    // Tab walked out of the dialog onto the page behind it.
    const tabbables = () => [...(panelRef.current?.querySelectorAll(FOCUSABLE) || [])]
      .filter((el) => !el.matches(':disabled') && el.tabIndex >= 0)
      .filter((el) => (typeof el.checkVisibility === 'function' ? el.checkVisibility() : true));
    const focusPanel = () => {
      const panel = panelRef.current;
      if (!panel) return;
      if (!panel.hasAttribute('tabindex')) panel.tabIndex = -1;
      panel.focus({ preventScroll: true });
    };

    if (panelRef.current && !panelRef.current.contains(document.activeElement)) {
      const first = tabbables()[0];
      if (first) first.focus({ preventScroll: true }); else focusPanel();
    }

    const onKey = (e) => {
      if (!isTop()) return;
      if (e.key === 'Escape') {
        if (e.defaultPrevented || !onCloseRef.current) return;
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = tabbables();
      if (!items.length) { e.preventDefault(); focusPanel(); return; }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (!panelRef.current?.contains(active)) {
        e.preventDefault(); first.focus();
      } else if (e.shiftKey && (active === first || active === panelRef.current)) {
        e.preventDefault(); last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault(); first.focus();
      }
    };
    document.addEventListener('keydown', onKey);

    return () => {
      document.removeEventListener('keydown', onKey);
      const i = openDialogs.indexOf(token);
      if (i !== -1) openDialogs.splice(i, 1);
      if (--scrollLocks === 0) document.body.style.overflow = overflowBeforeLock;
      if (restoreTo?.isConnected && typeof restoreTo.focus === 'function') {
        restoreTo.focus({ preventScroll: true });
      }
    };
  }, [open]);

  return panelRef;
}

/**
 * Modal / sheet. On phones this presents as a bottom sheet (thumb-reachable,
 * with a grab handle); from `sm` up it centres as a dialog. `onBack` adds a
 * one-level-back affordance distinct from close — Part 18's rule that a
 * nested flow must never conflate ← with ✕.
 */
export function Modal({ open, onClose, title, children, wide, sub, footer, onBack }) {
  const panelRef = useDialog(open, onClose);
  if (!open) return null;
  // Portalled to <body>, and that is not a matter of taste:
  // ClientLayout.jsx wraps every page in `.anim-fadeUp`, an animation with
  // fill-mode `both` whose end keyframe leaves a transform applied forever --
  // and any ancestor with a transform becomes the containing block for
  // `position: fixed` descendants. Without this, `.scrim`'s "fixed inset-0"
  // is fixed to that wrapper rather than the viewport, so on a long page the
  // sheet opens far below the fold and looks like a dead button. Verified
  // live: the community comments sheet measured 2804px tall, starting 221px
  // above the viewport, until this portal was added.
  // z-[60], the same layer as Sheet: both portal to the end of <body>, so
  // whichever opened LAST is on top. At z-50 a confirmation asked from
  // inside a sheet ("Delete this workout?") opened BEHIND it, and the
  // Delete button looked dead.
  return createPortal((
    <div className="scrim z-[60] flex items-end sm:items-center sm:justify-center sm:p-4 anim-fadeIn"
      // stopPropagation: a portal moves the DOM, not the React tree, so a
      // scrim click still bubbled to whatever rendered this -- a confirmation
      // opened from inside a clickable row also "clicked" the row.
      onClick={(e) => { e.stopPropagation(); onClose?.(); }} role="dialog" aria-modal="true" aria-label={title}>
      <div ref={panelRef} className={cls('sheet w-full flex flex-col anim-scaleIn max-h-[92vh] sm:max-h-[90vh] outline-none', wide ? 'sm:max-w-2xl' : 'sm:max-w-md')}
        onClick={(e) => e.stopPropagation()}>
        <div className="sheet-handle sm:hidden" />
        <div className="sheet-header">
          {onBack && (
            <button onClick={onBack} aria-label="Back" className="btn-icon btn-ghost shrink-0 -ml-2">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 18l-6-6 6-6" /></svg>
            </button>
          )}
          <div className="min-w-0 flex-1">
            <h3 className="t-card line-clamp-2 break-words">{title}</h3>
            {sub && <p className="t-sub line-clamp-2 break-words" style={{ fontSize: '.75rem' }}>{sub}</p>}
          </div>
          <button className="btn-icon btn-ghost shrink-0 -mr-2" onClick={onClose} aria-label="Close">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        </div>
        <div className="overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="px-5 py-4 shrink-0" style={{ borderTop: '1px solid var(--line)', paddingBottom: 'max(16px, env(safe-area-inset-bottom))' }}>{footer}</div>}
      </div>
    </div>
  ), document.body);
}

/**
 * CONFIRMATION — the app's own dialog in place of window.confirm.
 *
 *   const [confirm, confirmDialog] = useConfirm();
 *   if (!(await confirm({ title: 'Delete this workout?', body: '…', confirmLabel: 'Delete' }))) return;
 *   // …and render {confirmDialog} once in the component.
 *
 * Fourteen actions asked through window.confirm and three reported failures
 * through window.alert: an unstyled operating-system popup in the middle of a
 * designed app, outside its focus and Escape handling, and one that some
 * in-app browsers suppress outright -- which turns a Delete button into one
 * that silently does nothing. Built on Modal, so it inherits useDialog: focus
 * starts on Close (the least destructive control), Escape cancels, and
 * focus returns to the button that asked.
 *
 * Keep `title` to the question -- it is a single line -- and put the
 * consequences in `body`, which wraps and keeps line breaks.
 *
 * `cancelLabel: null` makes it a notice with one button, for a failure the
 * person has to read before carrying on (what window.alert was used for).
 */
export function useConfirm() {
  const [request, setRequest] = useState(null);

  const confirm = useCallback((options) => new Promise((resolve) => {
    setRequest((previous) => {
      previous?.resolve(false); // a superseded question is a no
      return { confirmLabel: 'Confirm', cancelLabel: 'Cancel', danger: true, ...options, resolve };
    });
  }), []);

  const settle = (answer) => {
    request?.resolve(answer);
    setRequest(null);
  };

  const dialog = (
    <Modal
      open={!!request}
      onClose={() => settle(false)}
      title={request?.title || ''}
      footer={request && (
        <div className="flex gap-2 justify-end">
          {request.cancelLabel !== null && (
            <Button variant="secondary" onClick={() => settle(false)}>{request.cancelLabel}</Button>
          )}
          <Button variant={request.danger ? 'danger' : 'primary'} onClick={() => settle(true)}>{request.confirmLabel}</Button>
        </div>
      )}
    >
      {request?.body && <p className="t-sub" style={{ whiteSpace: 'pre-line' }}>{request.body}</p>}
    </Modal>
  );

  return [confirm, dialog];
}

/**
 * SHEET — a bottom sheet on phones, a centred dialog on desktop, with the
 * header and the actions PINNED.
 *
 * This exists because several sheets were built as one scrolling card:
 *
 *   <div className="card max-h-[88vh] overflow-y-auto"> header + body + actions
 *
 * which reads fine while the sheet is nearly empty and fails the moment
 * it holds real content. The card grows to its max height, and because
 * the whole card is the scroll container, the title scrolls away at the
 * top and the primary button scrolls off the bottom -- so saving means
 * dragging past a screenful of blurred backdrop to find the button. On a
 * phone that is most of the interaction.
 *
 * The fix is the layout the shared Modal already used: a flex column
 * whose MIDDLE is the only scrolling part. The header stays, the actions
 * stay, and the content moves between them.
 *
 * PORTALLED, always. `position: fixed` resolves against the nearest
 * transformed ancestor rather than the viewport, and this app animates
 * pages with transforms -- so a sheet rendered in place can end up
 * fixed to a card instead of the screen (it has happened more than once).
 */
export function Sheet({
  open, onClose, onBack, title, sub, children, footer, wide, labelledBy,
  closeLabel = 'Close', dismissOnBackdrop = true,
}) {
  /* useDialog also locks page scroll: on iOS a touch that starts on the
     backdrop otherwise drags the page, which is the other half of "I'm
     scrolling over a blurred screen". It is bound to `open`, not to what is
     on screen, so the lock and the focus are released the moment the sheet
     is closed, while its exit animation is still playing. */
  const panelRef = useDialog(open, onClose);
  const { mounted, closing } = useExitPresence(open);
  const drag = useDragToDismiss(panelRef, onClose);
  // Reopened while still sliding away (or after a drag): start clean.
  useEffect(() => {
    const panel = panelRef.current;
    if (open && panel) { panel.style.transform = ''; panel.style.transition = ''; delete panel.dataset.dragged; }
  }, [open, panelRef]);

  if (!mounted) return null;

  return createPortal((
    <div
      className={cls('fixed inset-0 z-[60] flex items-end sm:items-center sm:justify-center sm:p-4 sheet-scrim', closing && 'is-closing')}
      style={{ background: 'rgb(var(--bg-rgb) / .72)', backdropFilter: 'blur(4px)' }}
      onClick={(e) => { e.stopPropagation(); if (!closing && dismissOnBackdrop && e.target === e.currentTarget) onClose?.(); }}
      role="dialog"
      aria-modal={closing ? undefined : 'true'}
      aria-hidden={closing ? 'true' : undefined}
      aria-label={labelledBy ? undefined : title}
      aria-labelledby={labelledBy}
    >
      <div
        ref={panelRef}
        className={cls(
          'card w-full flex flex-col overflow-hidden rounded-b-none sm:rounded-2xl outline-none sheet-panel',
          closing && 'is-closing',
          'max-h-[92vh] sm:max-h-[90vh]',
          wide ? 'sm:max-w-2xl' : 'sm:max-w-md',
        )}
        onClick={(e) => e.stopPropagation()}
      >
        {/* The handle and the title bar are the grip: drag down to close,
            the way every phone sheet works. */}
        <div {...drag} className="shrink-0 touch-none select-none">
          <div className="sheet-handle sm:hidden" />
          {(title || sub || onClose) && (
            <div className="px-4 pt-2 pb-2 flex items-center justify-between gap-3"
                 style={{ borderBottom: '1px solid var(--line)' }}>
              {onBack && <button type="button" className="chrome-btn btn-icon justify-center shrink-0" onClick={onBack} aria-label="Back"><GlyphSvg style={{ fontSize: 17 }}><path d="m15 18-6-6 6-6" /></GlyphSvg></button>}
              <div className="min-w-0 flex-1">
                {title && <div className="font-grotesk font-bold text-[15px] leading-snug line-clamp-2 break-words" style={{ color: 'var(--ink)' }}>{title}</div>}
                {sub && <div className="text-[12px] mt-0.5 break-words" style={{ color: 'var(--mute)' }}>{sub}</div>}
              </div>
              {onClose && (
                <button className="chrome-btn btn-icon justify-center shrink-0" onClick={onClose} aria-label={closeLabel}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                    <path d="M18 6 6 18M6 6l12 12" />
                  </svg>
                </button>
              )}
            </div>
          )}
        </div>

        {/* The only scrolling region. */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-4">{children}</div>

        {/* Pinned, so the action is reachable at any content length. */}
        {footer && (
          <div className="shrink-0 px-4 py-3" style={{ borderTop: '1px solid var(--line)', paddingBottom: 'max(12px, env(safe-area-inset-bottom))' }}>
            {footer}
          </div>
        )}
      </div>
    </div>
  ), document.body);
}

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * Keeps a closed sheet on screen for its exit animation, then removes it.
 *
 * A sheet that vanishes the instant it is closed reads as a page glitch;
 * one that slides away reads as the app. `closing` is the window in which
 * it is still drawn but no longer open -- not interactive, not announced,
 * not holding focus or the scroll lock.
 */
export function useExitPresence(open, ms = 230) {
  const [shown, setShown] = useState(open);
  useEffect(() => {
    if (open) { setShown(true); return undefined; }
    if (!shown) return undefined;
    if (prefersReducedMotion()) { setShown(false); return undefined; }
    const h = setTimeout(() => setShown(false), ms);
    return () => clearTimeout(h);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  return { mounted: open || shown, closing: !open && shown };
}

/**
 * Drag a sheet down by its grip to close it.
 *
 * Follows the finger, and on release either closes (pulled far enough, or
 * flicked) or springs back. Presses that start on a control in the grip
 * (the close button) are left alone, so tapping it still just closes.
 */
export function useDragToDismiss(panelRef, onClose) {
  const drag = useRef(null);
  const onPointerDown = (e) => {
    if (!onClose || e.button > 0 || e.target.closest?.('button, a, input, textarea, select')) return;
    drag.current = { y: e.clientY, t: performance.now(), dy: 0 };
    const move = (ev) => {
      const d = drag.current;
      const panel = panelRef.current;
      if (!d || !panel) return;
      d.dy = Math.max(0, ev.clientY - d.y);
      if (d.dy > 2) {
        panel.dataset.dragged = 'true';
        panel.style.transition = 'none';
        panel.style.transform = `translateY(${d.dy}px)`;
      }
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      const d = drag.current;
      drag.current = null;
      const panel = panelRef.current;
      if (!d || !panel || d.dy <= 2) return;
      const speed = d.dy / Math.max(1, performance.now() - d.t);
      if (d.dy > 120 || speed > 0.65) {
        panel.style.transition = 'transform .22s cubic-bezier(.4,0,1,1)';
        panel.style.transform = 'translateY(110%)';
        onClose();
      } else {
        panel.style.transition = 'transform .28s cubic-bezier(.22,.9,.3,1)';
        panel.style.transform = '';
        setTimeout(() => { if (panel) delete panel.dataset.dragged; }, 300);
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  return { onPointerDown };
}

/** Picture, title, one sentence, one action (Part 20) — never bare space.
 *  `art` is one of the 3D objects (Art.jsx); `icon` is the small fallback
 *  for an empty corner of a card, where a picture would shout. */
/* Default glyph is an inbox. It was 'empty', which is drawn as a bin, so
   every "nothing here yet" in the app wore a delete icon. */
export function Empty({ title = 'Nothing here yet', hint, icon = 'inbox', art, action }) {
  return (
    <div className="empty-state">
      {art ? <Art name={art} size={112} className="empty-state-art" /> : <div className="empty-state-icon"><Icon name={icon} size={24} /></div>}
      <div className="empty-state-title">{title}</div>
      {hint && <div className="empty-state-body">{hint}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Spinner({ label = 'Loading…' }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-12" role="status" aria-live="polite">
      <span className="w-5 h-5 rounded-full border-2" style={{ borderColor: 'var(--line)', borderTopColor: 'var(--accent)', animation: 'so-spin .7s linear infinite' }} />
      <span className="t-sub" style={{ fontSize: '.8125rem' }}>{label}</span>
    </div>
  );
}

/**
 * Toast — self-dismissing.
 *
 * It previously had NO dismissal of any kind: it rendered for as long as
 * `message` was truthy and provided no way to clear it, while every call
 * site assumed it would go away on its own. So "Shared with your gym"
 * simply stayed on screen until the page was navigated away from and
 * back. It also silently ignored an `onDone` prop that callers were
 * already passing.
 *
 * The timer lives HERE rather than in each caller because there were four
 * call sites and none of them had one -- a component that appears and
 * never leaves is the component's bug, not the caller's.
 */
export function Toast({ message, tone = 'success', onDone, duration = 2600 }) {
  useEffect(() => {
    if (!message) return undefined;
    // Re-armed per message, so a second toast gets its own full duration
    // instead of inheriting the remainder of the first one's.
    const id = setTimeout(() => { onDone?.(); }, duration);
    return () => clearTimeout(id);
  }, [message, duration, onDone]);

  if (!message) return null;
  // One look for every toast in the app (theme.css .toast): a capsule at
  // the top, its tone a small dot.
  const cls = tone === 'error' ? 'toast-bad' : tone === 'info' ? '' : 'toast-good';
  return <div className={`toast anim-toast ${cls}`} role="status" aria-live="polite">{typeof message === 'string' ? message.replace(/ ✓$/, '') : message}</div>;
}

/**
 * Part 22: users get a human sentence and a way forward. The raw message
 * is still reachable — collapsed, for someone reporting a bug — but it is
 * no longer the headline, because "Validation failed: issues[0]" is not a
 * thing a person can act on.
 */
function humanizeError(error) {
  const raw = (error?.message || String(error || '')).trim();
  if (!raw) return null;
  // A short, prose-y message from our own API is genuinely useful — show it.
  const looksHuman = raw.length < 120 && /[a-z]/.test(raw) && !/^\w*Error\b|\b5\d\d\b|stack|undefined|\[object/i.test(raw);
  return looksHuman ? raw : null;
}

export function ErrorState({ error, onRetry }) {
  const human = humanizeError(error);
  const raw = error?.message || String(error || '');
  return (
    <div className="empty-state" role="alert">
      <div className="empty-state-icon" style={{ background: 'rgb(var(--bad-rgb) / .12)', color: 'rgb(var(--bad-rgb))' }}>
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 9v4M12 17h.01M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
        </svg>
      </div>
      <div className="empty-state-title">Something went wrong</div>
      <div className="empty-state-body">{human || "We couldn't load this just now. Please try again."}</div>
      {onRetry && <button className="btn-primary mt-4" onClick={onRetry}>Try again</button>}
      {!human && raw && (
        <details className="mt-3">
          <summary className="t-micro cursor-pointer" style={{ letterSpacing: '.08em' }}>Technical details</summary>
          <div className="t-sub mt-2 break-words" style={{ fontSize: '.6875rem', maxWidth: '34ch' }}>{raw}</div>
        </details>
      )}
    </div>
  );
}

/** Macro colours are tokens now — the orange was a literal hex that no
 *  longer existed anywhere else in the palette. */
export function MacroPill({ p, c, f }) {
  return (
    <span className="flex gap-2 font-grotesk tabular-nums" style={{ fontSize: '.6875rem', fontWeight: 600 }}>
      <span style={{ color: 'var(--accent)' }}>P {Math.round(p)}</span>
      <span style={{ color: 'rgb(var(--warn-rgb))' }}>C {Math.round(c)}</span>
      <span style={{ color: 'rgb(var(--good-rgb))' }}>F {Math.round(f)}</span>
    </span>
  );
}

/**
 * Button — a thin React wrapper over the CSS button system, added so the
 * loading/disabled contract is expressed once instead of each call site
 * hand-rolling a spinner and a disabled guard. Existing raw
 * `<button className="btn-primary">` usage keeps working untouched; this
 * is for new and upgraded call sites.
 */
export function Button({ variant = 'primary', size, loading, disabled, children, className, ...rest }) {
  const variantCls = {
    primary: 'btn-primary', secondary: 'btn-secondary', ghost: 'btn-ghost',
    danger: 'btn-danger', 'danger-quiet': 'btn-danger-quiet', default: 'btn',
  }[variant] || 'btn-primary';
  return (
    <button
      className={cls(variantCls, size === 'sm' && 'btn-sm', size === 'lg' && 'btn-lg', className)}
      data-loading={loading ? 'true' : undefined}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}>
      {children}
    </button>
  );
}

/* ═══════════════════════════════════════════════════════════════════
   GLYPH REPLACEMENTS

   Roughly three dozen sites across the app used a literal character as an
   icon — '✕' for close, '✓' for done, '›' for "goes somewhere". Each one
   is a real problem, not a stylistic quibble:

     · the shape comes from whatever font resolves it, so a close button
       rendered in the UI font, the system fallback, or an emoji font
       depending on the platform;
     · it sits on the TEXT baseline rather than the optical centre of its
       button, so every one of them was a pixel or two low;
     · its stroke weight follows font-weight, so it thickened next to a
       bold label and thinned next to a light one, while the real SVG
       icons beside it never moved.

   These are sized `1em`, deliberately. Every existing call site already
   controls the glyph's size with a text-* class and its colour with
   `color`/`currentColor` — at 1em with `stroke="currentColor"` those keep
   working untouched, so swapping the character for the component needs no
   other change at any of the sites.
   ═══════════════════════════════════════════════════════════════════ */
function GlyphSvg({ children, strokeWidth = 2, className, style }) {
  return (
    <svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true" focusable="false"
      className={className}
      /* `inline-block` + the baseline nudge keep it sitting where the
         character it replaces used to sit inside a line of text. */
      style={{ display: 'inline-block', verticalAlign: '-0.125em', ...style }}>
      {children}
    </svg>
  );
}

export const XIcon = (p) => <GlyphSvg {...p}><path d="M18 6 6 18M6 6l12 12" /></GlyphSvg>;
export const CheckIcon = (p) => <GlyphSvg strokeWidth={2.6} {...p}><path d="M20 6 9 17l-5-5" /></GlyphSvg>;
export const ChevronRightIcon = (p) => <GlyphSvg {...p}><path d="m9 18 6-6-6-6" /></GlyphSvg>;
export const ArrowRightIcon = (p) => <GlyphSvg {...p}><path d="M5 12h14M13 5l7 7-7 7" /></GlyphSvg>;

/**
 * PASSWORD INPUT with a reveal toggle.
 *
 * A password field with no reveal is the single most common cause of a
 * failed sign-in on a phone: you cannot see which character the software
 * keyboard auto-capitalised, and the only feedback is a generic "wrong
 * password". Every password field in the product had this gap.
 *
 * `aria-pressed` (not just a swapped icon) so a screen reader announces
 * the current state, and the eye is CROSSED OUT while the password is
 * visible — the icon shows what clicking will do, matching the platform
 * convention people already have.
 *
 * Takes the same props as a bare <input>; `id` is required so the caller's
 * <label htmlFor> keeps working.
 */
export function PasswordInput({ className, style, ...rest }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="relative">
      <input
        {...rest}
        type={shown ? 'text' : 'password'}
        className={cls('input w-full', className)}
        style={{ paddingRight: 46, ...style }}
      />
      <button
        type="button"
        onClick={() => setShown((v) => !v)}
        className="chrome-btn absolute right-1.5 top-1/2 -translate-y-1/2 justify-center"
        style={{ width: 34, height: 34 }}
        aria-label={shown ? 'Hide password' : 'Show password'}
        aria-pressed={shown}
        tabIndex={-1}>
        {shown ? (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M9.9 4.24A9.1 9.1 0 0 1 12 4c7 0 10 8 10 8a18.5 18.5 0 0 1-2.16 3.19M6.61 6.61A18.4 18.4 0 0 0 2 12s3 8 10 8a9.1 9.1 0 0 0 5.39-1.61" />
            <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24M2 2l20 20" />
          </svg>
        ) : (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M2 12s3-8 10-8 10 8 10 8-3 8-10 8-10-8-10-8Z" /><circle cx="12" cy="12" r="3" />
          </svg>
        )}
      </button>
    </div>
  );
}

/**
 * PAGE SKELETON — the loading state for a whole route (Part 21).
 *
 * Fifteen pages gated their entire render on `<Spinner label="…" />`. Two
 * problems with that, both visible on every single load:
 *
 *   1. A centred spinner occupies almost none of the page, so the moment
 *      data lands the layout snaps from "one small dot" to a full screen of
 *      content. That is a guaranteed layout shift, on every page, every
 *      time — and on a slow connection it is the FIRST thing a user sees.
 *   2. The spinner is identical everywhere, so it tells you nothing about
 *      what is coming. A skeleton shaped like the page is a promise the
 *      page keeps.
 *
 * Variants are shape FAMILIES, not per-page pixel copies — the point is to
 * reserve roughly the right space and rhythm, and a page whose shape is
 * genuinely unusual should write its own (Home, Workout, Progress,
 * Membership and Billing do exactly that).
 *
 * `label` is not rendered; it goes to assistive tech via aria-label, which
 * is where "Loading clients…" was actually useful in the first place.
 */
export function PageSkeleton({ variant = 'list', label = 'Loading' }) {
  const head = (
    <div>
      <div className="skeleton-title" style={{ width: '34%' }} />
      <div className="skeleton-text mt-2" style={{ width: '56%' }} />
    </div>
  );
  return (
    <div className="space-y-5" aria-busy="true" aria-label={label} role="status">
      {head}

      {variant === 'dashboard' && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="skeleton" style={{ height: 96, borderRadius: 'var(--r-lg)' }} />
            ))}
          </div>
          <div className="skeleton" style={{ height: 220, borderRadius: 'var(--r-lg)' }} />
        </>
      )}

      {variant === 'list' && (
        <div className="space-y-2">
          {[0, 1, 2, 3, 4].map((i) => <div key={i} className="skeleton-row" />)}
        </div>
      )}

      {variant === 'detail' && (
        <>
          <div className="skeleton" style={{ height: 150, borderRadius: 'var(--r-lg)' }} />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="skeleton" style={{ height: 190, borderRadius: 'var(--r-lg)' }} />
            <div className="skeleton" style={{ height: 190, borderRadius: 'var(--r-lg)' }} />
          </div>
        </>
      )}

      {variant === 'form' && (
        <div className="card p-5 space-y-4">
          {[0, 1, 2].map((i) => (
            <div key={i}>
              <div className="skeleton-text" style={{ width: '26%' }} />
              <div className="skeleton mt-2" style={{ height: 44, borderRadius: 'var(--r-md)' }} />
            </div>
          ))}
          <div className="skeleton" style={{ height: 44, width: 160, borderRadius: 'var(--r-pill)' }} />
        </div>
      )}

      {variant === 'split' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="space-y-2">
            {[0, 1, 2, 3].map((i) => <div key={i} className="skeleton-row" />)}
          </div>
          <div className="lg:col-span-2 skeleton" style={{ height: 320, borderRadius: 'var(--r-lg)' }} />
        </div>
      )}
    </div>
  );
}
