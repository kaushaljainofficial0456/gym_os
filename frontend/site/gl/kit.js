// Shared by every 3D scene on the marketing page: one renderer wrapper that
// draws only while its canvas is on screen, one photo-studio to reflect, and
// the plate and bar everything is built from.
//
// No model files: a plate is a turned profile and two canvases (paint and
// relief), which is also what lets a visitor's own name go on one.
import {
  WebGLRenderer, Scene, PerspectiveCamera, PMREMGenerator, ACESFilmicToneMapping, SRGBColorSpace, NoColorSpace,
  Mesh, Group, BoxGeometry, PlaneGeometry, LatheGeometry, CylinderGeometry, Vector2, Color,
  MeshBasicMaterial, MeshPhysicalMaterial, MeshStandardMaterial, CanvasTexture, RepeatWrapping, BackSide, DoubleSide,
  LinearMipmapLinearFilter, BufferAttribute,
} from 'three';

export const small = () => Math.min(innerWidth, innerHeight) < 700;

/* ---------- stage ---------- */
export function makeStage(canvas, { fov = 30, shadows = false } = {}) {
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.shadowMap.enabled = shadows;
  const scene = new Scene();
  const camera = new PerspectiveCamera(fov, 1, 0.1, 120);
  const size = { w: 1, h: 1 };
  let onscreen = false;
  let raf = 0;
  let last = 0;
  let dirty = true;
  let frame = () => false;
  let onResize = () => {};
  // Drop resolution, once or twice, if this device cannot keep up.
  let dpr = Math.min(devicePixelRatio || 1, small() ? 1.75 : 2);
  let slow = 0;
  let seen = 0;

  const loop = (t) => {
    raf = 0;
    if (!onscreen || document.hidden) return;
    const dt = Math.min(0.05, (t - last) / 1000 || 0.016);
    const gap = t - last;
    last = t;
    const more = frame(dt, t / 1000);
    if (more || dirty) renderer.render(scene, camera);
    dirty = false;
    if (more) {
      seen += 1;
      if (seen > 20 && gap < 200) slow = slow * 0.95 + (gap > 24 ? 1 : 0) * 0.05;
      if (slow > 0.6 && dpr > 1) { dpr = Math.max(1, dpr * 0.75); slow = 0; seen = 0; resize(); }
      raf = requestAnimationFrame(loop);
    }
  };
  const kick = () => { if (!raf && onscreen) { last = performance.now(); raf = requestAnimationFrame(loop); } };
  const resize = () => {
    size.w = canvas.clientWidth || 1;
    size.h = canvas.clientHeight || 1;
    renderer.setPixelRatio(dpr);
    renderer.setSize(size.w, size.h, false);
    camera.aspect = size.w / size.h;
    onResize(size);
    camera.updateProjectionMatrix();
    dirty = true;
    kick();
  };
  new ResizeObserver(resize).observe(canvas);
  new IntersectionObserver(([e]) => { onscreen = e.isIntersecting; if (onscreen) { dirty = true; kick(); } }, { rootMargin: '10%' }).observe(canvas);
  document.addEventListener('visibilitychange', kick);
  canvas.addEventListener('webglcontextrestored', () => { dirty = true; kick(); });

  return {
    renderer, scene, camera, size,
    invalidate() { dirty = true; kick(); },
    onFrame(f) { frame = f; },
    onResize(f) { onResize = f; f(size); camera.updateProjectionMatrix(); },
  };
}

/** A dark studio: a softbox overhead, two tall strips, a warm kicker behind. */
export function studio(renderer, { fill = 0.05, power = 1 } = {}) {
  const s = new Scene();
  const room = new Mesh(new BoxGeometry(30, 20, 30), new MeshBasicMaterial({ color: new Color(fill, fill * 0.94, fill * 0.94), side: BackSide }));
  s.add(room);
  const light = (w, h, x, y, z, r, g, b) => {
    const m = new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ color: new Color(r * power, g * power, b * power), side: DoubleSide }));
    m.position.set(x, y, z);
    m.lookAt(0, 0, 0);
    s.add(m);
  };
  light(12, 3.2, 0, 9, 3, 9, 8.8, 8.8);
  light(1.5, 10, -12, 1, 7, 8, 8.4, 9);
  light(1.5, 10, 12, 1, 7, 8, 8.4, 9);
  light(8, 1.2, 0, 3.4, -13, 6, 3.4, 3.2);
  light(7, 2, 0, -8, 8, 0.9, 0.8, 0.8);
  const gen = new PMREMGenerator(renderer);
  const tex = gen.fromScene(s, 0.025).texture;
  gen.dispose();
  return tex;
}

/* ---------- canvas helpers ---------- */
const FONT = "'Mona Sans','DM Sans',system-ui,sans-serif";
/** Canvas text does not wait for a web font, so every plate scene calls this first. */
export const loadPlateFont = () => document.fonts.load("800 semi-expanded 60px 'Mona Sans'").catch(() => {});
function cv(w, h = w) { const c = document.createElement('canvas'); c.width = w; c.height = h; return [c, c.getContext('2d')]; }
let grain;
function noise() {
  if (grain) return grain;
  const [c, g] = cv(256);
  const d = g.createImageData(256, 256);
  let s = 7;
  for (let i = 0; i < d.data.length; i += 4) {
    s = (s * 16807) % 2147483647;
    const v = 128 + ((s % 1000) / 1000 - 0.5) * 120;
    d.data[i] = d.data[i + 1] = d.data[i + 2] = v; d.data[i + 3] = 255;
  }
  g.putImageData(d, 0, 0);
  grain = c;
  return c;
}
function texture(c, srgb, aniso = 8) {
  const t = new CanvasTexture(c);
  t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
  t.minFilter = LinearMipmapLinearFilter;
  t.anisotropy = aniso;
  return t;
}
const graphemes = (s) => (window.Intl?.Segmenter ? [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)].map((x) => x.segment) : [...s]);

/** Text round a circle. `up` for the top arc, else the bottom one. */
function arc(g, text, S, r, px, up, maxAngle, draw, track = 0.06) {
  const glyphs = graphemes(text);
  let size = px;
  const measure = () => {
    g.font = `800 semi-expanded ${size}px ${FONT}`;
    const ws = glyphs.map((ch) => g.measureText(ch).width + size * track);
    return [ws, ws.reduce((a, b) => a + b, 0) / r];
  };
  let [ws, total] = measure();
  if (total > maxAngle) { size *= maxAngle / total; [ws, total] = measure(); }
  g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
  let a = -total / 2;
  glyphs.forEach((ch, i) => {
    const mid = a + ws[i] / 2 / r;
    a += ws[i] / r;
    g.save();
    g.translate(S / 2, S / 2);
    if (up) { g.rotate(mid); g.translate(0, -r); } else { g.rotate(-mid); g.translate(0, r); }
    draw(ch, size);
    g.restore();
  });
}

/* ---------- plate ---------- */
/** Rounds the corners of a profile so edges catch light like moulded rubber. */
function fillet(pts, seg = 5) {
  const out = [];
  pts.forEach(([x, y, r = 0], i) => {
    if (!r || i === 0 || i === pts.length - 1) { out.push(new Vector2(x, y)); return; }
    const p = new Vector2(x, y);
    const a = new Vector2(pts[i - 1][0], pts[i - 1][1]).sub(p);
    const b = new Vector2(pts[i + 1][0], pts[i + 1][1]).sub(p);
    const d = Math.min(r, a.length() * 0.49, b.length() * 0.49);
    a.setLength(d).add(p); b.setLength(d).add(p);
    for (let k = 0; k <= seg; k += 1) {
      const t = k / seg;
      out.push(new Vector2(
        (1 - t) ** 2 * a.x + 2 * (1 - t) * t * p.x + t * t * b.x,
        (1 - t) ** 2 * a.y + 2 * (1 - t) * t * p.y + t * t * b.y,
      ));
    }
  });
  return out;
}

const geoCache = new Map();
/** Half a plate, facing +y before it is turned to face along x. Radius 1. */
function halfPlate(h, side, seg) {
  const key = `${h}|${side}|${seg}`;
  if (geoCache.has(key)) return geoCache.get(key);
  const pts = fillet([
    [0.155, h * 0.42], [0.20, h * 0.42, 0.012], [0.235, h * 0.62, 0.02], [0.32, h * 0.62, 0.02], [0.35, h * 0.5, 0.02],
    [0.755, h * 0.5, 0.03], [0.80, h, 0.03], [0.965, h, 0.035], [1, h * 0.72, 0.03], [1, 0],
  ]);
  if (side < 0) pts.forEach((p) => { p.y *= -1; });
  if (side > 0) pts.reverse();
  const g = new LatheGeometry(pts, seg);
  const pos = g.attributes.position;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i); const z = pos.getZ(i);
    uv[i * 2] = 0.5 + (x * side) / 2.02;
    uv[i * 2 + 1] = 0.5 - z / 2.02;
  }
  g.setAttribute('uv', new BufferAttribute(uv, 2));
  geoCache.set(key, g);
  return g;
}

/** Paint and relief for a face. `top` and `bottom` run round the plate. */
function face(S, { color, ink = '#F3E7E3', top = 'BARBELL', bottom = '' }, paint, relief) {
  const g = paint.getContext('2d');
  const b = relief.getContext('2d');
  const R = S / 2.02;
  g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1;
  g.fillStyle = color; g.fillRect(0, 0, S, S);
  // Grain stops short of the edge: the artwork is projected flat, so anything
  // painted out there would smear into stripes across the rim.
  const disc = (c) => { c.beginPath(); c.arc(S / 2, S / 2, R * 0.95, 0, 7); };
  g.globalAlpha = 0.09; g.globalCompositeOperation = 'overlay';
  g.fillStyle = g.createPattern(noise(), 'repeat'); disc(g); g.fill();
  g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
  b.fillStyle = '#808080'; b.fillRect(0, 0, S, S);
  b.globalAlpha = 0.10; b.fillStyle = b.createPattern(noise(), 'repeat'); disc(b); b.fill(); b.globalAlpha = 1;

  g.strokeStyle = ink;
  g.lineWidth = S * 0.0052; g.globalAlpha = 0.92;
  g.beginPath(); g.arc(S / 2, S / 2, R * 0.872, 0, 7); g.stroke();
  g.globalAlpha = 1;

  const px = R * 0.245;
  const put = (txt, up, max, size) => {
    if (!txt) return;
    arc(b, txt, S, R * 0.552, size, up, max, (ch, s) => {
      // a few strokes from wide and low to narrow and high: a moulded bevel
      for (let k = 0; k < 6; k += 1) {
        const v = Math.round(136 + k * 21);
        b.strokeStyle = b.fillStyle = `rgb(${v},${v},${v})`;
        b.lineWidth = s * 0.10 * (1 - k / 6);
        b.strokeText(ch, 0, 0); b.fillText(ch, 0, 0);
      }
    });
    g.fillStyle = ink;
    arc(g, txt, S, R * 0.552, size, up, max, (ch) => g.fillText(ch, 0, 0));
  };
  put(top.toUpperCase(), true, 2.72, px);
  put(bottom.toUpperCase(), false, 2.72, px * 0.8);
}

const STEEL = () => new MeshStandardMaterial({ color: 0xd9d6d4, metalness: 1, roughness: 0.24 });

export function makePlate({ radius = 2, width = 0.5, color = '#1B1819', ink, top, bottom, rim = '', res = 1024, seg = 112, aniso = 8 }) {
  const root = new Group();          // slides along x, spins about x
  const turn = new Group();
  turn.rotation.z = -Math.PI / 2;    // y of the lathe -> x of the bar
  root.add(turn);
  const h = width / 2 / radius;
  const [paint] = cv(res);
  const [relief] = cv(res);
  const opts = { color, ink, top, bottom };
  face(res, opts, paint, relief);
  const map = texture(paint, true, aniso);
  const bump = texture(relief, false, aniso);
  const mat = new MeshPhysicalMaterial({ map, bumpMap: bump, bumpScale: 5, roughness: 0.52, metalness: 0, clearcoat: 0.28, clearcoatRoughness: 0.42, envMapIntensity: 1 });
  const add = (geo, m) => { const o = new Mesh(geo, m); o.scale.setScalar(radius); o.castShadow = o.receiveShadow = true; turn.add(o); return o; };
  const outer = add(halfPlate(h, 1, seg), mat);
  const inner = add(halfPlate(h, -1, seg), mat);
  // Lathe starts at +z; bring the top of the artwork to the top of the plate.
  outer.rotation.y = Math.PI / 2; inner.rotation.y = Math.PI / 2;

  const hub = new LatheGeometry(fillet([
    [0.055, -h * 0.72], [0.16, -h * 0.72, 0.01], [0.16, -h * 0.4], [0.16, h * 0.4], [0.16, h * 0.72, 0.012], [0.105, h * 0.72, 0.008], [0.095, h * 0.6, 0.006], [0.055, h * 0.6],
  ]), 72);
  add(hub, STEEL());

  let band = null;
  if (rim) {
    const W = 4096 > res * 4 ? res * 4 : 4096;
    const H = Math.round(W * (h * 2 * 0.62) / (2 * Math.PI));
    const [c, g] = cv(W, H);
    g.fillStyle = ink || '#F3E7E3';
    g.font = `800 semi-expanded ${H * 0.72}px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    for (let k = 0; k < 4; k += 1) g.fillText(rim.toUpperCase(), W * (k + 0.5) / 4, H * 0.53);
    const t = texture(c, true, aniso);
    t.wrapS = RepeatWrapping;
    band = add(new CylinderGeometry(1.0015, 1.0015, h * 2 * 0.62, seg, 1, true), new MeshStandardMaterial({ map: t, transparent: true, roughness: 0.55, depthWrite: false }));
    band.castShadow = false;
  }
  return {
    root, width, radius, mat,
    /** Repaint with a new name or colour. */
    set(next) { Object.assign(opts, next); face(res, opts, paint, relief); map.needsUpdate = true; bump.needsUpdate = true; },
  };
}

/* ---------- bar ---------- */
function knurl() {
  const [c, g] = cv(128);
  g.fillStyle = '#777'; g.fillRect(0, 0, 128, 128);
  for (const [col, off] of [['#111', 0], ['#ddd', 3]]) {
    g.strokeStyle = col; g.lineWidth = 3;
    for (let i = -128; i < 256; i += 16) {
      g.beginPath(); g.moveTo(i + off, 0); g.lineTo(i + 128 + off, 128); g.moveTo(i + 128 + off, 0); g.lineTo(i + off, 128); g.stroke();
    }
  }
  const t = texture(c, false);
  t.wrapS = t.wrapT = RepeatWrapping;
  return t;
}

export const SLEEVE = 2.75;
/** An Olympic bar, shortened: shaft between -half and +half, a sleeve each side. */
export function makeBar() {
  const root = new Group();
  const steel = STEEL();
  const kn = knurl();
  const grip = new MeshStandardMaterial({ color: 0xbdb9b7, metalness: 1, roughness: 0.36, bumpMap: kn, bumpScale: 3 });
  const shaftGeo = new CylinderGeometry(0.088, 0.088, 1, 28, 48);
  shaftGeo.rotateZ(Math.PI / 2);
  const shaft = new Mesh(shaftGeo, grip);
  shaft.castShadow = shaft.receiveShadow = true;
  root.add(shaft);
  const base = shaftGeo.attributes.position.array.slice();

  const sleeveGeo = new LatheGeometry(fillet([
    [0, -0.02], [0.30, -0.02, 0.03], [0.30, 0.16, 0.03], [0.165, 0.17, 0.02], [0.125, 0.22, 0.01], [0.125, 0.5],
    ...Array.from({ length: 22 }, (_, k) => [[0.125, 0.5 + k * 0.1], [0.119, 0.51 + k * 0.1], [0.119, 0.525 + k * 0.1], [0.125, 0.535 + k * 0.1]]).flat(),
    [0.125, SLEEVE - 0.04], [0.108, SLEEVE, 0.012], [0.07, SLEEVE, 0.006], [0.066, SLEEVE - 0.03, 0.004], [0, SLEEVE - 0.03],
  ]), 64);
  const ends = [-1, 1].map((dir) => {
    const g = new Group();
    const m = new Mesh(sleeveGeo, steel);
    m.rotation.z = -dir * Math.PI / 2;
    m.castShadow = m.receiveShadow = true;
    g.add(m);
    root.add(g);
    return g;
  });
  let was = '';
  return {
    root, ends,
    /** half: half the shaft. sag: how far the ends hang when it is lifted. */
    shape(half, sag = 0) {
      const key = `${half.toFixed(4)}|${sag.toFixed(4)}`;
      if (key === was) return;
      was = key;
      const p = shaftGeo.attributes.position;
      for (let i = 0; i < p.count; i += 1) {
        const x = base[i * 3] * 2;
        p.setXYZ(i, x * half, base[i * 3 + 1] - sag * x * x, base[i * 3 + 2]);
      }
      p.needsUpdate = true;
      shaftGeo.computeBoundingSphere();
      kn.repeat.set(5, half * 16);
      ends.forEach((g, k) => {
        const dir = k ? 1 : -1;
        g.position.set(dir * half, -sag, 0);
        g.rotation.z = -dir * Math.atan((2 * sag) / half);
      });
    },
  };
}
