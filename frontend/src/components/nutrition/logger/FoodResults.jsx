/**
 * Search-as-you-type for one food by name.
 *
 * While typing, the top TWO matches show straight away: usually the right
 * one is first, and two rows keep the screen calm. The → button (or Enter)
 * shows every match, with "Estimate with AI" at the bottom for when none of
 * them is it. A full meal ("2 roti and dal") is not searched at all -- it
 * goes to the meal reader instead (see looksLikeMeal).
 */
import { useEffect, useState } from 'react';
import { api } from '../../../api.js';
import Icon from '../../Icon.jsx';
import { Glyph, Wait } from './glyphs.jsx';
import { looksLikeMeal } from './plate.js';

export const PEEK = 2;

export function useFoodSearch(text, { enabled = true, max = 8 } = {}) {
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  useEffect(() => {
    const q = String(text || '').trim();
    if (!enabled || q.length < 2 || looksLikeMeal(q)) {
      setResults([]); setQuery(''); setSearching(false);
      return undefined;
    }
    let live = true;
    setSearching(true);
    const h = setTimeout(async () => {
      try {
        const r = await api(`/me/foods/search?q=${encodeURIComponent(q)}`);
        if (live) { setResults((r.foods || []).filter((f) => f.trustworthy !== false).slice(0, max)); setQuery(q); }
      } catch {
        if (live) { setResults([]); setQuery(''); }
      } finally {
        if (live) setSearching(false);
      }
    }, 180);
    return () => { live = false; clearTimeout(h); };
  }, [text, enabled, max]);
  return { results, searching, query };
}

export default function FoodResults({ plate }) {
  const { showAll, busy } = plate;
  const { results, query, searching } = plate.search;
  if (!query && !searching) return null;
  const visible = showAll ? results : results.slice(0, PEEK);
  const more = results.length - visible.length;
  const nothing = !searching && results.length === 0;

  return (
    <ul className="nl-found" aria-label={showAll ? 'All matches' : 'Top matches'}>
      {visible.map((f, i) => {
        const def = (f.portions || []).find((p) => p.default && p.grams > 0);
        const kcal = def ? Math.round((f.calories * def.grams) / 100) : Math.round(f.calories);
        const per = def ? (/^\d/.test(def.label) ? def.label : `1 ${String(def.label).toLowerCase()}`) : '100 g';
        return (
          <li key={f.source_id || f.id || `${f.name}-${i}`}>
            <button type="button" onClick={() => plate.pick(f)}>
              <span><b>{f.name}</b><small>{per}, {kcal} kcal{f.brand ? ` · ${f.brand}` : ''}</small></span>
              <i><Glyph name="plus" /></i>
            </button>
          </li>
        );
      })}
      {searching && !results.length && <li className="nl-found-wait">Searching…</li>}
      {!showAll && more > 0 && <li><button type="button" className="is-more" onClick={() => plate.setShowAll(true)}>{more} more</button></li>}
      {(showAll || nothing) && (
        <li>
          <button type="button" disabled={!!busy} onClick={() => plate.askAbout(query)}>
            <span><b>{nothing ? `No match for “${query}”` : 'None of these?'}</b><small>Estimate it with AI</small></span>
            <i>{busy === 'ai' ? <Wait /> : <Icon name="sparkle" size={16} />}</i>
          </button>
        </li>
      )}
    </ul>
  );
}
