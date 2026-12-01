import './index.css';
import * as THREE from 'goose3d/three';
import { buildCharacter, JOINT_NAMES } from './character';
import { CLIPS } from './clips';
import { sampleClip, type Clip, type ClipPose, type Vec3 } from './animation';
import { createPhysicsSandbox, type PhysicsSandbox, type SpawnKind } from './physics';
import { ensureAudio, isMuted, playImpact, playStep, setMuted } from './sound';

const root = document.querySelector<HTMLDivElement>('#root');
if (!root) throw new Error('Missing #root app mount');

const clipButtons = CLIPS.map(
  (clip, index) => `<button type="button" class="clip-btn" data-clip="${index}" aria-pressed="${index === 0}">
    <span class="clip-index">${String(index + 1).padStart(2, '0')}</span>
    <span class="clip-name">${clip.name}</span>
    <span class="clip-duration">${clip.duration.toFixed(1)}s</span>
  </button>`,
).join('');

root.innerHTML = `
  <main class="workspace">
    <header class="topbar">
      <a class="brand" href="#"><span class="brand-mark">g</span> Goose 3D <span class="slash">/</span> Animation Lab</a>
      <span class="mode"><i></i> Procedural clips · goose3d/three</span>
    </header>
    <section class="hero">
      <div class="eyebrow">CODE-FIRST · KEYFRAME CLIPS</div>
      <h1>Choreograph it in source.<br><span>Watch it move in 3D.</span></h1>
      <p class="intro">A small animation sample for the Goose 3D TypeScript facade. Clips are plain typed keyframe data — pick one, scrub the timeline, or edit <code>src/clips.ts</code> and see the change live.</p>
    </section>
    <section class="studio" aria-label="3D animation studio">
      <aside class="editor">
        <div class="section-title"><span>01</span> Clips <code>src/clips.ts</code></div>
        <div class="clip-list" role="group" aria-label="Animation clips">${clipButtons}</div>
        <div class="section-title transport-title"><span>02</span> Transport</div>
        <div class="transport">
          <button id="play-pause" class="play" type="button" aria-label="Pause"><span id="play-icon">❚❚</span></button>
          <input id="scrub" type="range" min="0" max="1000" value="0" aria-label="Scrub timeline">
          <output id="time-readout">0.00 / 2.4s</output>
        </div>
        <div class="transport-row">
          <label class="field speed-field">Speed
            <select id="speed">
              <option value="0.25">0.25×</option>
              <option value="0.5">0.5×</option>
              <option value="1" selected>1×</option>
              <option value="1.5">1.5×</option>
              <option value="2">2×</option>
            </select>
          </label>
          <label class="loop-field"><input id="loop" type="checkbox" checked> Loop</label>
        </div>
        <div class="section-title probe-title"><span>03</span> Joint probe</div>
        <div class="probe">
          <select id="joint" aria-label="Joint to inspect"></select>
          <output id="joint-values" class="joint-values">—</output>
        </div>
        <div class="spec-note"><span class="code-dot"></span><code>sampleClip(clip, t)</code><span>· euler ° · pos Δ</span></div>
        <div class="section-title sandbox-title"><span>04</span> Sandbox <code>goose3d/physics</code></div>
        <div class="sandbox">
          <div class="sandbox-row" role="group" aria-label="Spawn physics bodies">
            <button type="button" data-spawn="ball">Sphere</button>
            <button type="button" data-spawn="box">Box</button>
            <button type="button" data-spawn="capsule">Capsule</button>
            <button type="button" id="spinner-toggle" aria-pressed="true">Spinner</button>
            <button type="button" id="sound-toggle" aria-pressed="false">Sound</button>
            <button type="button" id="phys-clear">Clear</button>
          </div>
          <div class="sandbox-count"><span id="phys-count">0</span> bodies · click the floor to drop</div>
        </div>
        <div id="status" class="status" role="status" aria-live="polite"></div>
      </aside>
      <div class="preview-wrap">
        <div class="preview-head"><span><i></i> LIVE PREVIEW</span><span>DRAG TO ORBIT · SCROLL TO ZOOM</span></div>
        <canvas id="preview" aria-label="Interactive 3D animation preview"></canvas>
        <div class="preview-foot"><span id="clip-label">IDLE</span><span id="scene-stats">12 JOINTS · 0 KEYS · 0 TRIANGLES</span></div>
        <div class="grid-glow"></div>
      </div>
    </section>
    <footer><span>Plain TypeScript keyframes → goose3d/three transforms</span><a href="https://github.com/aardappel/goose">Built for Goose 3D <span>↗</span></a></footer>
  </main>`;

const $ = <T extends HTMLElement>(selector: string): T => {
  const element = root!.querySelector<T>(selector);
  if (!element) throw new Error(`Missing UI element: ${selector}`);
  return element;
};

const canvas = $<HTMLCanvasElement>('#preview');
const status = $<HTMLDivElement>('#status');
const scrub = $<HTMLInputElement>('#scrub');
const timeReadout = $<HTMLOutputElement>('#time-readout');
const playButton = $<HTMLButtonElement>('#play-pause');
const playIcon = $<HTMLSpanElement>('#play-icon');
const speedSelect = $<HTMLSelectElement>('#speed');
const loopToggle = $<HTMLInputElement>('#loop');
const jointSelect = $<HTMLSelectElement>('#joint');
const jointValues = $<HTMLOutputElement>('#joint-values');
const clipLabel = $<HTMLSpanElement>('#clip-label');
const sceneStats = $<HTMLSpanElement>('#scene-stats');
const physCount = $<HTMLSpanElement>('#phys-count');
const spinnerToggle = $<HTMLButtonElement>('#spinner-toggle');

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0c0f15);
const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100);
camera.position.set(2.6, 1.5, 3.1);

scene.add(new THREE.HemisphereLight(0xcbd8ff, 0x263247, 2.0));
const keyLight = new THREE.DirectionalLight(0xffe2bd, 3.0);
keyLight.position.set(-3, 5, 6);
scene.add(keyLight);
const rimLight = new THREE.DirectionalLight(0x8ca6ff, 1.4);
rimLight.position.set(3, 2, -4);
scene.add(rimLight);

const ringMat = new THREE.MeshStandardMaterial({ color: 0x1b2740, roughness: 0.6, metalness: 0.3, emissive: 0x2a3d66, emissiveIntensity: 0.5 });
const ring = new THREE.Mesh(new THREE.TorusGeometry(1.6, 0.012, 8, 96), ringMat);
ring.rotation.x = Math.PI / 2;
scene.add(ring);

const rig = buildCharacter();
scene.add(rig.root);
const DEG = Math.PI / 180;

let clip: Clip = CLIPS[0];
let time = 0;
let prevAnimTime = -1;
let playing = true;
let speed = 1;
let loop = true;
let lastNow = 0;
let pose: ClipPose = {};
let sandbox: PhysicsSandbox | null = null;

function updatePhysCount(): void {
  physCount.textContent = String(sandbox?.bodyCount ?? 0);
}

const jointSelectOptions = JOINT_NAMES.map(name => `<option value="${name}">${name}</option>`).join('');
jointSelect.innerHTML = jointSelectOptions;

function applyPose(poseNow: ClipPose): void {
  for (const name of JOINT_NAMES) {
    const joint = rig.joints[name];
    if (!joint) continue;
    const channel = poseNow[name];
    const base = rig.bases[name];
    const p = channel?.position;
    joint.position.set(base[0] + (p?.[0] ?? 0), base[1] + (p?.[1] ?? 0), base[2] + (p?.[2] ?? 0));
    const r = channel?.rotation;
    joint.rotation.set((r?.[0] ?? 0) * DEG, (r?.[1] ?? 0) * DEG, (r?.[2] ?? 0) * DEG);
    const s = channel?.scale;
    joint.scale.set(s?.[0] ?? 1, s?.[1] ?? 1, s?.[2] ?? 1);
  }
}

function keyCount(c: Clip): number {
  let n = 0;
  for (const track of Object.values(c.tracks)) {
    n += (track.position?.length ?? 0) + (track.rotation?.length ?? 0) + (track.scale?.length ?? 0);
  }
  return n;
}

let triangleCount = 0;
rig.root.traverse(object => {
  const mesh = object as THREE.Mesh;
  if (mesh.isMesh && mesh.geometry?.index) triangleCount += mesh.geometry.index.count / 3;
});

function selectClip(index: number, resetTime = true): void {
  clip = CLIPS[index];
  if (resetTime) time = 0;
  for (const button of root!.querySelectorAll<HTMLButtonElement>('.clip-btn')) {
    button.setAttribute('aria-pressed', String(Number(button.dataset.clip) === index));
  }
  clipLabel.textContent = clip.name.toUpperCase();
  prevAnimTime = -1;
  sceneStats.textContent = `${JOINT_NAMES.length} JOINTS · ${keyCount(clip)} KEYS · ${Math.round(triangleCount)} TRIANGLES`;
}

for (const button of root!.querySelectorAll<HTMLButtonElement>('.clip-btn')) {
  button.addEventListener('click', () => selectClip(Number(button.dataset.clip)));
}

playButton.addEventListener('click', () => {
  playing = !playing;
  playIcon.textContent = playing ? '❚❚' : '▶';
  playButton.setAttribute('aria-label', playing ? 'Pause' : 'Play');
});
scrub.addEventListener('input', () => {
  time = (Number(scrub.value) / 1000) * clip.duration;
});
speedSelect.addEventListener('change', () => { speed = Number(speedSelect.value); });
loopToggle.addEventListener('change', () => { loop = loopToggle.checked; });

for (const button of root!.querySelectorAll<HTMLButtonElement>('[data-spawn]')) {
  button.addEventListener('click', () => {
    sandbox?.spawn(button.dataset.spawn as SpawnKind);
    updatePhysCount();
  });
}
spinnerToggle.addEventListener('click', () => {
  const on = spinnerToggle.getAttribute('aria-pressed') !== 'true';
  spinnerToggle.setAttribute('aria-pressed', String(on));
  sandbox?.setSpinner(on);
});
const soundToggle = $<HTMLButtonElement>('#sound-toggle');
soundToggle.addEventListener('click', () => {
  ensureAudio();
  const on = soundToggle.getAttribute('aria-pressed') !== 'true';
  setMuted(!on);
  soundToggle.setAttribute('aria-pressed', String(on));
});
// AudioContext needs a user gesture; warm it up on the first interaction.
window.addEventListener('pointerdown', ensureAudio, { once: true });
$<HTMLButtonElement>('#phys-clear').addEventListener('click', () => {
  sandbox?.clear();
  updatePhysCount();
});

// Footstep events keyed by clip: phase is the normalized point in the clip
// where a foot lands; pan follows the stepping foot (character faces +Z).
const FOOTSTEP_EVENTS: Record<string, { phase: number; pan: number; gain: number; thud?: boolean }[]> = {
  Walk: [
    { phase: 0.45 / 1.6, pan: -0.45, gain: 1 },
    { phase: 1.25 / 1.6, pan: 0.45, gain: 1 },
  ],
  Jump: [{ phase: 0.85 / 1.4, pan: 0, gain: 0.9, thud: true }],
};

function fireFootsteps(now: number): void {
  const events = FOOTSTEP_EVENTS[clip.name];
  if (!events || !playing || isMuted()) {
    prevAnimTime = now;
    return;
  }
  const dur = clip.duration;
  let from = prevAnimTime < 0 ? -1 : prevAnimTime;
  if (now < from) from = -1; // loop wrap
  if (now - from > dur) from = now; // scrub: don't replay missed steps
  for (const ev of events) {
    let t = ev.phase * dur + dur * Math.ceil((from - ev.phase * dur) / dur - 1e-9);
    while (t <= from) t += dur;
    if (t >= 0 && t <= now) {
      if (ev.thud) playImpact(ev.gain * 0.5, ev.pan);
      else playStep(ev.pan, ev.gain);
    }
  }
  prevAnimTime = now;
}

function updateProbe(): void {
  const name = jointSelect.value as (typeof JOINT_NAMES)[number];
  const joint = rig.joints[name];
  const base = rig.bases[name];
  const p: Vec3 = [joint.position.x - base[0], joint.position.y - base[1], joint.position.z - base[2]];
  const r: Vec3 = [joint.rotation.x / DEG, joint.rotation.y / DEG, joint.rotation.z / DEG];
  const f = (v: number) => v.toFixed(1).padStart(6);
  jointValues.textContent = `pos Δ (${f(p[0])}, ${f(p[1])}, ${f(p[2])})  rot° (${f(r[0])}, ${f(r[1])}, ${f(r[2])})`;
}

function render(now: number): void {
  const dt = lastNow ? Math.min(0.1, (now - lastNow) / 1000) : 0;
  lastNow = now;
  if (playing) {
    time += dt * speed;
    if (loop) {
      time %= clip.duration;
    } else if (time >= clip.duration) {
      time = clip.duration;
      playing = false;
      playIcon.textContent = '▶';
      playButton.setAttribute('aria-label', 'Play');
    }
  }
  pose = sampleClip(clip, time, loop);
  applyPose(pose);
  fireFootsteps(time);
  sandbox?.step();
  updatePhysCount();
  scrub.value = String(Math.round((time / clip.duration) * 1000));
  timeReadout.textContent = `${time.toFixed(2)} / ${clip.duration.toFixed(1)}s`;
  updateProbe();
  ring.rotation.z = now * 0.0002;
  controls.update();
  renderer.render(scene, camera);
}

function resizeCanvas(): void {
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(1, rect.width);
  const height = Math.max(1, rect.height);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer.setSize(width, height, false);
}

const renderer = new THREE.WebGPURenderer({ canvas, alpha: false, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
const controls = new THREE.OrbitControls(camera, canvas);
controls.target.set(0, 1.0, 0);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.minDistance = 1.2;
controls.maxDistance = 9;
controls.minPolarAngle = 0.15;
controls.maxPolarAngle = Math.PI * 0.55;

// Click (not drag) on the canvas raycasts into the physics world and drops
// a sphere on the hit surface.
const pickRaycaster = new THREE.Raycaster();
let downX = 0;
let downY = 0;
let downId = -1;
canvas.addEventListener('pointerdown', event => {
  downX = event.clientX;
  downY = event.clientY;
  downId = event.pointerId;
});
canvas.addEventListener('pointerup', event => {
  if (!sandbox || event.pointerId !== downId) return;
  if (Math.hypot(event.clientX - downX, event.clientY - downY) > 6) return;
  const rect = canvas.getBoundingClientRect();
  const ndc = new THREE.Vector2(
    ((event.clientX - rect.left) / rect.width) * 2 - 1,
    -((event.clientY - rect.top) / rect.height) * 2 + 1,
  );
  pickRaycaster.setFromCamera(ndc, camera);
  const o = pickRaycaster.ray.origin;
  const d = pickRaycaster.ray.direction;
  if (sandbox.pickDrop([o.x, o.y, o.z], [d.x, d.y, d.z])) updatePhysCount();
});

selectClip(0);

async function startRenderer(): Promise<void> {
  try {
    const engine = await renderer.init();
    sandbox = createPhysicsSandbox(scene, engine, {
      onImpact: (strength, point) => {
        if (isMuted()) return;
        playImpact(strength, Math.max(-1, Math.min(1, point[0] / 6)));
      },
    });
    resizeCanvas();
    new ResizeObserver(resizeCanvas).observe(canvas);
    const backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'WebGPU' : 'WebGL2';
    status.textContent = `Ready · ${JOINT_NAMES.length} joints · ${CLIPS.length} clips · ${keyCount(CLIPS[0])}–${Math.max(...CLIPS.map(keyCount))} keys · ${Math.round(triangleCount)} triangles · ${backend}`;
    renderer.setAnimationLoop(render);
  } catch (error) {
    console.error('Could not start the Goose 3D renderer:', error);
    status.textContent = 'Could not initialize the renderer. Check browser WebGL2 support.';
  }
}

void startRenderer();
