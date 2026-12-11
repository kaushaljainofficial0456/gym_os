/**
 * WHAT JARVIS HAS LEARNED -- the owner's own words Jarvis now understands
 * ("collection" -> show pending payments) and the notes they asked it to
 * keep. Everything here can be removed, one by one or all at once. It is
 * kept on the gym's server, for this owner only.
 */
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api.js';

const shown = (s) => String(s || '').replace(/\{\d+\}/g, '…');
const HOW = { taught: 'you taught me', corrected: 'you corrected me', picked: 'you picked it', confirmed: 'you said yes' };

export default function Memory() {
  const [items, setItems] = useState(null);
  const [error, setError] = useState('');
  const [sure, setSure] = useState(false);
  const load = useCallback(async () => {
    try { setError(''); setItems((await api('/jarvis/memory')).items || []); } catch (e) { setError(e.message || 'Could not load.'); setItems([]); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const remove = async (id) => {
    try { await api(`/jarvis/memory/${encodeURIComponent(id)}`, { method: 'DELETE' }); setItems((xs) => xs.filter((x) => x.id !== id)); } catch (e) { setError(e.message || 'Could not remove that.'); }
  };
  const removeAll = async () => {
    if (!sure) { setSure(true); return; }
    try { await api('/jarvis/memory', { method: 'DELETE' }); setItems([]); setSure(false); } catch (e) { setError(e.message || 'Could not clear.'); }
  };
  if (items === null) return <p className="jv-set-sub">Loading…</p>;
  const phrases = items.filter((x) => x.kind === 'phrase');
  const notes = items.filter((x) => x.kind === 'note');
  return (
    <div className="jv-memory">
      {error && <p className="jv-set-hint" role="alert">{error}</p>}
      {!items.length && (
        <p className="jv-set-sub">
          Nothing yet. Jarvis learns when you correct it (“no, I meant pending payments”), pick the right one from “did you mean”, or teach it:
          “when I say collection, I mean pending payments”. Notes: “remember that we open at 6”.
        </p>
      )}
      {phrases.length > 0 && (
        <section aria-label="Words Jarvis learned">
          <div className="jv-k">Your words</div>
          <ul className="jv-list">
            {phrases.map((m) => (
              <li key={m.id} className="jv-memory-row">
                <div className="jv-li">
                  <span className="jv-li-title">“{shown(m.phrase)}” → {shown(m.meaning)}</span>
                  <span className="jv-li-sub">{HOW[m.source] || 'learned'}{m.uses ? ` · used ${m.uses}×` : ''}</span>
                </div>
                <button type="button" className="btn-secondary jv-memory-x" onClick={() => remove(m.id)} aria-label={`Forget ${shown(m.phrase)}`}>Forget</button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {notes.length > 0 && (
        <section aria-label="Notes">
          <div className="jv-k">Notes</div>
          <ul className="jv-list">
            {notes.map((m) => (
              <li key={m.id} className="jv-memory-row">
                <div className="jv-li"><span className="jv-li-title">{m.phrase}</span></div>
                <button type="button" className="btn-secondary jv-memory-x" onClick={() => remove(m.id)} aria-label={`Forget note ${m.phrase}`}>Forget</button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {items.length > 0 && (
        <button type="button" className={sure ? 'btn-primary' : 'btn-secondary'} onClick={removeAll}>
          {sure ? `Yes, forget all ${items.length}` : 'Forget everything'}
        </button>
      )}
      <p className="jv-set-sub">A learned phrase only changes how Jarvis reads your words. Anything it then changes still asks you to confirm first.</p>
    </div>
  );
}
