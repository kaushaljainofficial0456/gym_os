// The demo request. Same endpoint and payload as before (POST /api/demo/request).
import { $, $$ } from './util.js';

const RULES = {
  fName: [(v) => v.length >= 2, 'Enter your name.'],
  fGym: [(v) => v.length >= 2, 'Enter your gym\u2019s name.'],
  fEmail: [(v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v), 'Enter an email address, like you@yourgym.com.'],
  fPhone: [(v) => /^(\+?91)?0?[6-9]\d{9}$/.test(v.replace(/[\s-]/g, '')), 'Enter a 10-digit Indian mobile number.'],
  fCity: [(v) => v.length >= 2, 'Enter your city.'],
};

export function bookForm() {
  const form = $('#bookform');
  const note = $('#formnote');
  const send = $('.send', form);
  const el = (id) => document.getElementById(id);
  const val = (id) => el(id).value.trim();
  const ok = (id) => RULES[id][0](val(id));
  const show = (id, complain) => {
    const input = el(id); const box = input.closest('.field'); const good = ok(id);
    box.classList.toggle('ok', good);
    let err = $('.err', box);
    if (good || !complain) { if (good) { box.classList.remove('bad'); err?.remove(); input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby'); } return good; }
    box.classList.add('bad');
    if (!err) { err = document.createElement('span'); err.className = 'err'; err.id = `${id}Err`; box.append(err); }
    err.textContent = RULES[id][1];
    input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', err.id);
    return false;
  };
  for (const id of Object.keys(RULES)) {
    el(id).addEventListener('input', () => show(id, false));
    el(id).addEventListener('blur', () => { if (val(id)) show(id, true); });
  }
  const picks = $$('.picks button', form);
  picks.forEach((b) => b.addEventListener('click', () => b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') !== 'true')));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (send.classList.contains('is-sending') || send.classList.contains('is-sent')) return;
    const bad = Object.keys(RULES).filter((id) => !show(id, true));
    if (bad.length) { el(bad[0]).focus(); return; }
    send.classList.add('is-sending'); send.setAttribute('aria-busy', 'true'); note.textContent = '';
    const want = picks.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.pick);
    const t0 = performance.now();
    try {
      const res = await fetch('/api/demo/request', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({
          ownerName: val('fName'), gymName: val('fGym'), email: val('fEmail'), phone: val('fPhone'), city: val('fCity'),
          ...(want.length ? { message: `Wants to see in the demo: ${want.join(', ')}.` } : {}),
        }),
      });
      if (!res.ok) throw res.status;
      // Long enough that the spinner reads as work, not as a flicker.
      await new Promise((r) => setTimeout(r, Math.max(0, 600 - (performance.now() - t0))));
      send.classList.add('is-sent');
      $('.lbl', send).innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3 3 7-7"/></svg>Sent';
      note.textContent = 'Thanks, your request is with the Barbell team. You will get your demo link shortly.';
      $$('input', form).forEach((i) => { i.readOnly = true; });
    } catch (code) {
      note.textContent = code === 429 ? 'Too many requests from this network. Try again in an hour, or email us.'
        : code === 400 ? 'Something in the details was not accepted. Check them and try again.'
          : 'Your request did not go through. Try again, or email us.';
    } finally {
      send.classList.remove('is-sending'); send.removeAttribute('aria-busy');
    }
  });

  /** The name typed on the plate becomes the gym name here, until it is edited. */
  let own = false;
  el('fGym').addEventListener('input', () => { own = true; });
  return { gymName(n) { if (!own) { el('fGym').value = n; show('fGym', false); } } };
}
