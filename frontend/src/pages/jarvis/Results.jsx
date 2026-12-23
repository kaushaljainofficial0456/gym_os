/**
 * RESULT CARDS -- what each step returned, drawn from the server's
 * `display` (metric, metrics, members, list, bars, compare, done, note,
 * whatsapp, and report: titled sections that each hold one of the others).
 *
 * Every number says where it came from: "Actual" is counted from the
 * gym's records, "Estimate" is a stated rule of thumb (its rule is one tap
 * away). A failed or refused step says so plainly, with the reason.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import Icon from '../../components/Icon.jsx';
import JIcon, { MODULE_ICON, MODULE_HUE } from './icons.jsx';
import { hrefFor } from './navRegistry.js';

const STATUS = {
  ok: null,
  unverified: { label: 'Not confirmed', tone: 'warn', icon: 'alert' },
  error: { label: "Couldn't do it", tone: 'bad', icon: 'alert' },
  refused: { label: 'Not allowed', tone: 'bad', icon: 'ban' },
  unsupported: { label: 'Not supported', tone: 'mute', icon: 'ban' },
  unclear: { label: 'Did you mean', tone: 'accent', icon: 'dot' },
  skipped: { label: 'Skipped', tone: 'mute', icon: 'skip' },
  cancelled: { label: 'Cancelled', tone: 'mute', icon: 'close' },
  stopped: { label: 'Stopped', tone: 'mute', icon: 'close' },
  ask: { label: 'Question', tone: 'accent', icon: 'dot' },
  confirm: { label: 'Asked to confirm', tone: 'accent', icon: 'dot' },
};

const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const fmt = (v, unit) => (unit === 'inr' ? inr(v) : Number(v || 0).toLocaleString('en-IN'));

function Basis({ basis }) {
  const [open, setOpen] = useState(false);
  if (!basis) return null;
  const est = basis.kind === 'estimate';
  return (
    <div className="jv-basis">
      <button type="button" className={`jv-basis-chip${est ? ' is-est' : ''}`} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {est ? 'Estimate' : 'Actual'}
      </button>
      {open && basis.note && <p className="jv-basis-note">{basis.note}</p>}
    </div>
  );
}

function Members({ d }) {
  const [all, setAll] = useState(false);
  const items = d.items || [];
  const shown = all ? items : items.slice(0, 8);
  if (!items.length) return null;
  return (
    <div className="jv-members">
      <ul className="jv-list" aria-label={d.label}>
        {shown.map((m) => {
          const href = m.id ? hrefFor('member', { id: m.id }) : null;
          const body = (
            <>
              <span className="jv-li-title">{m.name}</span>
              {m.sub && <span className="jv-li-sub">{m.sub}</span>}
            </>
          );
          return <li key={m.id || m.name}>{href ? <Link to={href} className="jv-li jv-li--link">{body}</Link> : <div className="jv-li">{body}</div>}</li>;
        })}
      </ul>
      {items.length > 8 && (
        <button type="button" className="jv-more" onClick={() => setAll((a) => !a)}>
          {all ? 'Show fewer' : `Show all ${items.length}${d.total > items.length ? ` of ${d.total}` : ''}`}
        </button>
      )}
    </div>
  );
}

function Bars({ d }) {
  const items = d.items || [];
  const max = Math.max(1, ...items.map((x) => Number(x.value) || 0));
  return (
    <ul className="jv-bars" aria-label={d.label}>
      {items.map((x) => (
        <li key={x.label} className="jv-bar-row">
          <span className="jv-bar-label">{x.label}</span>
          <span className="jv-bar-track" aria-hidden="true"><span className="jv-bar-fill" style={{ width: `${Math.max(2, (Number(x.value) / max) * 100)}%` }} /></span>
          <span className="jv-bar-value">{x.display ?? fmt(x.value, d.unit)}</span>
          {x.sub && <span className="jv-bar-sub">{x.sub}</span>}
        </li>
      ))}
    </ul>
  );
}

function Compare({ d }) {
  const up = d.delta == null ? null : d.delta >= 0;
  return (
    <div className="jv-compare">
      <div className="jv-compare-pair">
        <div><div className="jv-k">{d.a.label}</div><div className="jv-v">{fmt(d.a.value, d.unit)}</div></div>
        <div><div className="jv-k">{d.b.label}</div><div className="jv-v jv-v--quiet">{fmt(d.b.value, d.unit)}</div></div>
      </div>
      {d.delta != null && (
        <div className={`jv-delta ${up ? 'is-up' : 'is-down'}`}>
          {up ? '▲' : '▼'} {Math.abs(d.delta)}% {up ? 'ahead' : 'behind'}
        </div>
      )}
      {d.extra?.length > 0 && (
        <dl className="jv-kv">{d.extra.map((x) => <div key={x.label}><dt>{x.label}</dt><dd>{x.value}</dd></div>)}</dl>
      )}
    </div>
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
      {d.language && <div className="jv-sub">{d.language}</div>}
      {(d.sent || []).length > 0 && (
        <ul className="jv-list">{d.sent.map((x, i) => <li key={`${x.name}-${i}`}><div className="jv-li"><span className="jv-li-title">{x.name}</span><span className="jv-li-sub">{x.simulated ? 'Test mode: simulated, not sent' : "Sent on the gym's WhatsApp line"}</span></div></li>)}</ul>
      )}
      {links.length > 0 && (
        <div className="jv-card-actions">
          {links.map((x) => (
            <a key={x.id || x.name} className="jv-btn jv-btn--wa" href={waLink(x.url)} target="_blank" rel="noopener noreferrer">
              <Icon name="chat" size={15} /> {links.length > 1 ? `Send to ${x.name}` : 'Send on WhatsApp'}
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

function Display({ d, nested = false }) {
  if (!d) return null;
  let body = null;
  if (d.type === 'metric') {
    body = (
      <div className="jv-metric">
        <div className="jv-k">{d.label}</div>
        <div className="jv-big">{d.value}</div>
        {d.sub && <div className="jv-sub">{d.sub}</div>}
      </div>
    );
  } else if (d.type === 'metrics') {
    body = (
      <>
        {d.label && <div className="jv-k">{d.label}</div>}
        <div className="jv-metrics">
          {(d.items || []).filter(Boolean).map((x) => (
            <div key={x.label} className="jv-stat"><div className="jv-k">{x.label}</div><div className="jv-v">{x.value}</div>{x.sub && <div className="jv-sub">{x.sub}</div>}</div>
          ))}
        </div>
      </>
    );
  } else if (d.type === 'members') {
    body = <><div className="jv-k">{d.label}</div><Members d={d} /></>;
  } else if (d.type === 'list') {
    body = (
      <>
        <div className="jv-k">{d.label}</div>
        {(d.items || []).length > 0 && (
          <ul className="jv-list">{d.items.map((x, i) => <li key={`${x.title}-${i}`}><div className="jv-li"><span className="jv-li-title">{x.title}</span>{x.sub && <span className="jv-li-sub">{x.sub}</span>}</div></li>)}</ul>
        )}
      </>
    );
  } else if (d.type === 'bars') {
    body = <><div className="jv-k">{d.label}</div><Bars d={d} /></>;
  } else if (d.type === 'compare') {
    body = <><div className="jv-k">{d.label}</div><Compare d={d} /></>;
  } else if (d.type === 'done') {
    body = <dl className="jv-kv">{(d.items || []).filter(Boolean).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
  } else if (d.type === 'note') {
    body = <p className="jv-note">{d.text}</p>;
  } else if (d.type === 'whatsapp') {
    body = <WhatsApp d={d} />;
  } else if (d.type === 'report' && !nested) {
    body = (
      <div className="jv-report">
        {(d.sections || []).filter((x) => x?.display).map((x, i) => (
          <section key={`${x.title}-${i}`} className="jv-report-sec" aria-label={x.title}>
            {x.title && <h4 className="jv-report-title">{x.title}</h4>}
            <Display d={x.display} nested />
          </section>
        ))}
      </div>
    );
  }
  return <div className={`jv-display${nested ? ' jv-display--nested' : ''}`}>{body}<Basis basis={d.basis} /></div>;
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

export function ResultCard({ item, moduleOf, onUndo, busy }) {
  const st = STATUS[item.status] || null;
  const mod = moduleOf(item.actionId);
  const hue = MODULE_HUE[mod] || MODULE_HUE.help;
  const nav = item.navigate && !item.navigate.now ? item.navigate : null;
  const href = nav ? hrefFor(nav.page, nav.params) : null;
  return (
    <article className={`jv-card${st ? ` is-${st.tone}` : ''}`} aria-label={item.title || 'Result'}>
      <header className="jv-card-head">
        <span className="jv-chip" style={{ '--hue': hue }} aria-hidden="true"><Icon name={MODULE_ICON[mod] || 'sparkle'} size={15} strokeWidth={1.8} /></span>
        <span className="jv-card-title">{item.title || 'Jarvis'}</span>
        {item.status === 'ok' && item.verified && item.risk && item.risk !== 'L1' && <span className="jv-tag is-ok" title="Read back from the database after the change"><JIcon name="check" size={12} strokeWidth={2.4} /> Verified</span>}
        {item.undone && <span className="jv-tag">Undone</span>}
        {st && <span className={`jv-tag is-${st.tone}`}>{st.label}</span>}
      </header>
      {item.text && <p className="jv-card-text">{item.text}</p>}
      {item.retried && <p className="jv-card-note">The first try failed on the server, so I asked again.</p>}
      <Sources list={item.sources} />
      {item.talk === 'model' && !item.chat && <p className="jv-card-note">{item.web ? `Looked up on the web ${lookedUp(item.webAt)} by the AI model. Check the source for anything that matters.` : item.saw === 'totals' ? "An answer from the AI model, given only your gym's totals (no names). It may be wrong." : "A general answer from the AI model. It can't see your gym's data and may be wrong."}</p>}
      <Display d={item.display} />
      {(href || item.undo) && (
        <div className="jv-card-actions">
          {href && <Link className="jv-btn jv-btn--ghost" to={href}><JIcon name="open" size={15} /> Open {nav.label || 'page'}</Link>}
          {item.undo && (
            <button type="button" className="jv-btn jv-btn--ghost" onClick={() => onUndo(item.undo.auditId)} disabled={busy}>
              <JIcon name="undo" size={15} /> {item.undo.label || 'Undo'}
            </button>
          )}
        </div>
      )}
    </article>
  );
}
