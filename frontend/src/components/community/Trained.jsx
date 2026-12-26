/**
 * WHO HAS TRAINED TODAY, and one tap to cheer them.
 *
 * It opens the page because it is the one thing here that is different every
 * time somebody looks. A cheer costs a tap, needs no post to hang on, and
 * reaches the person as a notification.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import Icon from '../Icon.jsx';
import { Avatar } from '../UI.jsx';
import { Roll } from '../../pages/client/progress/parts.jsx';
import { useRoom } from './room.js';
import { fmt, people as listed, shiftDay, shortNames, firstName } from './format.js';

const WORKOUT = '/app/client/workout';

export default function Trained() {
  const { room, o, t, putTogether, say, open } = useRoom();
  const [fresh, setFresh] = useState(() => new Set());
  const [all, setAll] = useState(false);
  const { people, count, youTrained, yourCheers } = t.trained;
  const names = shortNames(people);
  const waiting = people.filter((p) => !p.isYou && !p.cheered);
  const others = people.filter((p) => !p.isYou);

  const cheer = async (ids, on) => {
    const was = t;
    const set = new Set(ids);
    setFresh(on ? set : new Set());
    putTogether({
      ...t,
      trained: { ...t.trained, people: people.map((p) => (set.has(p.clientId) && p.cheered !== on ? { ...p, cheered: on, cheers: Math.max(0, p.cheers + (on ? 1 : -1)) } : p)) },
    });
    try { await room.cheer(ids, on); } catch (e) {
      putTogether(was);
      say(e.message || 'Could not send that', 'error');
    }
  };

  if (!count) {
    const before = o.activity?.find((d) => d.date === shiftDay(t.today, -1))?.members || 0;
    return (
      <section className="card cm-today" aria-labelledby="cm-today-h">
        <h2 id="cm-today-h">Trained today</h2>
        <p className="pg-fig-num">0</p>
        <p className="pg-fig-note">{before ? `${fmt(before)} ${before === 1 ? 'person' : 'people'} trained yesterday.` : 'Finished workouts show up here.'}</p>
        <Link to={WORKOUT} className="btn-primary cm-today-do">Open your workout</Link>
      </section>
    );
  }

  return (
    <section className="card cm-today" aria-labelledby="cm-today-h">
      <header>
        <div>
          <h2 id="cm-today-h">Trained today</h2>
          <p className="pg-fig-num"><Roll value={count} /><small>of {fmt(o.pulse?.members || o.memberCount)}</small></p>
        </div>
        {others.length > 0 && (waiting.length > 0
          ? <button type="button" className="btn-primary cm-cheer-all" onClick={() => cheer(waiting.map((p) => p.clientId), true)}><Icon name="clap" size={17} strokeWidth={2} />{waiting.length === 1 ? `Cheer ${firstName(waiting[0].name)}` : 'Cheer everyone'}</button>
          : <p className="cm-done"><Icon name="check" size={16} strokeWidth={2.4} />All cheered</p>)}
      </header>
      <ul className="cm-people" data-all={all || undefined}>
        {!youTrained && (
          <li><Link to={WORKOUT} className="cm-face is-you-todo" aria-label="You have not trained today. Open your workout"><span className="cm-ring"><Icon name="plus" size={20} strokeWidth={2} /></span><b>You</b></Link></li>
        )}
        {people.map((p) => (
          <li key={p.clientId}>
            {p.isYou ? (
              <button type="button" className="cm-face" data-you onClick={() => open('member', { clientId: p.clientId })} aria-label={`You trained today${p.cheers ? `, ${p.cheers} ${p.cheers === 1 ? 'cheer' : 'cheers'}` : ''}`}>
                <span className="cm-ring"><Avatar name={p.name} size={54} /></span>
                <b>You</b>
                {p.cheers > 0 && <small><Icon name="clap" size={12} strokeWidth={2} />{p.cheers}</small>}
              </button>
            ) : (
              <button type="button" className="cm-face" aria-pressed={p.cheered} data-new={fresh.has(p.clientId) && p.cheered ? '' : undefined} onClick={() => cheer([p.clientId], !p.cheered)} aria-label={`Cheer ${p.name}`}>
                <span className="cm-ring"><Avatar name={p.name} size={54} /><i aria-hidden="true"><Icon name="clap" size={13} strokeWidth={2.2} /></i></span>
                <b>{names.get(p.clientId)}</b>
                {p.cheers > 0 && <small><Icon name="clap" size={12} strokeWidth={2} />{p.cheers}</small>}
              </button>
            )}
          </li>
        ))}
      </ul>
      {people.length > 16 && !all && <button type="button" className="pg-link cm-people-all" onClick={() => setAll(true)}>Show all {people.length}</button>}
      {yourCheers.length > 0 && <p className="cm-yours"><Icon name="clap" size={16} strokeWidth={2} /><span>{listed(yourCheers.map(firstName), yourCheers.length)} cheered your workout.</span></p>}
    </section>
  );
}
