/**
 * One food on the plate, as ONE line: what it is, how much, the calories,
 * and − / + for the change people actually make ("3 roti, not 2").
 *
 * Everything else -- the exact amount, the unit, the oil, "or was it buffalo
 * milk", the macros, remove -- is one tap away on the row, not printed under
 * every food. A plate of four items reads like a receipt, and opens like one.
 *
 * A food that needs a look gets a small dot, not a sentence: an amount
 * nobody said, or a weak match. The reason is in the opened row.
 */
import { useState } from 'react';
import { motion, AnimatePresence } from '../../../design/motion/index.jsx';
import Icon from '../../Icon.jsx';
import { Glyph } from './glyphs.jsx';
import { priceItem, stepQty, switchUnit, unitOf, setOil, unitGramsHint } from './plate.js';

const OIL_CHOICES = [['less', 'Less oil'], [null, 'Normal'], ['more', 'More oil']];
const fmtQty = (q) => (Number.isInteger(q) ? q : Math.round(q * 100) / 100);

/** Any amount, typed. The field keeps what is being typed, so it can be
 *  emptied and started again; the plate follows once it is a number. */
function Amount({ item, unit, onChange }) {
  const [typing, setTyping] = useState(null);
  return (
    <label className="nl-amount">
      <span>Amount in {unit?.key === 'g' ? 'grams' : unit?.label || 'servings'}</span>
      <input className="input" type="text" inputMode="decimal" value={typing ?? fmtQty(item.qty)}
        onChange={(e) => {
          const v = e.target.value.replace(',', '.');
          setTyping(v);
          const q = Number(v);
          if (v.trim() && q > 0 && q <= 9999) onChange({ ...item, qty: q });
        }}
        onBlur={() => setTyping(null)} />
    </label>
  );
}

export default function PlateRow({ item, onChange: change, onRemove, onSwap, onAskAI, swapping, aiBusy, reduced }) {
  const [open, setOpen] = useState(false);
  const p = priceItem(item);
  const unit = unitOf(item);
  const weak = item.confidence === 'low' || item.confidence === 'unreliable';
  const flag = item.assumed || weak;
  // Any change to the amount is the person setting it.
  const onChange = (next) => change({ ...next, assumed: false });
  // "100 g" already says what it weighs; two of them is worth saying.
  const grams = p.grams != null ? `${Math.round(p.grams)} g` : null;
  const amount = unit?.key === 'g' ? 'grams' : [unit?.label || 'serving', grams].filter((x, i, all) => x && all.indexOf(x) === i).join(' · ');

  return (
    <motion.li layout={reduced ? false : 'position'}
      initial={reduced ? false : { opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}
      exit={reduced ? { opacity: 0 } : { opacity: 0, x: -30, transition: { duration: 0.16 } }}
      transition={{ type: 'spring', stiffness: 420, damping: 36 }}>
      <div className="nl-item">
        <button type="button" className="nl-item-main" onClick={() => setOpen((o) => !o)} aria-expanded={open}
          aria-label={`${item.name}, ${fmtQty(item.qty)} ${unit?.label || ''}. ${open ? 'Hide' : 'Show'} details`}>
          <b>
            <span>{item.name}</span>
            {item.origin === 'ai' && <em>AI</em>}
            {flag && <i role="img" aria-label="Worth a check" />}
          </b>
          <small>{amount}</small>
        </button>
        <div className="nl-step">
          <button type="button" onClick={() => onChange({ ...item, qty: stepQty(item, -1) })} aria-label={`Less ${item.name}`}><Glyph name="minus" size={15} /></button>
          <span>{fmtQty(item.qty)}</span>
          <button type="button" onClick={() => onChange({ ...item, qty: stepQty(item, +1) })} aria-label={`More ${item.name}`}><Glyph name="plus" size={15} /></button>
        </div>
        <strong>{p.calories}</strong>
      </div>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div className="nl-more" initial={reduced ? false : { height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }}
            exit={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }} transition={{ duration: 0.18 }}>
            <div>
              {flag && (
                <p data-tone="warn">
                  {item.assumed ? 'This amount is a guess. Set how much you had.' : item.origin === 'ai' ? 'A rough AI estimate. Check the amount and the calories.' : 'The closest match. Check it is what you ate.'}
                </p>
              )}
              <Amount key={item.unitKey} item={item} unit={unit} onChange={onChange} />
              {item.units.length > 1 && (
                <div className="nl-chips" role="group" aria-label={`Unit for ${item.name}`}>
                  {item.units.map((u) => {
                    const on = u.key === item.unitKey;
                    const hint = unitGramsHint(u);
                    return (
                      <button key={u.key} type="button" className="nl-chip" aria-pressed={on} onClick={() => !on && onChange(switchUnit(item, u.key))}>
                        {u.label}{hint && <small> {hint}</small>}
                      </button>
                    );
                  })}
                </div>
              )}
              {item.oil && (
                <div className="nl-chips" role="radiogroup" aria-label={`Oil in ${item.name}`}>
                  {OIL_CHOICES.filter(([key]) => key === null || item.oil.some((o) => o.key === key)).map(([key, label]) => {
                    const on = (item.oilKey || null) === key;
                    return <button key={label} type="button" role="radio" aria-checked={on} className="nl-chip" onClick={() => !on && change(setOil(item, key))}>{label}</button>;
                  })}
                </div>
              )}
              {(item.alternatives?.length > 0 || (weak && onAskAI)) && (
                <div className="nl-or">
                  {item.alternatives?.length > 0 && <span>Or was it</span>}
                  {item.alternatives?.map((a) => <button key={a.source_id} type="button" className="nl-chip" disabled={swapping} onClick={() => onSwap?.(a)}>{a.name}</button>)}
                  {weak && onAskAI && (
                    <button type="button" className="nl-chip" disabled={aiBusy} onClick={onAskAI}><Icon name="sparkle" size={13} />{aiBusy ? 'Estimating…' : 'Estimate with AI'}</button>
                  )}
                </div>
              )}
              <div className="nl-foot">
                <span>{p.protein} g protein · {p.carbs} g carbs · {p.fat} g fat</span>
                <button type="button" onClick={onRemove}>Remove</button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.li>
  );
}
