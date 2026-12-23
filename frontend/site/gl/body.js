// The member app's own 3D body (public/assets/anatomy, built from Z-Anatomy),
// lit for this page. Drag to turn it, tap a muscle to name it.
import { MeshPhysicalMaterial, Color, Box3, Vector3, DirectionalLight, Raycaster, Vector2, Group, MathUtils } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { makeStage, studio, breathe } from './kit.js';
import { lerp, damp, tall, topIn } from '../util.js';

const FOV = 26;
const HOT = new Color('#E2525C');
const CLAY = new Color('#8F837C');
const FACING = { push: 0.35, pull: Math.PI - 0.4, legs: 0.5 };
// Each day is framed on what it trains: how close, and how far up the body.
// Upright there is room for all of it, so all of it is shown.
const FRAME = { push: [1.5, 0.215], pull: [1.5, 0.215], legs: [1.42, -0.185] };
const WHOLE = [1, 0];

export async function createBody(canvas, { still = false, onPick }) {
  const st = makeStage(canvas, { fov: FOV });
  const { scene, camera, renderer, size } = st;
  scene.environment = studio(renderer, { fill: 0.06, power: 1 });
  scene.environmentIntensity = 0.3;

  const draco = new DRACOLoader().setDecoderPath('/draco/');
  const [gltf, map] = await Promise.all([
    new GLTFLoader().setDRACOLoader(draco).loadAsync('/assets/anatomy/skos-body-v2.glb'),
    fetch('/assets/anatomy/skos-muscle-map.json').then((r) => r.json()),
  ]);
  draco.dispose();
  await breathe();
  // GLTFLoader drops the dot from "biceps.l", so try both spellings.
  const idOf = (n) => [n.replace(/\.[lr]$/i, ''), n.replace(/[._]?[lr]$/i, '')].find((x) => map[x]);

  const turn = new Group(); scene.add(turn);
  const box = new Box3().setFromObject(gltf.scene);
  const mid = box.getCenter(new Vector3()); const dim = box.getSize(new Vector3());
  gltf.scene.position.sub(mid); turn.add(gltf.scene);
  const parts = [];
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    const id = idOf(o.name || '');
    o.material = new MeshPhysicalMaterial({ color: CLAY.clone(), vertexColors: !!o.geometry.attributes.color, roughness: 0.5, metalness: 0, clearcoat: 0.22, clearcoatRoughness: 0.45, emissive: HOT.clone(), emissiveIntensity: 0 });
    parts.push({ o, m: o.material, group: id ? map[id].exerciseMuscleGroup : null, name: id ? map[id].displayName.replace(/\s*\(.*\)$/, '') : null, k: 0, to: 0 });
  });

  const lamp = (c, i, x, y, z) => { const l = new DirectionalLight(c, i); l.position.set(x, y, z); scene.add(l); };
  lamp(0xfff1ec, 1.9, -5, 4.5, 3.2);
  lamp(0xd5e4f4, 5.2, 5.5, 2.5, -3.6);
  lamp(0xff8d84, 4.2, -5.5, 0.5, -4.2);

  const cur = { ry: -1.4, v: 0, home: FACING.push, idle: !still, pulse: 0, zoom: FRAME.push[0], up: FRAME.push[1] };
  let frame = FRAME.push; let dist = 5;
  let drag = null; let moved = 0;
  canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, id: e.pointerId }; moved = 0; cur.idle = false; cur.home = null; canvas.setPointerCapture(e.pointerId); st.invalidate(); });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = e.clientX - drag.x; drag.x = e.clientX; moved += Math.abs(d);
    cur.ry += d * 0.0095; cur.v = d * 0.0095 * 60; st.invalidate();
  });
  const ray = new Raycaster(); const p2 = new Vector2();
  canvas.addEventListener('pointerup', (e) => {
    if (drag && moved < 7) {
      const r = canvas.getBoundingClientRect();
      p2.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(p2, camera);
      const hit = ray.intersectObjects(parts.map((p) => p.o), false)[0];
      const part = hit && parts.find((p) => p.o === hit.object);
      if (part?.group) { parts.forEach((p) => { p.to = p.group === part.group ? 1 : 0; }); cur.pulse = 1; onPick?.(part.name); }
    }
    drag = null; st.invalidate();
  });
  canvas.addEventListener('pointercancel', () => { drag = null; });

  st.onFrame((dt, t) => {
    if (!drag) {
      if (cur.home !== null) {
        const aim = cur.home + (cur.idle ? Math.sin(t * 0.45) * 0.42 : 0);
        cur.ry = still ? aim : lerp(cur.ry, aim, damp(2.6, dt));
      } else { cur.ry += cur.v * dt; cur.v *= 1 - damp(2.4, dt); }
    }
    turn.rotation.y = cur.ry;
    cur.pulse = Math.max(0, cur.pulse - dt * 1.5);
    let busy = false;
    for (const p of parts) {
      p.k = still ? p.to : lerp(p.k, p.to, damp(6, dt));
      if (Math.abs(p.k - p.to) > 0.004) busy = true;
      p.m.color.copy(CLAY).lerp(HOT, p.k * 0.92);
      p.m.emissiveIntensity = p.k * (0.16 + Math.sin(cur.pulse * Math.PI) * 0.5);
    }
    cur.zoom = still ? frame[0] : lerp(cur.zoom, frame[0], damp(2.8, dt));
    cur.up = still ? frame[1] : lerp(cur.up, frame[1], damp(2.8, dt));
    const y = cur.up * dim.y;
    camera.position.set(0, y + dim.y * 0.02, dist / cur.zoom + dim.z);
    camera.lookAt(0, y, 0);
    if (Math.abs(cur.zoom - frame[0]) + Math.abs(cur.up - frame[1]) > 0.002) busy = true;
    return cur.idle || busy || drag || Math.abs(cur.v) > 0.01 || cur.pulse > 0 || (cur.home !== null && Math.abs(cur.ry - cur.home) > 0.004);
  });
  let day = 'push';
  st.onResize(({ w, h }) => {
    const portrait = tall(); const sec = canvas.parentElement;
    const h2 = sec.querySelector('h2');
    const from = portrait ? topIn(h2, sec) + h2.offsetHeight + 14 : 0; const to = portrait ? topIn(sec.querySelector('.chips'), sec) - 14 : h;
    const share = portrait ? Math.max(0.3, (to - from) / h) : 0.86; const cx = portrait ? 0.5 : 0.71; const cy = portrait ? (from + to) / 2 / h : 0.5;
    frame = portrait ? WHOLE : FRAME[day];
    let d = dim.y / share / 2 / Math.tan(MathUtils.degToRad(FOV / 2));
    const wide = (d * Math.tan(MathUtils.degToRad(FOV / 2)) * 2 * w) / h;
    if (dim.x * 1.08 > wide) d *= (dim.x * 1.08) / wide;
    dist = d;
    camera.setViewOffset(w, h, -(cx - 0.5) * w, -(cy - 0.5) * h, w, h);
  });

  await st.ready();
  return {
    light(groups, next) {
      parts.forEach((p) => { p.to = groups.includes(p.group) ? 1 : 0; });
      cur.home = FACING[next]; day = next; frame = tall() ? WHOLE : FRAME[next]; cur.v = 0; cur.idle = !still; cur.pulse = 1;
      // the short way round
      while (cur.ry - cur.home > Math.PI) cur.ry -= Math.PI * 2;
      while (cur.ry - cur.home < -Math.PI) cur.ry += Math.PI * 2;
      st.invalidate();
    },
    st,
  };
}
