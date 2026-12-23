// The member app's phone, built from flat layers in CSS 3D.
//
// Nothing here runs per frame: scrolling only picks a step, and each turn and
// slide is one transition that the graphics chip plays by itself. So it stays
// smooth however busy the page is, on any phone.
import { $, $$, clamp, watch } from './util.js';

const SLICES = 7;                 // the metal edge, seen at the corners
const MARK = '<svg viewBox="0 0 240 240"><circle cx="120" cy="120" r="114" stroke-width="9"/><rect x="46" y="114.6" width="148" height="10.8"/><rect x="77.5" y="64" width="19" height="112" rx="9.5"/><rect x="58.3" y="83" width="15" height="74" rx="7.5"/><rect x="143.5" y="64" width="19" height="112" rx="9.5"/><rect x="166.5" y="83" width="15" height="74" rx="7.5"/></svg>';
const STATUS = '<b>9:41</b><svg viewBox="0 0 44 14"><path d="M1 13V9.5M5.5 13V7M10 13V4M14.5 13V1" stroke-width="2.6"/><rect x="21" y="2" width="19" height="10" rx="3.2" stroke-width="1.4" opacity=".6"/><rect class="full" x="23" y="4" width="12" height="6" rx="1.6"/><path d="M42.4 5.6v2.8" stroke-width="1.6" opacity=".6"/></svg>';

/** `cards`: the page's own pictures of each screen, with their descriptions. */
export function createDevice(root, cards) {
  const dev = document.createElement('div');
  dev.className = 'dev';
  dev.setAttribute('role', 'img');
  const cuts = Array.from({ length: SLICES }, (_, i) => `<i class="dev__cut" style="--z:${(i / (SLICES - 1) - 0.5).toFixed(3)}"></i>`).join('');
  const shots = cards.map((c) => `<img alt="" width="${c.getAttribute('width')}" height="${c.getAttribute('height')}" decoding="async">`).join('');
  dev.innerHTML = `<i class="dev__shade"></i><div class="dev__spin"><div class="dev__turn">${cuts}<i class="dev__side"></i><i class="dev__side dev__side--r"></i><div class="dev__back"><i class="dev__cam"><b></b><b></b></i>${MARK}</div><div class="dev__face"><div class="dev__screen"><div class="dev__reel">${shots}</div><i class="dev__bar">${STATUS}</i><i class="dev__sheen"></i></div></div></div></div>`;

  // The pictures are fetched and decoded while the phone is still well below, never as it turns.
  let asked = false;
  watch(root, (near) => {
    if (!near || asked) return;
    asked = true;
    $$('img', dev).forEach((im, i) => { im.src = cards[i].getAttribute('src'); im.decode?.().catch(() => {}); });
  }, '250% 0px');

  /* a finger or a mouse can turn it, and it settles face on again */
  const spin = $('.dev__spin', dev);
  let held = null; let a = 0; let tilt = [0, 0]; let raf = 0;
  const put = () => { raf = 0; spin.style.transform = `rotateX(${tilt[1].toFixed(2)}deg) rotateY(${(a + tilt[0]).toFixed(2)}deg)`; };
  const kick = () => { if (!raf) raf = requestAnimationFrame(put); };
  dev.addEventListener('pointerdown', (e) => { if (e.button) return; held = { id: e.pointerId, x: e.clientX, v: 0 }; dev.setPointerCapture(e.pointerId); dev.classList.add('is-held'); });
  dev.addEventListener('pointermove', (e) => {
    if (held?.id !== e.pointerId) return;
    held.v = e.clientX - held.x; held.x = e.clientX; a += held.v * 0.55; kick();
  });
  const drop = (e) => {
    if (held?.id !== e.pointerId) return;
    a = Math.round((a + clamp(held.v, -18, 18) * 7) / 360) * 360;     // a good flick sends it right round
    held = null; dev.classList.remove('is-held'); kick();
  };
  dev.addEventListener('pointerup', drop);
  dev.addEventListener('pointercancel', drop);
  if (matchMedia('(hover:hover) and (pointer:fine)').matches) {
    root.addEventListener('pointermove', (e) => { tilt = [((e.clientX / innerWidth) * 2 - 1) * 7, ((e.clientY / innerHeight) * 2 - 1) * -4]; kick(); }, { passive: true });
  }

  return {
    el: dev,
    /** 0 shows its back; 1 to 4 are the screens. */
    step(n) {
      const i = Math.max(0, n - 1);
      dev.dataset.step = n;
      dev.style.setProperty('--i', i);
      dev.setAttribute('aria-label', cards[i].alt);
    },
  };
}
