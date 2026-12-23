/**
 * ANSWERS -- what each step returned, drawn from the server's `display`
 * (metric, metrics, members, list, bars, compare, done, note, whatsapp,
 * and report: titled sections that each hold one of the others).
 *
 * An answer is words on the page, not a card: only its data gets a
 * surface, one, never a box inside a box. A single number leads, large,
 * and the sentence explains it.
 *
 * Every number says where it came from: "From your records" is counted
 * from the gym's data, "Estimate" is a stated rule of thumb; how it was
 * worked out is one tap away. A failed or refused step says so plainly,
 * with the reason.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import Icon from '../../components/Icon.jsx';
import { Avatar } from '../../components/UI.jsx';
import JIcon from './icons.jsx';
import { hrefFor } from './navRegistry.js';

const STATUS = {
  unverified: { label: 'Not confirmed', tone: 'warn', icon: 'alert' },
  error: { label: "Couldn't do it", tone: 'bad', icon: 'alert' },
  refused: { label: 'Not allowed', tone: 'bad', icon: 'ban' },
  unsupported: { label: "Can't do this yet", tone: 'mute', icon: 'ban' },
  skipped: { label: 'Skipped', tone: 'mute', icon: 'skip' },
  cancelled: { label: 'Cancelled', tone: 'mute', icon: 'close' },
  stopped: { label: 'Stopped', tone: 'mute', icon: 'close' },
};

/** The server writes a dash as two hyphens; on a page it is a dash. */
export const dashes = (s) => String(s || '').replace(/ -- /g, ' – ');

const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const fmt = (v, unit) => (unit === 'inr' ? inr(v) : Number(v || 0).toLocaleString('en-IN'));

function Basis({ basis }) {
  const [open, setOpen] = useState(false);
  if (!basis) return null;
  const est = basis.kind === 'estimate';
  return (
    <div className="jv-basis">
      <button type="button" className={`jv-basis-btn${est ? ' is-est' : ''}`} onClick={() => setOpen((o) => !o)} aria-expanded={open} disabled={!basis.note}>
        {est ? 'Estimate' : 'From your records'}
      </button>
      {open && basis.note && <p className="jv-basis-note">{dashes(basis.note)}</p>}
    </div>
  );
}

/** The first few of a long list, and the button for the rest. */
function useFew(items, few, total = 0) {
  const [all, setAll] = useState(false);
  return [
    all ? items : items.slice(0, few),
    items.length > few && (
      <button type="button" className="jv-more" onClick={() => setAll((a) => !a)} aria-expanded={all}>
        {all ? 'Show fewer' : `Show all ${items.length}${total > items.length ? ` of ${total}` : ''}`}
      </button>
    ),
  ];
}

function Members({ d, few }) {
  const items = d.items || [];
  // names alone sit side by side; names with something to say get a row each
  const bare = items.every((m) => !m.sub);
  const [shown, more] = useFew(items, bare ? 12 : few, d.total);
  if (!items.length) return null;
  return (
    <>
      <ul className={bare ? 'jv-names' : 'jv-rows'} aria-label={d.label}>
        {shown.map((m, i) => {
          const href = m.id ? hrefFor('member', { id: m.id }) : null;
          const body = (
            <>
              <Avatar name={m.name} size={bare ? 24 : 36} />
              <span className="jv-row-main">
                <span className="jv-row-title">{m.name}</span>
                {m.sub && <span className="jv-row-sub">{m.sub}</span>}
              </span>
              {href && !bare && <JIcon name="next" size={16} className="jv-row-go" />}
            </>
          );
          const cls = bare ? 'jv-name' : 'jv-row';
          return <li key={m.id || `${m.name}-${i}`}>{href ? <Link to={href} className={cls}>{body}</Link> : <div className={cls}>{body}</div>}</li>;
        })}
      </ul>
      {more}
    </>
  );
}

function Bars({ d }) {
  const items = d.items || [];
  const max = Math.max(1, ...items.map((x) => Number(x.value) || 0));
  return (
    <ul className="jv-chart" aria-label={d.label}>
      {items.map((x) => (
        <li key={x.label}>
          <span className="jv-chart-label">{x.label}</span>
          <span className="jv-chart-value">{x.display ?? fmt(x.value, d.unit)}</span>
          <span className="jv-chart-track" aria-hidden="true"><span style={{ width: `${Math.max(1.5, (Number(x.value) / max) * 100)}%` }} /></span>
          {x.sub && <span className="jv-chart-sub">{x.sub}</span>}
        </li>
      ))}
    </ul>
  );
}

const Facts = ({ rows }) => (
  <dl className="jv-facts">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
);

function Compare({ d }) {
  const n = d.delta;
  return (
    <>
      <div className="jv-figs">
        <div className="jv-fig">
          <span className="jv-fig-label">{d.a.label}</span>
          <span className="jv-fig-value">{fmt(d.a.value, d.unit)}</span>
          {n != null && <span className={`jv-fig-sub${n > 0 ? ' is-good' : n < 0 ? ' is-warn' : ''}`}>{n === 0 ? 'Level' : `${Math.abs(n)}% ${n > 0 ? 'ahead' : 'behind'}`}</span>}
        </div>
        <div className="jv-fig is-quiet"><span className="jv-fig-label">{d.b.label}</span><span className="jv-fig-value">{fmt(d.b.value, d.unit)}</span></div>
      </div>
      {d.extra?.length > 0 && <Facts rows={d.extra.map((x) => [x.label, x.value])} />}
    </>
  );
}

// Only a wa.me link opens: it starts a chat in the owner's own WhatsApp with
// the words filled in. Nothing is sent until the owner taps Send there.
const waLink = (u) => (typeof u === 'string' && /^https:\/\/wa\.me\/\d{6,15}\?text=/.test(u) ? u : null);

function WhatsApp({ d }) {
  const links = (d.links || []).filter((x) => waLink(x.url));
  return (
    <div className="jv-wa">
      {d.message && <p className="jv-wa-bubble" lang={d.lang || undefined}>{d.message}</p>}
      {d.language && <p className="jv-note">{d.language}</p>}
      {(d.sent || []).length > 0 && (
        <ul className="jv-rows">
          {d.sent.map((x, i) => (
            <li key={`${x.name}-${i}`}>
              <div className="jv-row">
                <Avatar name={x.name} size={36} />
                <span className="jv-row-main"><span className="jv-row-title">{x.name}</span><span className="jv-row-sub">{x.simulated ? 'Test mode: simulated, not sent' : "Sent on the gym's WhatsApp line"}</span></span>
              </div>
            </li>
          ))}
        </ul>
      )}
      {links.length > 0 && (
        <div className="jv-actions">
          {links.map((x) => (
            <a key={x.id || x.name} className="jv-btn is-main" href={waLink(x.url)} target="_blank" rel="noopener noreferrer">
              <Icon name="chat" size={16} /> {links.length > 1 ? `Send to ${x.name}` : 'Send on WhatsApp'}
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

function List({ d, few }) {
  const items = d.items || [];
  const [shown, more] = useFew(items, few);
  if (!items.length) return null;
  return (
    <>
      <ul className="jv-rows" aria-label={d.label}>
        {shown.map((x, i) => (
          <li key={`${x.title}-${i}`}><div className="jv-row"><span className="jv-row-main"><span className="jv-row-title">{x.title}</span>{x.sub && <span className="jv-row-sub">{x.sub}</span>}</span></div></li>
        ))}
      </ul>
      {more}
    </>
  );
}

const Figure = ({ x, big }) => (
  <div className={`jv-fig${big ? ' is-big' : ''}`}>
    <span className="jv-fig-label">{x.label}</span>
    <span className="jv-fig-value">{x.value}</span>
    {x.sub && <span className="jv-fig-sub">{x.sub}</span>}
  </div>
);

const isEmpty = (d) => Array.isArray(d.items) && !d.items.filter(Boolean).length;

/** One kind of data. `inReport`: a section of a report, which has the surface
 *  already. `named`: the words above say what this is, so it needs no label. */
function Display({ d, inReport = false, named = false }) {
  if (!d) return null;
  const label = () => d.label && !named && !isEmpty(d) && <h4 className="jv-label">{d.label}</h4>;
  const few = inReport ? 4 : 8;
  switch (d.type) {
    case 'metric': return <Figure x={d} big={!inReport} />;
    case 'metrics': return <>{label()}<div className="jv-figs">{(d.items || []).filter(Boolean).map((x) => <Figure key={x.label} x={x} />)}</div></>;
    case 'members': return <>{label()}<Members d={d} few={few} /></>;
    case 'list': return <>{label()}<List d={d} few={few} /></>;
    case 'bars': return <>{label()}<Bars d={d} /></>;
    case 'compare': return <Compare d={d} />;
    case 'done': return <Facts rows={(d.items || []).filter(Boolean)} />;
    case 'note': return <p className="jv-text">{dashes(d.text)}</p>;
    case 'whatsapp': return <WhatsApp d={d} />;
    case 'report': return inReport ? null : (
      <div className="jv-report">
        {(d.sections || []).filter((x) => x?.display).map((x, i) => (
          <section key={`${x.title}-${i}`} className="jv-report-sec" aria-label={x.title}>
            {x.title && <h4 className="jv-report-title">{x.title}{isEmpty(x.display) && <span>None</span>}</h4>}
            <Display d={x.display} inReport named={!!x.title} />
            {(!d.basis || x.display.basis?.kind === 'estimate') && <Basis basis={x.display.basis} />}
          </section>
        ))}
      </div>
    );
    default: return null;
  }
}

/** The words. A report's summary repeats its sections, so it starts folded. */
function Words({ text, fold }) {
  const [open, setOpen] = useState(false);
  const long = fold && text.length > 150;
  return (
    <div>
      <p className={`jv-text${long && !open ? ' is-folded' : ''}`}>{dashes(text)}</p>
      {long && <button type="button" className="jv-more" onClick={() => setOpen((o) => !o)} aria-expanded={open}>{open ? 'Show less' : 'Read it all'}</button>}
    </div>
  );
}

/** Does the sentence say anything the large number, its label and its note
 *  don't? One sentence with no other figure or name only repeats them. */
function saysMore(text, d) {
  const t = text.trim();
  if (/[.?!।]\s+\S/.test(t)) return true;
  const shown = `${d.label} ${d.value} ${d.sub || ''}`.toLowerCase();
  const facts = t.replace(/^\S+\s*/, '').match(/\d[\d,.]*\d|\d|\p{Lu}[\p{L}\d]*/gu) || [];
  return !facts.length || facts.some((f) => !shown.includes(f.toLowerCase()));
}

/** Where an answer from the web came from. Only real web links, opened apart from the app. */
export function Sources({ list }) {
  const ok = (list || []).filter((s) => /^https?:\/\//i.test(s?.url || ''));
  if (!ok.length) return null;
  return (
    <p className="jv-sources">
      <span>From</span>
      {ok.map((s) => <a key={s.url} href={s.url} target="_blank" rel="noreferrer noopener" title={s.title}>{s.host || s.title}</a>)}
    </p>
  );
}

/** "just now", or the time for an answer Jarvis already had from earlier today. */
const lookedUp = (at) => (at ? `at ${new Date(at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}` : 'just now');
const aiNote = (item) => {
  if (item.talk !== 'model' || item.chat) return null;
  if (item.web) return `Looked up on the web ${lookedUp(item.webAt)}. Check the source for anything important.`;
  if (item.saw === 'totals') return "An AI answer, given only your gym's totals and no names. It can be wrong.";
  return "An AI answer. It can't see your gym's records, and it can be wrong.";
};

export function ResultCard({ item, onUndo, busy, titled = false }) {
  // "Cancelled. Nothing was changed." says its own status
  const st = item.text?.startsWith(STATUS[item.status]?.label) ? null : STATUS[item.status] || null;
  const nav = item.navigate && !item.navigate.now ? item.navigate : null;
  const href = nav ? hrefFor(nav.page, nav.params) : null;
  const d = item.display;
  const changed = item.status === 'ok' && item.risk && item.risk !== 'L1';
  const words = item.text && <Words text={item.text} fold={d?.type === 'report'} />;
  const note = aiNote(item);
  return (
    <article className="jv-answer" aria-label={item.title || 'Answer'}>
      {titled && item.title && !st && <h3 className="jv-answer-title">{item.title}</h3>}
      {st && <p className={`jv-status is-${st.tone}`}><JIcon name={st.icon} size={16} strokeWidth={2.1} /> {st.label}{titled && item.title ? `: ${item.title}` : ''}</p>}
      {changed && (
        <p className="jv-status is-good" title={item.verified ? 'Read back from your records after the change' : undefined}>
          <JIcon name="check" size={16} strokeWidth={2.4} /> {item.undone ? 'Undone' : item.verified ? 'Saved' : 'Done'}
        </p>
      )}
      {d?.type === 'metric' ? <><Display d={d} />{item.text && saysMore(item.text, d) && words}</> : <>{words}{d && <div className="jv-data"><Display d={d} named={!!words && ['members', 'list'].includes(d.type)} /></div>}</>}
      {item.retried && <p className="jv-note">The first try failed on the server, so I asked again.</p>}
      <Sources list={item.sources} />
      {note && <p className="jv-note">{note}</p>}
      {(href || item.undo || d?.basis) && (
        <div className="jv-actions">
          {href && <Link className="jv-btn" to={href}>Open {nav.label || 'page'} <JIcon name="open" size={15} /></Link>}
          {item.undo && (
            <button type="button" className="jv-btn" onClick={() => onUndo(item.undo.auditId)} disabled={busy}>
              <JIcon name="undo" size={15} /> {item.undo.label || 'Undo'}
            </button>
          )}
          <Basis basis={d?.basis} />
        </div>
      )}
    </article>
  );
}
