/** The one field food goes in by: typed, said, or handed to the AI. */
import Icon from '../../Icon.jsx';
import { Glyph, Wait } from './glyphs.jsx';
import { looksLikeMeal } from './plate.js';

export default function PlateInput({ plate, placeholder, label, innerRef, children }) {
  const { text, type, busy, speech } = plate;
  const typed = text.trim();
  return (
    <form className="nl-field" data-on={speech.listening || undefined} onSubmit={(e) => { e.preventDefault(); plate.submit(); }}>
      <input ref={innerRef} value={speech.listening ? speech.interim : text} onChange={(e) => type(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape' && text) { e.stopPropagation(); type(''); } }}
        placeholder={speech.listening ? 'Listening…' : placeholder} aria-label={label} enterKeyHint="done" autoComplete="off" />
      {typed ? (
        <>
          <button type="button" onClick={() => plate.askAbout(typed)} disabled={!!busy} aria-label="Estimate with AI" title="Estimate with AI">
            {busy === 'ai' ? <Wait /> : <Icon name="sparkle" size={19} />}
          </button>
          <button type="submit" className="is-go" disabled={!!busy} aria-label={looksLikeMeal(text) ? 'Add' : 'Show all matches'}>
            {busy === 'describe' ? <Wait /> : <Glyph name="go" size={18} />}
          </button>
        </>
      ) : (
        <>
          {speech.supported && (
            <button type="button" className={speech.listening ? 'is-live' : undefined} onClick={speech.listening ? speech.stop : speech.start}
              aria-label={speech.listening ? 'Stop listening' : 'Say what you ate'} aria-pressed={speech.listening}>
              <Icon name="mic" size={20} />
            </button>
          )}
          {!speech.listening && children}
        </>
      )}
    </form>
  );
}
