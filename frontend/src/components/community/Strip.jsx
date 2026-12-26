/** The communities you are in, side by side, and the way to a new one. */
import { useEffect, useRef } from 'react';
import Icon from '../Icon.jsx';
import { IdentityMark } from './identity.jsx';

export default function Strip({ rooms, at, onPick, onNew }) {
  const row = useRef(null);
  // The one you are in sits in the middle when the page opens. Only the row
  // moves, never the page.
  useEffect(() => {
    const on = row.current?.querySelector('[aria-current="page"]');
    if (on) row.current.scrollLeft = on.offsetLeft - (row.current.clientWidth - on.offsetWidth) / 2;
  }, [at]);
  return (
    <nav className="cm-strip" aria-label="Your communities" ref={row}>
      {rooms.map((r) => (
        <button key={r.key} type="button" aria-current={r.key === at ? 'page' : undefined} onClick={() => r.key !== at && onPick(r.key)}>
          <IdentityMark name={r.name} theme={r.theme} mark={r.mark} size={28} />
          <span>{r.name}</span>
        </button>
      ))}
      <button type="button" className="cm-strip-new" onClick={onNew} aria-label="Create or join a community">
        <Icon name="plus" size={18} strokeWidth={2} />
        {rooms.length < 2 && <span>New group</span>}
      </button>
    </nav>
  );
}
