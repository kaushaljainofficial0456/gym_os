// The opening scene. Two black plates hold the film between them, lit by the
// film itself. Scrolling opens the film out, strips the bar, and loads it
// again one named plate at a time. Then it is lifted.
import { DirectionalLight, PointLight, Vector3, Points, BufferGeometry, Float32BufferAttribute, PointsMaterial, CanvasTexture, AdditiveBlending, MathUtils, Fog } from 'three';
import { makeStage, studio, makePlate, loadPlateFont, makeBar, SLEEVE, small, fit, rimAt } from './kit.js';
import { clamp, lerp, span, smooth, outCubic, inOut, damp, tall } from '../util.js';
import { T } from '../timeline.js';

const LOAD = [
  { name: 'Front desk', color: '#5C1A29', width: 0.58 },
  { name: 'Fees', color: '#1B324B', width: 0.52 },
  { name: 'Coaching', color: '#86622A', width: 0.46 },
  { name: 'Member app', color: '#1F4233', width: 0.42 },
];
const D = 10;                 // how far the camera stands in the opening view
const FILM = 6;               // the film is this many units wide at rest
const HALF = 2.5;             // half the shaft, once the film has gone

function softDot() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.35, 'rgba(255,255,255,.35)'); r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r; g.fillRect(0, 0, 64, 64);
  return new CanvasTexture(c);
}

export async function createBar(canvas) {
  await loadPlateFont();
  const lite = small();
  const st = makeStage(canvas, { shadows: !lite, exposure: 1.02 });
  const { scene, camera, renderer, size } = st;
  scene.environment = studio(renderer);
  scene.environmentIntensity = 0.62;

  const key = new DirectionalLight(0xfff4f0, 1.5);
  key.position.set(5, 8, 7);
  key.castShadow = !lite;
  key.shadow.mapSize.set(2048, 2048);
  Object.assign(key.shadow.camera, { left: -8, right: 8, top: 5, bottom: -5, near: 1, far: 26 });
  key.shadow.radius = 5; key.shadow.bias = -0.0006; key.shadow.normalBias = 0.03;
  scene.add(key);
  // the film's light, one lamp at each edge of the picture
  const lampL = new PointLight(0xffffff, 0, 14, 1.6);
  const lampR = new PointLight(0xffffff, 0, 14, 1.6);
  scene.add(lampL, lampR);

  // While the near end is loaded, the far end falls into the dark behind the words.
  scene.fog = new Fog(0x0a0808, 100, 101);

  const bar = makeBar();
  scene.add(bar.root);

  const seg = lite ? 72 : 120;
  const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const res = lite ? 640 : 1024;
  // hero plates: [inner, outer] on each side
  const pairOf = async (spec) => {
    const right = await makePlate({ seg, res, aniso, ...spec });
    const left = right.copy();
    left.rotation.y = Math.PI;                       // both show the artwork outward
    return [[left, -1], [right.root, 1]].map(([root, dir]) => { bar.ends[dir < 0 ? 0 : 1].add(root); return { root, dir }; });
  };
  const hero = []; const set = [];
  for (const [radius, width] of [[2.12, 0.5], [1.62, 0.36]]) hero.push(await pairOf({ radius, width, color: '#1C1919', top: 'BARBELL', bottom: 'BARBELL' }));
  for (const d of LOAD) set.push(await pairOf({ radius: 2, width: d.width, color: d.color, top: 'BARBELL', bottom: d.name, rim: d.name }));
  const rest = [];
  LOAD.reduce((x, d) => { rest.push(x + d.width / 2); return x + d.width + 0.012; }, 0.18);

  // chalk in the air
  const N = lite ? 70 : 150;
  const seeds = Array.from({ length: N }, () => [Math.random(), Math.random(), Math.random(), 0.3 + Math.random()]);
  const dustGeo = new BufferGeometry();
  dustGeo.setAttribute('position', new Float32BufferAttribute(new Float32Array(N * 3), 3));
  const dust = new Points(dustGeo, new PointsMaterial({ map: softDot(), size: 0.055, transparent: true, opacity: 0.5, depthWrite: false, blending: AdditiveBlending, color: 0xffe9e4 }));
  dust.frustumCulled = false;
  scene.add(dust);

  /* state set from the page */
  const S = { s: 0, film: null, light: null, px: 0, py: 0 };
  const cur = { s: 0, px: 0, py: 0, roll: 0, kick: 0, gl: [0, 0, 0], gr: [0, 0, 0] };
  const pos = new Vector3(); const aim = new Vector3();
  const A = { pos: new Vector3(), aim: new Vector3() };

  /** Cameras for the loading view and the lift. On phones each is fitted so the whole thing is in the picture. */
  let views = null; let viewsFor = '';
  function look(f) {
    const key = `${size.w}|${size.h}|${f.zone || ''}`;
    if (key === viewsFor) return views;
    viewsFor = key;
    const aspect = size.w / size.h;
    if (!f.zone) {
      views = {
        load: { pos: [10.4, 1.8, 7.6], aim: [2.95, -0.05, 0], fov: 32, dx: -0.2, dy: -0.02 },
        lift: { pos: [0, -1.5, 15.5], aim: [0, 0.35, 0], fov: Math.min(44, Math.max(30, (2 * Math.atan(6.6 / (15.5 * aspect)) * 180) / Math.PI)), dx: 0, dy: -0.12 },
      };
      return views;
    }
    const stack = HALF + 0.18; const end = stack + 2.02;
    const k = f.k;                                   // the words keep to the shorter screen, toolbar showing
    views = {
      rest: fit([...rimAt(-HALF - 1.2, 2.12), ...rimAt(HALF + 1.2, 2.12), new Vector3(HALF + SLEEVE, 0, 0), new Vector3(-HALF - SLEEVE, 0, 0)], new Vector3(0.62, 0.2, 1), f.zone, 30, aspect),
      load: fit([...rimAt(stack, 2), ...rimAt(end, 2)], new Vector3(1.12, 0.22, 1), aspect > 1 ? [0.46, 0.17, 0.97, 0.97] : [0.07, 0.13 * k, 0.93, 0.71 * k], 32, aspect),
      lift: fit([...rimAt(-end, 2, 0.15), ...rimAt(end, 2, 0.15)], new Vector3(0.5, -0.14, 1), aspect > 1 ? [0.2, 0.46, 0.8, 0.98] : [0.05, 0.42 * k, 0.95, 0.86 * k], 32, aspect),
    };
    return views;
  }

  function frame(dt, t) {
    const before = cur.s;
    cur.s = S.s;                                    // already smoothed by the page
    cur.px = lerp(cur.px, S.px, damp(4, dt));
    cur.py = lerp(cur.py, S.py, damp(4, dt));
    const s = cur.s;
    const f = S.film;
    if (!f) return true;

    const open = inOut(span(s, ...T.open));
    const strip = span(s, ...T.strip);
    const bare = smooth(strip);                      // the film's black plates are off
    const lift = inOut(span(s, ...T.lift));
    const V = look(f); const up = !!V.rest;
    // Upright, the bar takes whatever room the film leaves as it scrolls away:
    // under it at first, then the middle of the screen, with the words below.
    let go = bare; let sink = 0;
    if (f.follow) {
      const top = f.foot - s * f.k; const foot = lerp(0.97, 0.75, span(s, 0.08, 0.4)) * f.k;
      const room = foot - top; const had = 0.97 * f.k - f.foot;
      go = smooth(clamp((room - had) / Math.max(0.06, V.load.h - had)));
      const at = lerp((top + foot) / 2, 0.42 * f.k, go);
      sink = Math.max(at, top + 0.02 + lerp(V.rest.h, V.load.h, go) / 2) - lerp((f.zone[1] + f.zone[3]) / 2, 0.42 * f.k, go);
      if (s <= 0) sink = 0;
    }

    /* the bar: its shaft is exactly as wide as the film, until the film goes */
    const ppu = f.w / FILM;                               // page pixels in a unit
    const half = up ? HALF : lerp((f.w * f.scale) / 2 / ppu + 0.06, HALF, go);
    // each plate landing nudges the bar; the lift makes it whip
    let jolt = 0;
    LOAD.forEach((_, i) => { const k = (s - T.plate(i)[1]) / 0.16; if (k > -0.5 && k < 1) jolt += Math.sin(clamp(k + 0.5, 0, 1) * Math.PI) * 0.05; });
    const sag = lift * 0.2 + Math.sin(lift * Math.PI * 2.5) * (1 - lift) * 0.07;
    bar.shape(half, sag);
    bar.root.position.y = -jolt + lerp(0, 0.35, lift);

    /* rolling: a slow idle turn, plus the scroll itself */
    cur.roll += dt * 0.22 * (1 - bare) + (s - before) * 2.1 * (1 - bare);
    hero.forEach((pair, i) => pair.forEach((p) => {
      const off = 0.46 + (i ? 0.5 : 0) + inOut(clamp(strip * 1.5 - (1 - i) * 0.35)) * 9;
      p.root.position.x = p.dir * off;
      p.root.rotation.x = p.dir * (cur.roll * (i ? 1.12 : 1) + off * 0.5);
      p.root.visible = strip < 0.97;
    }));
    set.forEach((pair, i) => {
      const k = outCubic(span(s, ...T.plate(i)));
      const x = lerp(SLEEVE + 7.5, rest[i], k);
      pair.forEach((p) => {
        p.root.visible = k > 0.001;
        p.root.position.x = p.dir * x;
        p.root.rotation.x = p.dir * (1 - k) * 3.4 + lift * 0;
      });
    });

    /* camera: opening view pinned to the film, then the loading view, then the lift */
    const fov0 = up ? V.rest.fov : MathUtils.radToDeg(2 * Math.atan(size.h / ppu / 2 / D));
    if (up) { pos.fromArray(V.rest.pos); aim.fromArray(V.rest.aim); } else { pos.set(cur.px * 0.55, -cur.py * 0.35, D); aim.set(0, 0, 0); }
    A.pos.fromArray(V.load.pos); A.aim.fromArray(V.load.aim);
    A.pos.x += cur.px * 0.5; A.pos.y -= cur.py * 0.35;
    // swing round rather than cut across
    pos.lerp(A.pos, go); pos.z += Math.sin(go * Math.PI) * 1.6;
    aim.lerp(A.aim, go);
    let fov = lerp(fov0, V.load.fov, go);
    // centred under "Now load it", then aside to make room for the words
    const aside = smooth(span(s, T.plate(0)[0] - 0.12, T.plate(0)[1] - 0.1));
    let dx = lerp(up ? -V.rest.dx : (f.cx - size.w / 2) / size.w, -V.load.dx * (up ? 1 : aside), go);
    let dy = lerp(up ? -V.rest.dy : (f.cy - size.h / 2) / size.h, -V.load.dy, go) + sink;
    // drift closer as it fills up
    const full = span(s, T.plate(0)[0], T.plate(3)[1]);
    if (lift === 0) { A.pos.fromArray(V.load.aim).sub(pos); pos.addScaledVector(A.pos, full * 0.05); }
    if (lift > 0) {
      A.pos.fromArray(V.lift.pos); A.aim.fromArray(V.lift.aim);
      A.pos.x += cur.px * 0.8;
      const away = A.aim.clone();
      A.aim.fromArray(V.load.aim).sub(pos); pos.addScaledVector(A.aim, 0.05);
      pos.lerp(A.pos, lift); aim.lerp(away, lift);
      fov = lerp(fov, V.lift.fov, lift);
      dx = lerp(dx, -V.lift.dx, lift); dy = lerp(dy, -V.lift.dy, lift);
    }
    camera.position.copy(pos);
    camera.lookAt(aim);
    camera.fov = fov;
    camera.setViewOffset(size.w, size.h, -dx * size.w, -dy * size.h, size.w, size.h);

    /* the film's light on the metal */
    const L = S.light;
    const on = 1 - smooth(clamp(strip * 1.8));
    [[lampL, cur.gl, L?.l, -1], [lampR, cur.gr, L?.r, 1]].forEach(([lamp, c, target, dir]) => {
      const k = damp(12, dt);
      for (let i = 0; i < 3; i += 1) c[i] = lerp(c[i], (target ? target[i] : 0.02) * on, k);
      const m = Math.max(...c, 0.0001);
      lamp.color.setRGB(c[0] / m, c[1] / m, c[2] / m);
      lamp.intensity = Math.min(m, 1) * 62;
      if (up) lamp.position.set(dir * (half - 0.4), 3, 2.6); else lamp.position.set(dir * (half - 0.75), 0, 1.1);
    });
    const far = pos.length();
    const veil = aside * (1 - smooth(clamp(lift * 1.6)));
    scene.fog.near = lerp(60, far - 1.5, veil); scene.fog.far = lerp(90, far + 1.1, veil);
    key.intensity = lerp(0.9, 1.9, go);
    scene.environmentIntensity = lerp(0.5, 0.82, go);

    /* dust */
    const a = dustGeo.attributes.position;
    seeds.forEach(([x, y, z, v], i) => {
      const yy = (y + t * 0.012 * v) % 1;
      a.setXYZ(i, (x - 0.5) * 15 + Math.sin(t * 0.2 * v + i) * 0.3, (yy - 0.5) * 9, (z - 0.5) * 9 + go * 2);
    });
    a.needsUpdate = true;
    dust.material.opacity = 0.34 + go * 0.12;
    camera.updateProjectionMatrix();
    return true;
  }
  st.onFrame(frame);
  st.onResize(() => {});
  await st.ready();

  return {
    set(next) { Object.assign(S, next); st.invalidate(); },
    st,
  };
}
