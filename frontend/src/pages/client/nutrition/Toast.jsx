/** What just happened, and the way back. On <body>, since a page that is
 *  still arriving is transformed and would carry a fixed element with it. */
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from '../../../design/motion/index.jsx';

let count = 0;
export function useToast() {
  const [note, setNote] = useState(null);
  useEffect(() => {
    if (!note) return undefined;
    const t = setTimeout(() => setNote(null), note.undo ? 7000 : 3200);
    return () => clearTimeout(t);
  }, [note]);
  // Said with nothing: whatever is up is taken down.
  const [say] = useState(() => (text, undo) => { count += 1; setNote(text ? { id: count, text, undo } : null); });
  return [note, say];
}

export default function Toast({ note, say }) {
  const reduced = useReducedMotion();
  const undo = async () => {
    const back = note.undo;
    say('Undone');
    try { await back(); } catch (e) { say(e.message || 'Could not undo that.'); }
  };
  return createPortal((
    <div className="nt-toast" role="status" aria-live="polite">
      <AnimatePresence mode="popLayout">
        {note && (
          <motion.div key={note.id} initial={reduced ? false : { opacity: 0, y: 24, scale: 0.95 }} animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, ...(reduced ? {} : { y: 12, scale: 0.97 }), transition: { duration: 0.16 } }} transition={{ type: 'spring', stiffness: 460, damping: 32 }}>
            <span>{note.text}</span>
            {note.undo && <button type="button" onClick={undo}>Undo</button>}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  ), document.body);
}
