/**
 * ClickSpark (react bits): a small burst of light where you tap. Mounted
 * once at the app root (ClickSparkLazy.jsx), so every page in every role
 * has it.
 *
 * IT COSTS NOTHING UNTIL YOU TAP, AND ALMOST NOTHING THEN. It used to be a
 * canvas the size of the whole screen, laid over everything and cleared and
 * redrawn for every frame of every burst, just when the page underneath was
 * answering the same tap. Now it is six short lines drawn once, moved to the
 * finger and played by the browser's own animation (transform and opacity,
 * which need no drawing), and gone from the screen in between.
 */
import { useCallback, useRef } from 'react';

export default function ClickSpark({ sparkColor = '#fff', sparkSize = 9, sparkRadius = 16, sparkCount = 6, duration = 380, children }) {
  const box = useRef(null);
  const burst = useCallback((e) => {
    const el = box.current;
    // A keyboard press is a click too, from nowhere in particular.
    if (!el?.animate || !e.detail) return;
    el.style.left = `${e.clientX}px`;
    el.style.top = `${e.clientY}px`;
    el.style.visibility = 'visible';
    let last;
    [...el.children].forEach((line, i) => {
      const turn = `rotate(${(360 / sparkCount) * i}deg)`;
      line.getAnimations?.().forEach((a) => a.cancel());
      last = line.animate([
        { transform: `${turn} translateX(0) scaleX(1)`, opacity: 1 },
        { transform: `${turn} translateX(${sparkRadius}px) scaleX(0)`, opacity: 0.6 },
      ], { duration, easing: 'cubic-bezier(.2, .7, .3, 1)', fill: 'both' });
    });
    if (last) last.onfinish = () => { el.style.visibility = 'hidden'; };
  }, [sparkCount, sparkRadius, duration]);

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }} onClickCapture={burst}>
      <div ref={box} aria-hidden="true" style={{ position: 'fixed', left: 0, top: 0, width: 0, height: 0, zIndex: 9999, pointerEvents: 'none', visibility: 'hidden' }}>
        {Array.from({ length: sparkCount }, (_, i) => (
          <i key={i} style={{ position: 'absolute', left: 0, top: -1, width: sparkSize, height: 2, borderRadius: 2, background: sparkColor, transformOrigin: '0 50%' }} />
        ))}
      </div>
      {children}
    </div>
  );
}
