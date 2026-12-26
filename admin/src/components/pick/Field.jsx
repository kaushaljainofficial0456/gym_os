/** What a picked value looks like in a form: a field that says it in words
 *  ("Today, 26 Dec", "7:30 AM") and opens its picker when pressed. */
import { forwardRef, useEffect, useId, useRef } from 'react';

export default forwardRef(function Field({ text, placeholder, glyph, open, onOpen, className = '', label, 'aria-describedby': also, ...rest }, ref) {
  const said = useId();
  // The new value arrives with a small lift; the first one is simply there.
  const first = useRef(text);
  useEffect(() => { first.current = null; }, []);
  return (
    <button {...rest} ref={ref} type="button" className={`input pk-field ${className}`} data-empty={text ? undefined : ''}
      aria-haspopup="dialog" aria-expanded={open} aria-label={label} aria-describedby={also ? `${said} ${also}` : said}
      onClick={onOpen} onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); onOpen(); } }}>
      <span id={said}><b key={text || ''} data-new={first.current === text ? undefined : ''}>{text || placeholder}</b></span>
      {glyph}
    </button>
  );
});
