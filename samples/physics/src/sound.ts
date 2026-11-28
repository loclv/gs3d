// Web Audio bridge for the physics sandbox: plays the downloaded step.wav
// sample (public/step.wav) as a scuff layer plus a procedural thud whose
// pitch/decay follow impact strength — a small JS-side counterpart to the
// g3.sound neural voices.

let ctx: AudioContext | null = null;
let stepBuffer: AudioBuffer | null = null;
let noiseBuffer: AudioBuffer | null = null;
let muted = true;
let loading: Promise<void> | null = null;

function audioContext(): AudioContext | null {
  if (typeof AudioContext === 'undefined') return null;
  if (!ctx) ctx = new AudioContext();
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}

// Browsers require a user gesture before audio can start; call this from a
// pointer/key handler.
export function ensureAudio(): void {
  const ac = audioContext();
  if (!ac) return;
  loading ??= fetch('step.wav')
    .then(res => (res.ok ? res.arrayBuffer() : Promise.reject(new Error(String(res.status)))))
    .then(data => ac.decodeAudioData(data))
    .then(buf => { stepBuffer = buf; })
    .catch(() => { stepBuffer = null; });
}

export function setMuted(on: boolean): void {
  muted = on;
}

export function isMuted(): boolean {
  return muted;
}

function panNode(ac: AudioContext, pan: number): StereoPannerNode {
  const p = ac.createStereoPanner();
  p.pan.value = Math.max(-1, Math.min(1, pan));
  return p;
}

// Short banded-noise burst used as the "scuff" half of an impact.
function playScuff(ac: AudioContext, out: AudioNode, gain: number, pan: number, rate: number): void {
  if (!stepBuffer) return;
  const src = ac.createBufferSource();
  src.buffer = stepBuffer;
  src.playbackRate.value = rate * (0.9 + Math.random() * 0.2);
  const g = ac.createGain();
  g.gain.value = gain * 0.5;
  const p = panNode(ac, pan);
  src.connect(g).connect(p).connect(out);
  src.start();
}

// A single footstep: the downloaded recording, slight rate/pan variation.
export function playStep(pan = 0, gain = 1): void {
  const ac = audioContext();
  if (!ac || muted || !stepBuffer) return;
  const src = ac.createBufferSource();
  src.buffer = stepBuffer;
  src.playbackRate.value = 0.95 + Math.random() * 0.1;
  const g = ac.createGain();
  g.gain.value = 0.85 * gain;
  const p = panNode(ac, pan);
  src.connect(g).connect(p).connect(ac.destination);
  src.start();
}

// Procedural thud: pitch-dropping sine + noise click, decay scaled by strength.
export function playImpact(strength: number, pan = 0): void {
  const ac = audioContext();
  if (!ac || muted) return;
  const s = Math.max(0, Math.min(1, strength));
  const t = ac.currentTime;
  const out = ac.destination;

  const osc = ac.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(110 - 50 * s, t);
  osc.frequency.exponentialRampToValueAtTime(38, t + 0.09 + 0.05 * s);
  const og = ac.createGain();
  og.gain.setValueAtTime(0.9 * s + 0.05, t);
  og.gain.exponentialRampToValueAtTime(0.001, t + 0.16 + 0.12 * s);
  const op = panNode(ac, pan);
  osc.connect(og).connect(op).connect(out);
  osc.start(t);
  osc.stop(t + 0.35);

  if (!noiseBuffer) {
    const len = Math.floor(ac.sampleRate * 0.05);
    noiseBuffer = ac.createBuffer(1, len, ac.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
  }
  const click = ac.createBufferSource();
  click.buffer = noiseBuffer;
  const cg = ac.createGain();
  cg.gain.value = 0.5 * s;
  const cp = panNode(ac, pan);
  click.connect(cg).connect(cp).connect(out);
  click.start(t);

  playScuff(ac, out, s, pan, 0.55 + 0.25 * s);
}
