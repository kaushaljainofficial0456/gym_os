/**
 * MEASURES A SCREEN THE WAY AN EYE DOES. Runs inside the page and returns a
 * list of plain sentences, one per fault; an empty list means everything on
 * screen is inside its own box, nothing is cut without an ellipsis, nothing
 * lies on top of something else, and every control can be reached.
 *
 * It compares rectangles, not scrollWidth: `.client-shell` clips sideways, so
 * a page can be broken while the document still measures as wide as the screen.
 * Rows that are meant to scroll sideways are left alone.
 *
 * Looks at the topmost dialog when one is open, else at the page.
 */
export function auditLayout() {
  const EPS = 1.5;
  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;
  const out = new Set();

  const styleOf = new Map();
  const css = (el) => { let s = styleOf.get(el); if (!s) { s = getComputedStyle(el); styleOf.set(el, s); } return s; };
  const seen = new Map();
  const shown = (el) => {
    if (!el || el === document.documentElement) return true;
    if (seen.has(el)) return seen.get(el);
    const s = css(el);
    const r = el.getBoundingClientRect();
    const tiny = r.width <= 1.5 && r.height <= 1.5 && s.overflow !== 'visible'; // text for screen readers
    // The month before and after wait beside the one shown, for a swipe.
    const waiting = el.matches('.pk-month[aria-hidden="true"]');
    const ok = !waiting && s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) > 0.04 && !tiny && shown(el.parentElement);
    seen.set(el, ok);
    return ok;
  };
  const name = (el) => {
    const c = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter((x) => !/[[\]:/!]/.test(x)).slice(0, 3).join('.') : '';
    return `${el.tagName.toLowerCase()}${c ? `.${c}` : ''}`;
  };
  const words = (t) => `“${t.trim().replace(/\s+/g, ' ').slice(0, 46)}”`;
  const label = (el) => `${name(el)} ${words(el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || '')}`;

  const boxy = (el) => {
    const s = css(el);
    if (s.display === 'inline') return false;
    if (s.webkitBackgroundClip === 'text') return false; // the paint is the letters
    const painted = !/^(transparent|rgba\(\d+, \d+, \d+, 0\))$/.test(s.backgroundColor) || s.backgroundImage !== 'none';
    const lined = parseFloat(s.borderTopWidth) + parseFloat(s.borderBottomWidth) > 0 && parseFloat(s.borderLeftWidth) > 0;
    return painted || lined || s.boxShadow !== 'none';
  };

  const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter(shown);
  const dialog = dialogs[dialogs.length - 1] || null;
  const root = dialog || document.querySelector('.client-shell') || document.querySelector('main') || document.body;
  const bar = document.querySelector('[data-tour="bottom-nav"]') || document.querySelector('nav[aria-label="Main"]');
  const mine = (el) => dialog || !bar || (!bar.contains(el) && !el.contains(bar));

  /** Walks out from `el`, comparing `r` with every box that should hold it. */
  const holds = (el, r, what, startsInside) => {
    let x = true; let y = true;          // still worth checking this way
    let from = el;
    let free = false;                    // inside an absolute child: may hang off on purpose
    for (let p = startsInside ? el : el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
      if (from !== p) {
        const pos = css(from).position;
        if (pos === 'fixed') break;
        if (pos === 'absolute') {
          free = true;
          while (p && css(p).position === 'static' && css(p).transform === 'none' && p !== document.body) p = p.parentElement;
          if (!p) break;
        }
      }
      from = p;
      const s = css(p); const b = p.getBoundingClientRect();
      if (s.display === 'inline' || s.display === 'contents') continue;
      const clipsX = /hidden|clip/.test(s.overflowX); const clipsY = /hidden|clip/.test(s.overflowY);
      if (x && /auto|scroll/.test(s.overflowX) && p.scrollWidth > p.clientWidth + 1 && !/auto|scroll/.test(css(p).overflowY.replace('auto', p.scrollHeight > p.clientHeight + 1 ? 'auto' : ''))) x = false;
      if (y && /auto|scroll/.test(s.overflowY)) y = false;
      const over = Math.max(r.right - b.right, b.left - r.left);
      if (x && over > EPS) {
        const ell = s.textOverflow === 'ellipsis' || s.webkitLineClamp !== 'none';
        if (clipsX && ell) x = false;
        else if (clipsX && p !== root) { out.add(`cut off sideways by ${Math.round(over)}px: ${what} in ${name(p)}`); x = false; }
        else if (!free && boxy(p) && b.width > 4) { out.add(`spills ${Math.round(over)}px out of ${name(p)}: ${what}`); x = false; }
      }
      const deep = Math.max(r.bottom - b.bottom, b.top - r.top);
      if (y && deep > 3) {
        if (clipsY && s.webkitLineClamp !== 'none') y = false;
        else if (clipsY && p !== root && b.height > 0) { out.add(`cut off in height by ${Math.round(deep)}px: ${what} in ${name(p)}`); y = false; }
        else if (!free && boxy(p) && b.height > 4) { out.add(`hangs ${Math.round(deep)}px out of ${name(p)}: ${what}`); y = false; }
      }
      if (p === root) break;
    }
    if (x && (r.right > vw + EPS || r.left < -EPS)) out.add(`off the screen (${Math.round(r.left)} to ${Math.round(r.right)} of ${vw}): ${what}`);
  };

  /** The part of `r` that is not scrolled or clipped away. */
  const visiblePart = (el, r) => {
    let { left, right, top, bottom } = r;
    let from = el;
    for (let p = el; p && p !== document.documentElement; p = p.parentElement) {
      if (from !== p && css(from).position === 'fixed') break;
      if (from !== p && css(from).position === 'absolute') { while (p && css(p).position === 'static' && css(p).transform === 'none' && p !== document.body) p = p.parentElement; if (!p) break; }
      from = p;
      const s = css(p);
      if (p !== el || true) {
        const b = p.getBoundingClientRect();
        if (s.overflowX !== 'visible' && s.display !== 'inline') { left = Math.max(left, b.left); right = Math.min(right, b.right); }
        if (s.overflowY !== 'visible' && s.display !== 'inline') { top = Math.max(top, b.top); bottom = Math.min(bottom, b.bottom); }
      }
    }
    return right - left > 1 && bottom - top > 1 ? { left, right, top, bottom } : null;
  };
  /** What an element moves with: overlap is only a fault within one layer. */
  const layerOf = (el) => { for (let p = el; p && p !== root.parentElement; p = p.parentElement) if (/fixed|sticky/.test(css(p).position)) return p; return root; };
  const floats = (el) => { for (let p = el; p && p !== root; p = p.parentElement) if (css(p).position === 'absolute') return p; return null; };

  /* ── every line of text ── */
  const texts = [];
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const el = n.parentElement;
    if (!n.nodeValue.trim() || !el || el.closest('svg, script, style, option, select') || !shown(el) || !mine(el)) continue;
    range.selectNodeContents(n);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
    if (!rects.length) continue;
    const r = range.getBoundingClientRect();
    holds(el, r, words(n.nodeValue), true);
    for (const line of rects) {
      const part = visiblePart(el, line);
      if (part) { const h = (part.bottom - part.top) * 0.2; texts.push({ el, t: n.nodeValue, r: { ...part, top: part.top + h, bottom: part.bottom - h } }); }
    }
  }

  /* ── every control, field, picture and card ── */
  const CONTROL = 'button, a[href], input:not([type="hidden"]), select, textarea, [role="tab"], [role="radio"], [role="checkbox"], [role="switch"], [role="slider"]';
  const controls = [];
  for (const el of root.querySelectorAll('*')) {
    if (el.closest('svg') && el.tagName.toLowerCase() !== 'svg') continue;
    if (!mine(el) || !shown(el)) continue;
    const isControl = el.matches(CONTROL);
    if (!isControl && !el.matches('img, canvas, svg') && !boxy(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || (el.matches('input') && r.width < 3)) continue;
    // A bar's fill slides inside its own track; an empty box has nothing to cut.
    if (!isControl && !el.childElementCount && !el.textContent && /hidden|clip/.test(css(el.parentElement).overflow) && css(el).transform !== 'none') continue;
    // Decoration (a glow, a wave) is clipped on purpose.
    if (!isControl && (css(el).pointerEvents === 'none' || el.closest('[aria-hidden="true"]')) && css(el).position === 'absolute') continue;
    if (!isControl && el.closest('[aria-hidden="true"]')) continue;
    holds(el, r, label(el), false);
    if (isControl) { const part = visiblePart(el, r); if (part) controls.push({ el, r: part }); }
  }

  /* ── a field iPhones zoom into: anything typed at under 16px ── */
  if (vw < 768) for (const c of controls) if (c.el.matches('input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="file"]):not([type="color"]), textarea, select') && parseFloat(css(c.el).fontSize) < 16) out.add(`iPhone zooms into it (${css(c.el).fontSize}): ${label(c.el)}`);

  /* ── things lying on each other ── */
  const meet = (a, b) => ({ w: Math.min(a.right, b.right) - Math.max(a.left, b.left), h: Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) });
  const covers = (el) => { const f = floats(el); if (!f) return false; const b = f.getBoundingClientRect(); const o = (f.offsetParent || root).getBoundingClientRect(); return b.width * b.height > 0.55 * o.width * o.height; };
  const layers = new Map(); const layer = (el) => { if (!layers.has(el)) layers.set(el, layerOf(el)); return layers.get(el); };
  const near = (a, b) => layer(a.el) === layer(b.el) && !a.el.contains(b.el) && !b.el.contains(a.el);
  texts.sort((a, b) => a.r.top - b.r.top);
  for (let i = 0; i < texts.length; i += 1) {
    for (let j = i + 1; j < texts.length && texts[j].r.top < texts[i].r.bottom; j += 1) {
      const a = texts[i]; const b = texts[j];
      if (a.el === b.el) continue;
      const m = meet(a.r, b.r);
      if (m.w > 2 && m.h > 2 && layer(a.el) === layer(b.el) && !covers(a.el) && !covers(b.el)) out.add(`text on text: ${words(a.t)} and ${words(b.t)}`);
    }
  }
  for (const c of controls) {
    if (covers(c.el) || c.el.matches('[type="range"]')) continue;
    for (const t of texts) {
      if (!near(c, t)) continue;
      const host = t.el.closest(CONTROL);
      if (host && (host === c.el || c.el.contains(host))) continue;
      // A unit written inside its own field ("g", "kcal") is part of the field.
      if (c.el.matches('input, select') && c.el.closest('label')?.contains(t.el) && (css(c.el).opacity < 0.05 || c.el.matches('[type="checkbox"], [type="radio"]') || floats(t.el))) continue;
      const m = meet(c.r, t.r);
      if (m.w > 3 && m.h > 3) out.add(`${label(c.el)} lies on ${words(t.t)}`);
    }
    for (const d of controls) {
      if (d === c || covers(d.el) || !near(c, d) || c.el.compareDocumentPosition(d.el) !== Node.DOCUMENT_POSITION_FOLLOWING) continue;
      // A small button set into the corner of a card that is itself a button.
      // Whether it covers the card's words is checked above.
      if (css(d.el).position === 'absolute' && d.r.left >= c.r.left && d.r.right <= c.r.right && d.r.top >= c.r.top && d.r.bottom <= c.r.bottom && (d.r.right - d.r.left) * (d.r.bottom - d.r.top) < 0.3 * (c.r.right - c.r.left) * (c.r.bottom - c.r.top)) continue;
      const m = meet(c.r, d.r);
      if (m.w > 3 && m.h > 3) out.add(`${label(c.el)} lies on ${label(d.el)}`);
    }
  }

  /* ── the sheet itself, and whether everything in it can be reached ── */
  const reach = (el) => {
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    const cx = Math.min(Math.max((r.left + r.right) / 2, 1), vw - 1); const cy = (r.top + r.bottom) / 2;
    if (cy < 0 || cy > vh) return false;
    const hit = document.elementFromPoint(cx, cy);
    return !!hit && (el.contains(hit) || hit.contains(el) || (el.closest('label') || el).contains(hit));
  };
  if (dialog) {
    const panel = dialog.querySelector('.sheet-panel, .sheet') || (dialog.matches('.sheet-panel, .sheet') ? dialog : [...dialog.children].find((c) => c.getBoundingClientRect().height > 60) || dialog);
    const p = panel.getBoundingClientRect();
    if (p.top < -1 || p.bottom > vh + 1.5) out.add(`the sheet is taller than the screen (${Math.round(p.top)} to ${Math.round(p.bottom)} of ${vh})`);
    // A picker on a laptop hangs from its field; it only has to stay on screen.
    if (dialog.matches('.pk-panel')) { if (p.left < -1 || p.right > vw + 1.5) out.add(`the picker leaves the screen (${Math.round(p.left)} to ${Math.round(p.right)} of ${vw})`); }
    else if (Math.abs((p.left + p.right) / 2 - vw / 2) > 2) out.add(`the sheet is off-centre (${Math.round(p.left)} to ${Math.round(p.right)} of ${vw})`);
    if (vw >= 768 && p.height < vh - 40 && Math.abs(p.bottom - vh) < 2) out.add('the sheet is stuck to the bottom edge of a wide screen');
    const was = [...dialog.querySelectorAll('*')].filter((el) => el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth).map((el) => [el, el.scrollTop, el.scrollLeft]);
    for (const c of dialog.querySelectorAll(CONTROL)) if (shown(c) && !c.disabled && c.getBoundingClientRect().width > 4 && !reach(c)) out.add(`cannot be reached: ${label(c)}`);
    for (const [el, top, left] of was) { el.scrollTop = top; el.scrollLeft = left; }
  } else if (bar && shown(bar)) {
    const was = window.scrollY;
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
    const b = bar.getBoundingClientRect();
    for (const c of root.querySelectorAll(CONTROL)) {
      if (!mine(c) || !shown(c)) continue;
      const r = visiblePart(c, c.getBoundingClientRect());
      if (!r) continue; // scrolled away inside its own wheel or list
      const m = meet(r, b);
      if (m.w > 2 && m.h > 4) out.add(`under the tab bar at the end of the page: ${label(c)}`);
    }
    window.scrollTo({ top: was, behavior: 'instant' });
  }
  return [...out];
}

/** Text that ends in “…”, with how much of it is left. For a person to read. */
export function shortened() {
  const list = [];
  for (const el of document.querySelectorAll('body *')) {
    const s = getComputedStyle(el);
    if (s.textOverflow !== 'ellipsis' || el.scrollWidth <= el.clientWidth + 1 || !el.clientWidth) continue;
    list.push({ text: el.innerText.trim().slice(0, 60), kept: Math.round((el.clientWidth / el.scrollWidth) * 100) });
  }
  return list;
}
