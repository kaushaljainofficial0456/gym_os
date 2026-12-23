/**
 * WHAT JARVIS HAS LEARNED -- the owner's own words Jarvis now understands
 * ("collection" -> show pending payments) and the notes they asked it to
 * keep. Everything here can be removed, one by one or all at once. It is
 * kept on the gym's server, for this owner only.
 */
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api.js';
import { Button } from '../../components/UI.jsx';

const shown = (s) => String(s || '').replace(/\{\d+\}/g, '…');
const HOW = { taught: 'You taught it this', corrected: 'You corrected it', picked: 'You picked it', confirmed: 'You said yes to it' };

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
  if (items === null) return <p className="jv-note">Loading…</p>;

  const rows = (list, title, main, sub) => list.length > 0 && (
    <section className="jv-sec" aria-label={title}>
      <h3 className="jv-label">{title}</h3>
      <ul className="jv-rows">
        {list.map((m) => (
          <li key={m.id}>
            <div className="jv-row">
              <span className="jv-row-main"><span className="jv-row-title">{main(m)}</span>{sub && <span className="jv-row-sub">{sub(m)}</span>}</span>
              <button type="button" className="jv-text-btn" onClick={() => remove(m.id)} aria-label={`Forget ${shown(m.phrase)}`}>Forget</button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );

  return (
    <div className="jv-stack">
      {error && <p className="jv-note is-bad" role="alert">{error}</p>}
      {!items.length && (
        <p className="jv-text">
          Nothing yet. Correct Jarvis (“no, I meant pending payments”) or teach it a word: “when I say collection, I mean pending payments”.
          It keeps notes too: “remember that we open at 6”.
        </p>
      )}
      {rows(items.filter((x) => x.kind === 'phrase'), 'Your words', (m) => `“${shown(m.phrase)}” means ${shown(m.meaning)}`, (m) => `${HOW[m.source] || 'Learned'}${m.uses ? `, used ${m.uses === 1 ? 'once' : `${m.uses} times`}` : ''}`)}
      {rows(items.filter((x) => x.kind === 'note'), 'Notes', (m) => m.phrase)}
      {items.length > 0 && (
        <Button variant={sure ? 'danger' : 'secondary'} className="jv-self-start" onClick={removeAll}>{sure ? `Yes, forget all ${items.length}` : 'Forget everything'}</Button>
      )}
      <p className="jv-note">What it learns only changes how it reads your words. A change it makes that way still asks for your OK first.</p>
    </div>
  );
}
