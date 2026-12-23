// The member app on a phone. The screens are the real ones; the phone is an
// extruded outline with a metal edge and a sheet of glass that catches the
// studio light as it turns.
import {
  Group, Mesh, Shape, ExtrudeGeometry, ShapeGeometry, MeshPhysicalMaterial, MeshStandardMaterial, MeshBasicMaterial, ShaderMaterial, CylinderGeometry,
  CanvasTexture, SRGBColorSpace, LinearMipmapLinearFilter, DirectionalLight, PlaneGeometry, Vector2, Path, BoxGeometry,
} from 'three';
import { makeStage, studio, breathe, small } from './kit.js';
import { clamp, lerp, span, inOut, outCubic, damp, tall } from '../util.js';

const W = 3; const BAR = 66;                    // status strip, in screenshot pixels
const SCR_W = 860; const SHOT_H = 1860; const SCR_H = SHOT_H + BAR;
const PAD = 0.075;                               // black border round the glass
const H = (W - PAD * 2) * (SCR_H / SCR_W) + PAD * 2;
const DEPTH = 0.3;

function outline(w, h, r, C = Shape) {
  const s = new C(); const x = -w / 2; const y = -h / 2;
  // Superellipse-ish corners: control points pulled in for the continuous curve.
  const k = r * 0.36;
  s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.bezierCurveTo(x + w - k, y, x + w, y + k, x + w, y + r);
  s.lineTo(x + w, y + h - r); s.bezierCurveTo(x + w, y + h - k, x + w - k, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h); s.bezierCurveTo(x + k, y + h, x, y + h - k, x, y + h - r);
  s.lineTo(x, y + r); s.bezierCurveTo(x, y + k, x + k, y, x + r, y);
  return s;
}

async function screen(src, aniso) {
  const img = new Image(); img.src = src; await img.decode();
  await breathe();
  const k = small() ? 0.76 : 1;                    // plenty for the size it is shown at
  const c = document.createElement('canvas'); c.width = SCR_W * k; c.height = SCR_H * k;
  const g = c.getContext('2d'); g.scale(k, k);
  g.fillStyle = '#0a0909'; g.fillRect(0, 0, SCR_W, SCR_H);
  g.drawImage(img, 0, BAR, SCR_W, SHOT_H);
  g.scale(SCR_W / 600, SCR_W / 600);             // the strip is laid out on a 600 px screen
  g.fillStyle = '#FFE9E6'; g.strokeStyle = '#FFE9E6';
  g.font = "650 23px 'DM Sans',sans-serif"; g.textBaseline = 'middle';
  g.fillText('9:41', 52, 35);
  const x = 498;
  for (let i = 0; i < 4; i += 1) { g.beginPath(); g.roundRect(x - 34 + i * 7, 40 - i * 4, 5, 6 + i * 4, 1.5); g.fill(); }
  g.lineWidth = 2; g.globalAlpha = 0.5; g.beginPath(); g.roundRect(x + 6, 26, 37, 19, 6); g.stroke(); g.globalAlpha = 1;
  g.beginPath(); g.roundRect(x + 9.5, 29.5, 26, 12, 3); g.fill();
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace; t.minFilter = LinearMipmapLinearFilter; t.anisotropy = aniso;
  return t;
}

export async function createPhone(canvas, srcs) {
  await document.fonts.load("650 20px 'DM Sans'").catch(() => {});
  const st = makeStage(canvas, { fov: 24 });
  const { scene, camera, renderer, size } = st;
  scene.environment = studio(renderer, { fill: 0.32, power: 1.15 });
  const aniso = Math.min(16, renderer.capabilities.getMaxAnisotropy());
  const shots = [];
  for (const s of srcs) shots.push(await screen(s, aniso));

  const phone = new Group(); scene.add(phone);
  const metal = new MeshStandardMaterial({ color: 0x8d8583, metalness: 1, roughness: 0.26 });
  const bodyShape = outline(W, H, 0.52);
  const bev = 0.045;
  const body = new Mesh(new ExtrudeGeometry(outline(W - bev * 2, H - bev * 2, 0.5), { depth: DEPTH - bev * 2, bevelEnabled: true, bevelThickness: bev, bevelSize: bev, bevelSegments: 5, curveSegments: 20 }), metal);
  body.position.z = -(DEPTH - bev * 2) / 2;
  phone.add(body);

  const black = new MeshPhysicalMaterial({ color: 0x050404, roughness: 0.2, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.05 });
  const front = new Mesh(new ShapeGeometry(outline(W - 0.05, H - 0.05, 0.5), 20), black);
  front.position.z = DEPTH / 2 + 0.002; phone.add(front);

  // two screens at once, so one can push the other out like the app itself does
  const sw = W - PAD * 2; const sh = H - PAD * 2;
  const uni = { a: { value: shots[0] }, b: { value: shots[1] }, k: { value: 0 }, dim: { value: 1 } };
  const glassMat = new ShaderMaterial({
    uniforms: uni, toneMapped: false,
    vertexShader: `varying vec2 v; void main(){ v = position.xy / vec2(${sw.toFixed(4)}, ${sh.toFixed(4)}) + .5; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
    fragmentShader: `uniform sampler2D a; uniform sampler2D b; uniform float k; uniform float dim; varying vec2 v;
      void main(){
        float top = step(${(1 - BAR / SCR_H).toFixed(5)}, v.y);
        float x = v.x + k * (1. - top);
        vec3 one = texture2D(a, vec2(min(v.x * top + (v.x + k * .3) * (1. - top), .999), v.y)).rgb;
        vec3 two = texture2D(b, vec2(clamp(x - 1., 0., 1.), v.y)).rgb;
        vec3 c = x < 1. ? one * (1. - .55 * k * (1. - top)) : two;
        gl_FragColor = vec4(c * dim, 1.);
        #include <colorspace_fragment>
      }`,
  });
  const face = new Mesh(new ShapeGeometry(outline(sw, sh, 0.44), 20), glassMat);
  face.position.z = DEPTH / 2 + 0.006; phone.add(face);
  const sheen = new Mesh(new ShapeGeometry(outline(W - 0.05, H - 0.05, 0.5), 20), new MeshPhysicalMaterial({ color: 0x000000, roughness: 0.06, metalness: 0, transparent: true, opacity: 0.16, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.5, depthWrite: false }));
  sheen.position.z = DEPTH / 2 + 0.012; phone.add(sheen);

  // the back: matte glass, a camera plate, the mark
  const back = new Group(); back.rotation.y = Math.PI; back.position.z = -DEPTH / 2 - 0.002; phone.add(back);
  back.add(new Mesh(new ShapeGeometry(outline(W - 0.05, H - 0.05, 0.5), 20), new MeshPhysicalMaterial({ color: 0x3a1c22, roughness: 0.38, clearcoat: 0.7, clearcoatRoughness: 0.28 })));
  const camPlate = new Mesh(new ExtrudeGeometry(outline(1.24, 1.24, 0.36), { depth: 0.05, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.02, bevelSegments: 3, curveSegments: 14 }), new MeshPhysicalMaterial({ color: 0x47262c, roughness: 0.2, clearcoat: 1 }));
  camPlate.position.set(-0.7, H / 2 - 0.84, 0); back.add(camPlate);
  [[-0.98, -0.56], [-0.98, -1.12], [-0.42, -0.84]].forEach(([x, y]) => {
    const ring = new Mesh(new CylinderGeometry(0.22, 0.235, 0.1, 40), metal); ring.rotation.x = Math.PI / 2; ring.position.set(x, H / 2 + y, 0.1); back.add(ring);
    const lens = new Mesh(new CylinderGeometry(0.17, 0.17, 0.11, 40), new MeshPhysicalMaterial({ color: 0x050608, roughness: 0.05, clearcoat: 1 })); lens.rotation.x = Math.PI / 2; lens.position.set(x, H / 2 + y, 0.105); back.add(lens);
  });
  const mark = new Group(); mark.position.z = 0.006; mark.scale.setScalar(0.0045); back.add(mark);
  const ringShape = new Shape(); ringShape.absarc(0, 0, 114, 0, Math.PI * 2); const hole = new Path(); hole.absarc(0, 0, 103, 0, Math.PI * 2, true); ringShape.holes.push(hole);
  const silver = new MeshStandardMaterial({ color: 0xe9d9d6, metalness: 0.9, roughness: 0.25 });
  mark.add(new Mesh(new ShapeGeometry(ringShape, 60), silver));
  [[0, 148, 11, 2], [-33, 19, 112, 9.4], [-54, 15, 74, 7.4], [33, 19, 112, 9.4], [54, 15, 74, 7.4]].forEach(([x, w, h, r]) => {
    const m = new Mesh(new ShapeGeometry(outline(w, h, r), 8), silver); m.position.set(x, 0, 0.2); mark.add(m);
  });
  [[1, 0.9, 0.62], [-1, 1.25, 0.32], [-1, 0.72, 0.42], [-1, 0.2, 0.42]].forEach(([side, y, len]) => {
    const b = new Mesh(new BoxGeometry(0.05, len, 0.11), metal); b.position.set(side * (W / 2 + 0.008), y, 0); phone.add(b);
  });

  // a soft shadow on nothing in particular, to sit it in the page
  const sc = document.createElement('canvas'); sc.width = sc.height = 128; const sg = sc.getContext('2d');
  const gr = sg.createRadialGradient(64, 64, 0, 64, 64, 64); gr.addColorStop(0, 'rgba(50,20,22,.55)'); gr.addColorStop(0.5, 'rgba(50,20,22,.2)'); gr.addColorStop(1, 'rgba(50,20,22,0)');
  sg.fillStyle = gr; sg.fillRect(0, 0, 128, 128);
  const shade = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ map: new CanvasTexture(sc), transparent: true, depthWrite: false, toneMapped: false }));
  scene.add(shade);

  const key = new DirectionalLight(0xffffff, 1.6); key.position.set(-4, 6, 8); scene.add(key);

  const S = { s: 0, first: 0.55, each: 0.85 };
  const cur = { s: 0, px: 0, py: 0, dx: 0, spin: 0, v: 0 };
  const ptr = new Vector2();
  let drag = null;
  addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') { ptr.set((e.clientX / innerWidth) * 2 - 1, (e.clientY / innerHeight) * 2 - 1); st.invalidate(); } }, { passive: true });
  canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, id: e.pointerId }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => { if (drag && e.pointerId === drag.id) { const d = (e.clientX - drag.x) * 0.011; drag.x = e.clientX; cur.spin += d; cur.v = d * 60; st.invalidate(); } });
  const drop = () => { drag = null; st.invalidate(); };
  canvas.addEventListener('pointerup', drop); canvas.addEventListener('pointercancel', drop);

  // where the phone rests on each step: turn, tip, lean
  const REST = [[-0.42, 0.06, 0.03], [0.34, 0.05, -0.03], [-0.34, 0.05, 0.03], [0.4, 0.08, -0.03]];

  st.onFrame((dt) => {
    cur.s = S.s;                                   // already smoothed by the page
    cur.px = lerp(cur.px, ptr.x, damp(4, dt)); cur.py = lerp(cur.py, ptr.y, damp(4, dt));
    if (!drag) { cur.spin += cur.v * dt; cur.v *= 1 - damp(3.2, dt); cur.spin = lerp(cur.spin, Math.round(cur.spin / (Math.PI * 2)) * Math.PI * 2, damp(Math.abs(cur.v) < 0.8 ? 3.4 : 0, dt)); }
    const s = cur.s;
    const portrait = tall();
    const come = outCubic(span(s, portrait ? -0.16 : 0.12, S.first + 0.2));   // upright, it is already rising under the headline

    // which screen, and how far through the change
    const p = clamp((s - S.first) / S.each, 0, 3);
    const i = Math.min(2, Math.floor(p)); const f = p - i;
    const go = inOut(span(f, 0.76, 1));
    const spinNow = i === 1;                       // the middle change turns right round
    uni.a.value = shots[i]; uni.b.value = shots[i + 1];
    uni.k.value = spinNow ? (go > 0.5 ? 1 : 0) : go;
    const [y0, x0, z0] = REST[i]; const [y1, x1, z1] = REST[i + 1];
    const ry = lerp(y0, y1 + (spinNow ? Math.PI * 2 : 0), go);
    phone.rotation.set(
      lerp(-1.15, lerp(x0, x1, go), come) + cur.py * 0.06,
      lerp(-0.9, ry, come) + cur.px * 0.14 + cur.spin,
      lerp(0.35, lerp(z0, z1, go), come),
    );
    phone.position.set(0, lerp(-9.5, 0, come), spinNow ? -Math.sin(go * Math.PI) * 1.2 : 0);
    shade.scale.set(5.2, 8.6, 1); shade.position.set(0.25, phone.position.y - 0.75, -1.6);
    shade.material.opacity = come * 0.75;

    // upright: under two lines of words, and never wider than the window
    const share = portrait ? Math.min(0.655, (0.7 * size.w * (H / W)) / size.h) : 0.80;
    const cy = portrait ? 0.965 - share / 2 : 0.525; const cx = portrait ? 0.5 : 0.665;
    const dist = H / share / 2 / Math.tan((24 * Math.PI) / 360);
    camera.position.set(0, 0, dist); camera.lookAt(0, 0, 0);
    camera.setViewOffset(size.w, size.h, -(cx - 0.5) * size.w, -(cy - 0.5) * size.h, size.w, size.h);
    camera.updateProjectionMatrix();
    return Math.abs(cur.s - S.s) > 0.0004 || Math.abs(cur.px - ptr.x) + Math.abs(cur.py - ptr.y) > 0.002 || drag || Math.abs(cur.v) > 0.01 || Math.abs(Math.sin(cur.spin / 2)) > 0.002;
  });
  st.onResize(() => {});
  for (const t of shots) { await breathe(); renderer.initTexture(t); }
  await st.ready();
  return { set(n) { Object.assign(S, n); st.invalidate(); }, st };
}
