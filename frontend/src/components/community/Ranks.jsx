/** Who has done most, on one measure at a time, and what passes the next. */
import { useState } from 'react';
import Icon from '../Icon.jsx';
import { Avatar, ErrorState, Seg, Skeleton } from '../UI.jsx';
import { Columns, Nothing, Section, useSeen } from '../../pages/client/progress/parts.jsx';
import { useFetch } from '../../utils.js';
import { useUnits } from '../../unitsContext.jsx';
import { useRoom } from './room.js';
import { BOARD_METRIC, METRICS, dateShort, fmt, fmtVolume, metricValue, plural } from './format.js';

const ORDER = ['completedWorkouts', 'volume', 'prs', 'activeDays', 'streak'];
const FIRST = 10;

/** The first ten, then you with a neighbour either side if you are lower. */
export function lanes(board, you, all) {
  if (all || board.length <= FIRST + 2) return { rows: board, cut: null };
  const at = board.findIndex((r) => r.clientId === you);
  if (at < FIRST) return { rows: board.slice(0, FIRST), cut: null };
  return { rows: [...board.slice(0, FIRST), ...board.slice(Math.max(FIRST, at - 1), at + 2)], cut: Math.max(FIRST, at - 1) > FIRST ? FIRST : null };
}

/** What it takes to pass the person in front, in the measure's own words. */
export function nextUp(board, you, metric, u) {
  const at = board.findIndex((r) => r.clientId === you);
  if (at < 0) return null;
  const ahead = board.slice(0, at).reverse().find((r) => r.value > board[at].value);
  if (!ahead) return at === 0 && board.length > 1 && board[1].value < board[0].value ? { lead: true, text: metricValue(metric, board[0].value - board[1].value, u), name: board[1].name } : null;
  return { text: metricValue(metric, ahead.value - board[at].value, u), name: ahead.name };
}

export default function Ranks() {
  const { room, o, t, open } = useRoom();
  const u = useUnits();
  const [period, setPeriod] = useState('week');
  const [key, setKey] = useState('completedWorkouts');
  const [all, setAll] = useState(false);
  const boards = useFetch(() => room.boards(period), [room, period], { keep: `cm:${room.key}:boards:${period}` });
  const [ref, seen] = useSeen(0.1);
  const list = boards.data?.leaderboards || {};
  const keys = ORDER.filter((k) => k in list);
  const board = list[key] || [];
  const metric = BOARD_METRIC[key];
  const m = METRICS[metric];
  const top = board[0]?.value || 1;
  const { rows, cut } = lanes(board, o.you, all);
  const next = nextUp(board, o.you, metric, u);
  const inIt = board.some((r) => r.clientId === o.you);
  const p = boards.data?.period;
  const trend = (o.trend || []).map((w) => ({ label: dateShort(w.start), value: w.workouts, tip: `${dateShort(w.start)} to ${dateShort(w.end)}` }));

  return (
    <div className="cm-cols">
      <div>
        <Seg label="Period" value={period} onChange={(v) => { setPeriod(v); setAll(false); }} options={[{ value: 'week', label: 'This week' }, { value: 'month', label: 'This month' }, { value: 'all', label: 'All time' }]} />
        <div className="cm-metrics" role="tablist" aria-label="Ranked by">
          {(keys.length ? keys : ['completedWorkouts']).map((k) => {
            const x = METRICS[BOARD_METRIC[k]];
            return <button key={k} type="button" role="tab" aria-selected={k === key} onClick={() => { setKey(k); setAll(false); }} style={{ '--t': x.color }}><Icon name={x.icon} size={16} strokeWidth={2} />{x.label}</button>;
          })}
        </div>
        <section className="card cm-board" aria-label={m.most} aria-busy={boards.loading} style={{ '--t': m.color }} ref={ref}>
          {!boards.data && boards.loading ? <div className="cm-pad"><Skeleton lines={7} /></div>
            : boards.error && !boards.data ? <ErrorState error={boards.error} onRetry={boards.reload} />
              : boards.data?.settings?.leaderboard_enabled === false ? <div className="cm-pad"><Nothing icon="lock">Your gym has turned ranks off.</Nothing></div>
                : board.length === 0 ? <div className="cm-pad"><Nothing icon={m.icon}>{key === 'streak' ? 'Nobody has a streak right now.' : `Nothing to rank ${period === 'week' ? 'this week' : period === 'month' ? 'this month' : ''} yet.`}</Nothing></div>
                  : (
                    <>
                      {next && <p className="cm-next">{next.lead ? <><b>{next.text}</b> ahead of {next.name}</> : <><b>{next.text}</b> behind {next.name}</>}</p>}
                      {!next && !inIt && !o.shareStats && <p className="cm-next">You are not sharing your stats here, so you are not ranked.</p>}
                      <ol>
                        {rows.map((r, i) => (
                          <li key={r.clientId} data-you={r.clientId === o.you || undefined} data-gap={i === cut || undefined}>
                            <button type="button" onClick={() => open('member', { clientId: r.clientId })} aria-label={`${r.rank}, ${r.clientId === o.you ? 'you' : r.name}, ${metricValue(metric, r.value, u)}`}>
                              <span className="cm-rank" data-top={r.rank === 1 || undefined}>{r.rank}</span>
                              <Avatar name={r.name} size={36} />
                              <span className="cm-lane">
                                <span><b>{r.clientId === o.you ? 'You' : r.name}</b><strong>{metric === 'volume' ? fmtVolume(r.value, u) : fmt(r.value)}</strong></span>
                                <i><u style={{ transform: `translateX(${(seen ? Math.max(2, (r.value / top) * 100) : 0) - 100}%)`, transitionDelay: `${Math.min(i, 12) * 28}ms` }} /></i>
                              </span>
                            </button>
                          </li>
                        ))}
                      </ol>
                      {board.length > rows.length && <button type="button" className="cm-all" onClick={() => setAll(true)}>Show all {fmt(board.length)}</button>}
                    </>
                  )}
        </section>
        <p className="pg-hint cm-under">{m.label}{metric === 'volume' ? ` in ${u.weightUnit}` : ''}{metric === 'streak' ? ': days in a row with a workout, up to today.' : p && period !== 'all' ? `, ${dateShort(p.start)} to ${dateShort(p.end < t.today ? p.end : t.today)}.` : ', all time.'}</p>
      </div>
      {trend.some((w) => w.value > 0) && (
        <Section id="you" title="You, week by week">
          <div className="card cm-pad">
            <Columns data={trend} color="var(--m-training)" height={130} name="Your workouts each week" format={(v) => plural(v, 'workout')} axis={fmt} empty="No workouts" />
          </div>
        </Section>
      )}
    </div>
  );
}
