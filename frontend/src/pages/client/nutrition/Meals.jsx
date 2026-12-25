/**
 * THE DAY'S FOOD, under the meals it was eaten at.
 *
 * Tap a food to change it. Swipe it left to take it off (on a computer, the
 * × at its end). A planned meal has a circle to tick at the front.
 */
import { memo, useRef } from 'react';
import { AnimatePresence, motion, useReducedMotion } from '../../../design/motion/index.jsx';
import Art from '../../../components/Art.jsx';
import { Glyph } from '../../../components/nutrition/logger/glyphs.jsx';
import { amountOf, grams, isPlanMeal, mealsOfDay, n0, onDay } from './day.js';

/** Eaten, or not yet. One colour: it says one thing. */
const Mark = ({ on }) => <i className="nt-mark" data-on={on || undefined} aria-hidden="true"><Glyph name="check" size={15} sw={2.8} /></i>;

/** Follow a finger that moves sideways; let go far enough and it is gone. */
function useSwipe(onGone) {
  const row = useRef(null);
  const s = useRef(null);
  const put = (x, slow) => {
    const el = row.current;
    if (!el) return;
    el.style.transition = slow ? 'transform .4s var(--app-spring)' : 'none';
    el.style.transform = x ? `translateX(${x}px)` : '';
    el.parentElement.toggleAttribute('data-swiped', !!x);
    el.parentElement.toggleAttribute('data-far', x < -120);
  };
  const end = (e) => {
    const g = s.current;
    if (!g) return;
    s.current = g.sideways ? { over: true } : null; // the tap that ends a swipe is not a tap
    if (!g.sideways) return;
    const x = e.clientX - g.x;
    const fast = x < -50 && x / Math.max(1, e.timeStamp - g.t) < -0.55;
    if (e.type === 'pointerup' && (x < -120 || fast)) { put(-row.current.offsetWidth, true); onGone(); } else put(0, true);
  };
  return {
    ref: row,
    onPointerDown: (e) => { s.current = e.pointerType === 'mouse' ? null : { x: e.clientX, y: e.clientY, t: e.timeStamp }; },
    onPointerMove: (e) => {
      const g = s.current;
      if (!g?.t) return;
      const x = e.clientX - g.x;
      if (!g.sideways) {
        if (Math.abs(x) < 9 || Math.abs(x) < Math.abs(e.clientY - g.y) * 1.3) return;
        g.sideways = true;
        e.currentTarget.setPointerCapture?.(e.pointerId);
      }
      put(Math.min(0, x));
    },
    onPointerUp: end,
    onPointerCancel: end,
    onClickCapture: (e) => { if (s.current?.over) { s.current = null; e.stopPropagation(); e.preventDefault(); } },
  };
}

function Food({ meal: m, onOpen, onTick, onRemove, canTick, reduced }) {
  const plan = isPlanMeal(m);
  const swipe = useSwipe(() => onRemove(m));
  // Planned: what to eat. Eaten: what it brought.
  const line = (plan && !m.eaten && m.foods) || [plan ? '' : amountOf(m), `${grams(m.protein)} g protein`].filter(Boolean).join(' · ');
  return (
    <motion.li initial={reduced ? false : { height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }}
      exit={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }} transition={{ type: 'spring', stiffness: 420, damping: 40 }}>
      <div className="nt-food-wrap">
        {!plan && <span className="nt-gone" aria-hidden="true"><Glyph name="close" size={18} />Remove</span>}
        <div className="nt-food" data-waiting={(plan && !m.eaten) || undefined} {...(plan ? {} : swipe)}>
          {plan ? (
            <button type="button" className="nt-src is-tick" role="checkbox" aria-checked={!!m.eaten} disabled={!canTick} onClick={() => onTick(m)} aria-label={`${m.name}, eaten`}>
              <Mark on={m.eaten} />
            </button>
          ) : <span className="nt-src"><Mark on /></span>}
          <button type="button" className="nt-food-open" onClick={() => onOpen(m)} aria-label={`${m.name}, ${line}, ${n0(m.calories)} kcal`}>
            <span><b>{m.name}</b><small>{line}</small></span>
            <strong>{n0(m.calories)}</strong>
          </button>
          {!plan && <button type="button" className="nt-x" onClick={() => onRemove(m)} aria-label={`Remove ${m.name}`}><Glyph name="close" size={15} /></button>}
        </div>
      </div>
    </motion.li>
  );
}

export default memo(function Meals({ day, today, meals, loading, onOpen, onTick, onRemove }) {
  const reduced = useReducedMotion();
  const groups = mealsOfDay(meals);
  if (!groups.length) {
    return (
      <section className="card nt-meals nt-none" data-tour="nutrition-meals" aria-busy={loading || undefined} aria-label="Food logged">
        {loading ? <div className="skeleton" style={{ height: 72, borderRadius: 14, width: '100%' }} /> : <><Art name="bowl" size={84} /><p>Nothing logged {onDay(day, today)}.</p></>}
      </section>
    );
  }
  return (
    <section className="card nt-meals" data-tour="nutrition-meals" aria-label="Food logged">
      <AnimatePresence initial={false}>
        {groups.map((g) => (
          <motion.div key={g.key} className="nt-meal" initial={reduced ? false : { height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }} transition={{ type: 'spring', stiffness: 420, damping: 40 }}>
            <h2><span>{g.label}</span>{g.items.filter((m) => m.eaten).length > 1 && <span>{n0(g.calories)} kcal</span>}</h2>
            <ul>
              <AnimatePresence initial={false}>
                {g.items.map((m) => <Food key={m.id} meal={m} canTick={day === today} onOpen={onOpen} onTick={onTick} onRemove={onRemove} reduced={reduced} />)}
              </AnimatePresence>
            </ul>
          </motion.div>
        ))}
      </AnimatePresence>
    </section>
  );
});
