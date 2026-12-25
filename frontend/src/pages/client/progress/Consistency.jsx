/** Consistency and milestones. All-time, so nothing here follows the
 *  period: a streak does not get shorter because you picked "1W". */
import { useMemo, useState } from 'react';
import { useUnits } from '../../../unitsContext.jsx';
import Icon from '../../../components/Icon.jsx';
import { buildAchievements, achievementSummary } from '../../../achievements.js';
import { Section, Figure, Roll, Track, useSeen } from './parts.jsx';
import { calendar, fmtDay, fmtWeekday } from './model.js';

const WEEKS = 12;

export default function Consistency({ intel, onMilestones }) {
  const { consistency, today, lifetime } = intel;
  const { current, best } = consistency.streak;
  return (
    <Section id="consistency" title="Consistency">
      <div className="card pg-card">
        <Figure
          unit={current === 1 ? 'day in a row' : 'days in a row'}
          note={current && current >= best ? 'Your longest run so far' : best ? `Longest run: ${best} day${best === 1 ? '' : 's'}` : null}
        >
          <Roll value={current} />
        </Figure>
        <p className="pg-hint">A day counts when you train or log food.</p>
        <Calendar today={today} consistency={consistency} />
      </div>
      <Milestones lifetime={lifetime} onOpen={onMilestones} />
    </Section>
  );
}

const what = (d) => (d.trained && d.food ? 'trained and logged food' : d.trained ? 'trained' : d.food ? 'logged food' : d.future ? 'still to come' : 'nothing logged');

function Calendar({ today, consistency }) {
  const [ref, seen] = useSeen(0.4);
  const [at, setAt] = useState(null);
  const weeks = useMemo(() => calendar(today, { trained: consistency.trainedDays, food: consistency.foodDays }, WEEKS), [today, consistency]);
  const days = weeks.flatMap((w) => w.days);
  const last = days.findIndex((d) => d.date === today);
  const trained = days.filter((d) => d.trained).length;
  const read = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    if (!r.width) return;
    const w = Math.max(0, Math.min(WEEKS - 1, Math.floor(((e.clientX - r.left) / r.width) * WEEKS)));
    const d = Math.max(0, Math.min(6, Math.floor(((e.clientY - r.top) / r.height) * 7)));
    setAt(Math.min(last, w * 7 + d));
  };
  const key = (e) => {
    const step = { ArrowRight: 7, ArrowLeft: -7, ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    setAt((i) => Math.max(0, Math.min(last, i == null ? last : i + step)));
  };
  const day = days[at ?? last];
  // A month is named over its first full week.
  const months = weeks.map((w, i) => (i && w.start.slice(5, 7) === weeks[i - 1].start.slice(5, 7) ? '' : fmtDay(w.start).split(' ')[1]));
  if (months[1]) months[0] = '';

  return (
    <div className="pg-cal" data-wait={!seen || undefined}>
      <div className="pg-cal-months" aria-hidden="true">{months.map((m, i) => <span key={i}>{m}</span>)}</div>
      <div className="pg-cal-days" aria-hidden="true">{['M', '', 'W', '', 'F', '', 'S'].map((d, i) => <span key={i}>{d}</span>)}</div>
      <div className="pg-cal-grid" ref={ref} tabIndex={0} role="img"
        aria-label={`The last ${WEEKS} weeks: trained on ${trained} days. ${fmtWeekday(day.date)} ${fmtDay(day.date)}: ${what(day)}.`}
        onPointerMove={read} onPointerDown={read} onPointerLeave={() => setAt(null)} onPointerCancel={() => setAt(null)} onKeyDown={key} onBlur={() => setAt(null)}>
        {weeks.map((w, i) => (
          <div key={w.start} style={{ animationDelay: `${i * 30}ms` }}>
            {w.days.map((d, j) => (
              <i key={d.date} data-s={d.future ? 'future' : d.trained ? 'trained' : d.food ? 'food' : 'none'} data-on={at === i * 7 + j || undefined} data-today={d.date === today || undefined} />
            ))}
          </div>
        ))}
      </div>
      <p className="pg-cal-say">{day.date === today ? 'Today' : `${fmtWeekday(day.date)} ${fmtDay(day.date)}`}: {what(day)}</p>
      <ul className="pg-cal-key">
        <li><i data-s="trained" />Trained</li><li><i data-s="food" />Only logged food</li><li><i data-s="none" />Neither</li>
      </ul>
    </div>
  );
}

/** What a person would say: "12 sessions", "11,023 kg". */
const weightText = (u, kg) => `${u.weightNum(kg, { decimals: Math.abs(kg) >= 1000 || kg % 1 === 0 && !u.isImperial ? 0 : 1 }).toLocaleString('en-IN')} ${u.weightUnit}`;
export const amount = (a, v, u) => (a.isWeight ? weightText(u, v) : `${Math.round(v).toLocaleString('en-IN')} ${Math.round(v) === 1 ? a.unit.replace(/s$/, '') : a.unit}`);
export const useMilestones = (lifetime) => {
  const u = useUnits();
  return useMemo(() => buildAchievements(lifetime, (kg) => weightText(u, kg)), [lifetime, u.system]); // eslint-disable-line react-hooks/exhaustive-deps
};

function Milestones({ lifetime, onOpen }) {
  const u = useUnits();
  const all = useMilestones(lifetime);
  const { earned, total } = achievementSummary(all);
  // The next step of each kind, nearest first; only ones already begun.
  const next = [...new Map(all.filter((a) => !a.earned).reverse().map((a) => [a.familyId, a])).values()]
    .filter((a) => a.progress > 0).sort((a, b) => b.progress - a.progress).slice(0, 3);
  return (
    <div className="card pg-card">
      <div className="pg-card-head"><h3>Milestones</h3><span><b className="tabular-nums">{earned}</b> of {total}</span></div>
      <Track percent={(earned / total) * 100} color="var(--m-strength)" label={`${earned} of ${total} milestones reached`} />
      {next.length > 0 && (
        <>
          <p className="pg-hint">Closest to reaching</p>
          <ul className="pg-next">
            {next.map((a) => (
              <li key={a.key}>
                <span className="cl-chip" style={{ '--t': `var(--m-${a.hue})`, '--tb': `var(--m-${a.hue}-bg)`, '--s': '36px' }}><Icon name={a.icon} size={17} /></span>
                <span>
                  <b>{a.description}</b>
                  <Track percent={a.progress * 100} color={`var(--m-${a.hue})`} label={`${Math.floor(a.progress * 100)} percent`} />
                </span>
                <small className="tabular-nums">{amount(a, a.remaining, u)} to go</small>
              </li>
            ))}
          </ul>
        </>
      )}
      <button type="button" className="btn btn-sm w-full mt-4" onClick={onOpen}>See all milestones</button>
    </div>
  );
}
