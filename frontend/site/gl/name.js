// A plate with the visitor's own gym name moulded into it, as they type.
import { DirectionalLight, Color, Group } from 'three';
import { makeStage, studio, makePlate, loadPlateFont, small } from './kit.js';
import { lerp, damp, tall, topIn } from '../util.js';

export async function createName(canvas, { still = false }) {
  await loadPlateFont();
  const st = makeStage(canvas, { fov: 26, shadows: !small() });
  const { scene, camera, renderer, size } = st;
  scene.environment = studio(renderer);
  scene.environmentIntensity = 0.55;
  const key = new DirectionalLight(0xfff3ee, 1.7);
  key.position.set(-5, 6, 7); key.castShadow = true; key.shadow.mapSize.set(1024, 1024); key.shadow.radius = 4; key.shadow.bias = -0.0008; key.shadow.normalBias = 0.02;
  Object.assign(key.shadow.camera, { left: -3, right: 3, top: 3, bottom: -3 });
  scene.add(key);
  const rim = new DirectionalLight(0xffb3a8, 2.2); rim.position.set(6, -1, -5); scene.add(rim);

  const p = await makePlate({ own: true, radius: 2, width: 0.56, color: '#7C2434', top: 'YOUR GYM', bottom: 'BARBELL', rim: 'BARBELL', res: small() ? 1024 : 1536, seg: 160, aniso: Math.min(16, renderer.capabilities.getMaxAnisotropy()) });
  const hold = new Group(); hold.add(p.root); scene.add(hold);
  p.root.rotation.y = -Math.PI / 2;              // face the camera
  const paint = { name: 'YOUR GYM', color: '#7C2434' };

  const cur = { ry: -0.5, rx: 0.1, v: 0, z: 0, zv: 0, px: 0, py: 0 };
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, id: e.pointerId }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => { if (drag?.id === e.pointerId) { const d = (e.clientX - drag.x) * 0.01; drag.x = e.clientX; cur.ry += d; cur.v = d * 60; } });
  const drop = () => { drag = null; }; canvas.addEventListener('pointerup', drop); canvas.addEventListener('pointercancel', drop);

  st.onFrame((dt, t) => {
    if (still) { hold.rotation.set(0.12, -0.42, 0); return false; }
    if (!drag) {
      cur.ry += cur.v * dt; cur.v *= 1 - damp(1.6, dt);
      if (Math.abs(cur.v) < 1.2) {
        const base = Math.round(cur.ry / (Math.PI * 2)) * Math.PI * 2;
        cur.ry = lerp(cur.ry, base - 0.1 + Math.sin(t * 0.5) * 0.46, damp(1.9, dt));
      }
    }
    // a kick on every change, settling like a dropped plate
    cur.zv += (-cur.z * 130 - cur.zv * 9) * dt; cur.z += cur.zv * dt;
    hold.rotation.set(0.1 + Math.sin(t * 0.37) * 0.05 + cur.z * 0.5, cur.ry, Math.sin(t * 0.31) * 0.03 + cur.z);
    hold.scale.setScalar(1 + Math.abs(cur.z) * 0.12);
    return true;
  });
  st.onResize(({ w, h }) => {
    const portrait = tall();
    // stacked: the plate takes the room between the bar at the top and the words
    const room = portrait ? Math.max(170, topIn(canvas.parentElement.querySelector('.name__txt h2'), canvas.parentElement) - 56 - 30) : h;
    const share = portrait ? Math.min(0.5, (0.86 * w) / h, room / h) : Math.min(0.72, (0.46 * w) / h);
    const cx = portrait ? 0.5 : 0.71; const cy = portrait ? (56 + 14 + room / 2) / h : 0.51;
    camera.position.set(0, 0, 4 / share / 2 / Math.tan((26 * Math.PI) / 360) + 0.4); camera.lookAt(0, 0, 0);
    camera.setViewOffset(w, h, -(cx - 0.5) * w, -(cy - 0.5) * h, w, h);
  });
  await st.ready();
  return {
    set({ name, color }, kick) {
      paint.name = name; paint.color = color;
      const c = new Color(color); const pale = c.getHSL({}).l > 0.55;
      p.set({ top: name, color, ink: pale ? '#1b1213' : '#F6EBE7' });
      if (kick) cur.zv += 1.5;
      st.invalidate();
    },
    size, st,
  };
}
