/**
 * SELECT: choose one from a list.
 *
 * Short lists open at the field. On a phone a long one is a sheet under the
 * thumb, with a search box once there is more to read than to scan. One
 * highlight glides to the row you point at.
 *
 * Follows the ARIA "select-only combobox":
 *  - the button keeps focus the whole time (aria-activedescendant points at
 *    the highlighted option), so a dialog's focus trap never fights it;
 *  - Arrow keys, Home/End, Enter/Space, Escape and type-to-jump work;
 *  - Escape closes only the list (preventDefault tells a surrounding dialog
 *    the key was handled -- see useDialog);
 *  - the list is portalled to <body>, so no overflow:hidden card or
 *    transformed ancestor clips or misplaces it.
 *
 * Props: value, onChange(value), options [{ value, label, hint?, group?,
 * disabled? }], placeholder, aria-label / id (label it like any field),
 * disabled, className (applied to the button, e.g. widths), title (said on
 * the sheet).
 */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Scrim, usePullDown } from './Popup.jsx';
import { labelOf, tick, useIsPhone, useLeaving } from './feel.js';
import { CheckGlyph, Chevron, SearchGlyph } from './glyphs.jsx';
import './pick.css';

const SHEET_FROM = 8;      // options; fewer stay at the field, on a phone too
const SEARCH_FROM = 12;
const keep = (e) => e.stopPropagation();

export default function Select({
  value, onChange, options = [], placeholder = 'Choose…', disabled = false, title,
  className = '', id, 'aria-label': ariaLabel, 'aria-labelledby': ariaLabelledby, name, ...rest
}) {
  const autoId = useId();
  const listId = `${id || autoId}-list`;
  const btnRef = useRef(null);
  const listRef = useRef(null);
  const glowRef = useRef(null);
  const sheetRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [pos, setPos] = useState(null);
  const [query, setQuery] = useState('');
  const typed = useRef({ text: '', at: 0 });
  const phone = useIsPhone();
  const sheet = phone && options.length >= SHEET_FROM;
  const { mounted, leaving } = useLeaving(open, sheet ? 220 : 140);

  const selectedIndex = useMemo(() => options.findIndex((o) => String(o.value) === String(value ?? '')), [options, value]);
  const current = selectedIndex >= 0 ? options[selectedIndex] : null;
  const wanted = query.trim().toLowerCase();
  const matches = (o) => !wanted || `${o.label} ${o.hint || ''}`.toLowerCase().includes(wanted);

  const place = useCallback(() => {
    const b = btnRef.current?.getBoundingClientRect();
    if (!b) return;
    const gap = 6;
    const want = Math.min(340, options.length * 46 + 14);
    const below = window.innerHeight - b.bottom - gap - 8;
    const above = b.top - gap - 8;
    const up = below < Math.min(want, 200) && above > below;
    const width = Math.min(Math.max(b.width, 200), window.innerWidth - 16);
    const left = Math.min(Math.max(8, b.left), window.innerWidth - width - 8);
    setPos({ up, left, width, maxHeight: Math.max(140, Math.min(want, up ? above : below)), ...(up ? { bottom: window.innerHeight - b.top + gap } : { top: b.bottom + gap }) });
  }, [options.length]);

  const show = () => { if (disabled) return; place(); setQuery(''); setActive(selectedIndex >= 0 ? selectedIndex : 0); setOpen(true); };
  const hide = useCallback((refocus = true) => { setOpen(false); if (refocus) btnRef.current?.focus({ preventScroll: true }); }, []);
  const choose = (i) => {
    const o = options[i];
    if (!o || o.disabled) return;
    if (String(o.value) !== String(value ?? '')) { tick(); onChange?.(o.value); }
    hide();
  };

  useEffect(() => {
    if (!open || sheet) return undefined;
    const onDown = (e) => {
      if (btnRef.current?.contains(e.target) || listRef.current?.contains(e.target)) return;
      hide(false);
    };
    const onMove = (e) => { if (e.target !== listRef.current) place(); };
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('resize', onMove);
    window.addEventListener('scroll', onMove, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('resize', onMove);
      window.removeEventListener('scroll', onMove, true);
    };
  }, [open, sheet, place, hide]);

  // The highlight: put on its row at once when the list opens, then it glides.
  useLayoutEffect(() => {
    const glow = glowRef.current;
    if (!open || !glow) return;
    const row = listRef.current?.querySelector(`[data-i="${active}"]`);
    glow.style.opacity = row ? 1 : 0;
    if (!row) return;
    glow.style.height = `${row.offsetHeight}px`;
    glow.style.transform = `translate3d(0, ${row.offsetTop}px, 0)`;
    row.scrollIntoView?.({ block: 'nearest' });
    const f = requestAnimationFrame(() => { glow.dataset.on = ''; });
    return () => cancelAnimationFrame(f); // eslint-disable-line consistent-return
  }, [open, active, query, mounted]);

  const step = (from, dir) => {
    for (let k = 1; k <= options.length; k += 1) {
      const i = (from + dir * k + options.length * 2) % options.length;
      if (!options[i]?.disabled && matches(options[i])) return i;
    }
    return from;
  };

  const onKeyDown = (e) => {
    if (disabled) return;
    const k = e.key;
    const searching = e.target !== btnRef.current;
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(k)) { e.preventDefault(); show(); }
      return;
    }
    if (k === 'Escape') { e.preventDefault(); e.stopPropagation(); hide(); return; }
    if (k === 'Tab') { if (searching) e.preventDefault(); hide(searching); return; }
    if (k === 'ArrowDown') { e.preventDefault(); setActive((a) => step(a, 1)); return; }
    if (k === 'ArrowUp') { e.preventDefault(); setActive((a) => step(a, -1)); return; }
    if (k === 'Enter' || (k === ' ' && !searching)) { e.preventDefault(); choose(active); return; }
    if (searching) return;
    if (k === 'Home') { e.preventDefault(); setActive(step(-1, 1)); return; }
    if (k === 'End') { e.preventDefault(); setActive(step(options.length, -1)); return; }
    if (k.length === 1 && /\S/.test(k)) {
      const now = Date.now();
      typed.current = { text: (now - typed.current.at < 700 ? typed.current.text : '') + k.toLowerCase(), at: now };
      const t = typed.current.text;
      const i = options.findIndex((o) => String(o.label).toLowerCase().startsWith(t));
      if (i >= 0) setActive(i);
    }
  };

  const search = (q) => {
    setQuery(q);
    const w = q.trim().toLowerCase();
    setActive(w ? options.findIndex((o) => !o.disabled && `${o.label} ${o.hint || ''}`.toLowerCase().includes(w)) : selectedIndex);
  };
  const grip = usePullDown(sheetRef, () => hide());

  const rows = () => {
    let group;
    const shown = options.map((o, i) => ({ o, i })).filter(({ o }) => matches(o));
    return (
      <>
        <i className="pk-glow" ref={glowRef} aria-hidden="true" />
        {shown.map(({ o, i }) => {
          const isSel = i === selectedIndex;
          const head = o.group && o.group !== group ? (group = o.group) : null;
          return [
            head && <li key={`g:${head}`} role="presentation" className="pk-group">{head}</li>,
            <li key={String(o.value)} id={`${listId}-${i}`} data-i={i} role="option" aria-selected={isSel} aria-disabled={o.disabled || undefined} className="pk-option"
              onMouseDown={(e) => e.preventDefault()} onMouseMove={() => { if (i !== active && !o.disabled) setActive(i); }} onClick={() => choose(i)}>
              <span><span>{o.label}</span>{o.hint && <small>{o.hint}</small>}</span>
              {isSel && <CheckGlyph />}
            </li>,
          ];
        })}
        {!shown.length && <li role="presentation" className="pk-none">Nothing matches “{query.trim()}”.</li>}
      </>
    );
  };
  const listProps = { ref: listRef, id: listId, role: 'listbox', 'aria-label': ariaLabel || title || labelOf(btnRef.current) || undefined };

  return (
    <>
      <button {...rest} ref={btnRef} type="button" id={id} name={name} role="combobox" aria-haspopup="listbox" aria-expanded={open} aria-controls={listId}
        aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined} aria-label={ariaLabel} aria-labelledby={ariaLabelledby}
        disabled={disabled} className={`input pk-field ${className}`} data-empty={current ? undefined : ''}
        onClick={() => (open ? hide() : show())} onKeyDown={onKeyDown}>
        <span>{current ? current.label : placeholder}</span>
        <Chevron size={16} />
      </button>
      {mounted && createPortal(sheet ? (
        <div className="pk-root" aria-hidden={leaving || undefined} onClick={keep} onPointerDown={keep} onMouseDown={keep} onTouchStart={keep}
          onKeyDown={(e) => { e.stopPropagation(); onKeyDown(e); }}>
          <Scrim leaving={leaving} onClose={hide} />
          <div className="pk-sheet" ref={sheetRef} data-leaving={leaving || undefined}>
            <div className="pk-grip" onPointerDown={grip}><i aria-hidden="true" /><h2>{title || ariaLabel || labelOf(btnRef.current) || placeholder.replace(/…$/, '')}</h2></div>
            <div className="pk-body">
              {options.length >= SEARCH_FROM && (
                <div className="pk-find"><SearchGlyph />
                  <input type="text" value={query} onChange={(e) => search(e.target.value)} placeholder="Search" aria-label="Search the list" autoComplete="off" autoCorrect="off" spellCheck={false} />
                </div>
              )}
              <ul {...listProps} className="pk-list">{rows()}</ul>
            </div>
          </div>
        </div>
      ) : pos && (
        <ul {...listProps} className="pk-list is-menu" data-up={pos.up || undefined} data-leaving={leaving || undefined} aria-hidden={leaving || undefined}
          style={{ left: pos.left, width: pos.width, maxHeight: pos.maxHeight, top: pos.top, bottom: pos.bottom }}>{rows()}</ul>
      ), document.body)}
    </>
  );
}
