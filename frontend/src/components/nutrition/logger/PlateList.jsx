/** The foods about to be logged, and the words nothing was found for. Those
 *  are shown, never dropped, with the AI one tap away. */
import { AnimatePresence, useReducedMotion } from '../../../design/motion/index.jsx';
import Icon from '../../Icon.jsx';
import PlateRow from './PlateRow.jsx';
import { Wait } from './glyphs.jsx';

export default function PlateList({ plate, label }) {
  const reduced = useReducedMotion();
  const { items, unresolved, busy } = plate;
  return (
    <>
      {items.length > 0 && (
        <ul className="nl-plate" aria-label={label}>
          <AnimatePresence initial={false}>
            {items.map((it) => (
              <PlateRow key={it.id} item={it} reduced={reduced} swapping={busy === 'swap'} aiBusy={busy === `ai:${it.id}`}
                onAskAI={it.origin === 'ai' ? null : () => plate.askInstead(it)}
                onChange={(next) => plate.update(it.id, next)}
                onRemove={() => plate.remove(it.id)}
                onSwap={(alt) => plate.swap(it, alt)} />
            ))}
          </AnimatePresence>
        </ul>
      )}
      {unresolved.map((u, i) => (
        <div key={`${u.fragment}-${i}`} className="nl-lost">
          <span>Nothing found for “{u.fragment}”</span>
          <button type="button" disabled={!!busy} onClick={() => plate.askUnresolved(u, i)}>
            {busy === `ai:u${i}` ? <Wait /> : <Icon name="sparkle" size={14} />} AI estimate
          </button>
        </div>
      ))}
    </>
  );
}
