/** The small parts the Community pages and sheets are made of. */
import { useEffect, useId, useRef } from 'react';
import Icon from '../Icon.jsx';
import { Avatar } from '../UI.jsx';

/** A few overlapping faces, and how many more there are. Said in words
 *  beside it wherever it matters, so it is hidden from a screen reader. */
export function Faces({ people = [], total = people.length, size = 28, max = 4 }) {
  const shown = people.slice(0, max);
  const more = total - shown.length;
  if (!shown.length) return null;
  return (
    <span className="cm-faces" aria-hidden="true" style={{ '--f': `${size}px` }}>
      {shown.map((p) => <span key={p.clientId || p.name}><Avatar name={p.name} src={p.avatar} size={size} /></span>)}
      {more > 0 && <em>+{more}</em>}
    </span>
  );
}

/** One of a few, as wrapping buttons. `hint` turns them into cards. */
export function Choice({ label, options, value, onChange, cards = false, hideLabel = false }) {
  const id = useId();
  const move = (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = options[(Math.max(0, options.findIndex((o) => o.value === value)) + step + options.length) % options.length];
    onChange(next.value);
    e.currentTarget.querySelector(`[data-v="${next.value}"]`)?.focus();
  };
  const at = options.some((o) => o.value === value);
  return (
    <div className="cm-field">
      <span className={hideLabel ? 'sr-only' : 'cm-label'} id={id}>{label}</span>
      <div className={cards ? 'cm-choice is-cards' : 'cm-choice'} role="radiogroup" aria-labelledby={id} onKeyDown={move}>
        {options.map((o, i) => (
          <button key={String(o.value)} type="button" role="radio" data-v={String(o.value)} aria-checked={o.value === value} aria-label={o.said}
            tabIndex={o.value === value || (!at && i === 0) ? 0 : -1} onClick={() => onChange(o.value)} style={o.color ? { '--t': o.color } : undefined}>
            {o.icon && <Icon name={o.icon} size={17} strokeWidth={2} />}
            {o.swatch && <i className="cm-swatch" style={{ background: o.swatch }} />}
            {(o.label || o.hint) && <span>{o.label}{o.hint && <small>{o.hint}</small>}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}

/** A label and its field. `as` takes one of the pickers (components/pick). */
export function Field({ label, hint, value, onChange, max, as: Input = 'input', type = Input === 'input' ? 'text' : undefined, ...rest }) {
  const id = useId();
  return (
    <div className="cm-field">
      <label className="cm-label" htmlFor={id}>{label}{hint && <small>{hint}</small>}</label>
      <Input id={id} className="input cm-input" type={type} value={value} maxLength={max} onChange={(e) => onChange(e.target.value)} {...rest} />
    </div>
  );
}

export function Search({ label = 'Search people', value, onChange }) {
  return (
    <label className="cm-search">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM20 20l-4-4" /></svg>
      <span className="sr-only">{label}</span>
      <input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={label} autoComplete="off" />
    </label>
  );
}

export function Toggle({ on, label, hint, onChange }) {
  return (
    <button type="button" role="switch" aria-checked={!!on} className="cm-toggle" onClick={() => onChange(!on)}>
      <span><b>{label}</b>{hint && <small>{hint}</small>}</span>
      <i aria-hidden="true" />
    </button>
  );
}

/** A row that goes somewhere. */
export function Go({ icon, color, title, children, onClick, as: As = 'button', chevron = true, ...rest }) {
  return (
    <As {...(As === 'button' ? { type: 'button', onClick } : {})} className="cl-row cm-go" {...rest}>
      {icon && <span className="cl-chip" style={color ? { '--t': color } : undefined}><Icon name={icon} size={18} /></span>}
      <span className="cm-go-main"><b>{title}</b>{children && <small>{children}</small>}</span>
      {chevron && <Chevron />}
    </As>
  );
}

export const Chevron = () => (
  <svg className="cl-chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
);

/** What went wrong, said where it happened. */
export const Wrong = ({ children }) => (children ? <p className="cm-wrong" role="alert">{children}</p> : null);

/** Runs `fn` when the app is looked at again after being away a while. */
export function useBack(fn, after = 30_000) {
  const run = useRef(fn);
  run.current = fn;
  useEffect(() => {
    let left = Date.now();
    const on = () => {
      if (document.visibilityState === 'hidden') { left = Date.now(); return; }
      if (Date.now() - left > after) run.current();
    };
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, [after]);
}
