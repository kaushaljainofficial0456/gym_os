/**
 * WHERE A PICKER OPENS. On a phone it is a sheet that glides up under the
 * thumb and can be pulled down to close; on a larger screen it is a panel
 * that grows out of the field it belongs to.
 *
 * It keeps out of the way of a surrounding dialog. The dialog's focus trap
 * and its Escape listen on the document, so Tab and Escape are dealt with
 * here, on the panel, and go no further: Escape closes the picker and leaves
 * the form behind it open. Clicks stay inside too (React passes them up to
 * the field's parents, even through a portal).
 *
 * The page is not locked with `overflow: hidden`, because two locks undone in
 * the wrong order leave a page that cannot scroll. The sheet's backdrop takes
 * the touches and the wheel instead.
 */
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { calm, labelOf, useIsPhone, useLeaving } from './feel.js';
import './pick.css';

const CAN_FOCUS = 'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';
const keep = (e) => e.stopPropagation();
const KEEP = { onClick: keep, onPointerDown: keep, onMouseDown: keep, onTouchStart: keep, onKeyDown: keep, onSubmit: keep };

/** Puts a panel against its field: below if it fits, else above; never off
 *  either side. Where neither has room, a list is made shorter and scrolls.
 *  A `whole` panel (a month, the time) slides over its field instead: its
 *  last row must not be cut off. */
export function place(panel, anchor, { match, whole } = {}) {
  const a = anchor.getBoundingClientRect();
  if (match) panel.style.minWidth = `${Math.max(a.width, 180)}px`;
  panel.style.maxHeight = '';
  const w = panel.offsetWidth; const h = panel.offsetHeight;
  const vw = document.documentElement.clientWidth; const vh = window.innerHeight;
  const gap = 8; const edge = 10;
  const below = vh - a.bottom - gap - edge; const above = a.top - gap - edge;
  const up = below < h && above > below;
  const room = up ? above : below;
  let top = up ? a.top - gap - Math.min(h, room) : a.bottom + gap;
  const slide = room < (whole ? h : Math.min(h, 260));
  if (slide) top = Math.max(edge, Math.min(vh - h - edge, top));
  const left = Math.max(edge, Math.min(vw - w - edge, a.left));
  panel.style.maxHeight = `${Math.max(180, slide || room < 260 ? vh - edge * 2 : room)}px`;
  panel.style.left = `${Math.round(left)}px`;
  panel.style.top = `${Math.round(top)}px`;
  panel.style.transformOrigin = `${Math.round(Math.min(Math.max(a.left + Math.min(a.width, w) / 2 - left, 0), w))}px ${up ? '100%' : '0%'}`;
}

/** Pull the sheet down by its top to close it. */
export function usePullDown(panel, onClose) {
  return useCallback((e) => {
    if (e.button > 0 || e.target.closest('button')) return;
    const el = panel.current;
    const y0 = e.clientY; const t0 = performance.now(); let dy = 0;
    const move = (ev) => {
      dy = Math.max(0, ev.clientY - y0);
      if (dy > 2) { el.style.animation = 'none'; el.style.transition = 'none'; el.style.transform = `translate3d(0, ${dy}px, 0)`; }
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (dy <= 2) return;
      const go = dy > 110 || dy / Math.max(1, performance.now() - t0) > 0.6;
      el.style.transition = go ? 'transform .2s cubic-bezier(.4, 0, 1, 1)' : 'transform .5s var(--pk-spring)';
      el.style.transform = go ? 'translate3d(0, 105%, 0)' : '';
      if (go) onClose();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }, [panel, onClose]);
}

/** The backdrop swallows what would otherwise scroll the page under it. */
export function Scrim({ leaving, onClose }) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    const stop = (e) => e.preventDefault();
    el.addEventListener('wheel', stop, { passive: false });
    el.addEventListener('touchmove', stop, { passive: false });
    return () => { el.removeEventListener('wheel', stop); el.removeEventListener('touchmove', stop); };
  }, []);
  return <div ref={ref} className="pk-scrim" data-leaving={leaving || undefined} aria-hidden="true" onClick={(e) => { e.stopPropagation(); onClose(); }} />;
}

/** Closes a panel when a press lands outside it. A press on empty space only
 *  closes the panel; a press on another control also works that control. */
export function useOutsidePress(on, inside, onClose) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!on) return undefined;
    const down = (e) => {
      if (inside.some((r) => r.current?.contains(e.target))) return;
      close.current();
      if (e.target.closest?.('button, a, input, textarea, select, label, summary, [role="button"], [tabindex]:not([tabindex="-1"])')) return;
      const swallow = (ev) => { ev.preventDefault(); ev.stopPropagation(); };
      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', swallow, true), 400);
    };
    document.addEventListener('pointerdown', down, true);
    return () => document.removeEventListener('pointerdown', down, true);
  }, [on]); // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * @param anchor  ref of the field it belongs to
 * @param title   said at the top of the sheet, and to a screen reader; the
 *                field's own label when left out, else `fallback`
 * @param onClose called with 'escape' when that is how it was closed
 */
export default function Popup({ anchor, open, onClose, title, fallback, children, className = '' }) {
  const phone = useIsPhone();
  const { mounted, leaving } = useLeaving(open, 220);
  if (!mounted) return null;
  const Shape = phone ? SheetShape : PanelShape;
  return createPortal(
    <div className="pk-root" {...KEEP} aria-hidden={leaving || undefined}>
      <Shape anchor={anchor} open={open} leaving={leaving} onClose={onClose} title={title || labelOf(anchor.current) || fallback} className={className}>{children}</Shape>
    </div>,
    document.body,
  );
}

/** Focus goes in when it opens and back to the field when it closes. */
function useHeldFocus(panel, anchor, open, onClose) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return undefined;
    const el = panel.current;
    const field = anchor.current;
    if (!el.contains(document.activeElement)) (el.querySelector('[data-first]') || el.querySelector(CAN_FOCUS) || el).focus({ preventScroll: true });
    const key = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close.current('escape'); return; }
      if (e.key !== 'Tab') return;
      e.stopPropagation();
      const all = [...el.querySelectorAll(CAN_FOCUS)].filter((x) => x.tabIndex >= 0 && x.offsetParent !== null);
      if (!all.length) { e.preventDefault(); return; }
      const at = all.indexOf(document.activeElement);
      const next = e.shiftKey ? (at <= 0 ? all.length - 1 : null) : (at === all.length - 1 ? 0 : null);
      if (next !== null || at < 0) { e.preventDefault(); all[next ?? 0].focus(); }
    };
    el.addEventListener('keydown', key);
    return () => {
      el.removeEventListener('keydown', key);
      if (el.contains(document.activeElement) || document.activeElement === document.body) field?.focus?.({ preventScroll: true });
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
}

function SheetShape({ anchor, open, leaving, onClose, title, className, children }) {
  const panel = useRef(null);
  const grip = usePullDown(panel, onClose);
  useHeldFocus(panel, anchor, open, onClose);
  return (
    <>
      <Scrim leaving={leaving} onClose={onClose} />
      <div ref={panel} className={`pk-sheet ${className}`} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} data-leaving={leaving || undefined}>
        <div className="pk-grip" onPointerDown={grip}><i aria-hidden="true" />{title && <h2>{title}</h2>}</div>
        <div className="pk-body">{children}</div>
      </div>
    </>
  );
}

function PanelShape({ anchor, open, leaving, onClose, title, className, children }) {
  const panel = useRef(null);
  useHeldFocus(panel, anchor, open, onClose);
  useOutsidePress(open, [panel, anchor], onClose);
  useLayoutEffect(() => {
    if (!open) return undefined;
    const put = () => { if (anchor.current && panel.current) place(panel.current, anchor.current, { whole: true }); };
    put();
    let raf = 0;
    const later = (e) => { if (e?.target instanceof Node && panel.current?.contains(e.target)) return; cancelAnimationFrame(raf); raf = requestAnimationFrame(put); };
    window.addEventListener('resize', later);
    window.addEventListener('scroll', later, true);
    // A view inside it can be taller than the one before.
    const grown = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => later());
    grown?.observe(panel.current.firstElementChild);
    return () => { grown?.disconnect(); cancelAnimationFrame(raf); window.removeEventListener('resize', later); window.removeEventListener('scroll', later, true); };
  }, [open, anchor]);
  // Pressing the mouse on the panel's own background must not take focus away.
  return (
    <div ref={panel} className={`pk-panel ${className}`} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}
      data-leaving={leaving || undefined} data-calm={calm() || undefined}>
      <div className="pk-body">{children}</div>
    </div>
  );
}
