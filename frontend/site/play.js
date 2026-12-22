// The things on the page a visitor can try. Sample data throughout, and the
// page says so.
import { $, $$, clamp, lerp, reduced, roving, watch } from './util.js';

/* ---------- the follow-up ---------- */
const PEOPLE = {
  aman: ['Aman Verma', 'Hi Aman, we have missed you this week. Your last workout was a week ago. Shall I book you in for tomorrow evening?'],
  priya: ['Priya Nair', 'Hi Priya, training is going well. Protein has been a little low this week, so your coach has two easy swaps for you. Want them here?'],
  suresh: ['Suresh Iyer', 'Hi Suresh, your monthly plan has ended. Shall I renew it so you can walk straight in tomorrow?'],
};
const IDLE = 'In Barbell this opens WhatsApp with the message typed. You press send.';

export function followUp() {
  const btns = $$('.try__list button');
  const to = $('.try__to b');
  const bubble = $('.try__bubble');
  const send = $('[data-send]');
  const note = $('.try__note');
  let run = 0;
  const pick = (b) => {
    btns.forEach((x) => x.setAttribute('aria-pressed', x === b));
    const [name, text] = PEOPLE[b.dataset.who];
    to.textContent = name;
    send.textContent = 'Send on WhatsApp'; note.textContent = IDLE;
    const id = ++run;
    if (reduced) { bubble.textContent = text; return; }
    bubble.classList.add('typing');
    let n = 0;
    const type = () => {
      if (id !== run) return;
      n = Math.min(text.length, n + 2);
      bubble.textContent = text.slice(0, n);
      if (n < text.length) setTimeout(type, 16); else bubble.classList.remove('typing');
    };
    type();
  };
  btns.forEach((b) => b.addEventListener('click', () => pick(b)));
  send.addEventListener('click', () => {
    const i = btns.findIndex((b) => b.getAttribute('aria-pressed') === 'true');
    const next = btns[(i + 1) % btns.length];
    note.textContent = `That is the whole job: one tap, and on to ${PEOPLE[next.dataset.who][0].split(' ')[0]}. Nothing was sent from this page.`;
    send.textContent = 'Done';
  });
}

const inr = (n) => `₹${Math.round(n).toLocaleString('en-IN')}`;

/* ---------- today's money ---------- */
export function till() {
  const box = $('.till'); const rows = $$('.till__list li', box);
  const sum = $('.till__n', box); const left = $('.till__left', box);
  const IN = 137975; const due = rows.reduce((t, li) => t + +li.dataset.amt, 0);
  const first = left.innerHTML;
  let got = 0; let shown = IN; let raf = 0;
  const count = () => {
    raf = 0;
    const to = IN + got;
    shown = reduced ? to : lerp(shown, to, 0.13);
    if (Math.abs(shown - to) < 1) { shown = to; box.classList.remove('is-up'); } else raf = requestAnimationFrame(count);
    sum.textContent = inr(shown);
  };
  const paint = () => {
    box.style.setProperty('--v', ((IN + got) / (IN + due)).toFixed(4));
    if (!raf) raf = requestAnimationFrame(count);
  };
  const reset = () => {
    got = 0; left.innerHTML = first; paint();
    rows.forEach((li) => { li.classList.remove('is-done'); const b = $('button', li); b.textContent = b.dataset.ask; b.disabled = false; });
    $('button', rows[0]).focus({ preventScroll: true });
  };
  rows.forEach((li) => {
    const b = $('button', li); b.dataset.ask = b.textContent;
    b.addEventListener('click', () => {
      li.classList.add('is-done'); b.textContent = b.dataset.done; b.disabled = true;
      got += +li.dataset.amt; box.classList.add('is-up'); paint();
      const rest = rows.filter((x) => !x.classList.contains('is-done'));
      if (rest.length) { left.innerHTML = `<b>${inr(due - got)}</b> still to come in. ${rest.length === 1 ? 'One left.' : 'Keep going.'}`; $('button', rest[0]).focus({ preventScroll: true }); return; }
      left.innerHTML = `List clear. That is ${inr(due)} you might have missed. <button type="button">Run it again</button>`;
      $('button', left).addEventListener('click', reset); $('button', left).focus({ preventScroll: true });
    });
  });
}

/* ---------- what a member is worth ---------- */
export function worth(onChange) {
  const [fee, leave, keep] = ['#wFee', '#wLeave', '#wKeep'].map((q) => $(q));
  const out = (el, t) => { $(`output[for=${el.id}]`).textContent = t; el.style.setProperty('--p', `${((el.value - el.min) / (el.max - el.min || 1)) * 100}%`); };
  const [a, aw] = [$('.worth__keep b'), $('.worth__keep span')]; const [b, bw] = [$('.worth__lose b'), $('.worth__lose span')];
  const set = () => {
    keep.max = leave.value;                 // nobody can win back more than left
    const f = +fee.value; const l = +leave.value; const k = Math.min(+keep.value, l);
    out(fee, inr(f)); out(leave, l); out(keep, k);
    a.textContent = inr(k * f * 12); aw.textContent = k ? `a year in fees, from the ${k === 1 ? 'one' : k} you keep` : 'a year. Win one back and watch';
    b.textContent = inr((l - k) * f * 12); bw.textContent = l === k ? 'leaves. You kept them all' : `a year still leaves with the ${k ? 'other ' : ''}${l - k === 1 ? 'one' : l - k}`;
    onChange({ leave: l, keep: k });
  };
  [fee, leave, keep].forEach((x) => x.addEventListener('input', set));
  set();
}

/* ---------- what each part gives back: lit as it passes the middle ---------- */
export function gains() {
  if (reduced) return;
  const list = $('.gain__list'); const rows = $$('li', list);
  list.classList.add('is-live');
  let on = false; let raf = 0;
  const paint = () => {
    raf = 0;
    rows.forEach((li) => { const r = li.getBoundingClientRect(); const c = (r.top + r.height / 2) / innerHeight; li.style.setProperty('--on', c < 0.72 ? 1 : 0); });
  };
  const kick = () => { if (on && !raf) raf = requestAnimationFrame(paint); };
  watch(list, (v) => { on = v; kick(); }, '20% 0px');
  addEventListener('scroll', kick, { passive: true });
}

/* ---------- the real screens ---------- */
export function screens() {
  const box = $('.tabs');
  const ind = $('.tabs__ind');
  const win = $('#screen');
  const img = $('img', win);
  const btns = $$('[role=tab]', box);
  const move = (b) => { ind.style.width = `${b.offsetWidth}px`; ind.style.transform = `translateX(${b.offsetLeft}px)`; };
  let now = btns[0];
  roving(btns, 'aria-selected', (b) => {
    move(b);
    if (b === now) return;
    now = b;
    win.setAttribute('aria-labelledby', b.id);
    img.style.opacity = 0;
    const next = new Image();
    next.onload = next.onerror = () => { if (now !== b) return; img.src = b.dataset.src; img.alt = b.dataset.alt; img.style.opacity = 1; };
    setTimeout(() => { next.src = b.dataset.src; }, reduced ? 0 : 200);
  });
  const init = () => move(now);
  init(); new ResizeObserver(init).observe(box); document.fonts?.ready.then(init);

  // The window stands up as it comes into view.
  if (reduced) return;
  let on = false; let raf = 0;
  const wrap = win.parentElement;
  const paint = () => {
    raf = 0;
    const r = wrap.getBoundingClientRect();
    const t = clamp((innerHeight - r.top) / (innerHeight * 0.85));
    win.style.setProperty('--tilt', lerp(26, 0, t * t * (3 - 2 * t)).toFixed(2));
  };
  const kick = () => { if (on && !raf) raf = requestAnimationFrame(paint); };
  watch(wrap, (v) => { on = v; kick(); }, '20% 0px');
  addEventListener('scroll', kick, { passive: true });
  paint();
}

/* ---------- the crowd ---------- */
const DAY = [14, 38, 62, 48, 30, 22, 18, 16, 14, 16, 26, 52, 84, 94, 78, 44, 18];   // 6 am to 10 pm
export function crowd() {
  const bars = $('.crowd__bars');
  const input = $('.crowd__in');
  const box = $('.crowd');
  const word = $('.crowd__now b');
  const hour = $('.crowd__now span');
  bars.innerHTML = DAY.map((v) => `<i style="--v:${v}"></i>`).join('');
  const set = () => {
    const h = +input.value; const v = DAY[h - 6];
    const [name, col] = v < 35 ? ['Quiet', '#3F7154'] : v < 70 ? ['Moderate', '#9A6A2B'] : ['Busy', '#A83545'];
    const label = `${((h + 11) % 12) + 1} ${h < 12 ? 'am' : 'pm'}`;
    word.textContent = name; hour.textContent = `${label}, ${v}% full`;
    input.setAttribute('aria-valuetext', `${label}, ${name.toLowerCase()}, ${v}% full`);
    box.style.setProperty('--cc', col);
    [...bars.children].forEach((b, i) => b.classList.toggle('on', i === h - 6));
  };
  input.addEventListener('input', () => { touched = true; set(); });
  let touched = reduced;
  set();
  // Runs through the day once, to show that it moves.
  let ran = false;
  watch(box, (v) => {
    if (!v || ran || touched) return;
    ran = true;
    const step = () => { if (touched || +input.value >= 19) return; input.value = +input.value + 1; set(); setTimeout(step, 105); };
    setTimeout(step, 500);
  }, '-20% 0px');
}

/* ---------- small decorations ---------- */
export function tiles() {
  const cup = $$('.cup li');
  const scores = [312, 294, 271];
  watch($('.cup'), (v) => {
    if (!v) return;
    cup.forEach((li, i) => {
      li.style.setProperty('--w', scores[i] / 312);
      const em = $('em', li);
      if (em.textContent) return;
      if (reduced) { em.textContent = `${scores[i]} kg`; return; }
      const t0 = performance.now();
      const step = (t) => { const k = clamp((t - t0) / 1200); em.textContent = `${Math.round(scores[i] * (1 - (1 - k) ** 3))} kg`; if (k < 1) requestAnimationFrame(step); };
      requestAnimationFrame(step);
    });
  }, '-10% 0px');

  $('.wave').innerHTML = Array.from({ length: 19 }, (_, i) => `<i style="--i:${i};--a:${(0.35 + 0.65 * Math.abs(Math.sin(i * 1.9) * Math.cos(i * 0.55))).toFixed(2)}"></i>`).join('');

  // Looks like a code, says nothing: not meant to be scanned.
  const qr = $('.qr');
  let out = '';
  const finder = (x, y) => `<rect x="${x}" y="${y}" width="7" height="7" rx="2"/><rect x="${x + 1}" y="${y + 1}" width="5" height="5" rx="1.2" style="fill:#fff"/><rect x="${x + 2}" y="${y + 2}" width="3" height="3" rx=".8"/>`;
  let s = 11;
  for (let y = 0; y < 25; y += 1) for (let x = 0; x < 25; x += 1) {
    s = (s * 48271) % 2147483647;
    if ((x < 8 && y < 8) || (x > 16 && y < 8) || (x < 8 && y > 16) || (x > 8 && x < 16 && y > 8 && y < 16)) continue;
    if (s % 100 < 47) out += `<rect x="${x + 0.06}" y="${y + 0.06}" width=".88" height=".88" rx=".3"/>`;
  }
  qr.innerHTML = `${out}${finder(0, 0)}${finder(18, 0)}${finder(0, 18)}<g transform="translate(9.2 9.2) scale(.0275)" style="color:#1E1714"><circle cx="120" cy="120" r="108" fill="none" stroke="currentColor" stroke-width="16"/><rect x="46" y="112" width="148" height="16"/><rect x="77.5" y="64" width="19" height="112" rx="9.5"/><rect x="55" y="83" width="17" height="74" rx="7.5"/><rect x="143.5" y="64" width="19" height="112" rx="9.5"/><rect x="168" y="83" width="17" height="74" rx="7.5"/></g>`;
}
