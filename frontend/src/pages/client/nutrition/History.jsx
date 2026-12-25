/**
 * FOOD HISTORY, a month at a time. Every day is a ring of what you choose
 * above it (calories, protein, carbs, fat) against your target, so a month
 * reads at a glance, and a tap opens that day on the Nutrition page, where
 * it can be looked at and corrected.
 */
import { useRef, useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { api } from '../../../api.js';
import { useFetch } from '../../../utils.js';
import { ErrorState } from '../../../components/UI.jsx';
import { AnimatePresence, motion, useReducedMotion } from '../../../design/motion/index.jsx';
import { Glyph } from '../../../components/nutrition/logger/glyphs.jsx';
import { Switcher } from '../progress/parts.jsx';
import '../progress/progress.css';
import { MACROS, dayName, grams, left, monthDays, monthFacts, monthName, n0, shiftMonth } from './day.js';
import './nutrition.css';

const SHOW = [{ key: 'calories', label: 'Calories', color: 'var(--m-nutrition)' }, ...MACROS];
const R = 15.5;
const C = 2 * Math.PI * R;
const say = (key, v) => (key === 'calories' ? `${n0(v)} kcal` : `${grams(v)} g ${key}`);

export default function FoodHistory() {
  const home = useOutletContext();
  const clientId = home.data?.client?.id;
  if (home.error) return <ErrorState error={home.error} onRetry={home.reload} />;
  if (!clientId || !home.data.today) return <div className="nt"><h1 className="t-title">Food history</h1><div className="skeleton mt-4" style={{ height: 470, borderRadius: 22 }} aria-label="Loading your food history" /></div>;
  return <Months clientId={clientId} today={home.data.today} />;
}

function Months({ clientId, today }) {
  const reduced = useReducedMotion();
  const [month, setMonth] = useState(today.slice(0, 7));
  const [key, setKey] = useState('calories');
  const way = useRef(1);
  const { lead, days } = monthDays(month);
  const url = `/nutrition/clients/${clientId}/history?from=${days[0]}&to=${days[days.length - 1]}`;
  const got = useFetch(() => api(url), [url], { keep: url });
  // Another month's food is never shown under this one's name.
  const data = got.data?.from === days[0] ? got.data : null;
  const target = data?.target || null;
  const facts = monthFacts(data?.days || [], target, today);
  const by = new Map((data?.days || []).map((d) => [d.date, d]));
  const now = month === today.slice(0, 7);
  const passed = now ? Number(today.slice(8)) : days.length;
  const what = SHOW.find((x) => x.key === key);
  const go = (step) => { way.current = step; setMonth(shiftMonth(month, step)); };
  const title = `${monthName(month)} ${month.slice(0, 4)}`;

  return (
    <div className="nt" aria-busy={!data}>
      <header className="nt-head"><h1 className="t-title">Food history</h1></header>
      <div className="nt-cols" style={{ marginTop: 14 }}>
        <section className="card nt-month" aria-label={title}>
          <div className="nt-month-head">
            <button type="button" onClick={() => go(-1)} aria-label="Month before"><Glyph name="left" size={18} /></button>
            <h2 aria-live="polite">{title}</h2>
            <button type="button" onClick={() => go(1)} disabled={now} aria-label="Month after"><Glyph name="right" size={18} /></button>
          </div>
          <Switcher label="Show" value={key} onChange={setKey} options={SHOW.map((x) => ({ key: x.key, label: x.label, value: facts.average ? (x.key === 'calories' ? n0(facts.average.calories) : grams(facts.average[x.key])) : '–', unit: x.key === 'calories' || !facts.average ? null : 'g' }))} />
          <p className="nt-month-note">{facts.average ? `Average over ${facts.counted} ${facts.counted === 1 ? 'day' : 'days'} with food${now ? ', not counting today' : ''}` : !data ? ' ' : now ? 'No full day of food yet this month' : `Nothing logged in ${monthName(month)}`}</p>
          {got.error ? <ErrorState error={got.error} onRetry={got.reload} /> : (
            <AnimatePresence mode="popLayout" initial={false} custom={way.current}>
              <motion.div key={month} className="nt-month-days" style={{ '--c': what.color }} data-still custom={way.current}
                variants={reduced ? {} : { in: (w) => ({ opacity: 0, x: 60 * w }), here: { opacity: 1, x: 0 }, out: (w) => ({ opacity: 0, x: -60 * w }) }}
                initial="in" animate="here" exit="out" transition={{ type: 'spring', stiffness: 420, damping: 40 }}>
                {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => <span key={i} aria-hidden="true">{d}</span>)}
                {days.map((k, i) => {
                  const at = i === 0 ? { gridColumnStart: lead + 1 } : undefined;
                  const d = by.get(k);
                  const v = Number(d?.[key]) || 0;
                  const share = target?.[key] ? Math.min(1, left(target[key], v).share) : v ? 1 : 0;
                  if (k > today) return <i key={k} style={at}>{i + 1}</i>;
                  return (
                    <Link key={k} style={at} to={`/app/client/nutrition${k === today ? '' : `?day=${k}`}`} data-food={d?.calories > 0 || undefined} data-today={k === today || undefined}
                      aria-label={`${dayName(k, today)}: ${d?.calories > 0 ? say(key, v) : 'nothing logged'}`}>
                      <svg viewBox="0 0 38 38" aria-hidden="true">
                        <circle cx="19" cy="19" r={R} />
                        <circle cx="19" cy="19" r={R} className="is-eaten" strokeDasharray={C} style={{ strokeDashoffset: C * (1 - share), opacity: share ? 1 : 0 }} />
                      </svg>
                      <b>{i + 1}</b>
                    </Link>
                  );
                })}
              </motion.div>
            </AnimatePresence>
          )}
        </section>

        <div className="nt-side nt-main">
          {facts.logged > 0 && (
            <dl className="card nt-facts">
              <div><dt>Days logged</dt><dd>{facts.logged} <small>of {passed}</small></dd></div>
              <div><dt>On target</dt>{facts.onTarget == null || !facts.counted ? (target ? <dd>–</dd> : <dd><small>No target set</small></dd>) : <><dd>{facts.onTarget} <small>of {facts.counted}</small></dd><dd>Within 10% of {n0(target.calories)} kcal</dd></>}</div>
            </dl>
          )}
          {facts.most.length > 0 && (
            <section className="card nt-most">
              <h2>Eaten most often</h2>
              <ol>{facts.most.map((f) => <li key={f.name}><span><b>{f.name}</b><small>{f.times === 1 ? 'Once' : `${f.times} times`}</small></span><strong>{n0(f.calories)} kcal</strong></li>)}</ol>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
