import createGoose3D from './app.js';
import { fitToDisplay, syncEnginePixelRatio } from '../canvas.js';
import { attachInput } from '../input.js';

const canvas = document.getElementById('canvas');
const message = document.getElementById('message');
const stats = document.getElementById('stats');
let engine;
let previous = 0;

window.gooseError = text => { message.textContent = text; message.classList.remove('hidden'); };
window.gooseSurfaceFailed = () => window.gooseError('WebGL2 could not be started.');

async function start() {
  try {
    if (!document.createElement('canvas').getContext('webgl2')) throw new Error('This demo needs WebGL2.');
    engine = await createGoose3D();
    window.__engine = engine;
    const size = fitToDisplay(canvas);
    if (!engine._g3_host_start(size.width, size.height)) throw new Error('The engine could not start.');
    attachInput(canvas, engine);
    window.addEventListener('resize', () => {
      const size = fitToDisplay(canvas);
      engine._g3_input_resize(size.width, size.height);
    });
    message.classList.add('hidden');
    requestAnimationFrame(frame);
  } catch (error) { window.gooseError(error.message); }
}

function frame(now) {
  const dt = previous ? Math.min((now - previous) / 1000, 0.1) : 1 / 60;
  previous = now;
  syncEnginePixelRatio(engine, canvas);
  engine._g3_app_frame(dt);
  const scale = engine._anime_timescale().toFixed(2);
  const paused = engine._anime_paused();
  const shadows = engine._anime_shadows();
  const ratio = engine._anime_pixel_ratio().toFixed(2);
  stats.innerHTML = `time scale <b>${scale}×</b>` +
    (paused ? ' · <span class="off">PAUSED</span>' : '') +
    ` · pixel ratio ${ratio} · shadows <span class="${shadows ? 'on' : 'off'}">${shadows ? 'on' : 'off'}</span>`;
  requestAnimationFrame(frame);
}
start();
