/**
 * The 3D rings. Lazy-loaded by FuelRings.jsx -- never import this file
 * statically, it pulls in three.js.
 *
 * Each ring is a torus whose shader discards everything past the ring's
 * progress, so filling a ring is a uniform change, not new geometry. The
 * end is capped with a small lit sphere so a ring reads as a rounded arc
 * rather than a sliced tube. Progress eases toward its target every frame,
 * which is what makes logging a meal visibly "pour" into the rings.
 */
import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import Stage from '../../design/three/Stage.jsx';
import { useRingColors } from './FuelRings.jsx';

const VERT = /* glsl */`
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    vUv = uv;
    vNormal = normalize(normalMatrix * normal);
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vView = mv.xyz;
    gl_Position = projectionMatrix * mv;
  }
`;

const FRAG = /* glsl */`
  uniform vec3 uColor;
  uniform float uProgress;
  uniform float uGhost;
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    // An empty ring draws nothing -- not even the seam column at u = 0.
    // Past the progress, up to the ghost: what the plate would add, paler.
    float reach = max(uProgress, uGhost);
    if (vUv.x > reach || reach < 0.002) discard;
    bool ahead = vUv.x > uProgress;
    vec3 n = normalize(vNormal);
    vec3 v = normalize(-vView);
    vec3 l = normalize(vec3(0.35, 0.9, 1.0));
    float diff = max(dot(n, l), 0.0);
    float spec = pow(max(dot(reflect(-l, n), v), 0.0), 28.0);
    float rim = pow(1.0 - max(dot(n, v), 0.0), 2.4);
    // A brighter leading edge: the eye reads which way the ring is filling.
    float head = ahead ? 0.0 : smoothstep(uProgress - 0.22, uProgress, vUv.x) * step(0.001, uProgress);
    vec3 col = uColor * (0.42 + 0.58 * diff) + vec3(spec * 0.45) + uColor * rim * 0.55 + uColor * head * 0.18;
    gl_FragColor = vec4(col, ahead ? 0.36 : 1.0);
    // three.js works in linear light; without this the rings came out darker
    // than the same colours on the bars beside them.
    #include <colorspace_fragment>
  }
`;

const RINGS = [
  { key: 'calories', radius: 1.6, tube: 0.152 },
  { key: 'protein', radius: 1.27, tube: 0.092 },
  { key: 'carbs', radius: 1.04, tube: 0.092 },
  { key: 'fat', radius: 0.81, tube: 0.092 },
];

function Ring({ radius, tube, color, trackColor, target, ghost }) {
  const mat = useMemo(() => new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    uniforms: { uColor: { value: new THREE.Color(color) }, uProgress: { value: 0 }, uGhost: { value: 0 } },
    side: THREE.DoubleSide,
    transparent: true,
  }), []); // eslint-disable-line react-hooks/exhaustive-deps
  const capMat = useMemo(() => new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    uniforms: { uColor: { value: new THREE.Color(color) }, uProgress: { value: 2 }, uGhost: { value: 0 } },
  }), []); // eslint-disable-line react-hooks/exhaustive-deps
  const geo = useMemo(() => new THREE.TorusGeometry(radius, tube, 20, 180), [radius, tube]);
  // The track sits just inside the filled tube, so the two never z-fight.
  const trackGeo = useMemo(() => new THREE.TorusGeometry(radius, tube * 0.9, 16, 120), [radius, tube]);
  const capGeo = useMemo(() => new THREE.SphereGeometry(tube, 20, 14), [tube]);
  const start = useRef();
  const head = useRef();
  const p = useRef(0);
  const g = useRef(0);

  useFrame((state, dt) => {
    mat.uniforms.uColor.value.set(color);
    capMat.uniforms.uColor.value.set(color);
    // Critically damped ease toward the target: no overshoot on a number
    // someone is reading as "how much is left".
    // A target that is not a finite number can never be reached, and would
    // keep this canvas drawing every frame: treat it as empty.
    const goal = Number.isFinite(target) ? target : 0;
    const ahead = Number.isFinite(ghost) && ghost > goal ? ghost : 0;
    const k = 1 - Math.exp(-Math.min(dt, 0.1) * 3.2);
    p.current += (goal - p.current) * k;
    // The ghost leaves from where the ring stands, not from twelve o'clock,
    // and goes at once when the plate is logged or cleared.
    g.current = ahead ? Math.max(g.current, p.current) + (ahead - Math.max(g.current, p.current)) * (k * 1.6) : 0;
    if (!Number.isFinite(p.current) || Math.abs(goal - p.current) < 0.0005) p.current = goal;
    if (Math.abs(ahead - g.current) < 0.0005) g.current = ahead;
    if (p.current !== goal || g.current !== ahead) state.invalidate(); // still filling: ask for the next frame
    mat.uniforms.uProgress.value = p.current;
    mat.uniforms.uGhost.value = g.current;
    const a = p.current * Math.PI * 2;
    const visible = p.current > 0.004;
    if (head.current) {
      head.current.visible = visible;
      head.current.position.set(Math.cos(a) * radius, Math.sin(a) * radius, 0);
    }
    if (start.current) start.current.visible = visible;
  });

  return (
    <group>
      <mesh geometry={trackGeo}>
        <meshBasicMaterial color={trackColor} transparent opacity={0.07} depthWrite={false} />
      </mesh>
      <mesh geometry={geo} material={mat} />
      <mesh ref={start} geometry={capGeo} material={capMat} position={[radius, 0, 0]} />
      <mesh ref={head} geometry={capGeo} material={capMat} />
    </group>
  );
}

/* How long the dial breathes after it appears or its numbers change, then
   it rests. It used to breathe forever, and with it the canvas rendered
   every frame for as long as Nutrition was open (see Stage's frameloop). */
const BREATHE_S = 2.4;

function Rings({ progress, ghost }) {
  const colors = useRingColors();
  const group = useRef();
  const since = useRef(null);
  const key = `${progress.calories}|${progress.protein}|${progress.carbs}|${progress.fat}`;
  const lastKey = useRef(key);
  // At rest nothing is drawn: a change has to ask for the first frame.
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => { invalidate(); });
  useFrame((state) => {
    const t = state.clock.getElapsedTime();
    if (since.current == null || lastKey.current !== key) { since.current = t; lastKey.current = key; }
    if (!group.current) return;
    // Tilted back like a dial seen from above, breathing slightly -- and
    // the breath fades out, so the scene comes to rest and stops drawing.
    const fade = Math.max(0, 1 - (t - since.current) / BREATHE_S);
    const amp = fade * fade;
    group.current.rotation.x = -0.32 + Math.sin(t * 0.6) * 0.035 * amp;
    group.current.rotation.y = Math.sin(t * 0.35) * 0.12 * amp;
    if (amp > 0) state.invalidate();
  });
  return (
    // Start at twelve o'clock and fill clockwise, like every ring people know.
    <group ref={group}>
      <group rotation={[0, 0, -Math.PI / 2]} scale={[-1, 1, 1]}>
        {RINGS.map((r) => (
          <Ring key={r.key} radius={r.radius} tube={r.tube} color={colors[r.key]} trackColor={colors.track} target={progress[r.key]} ghost={ghost[r.key]} />
        ))}
      </group>
    </group>
  );
}

export default function FuelRingsScene({ size, progress, ghost, fallback }) {
  return (
    <Stage className="absolute inset-0" style={{ width: size, height: size }} fallback={fallback} maxTier="medium"
           camera={{ position: [0, 0, 4.95], fov: 42 }} frameloop="demand">
      <Rings progress={progress} ghost={ghost} />
    </Stage>
  );
}
