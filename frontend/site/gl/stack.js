// The visitor's own numbers as weights. Every plate is a member who leaves in
// a month: the black ones float off the pin, and each one brought back drops
// on again in gold.
import { CylinderGeometry, DirectionalLight, Group, Mesh, MeshStandardMaterial, PointLight } from 'three';
import { makeStage, studio, makePlate, loadPlateFont, small } from './kit.js';
import { lerp, damp, tall, topIn } from '../util.js';

const MAX = 20;
const W = 0.36;                  // a plate's thickness
const FOV = 24;
const PITCH = 0.36;              // how far the camera looks down, in radians

export async function createStack(canvas, { still = false } = {}) {
  await loadPlateFont();
  const st = makeStage(canvas, { fov: FOV, shadows: !small() });
  const { scene, camera, renderer, size } = st;
  scene.environment = studio(renderer);
  scene.environmentIntensity = 0.6;
  const key = new DirectionalLight(0xfff1e2, 2.1);
  key.position.set(-4, 9, 6); key.castShadow = !small(); key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, { left: -4, right: 4, top: 9, bottom: -4, near: 1, far: 26 });
  key.shadow.radius = 5; key.shadow.bias = -0.0008; key.shadow.normalBias = 0.03;
  const back = new DirectionalLight(0xffc98a, 1.5); back.position.set(5, 2, -6);
  const glow = new PointLight(0xffb45e, 0, 9, 1.8); glow.position.set(0, 0.6, 3.6);
  scene.add(key, back, glow);

  const all = new Group(); scene.add(all);
  const steel = new MeshStandardMaterial({ color: 0xc9c5c3, metalness: 1, roughness: 0.26 });
  const foot = new Mesh(new CylinderGeometry(1.15, 1.25, 0.16, 72), new MeshStandardMaterial({ color: 0x1d1a1a, metalness: 0.6, roughness: 0.42 }));
  foot.position.y = -0.09; foot.receiveShadow = true;
  const pin = new Mesh(new CylinderGeometry(0.1, 0.1, 1, 28), steel); pin.castShadow = true;
  all.add(foot, pin);

  const seg = small() ? 64 : 88; const res = small() ? 512 : 1024;
  const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const brass = await makePlate({ radius: 1.55, width: W, color: '#9A7130', top: 'CAME BACK', bottom: 'BARBELL', rim: 'CAME BACK', seg, res, aniso });
  const iron = await makePlate({ radius: 1.55, width: W, color: '#211D1D', ink: '#B9AFAC', top: 'QUIT', bottom: 'QUIT', rim: 'QUIT', seg, res, aniso });
  brass.mat.metalness = 0.55; brass.mat.roughness = 0.36;

  const slots = Array.from({ length: MAX }, (_, i) => {
    const hold = new Group(); all.add(hold);
    const [b, k] = [brass, iron].map((p) => { const c = p.copy(); c.rotation.z = Math.PI / 2; hold.add(c); return c; });
    return { hold, b, k, y: 12, v: 0, spin: i * 0.7, tilt: 0, kept: false };
  });

  const S = { leave: 6, keep: 2 };
  // stacked: the plates take the room between the bar at the top and the words
  let portrait = false; let room = 1;
  const cur = { top: 4, px: 0 };
  addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') cur.to = (e.clientX / innerWidth) * 2 - 1; }, { passive: true });

  st.onFrame((dt, t) => {
    const gap = Math.min(0.66, 5.2 / Math.max(1, S.leave - S.keep));
    const seat = S.keep * W;
    slots.forEach((p, i) => {
      const kept = i < S.keep; const here = i < S.leave;
      const goal = kept ? i * W + W / 2 : seat + 0.85 + (i - S.keep) * gap + (still ? 0 : Math.sin(t * 0.9 + i * 0.8) * 0.05) + (here ? 0 : 9);
      if (still) { p.y = goal; p.v = 0; } else {
        // a kept plate falls and lands with one small bounce; a leaving one drifts
        const [k, c] = kept ? [95, 12] : [16, 6.5];
        p.v += ((goal - p.y) * k - p.v * c) * dt; p.y += p.v * dt;
        if (kept && p.y < i * W + W / 2) { p.y = i * W + W / 2; p.v = Math.abs(p.v) * 0.22; }
      }
      p.spin += still ? 0 : dt * (kept ? 0 : 0.16 + (i % 3) * 0.05);
      p.tilt = still ? (kept ? 0 : 0.05) : lerp(p.tilt, kept ? 0 : 0.055 * (i % 2 ? 1 : -1), damp(5, dt));
      p.hold.position.y = p.y;
      p.hold.rotation.set(p.tilt * Math.cos(p.spin), p.spin, p.tilt);
      p.hold.visible = (here || p.y < 11) && p.y < 12.5;
      p.b.visible = kept; p.k.visible = !kept;
    });
    const high = Math.max(2.4, seat + 0.85 + (S.leave - S.keep) * gap);
    cur.top = still ? high : lerp(cur.top, high, damp(3, dt));
    cur.px = lerp(cur.px, cur.to || 0, damp(3, dt));
    pin.scale.y = cur.top + 0.5; pin.position.y = (cur.top + 0.5) / 2 - 0.1;
    glow.intensity = lerp(glow.intensity, S.keep ? 16 : 0, still ? 1 : damp(4, dt));

    // step back as the pile grows, so all of it stays in the picture
    const share = portrait ? (room / size.h) * 0.96 : 0.74;
    const tall = cur.top + 1.9; const wide = 3.9;
    const f = Math.tan((FOV * Math.PI) / 360);
    const d = Math.max(tall / share / 2 / f, (wide * (size.h / size.w)) / (portrait ? 0.86 : 0.4) / 2 / f);
    const mid = cur.top / 2 - 0.1;
    camera.position.set(Math.sin(cur.px * 0.22) * d, mid + Math.sin(PITCH) * d, Math.cos(cur.px * 0.22) * Math.cos(PITCH) * d);
    camera.lookAt(0, mid, 0);
    const cx = portrait ? 0.5 : 0.73; const cy = portrait ? (64 + room / 2) / size.h : 0.51;
    camera.setViewOffset(size.w, size.h, -(cx - 0.5) * size.w, -(cy - 0.5) * size.h, size.w, size.h);
    camera.updateProjectionMatrix();
    return !still;
  });
  st.onResize(({ h }) => {
    portrait = tall();
    room = portrait ? Math.max(150, topIn(canvas.parentElement.querySelector('.worth__txt h2'), canvas.parentElement) - 76) : h;
  });
  await st.ready();
  return { set(n) { Object.assign(S, n); st.invalidate(); }, st };
}
