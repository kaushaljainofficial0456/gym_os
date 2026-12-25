/**
 * ADD FOOD, right on the page. Type it, say it, or tap something you usually
 * have; check the plate; log it. The + opens the same plate in a sheet with
 * the rest: scanning, saved food, your own numbers.
 */
import { AnimatePresence, motion, useReducedMotion } from '../../../design/motion/index.jsx';
import FoodResults from '../../../components/nutrition/logger/FoodResults.jsx';
import PlateInput from '../../../components/nutrition/logger/PlateInput.jsx';
import PlateList from '../../../components/nutrition/logger/PlateList.jsx';
import { Glyph, Wait } from '../../../components/nutrition/logger/glyphs.jsx';
import { fromUsual, slotLabel } from '../../../components/nutrition/logger/plate.js';
import { amountOf, n0, onDay } from './day.js';
import SlotPick from './SlotPick.jsx';
import '../../../components/nutrition/logger/logger.css';

export default function Composer({ plate, slot, onSlot, usuals, again, today, away, onRepeat, onOpen }) {
  const reduced = useReducedMotion();
  const { items, busy, totals } = plate;
  const open = plate.open && !away;
  const quick = !open && !plate.text.trim() && (usuals.length > 0 || again);
  const grow = reduced ? { initial: false, exit: { opacity: 0 } } : { initial: { height: 0, opacity: 0 }, exit: { height: 0, opacity: 0 } };
  return (
    <section className="card nt-add" data-tour="nutrition-tools" aria-label="Add food">
      <h2 className="nt-add-h">Add to <SlotPick value={slot} onChange={onSlot} /></h2>
      <PlateInput plate={plate} placeholder="2 roti, dal and curd" label="What did you eat?">
        <button type="button" className="is-plus" onClick={onOpen} aria-label="Log food: scan, saved food or your own numbers"><Glyph name="plus" size={20} /></button>
      </PlateInput>
      {plate.error && !away && <p className="nl-err" role="alert">{plate.error}</p>}
      {!away && <FoodResults plate={plate} />}

      <AnimatePresence initial={false}>
        {open && (
          <motion.div key="plate" className="nt-add-plate" {...grow} animate={{ height: 'auto', opacity: 1 }} transition={{ type: 'spring', stiffness: 380, damping: 38 }}>
            <PlateList plate={plate} label="Ready to log" />
            <div className="nt-add-go">
              <button type="button" className="btn-ghost" onClick={plate.clear}>Clear</button>
              <button type="button" className="btn-primary" disabled={!items.length || !!busy} onClick={async () => { if (await plate.log()) plate.clear(); }}>
                {busy === 'log' ? <Wait /> : `Log ${n0(totals.calories)} kcal`}
              </button>
            </div>
          </motion.div>
        )}
        {quick && (
          <motion.div key="quick" className="nt-quick" {...grow} animate={{ height: 'auto', opacity: 1 }} transition={{ type: 'spring', stiffness: 380, damping: 38 }}>
            <div role="group" aria-label={`One tap to log for ${slotLabel(slot).toLowerCase()}`}>
              {again && (
                <button type="button" disabled={!!busy} onClick={() => onRepeat(again)} aria-label={`Log the same ${slotLabel(again.slot).toLowerCase()} as ${onDay(again.date, today)}, ${n0(again.total.calories)} kcal`}>
                  <span>{busy === 'repeat' ? <Wait /> : <Glyph name="again" size={15} />}</span>
                  <b>Same as {onDay(again.date, today)}</b><small>{n0(again.total.calories)} kcal</small>
                </button>
              )}
              {usuals.slice(0, 8).map((u) => {
                const amount = amountOf(u);
                return (
                  <button key={u.name} type="button" disabled={!!busy} onClick={() => plate.log([fromUsual(u)], `usual:${u.name}`)} aria-label={`Log ${u.name}${amount ? `, ${amount}` : ''}`}>
                    <span>{busy === `usual:${u.name}` ? <Wait /> : <Glyph name="plus" size={15} sw={2.4} />}</span>
                    <b>{u.name}</b><small>{amount ? `${amount} · ` : ''}{n0(u.calories)} kcal</small>
                  </button>
                );
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}
