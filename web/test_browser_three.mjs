#!/usr/bin/env node
// Browser E2E for the Three.js-compatible facade (web/three.js): renders a
// real scene through the gs3d wasm engine on headless Chromium + SwiftShader
// and asserts on actual framebuffer pixels — coverage the mock-engine suite
// (test_three_facade.mjs) and the headless bridge suite cannot give.
//
//   node web/test_browser_three.mjs [--chrome PATH] [--w=960] [--h=540]
//
// Requires ./build_web.sh --gs3d (web/gs3d/app.{js,wasm}) and a built
// web/three.js (npm run build:three). Browser automation is rustwright;
// set CHROME / RUSTWRIGHT_CHROMIUM / G3_CHROME if none is found.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'rustwright';

const webDir = fileURLToPath(new URL('.', import.meta.url));
const arg = (name, dflt) => {
  const hit = process.argv.find(a => a.startsWith(`--${name}=`));
  return hit ? hit.split('=')[1] : dflt;
};
const W = +arg('w', 480), H = +arg('h', 300);

for (const f of ['gs3d/app.js', 'gs3d/app.wasm', 'three.js']) {
  if (!existsSync(join(webDir, f))) {
    console.log(`browser facade E2E skipped (missing web/${f} — run ./build_web.sh --gs3d && npm run build:three)`);
    process.exit(0);
  }
}

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.wasm': 'application/wasm', '.json': 'application/json', '.map': 'application/json',
};

// The page under test, served at /__e2e. The collector mirrors what
// tools/browser.cjs injects for the sample tests: console errors, warnings
// and uncaught errors land in window.__rwLogs for the Node side to read.
const E2E_PAGE = `<!doctype html><meta charset="utf-8"><body style="margin:0">
<script>
window.__rwLogs = [];
(function () {
  var push = function (k, t) { window.__rwLogs.push(k + ': ' + t); };
  ['error', 'warning'].forEach(function (level) {
    var orig = console[level].bind(console);
    console[level] = function () {
      try { push(level, Array.prototype.map.call(arguments, String).join(' ')); } catch (e) {}
      return orig.apply(null, arguments);
    };
  });
  window.addEventListener('error', function (e) {
    push('pageerror', String((e.error && e.error.stack) || e.message || e));
  });
  window.addEventListener('unhandledrejection', function (e) {
    push('pageerror', String((e.reason && e.reason.stack) || e.reason));
  });
})();
</script>
<script type="module">
import * as THREE from '/three.js';
const out = { checks: [] };
const check = (name, ok, detail) => out.checks.push({ name, ok: !!ok, detail });
const BG = [0x11, 0x22, 0x33];
function readFrame(gl, w, h) {
  const px = new Uint8Array(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
  return px;
}
function stats(px, w, h) {
  let nonBg = 0, r = 0, g = 0, b = 0;
  for (let i = 0; i < px.length; i += 4) {
    const dr = Math.abs(px[i] - BG[0]), dg = Math.abs(px[i+1] - BG[1]), db = Math.abs(px[i+2] - BG[2]);
    if (dr + dg + db > 24) {
      nonBg++;
      r += px[i]; g += px[i+1]; b += px[i+2];
    }
  }
  const n = Math.max(1, nonBg);
  return { nonBg, frac: nonBg / (w * h), mr: r / n, mg: g / n, mb: b / n };
}
try {
  const canvas = document.createElement('canvas');
  document.body.appendChild(canvas);
  const renderer = new THREE.WebGLRenderer({ canvas });
  renderer.setSize(${W}, ${H}, false);
  renderer.setClearColor(0x112233, 1);
  await renderer.init();
  check('engine init', !!renderer._engine, 'wasm engine started on webgl2 canvas');

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, ${W} / ${H}, 0.1, 100);
  camera.position.set(0, 0, 4);
  scene.add(new THREE.AmbientLight(0xffffff, 0.5));
  const sun = new THREE.DirectionalLight(0xffffff, 1.5);
  sun.position.set(3, 5, 4);
  scene.add(sun);
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(1.6, 1.6, 1.6),
    new THREE.MeshStandardMaterial({ color: 0xff5533, roughness: 0.5, metalness: 0.1 }));
  scene.add(mesh);

  renderer.render(scene, camera);
  const gl = renderer.getContext();
  const frame1 = stats(readFrame(gl, ${W}, ${H}), ${W}, ${H});
  check('geometry covers >2% of frame', frame1.frac > 0.02, JSON.stringify(frame1));
  check('lit pixels are red-dominant', frame1.mr > frame1.mb + 20, JSON.stringify(frame1));
  check('no GL error after render', gl.getError() === gl.NO_ERROR);
  check('mesh is bound to an engine node', Number.isInteger(THREE.engineNodeIndex(mesh)) &&
    THREE.engineNodeIndex(mesh) >= 0, String(THREE.engineNodeIndex(mesh)));

  // Move the mesh and re-render: the sync path must update the draw.
  mesh.position.x = 1.2;
  renderer.render(scene, camera);
  const frame2 = stats(readFrame(gl, ${W}, ${H}), ${W}, ${H});
  check('moving the mesh changes the frame', frame2.mr !== frame1.mr || frame2.frac !== frame1.frac,
    JSON.stringify({ a: frame1.frac, b: frame2.frac }));

  // Unlit material + fog path smoke check.
  scene.fog = new THREE.Fog(0x112233, 5, 20);
  mesh.material = new THREE.MeshBasicMaterial({ color: 0x33ff66 });
  mesh.position.set(0, 0, 0);
  renderer.render(scene, camera);
  const frame3 = stats(readFrame(gl, ${W}, ${H}), ${W}, ${H});
  check('basic material renders green channel', frame3.mg > frame3.mr, JSON.stringify(frame3));

  out.passed = out.checks.every(c => c.ok);
  window.__e2e = out;
} catch (error) {
  out.passed = false;
  out.error = String((error && error.stack) || error);
  window.__e2e = out;
}
</script></body>`;

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/__e2e') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(E2E_PAGE);
    return;
  }
  const rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
  const file = join(webDir, rel);
  if (!file.startsWith(webDir) || !existsSync(file)) {
    res.writeHead(404); res.end('not found'); return;
  }
  const type = MIME[extname(file)] || 'application/octet-stream';
  res.writeHead(200, { 'content-type': type });
  res.end(await readFile(file));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const exe = arg('chrome', process.env.G3_CHROME || process.env.CHROME || process.env.RUSTWRIGHT_CHROMIUM || '');
async function findChrome() {
  if (exe) return exe;
  const found = await chromium.executablePath().catch(() => '');
  if (found) return found;
  for (const c of ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) {
    if (existsSync(c)) return c;
  }
  return '';
}
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    executablePath: (await findChrome()) || undefined,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist', '--enable-webgl', `--window-size=${W},${H}`],
  });
  const page = await browser.newPage();
  page.setDefaultTimeout?.(120000);
  await page.goto(`http://127.0.0.1:${port}/__e2e`);
  const deadline = Date.now() + 120000;
  let result = null;
  while (Date.now() < deadline) {
    result = await page.evaluate('window.__e2e || null').catch(() => null);
    if (result) break;
    await delay(250);
  }
  assert.ok(result, 'page never reported __e2e (timeout or crash)');
  const logs = (await page.evaluate('window.__rwLogs || []').catch(() => []))
    .filter(l => !l.startsWith('warning'));
  for (const c of result.checks || []) {
    console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}${c.detail ? ` — ${c.detail}` : ''}`);
  }
  if (result.error) console.log('page error:', result.error);
  if (logs.length) console.log('console:\n' + logs.slice(0, 20).join('\n'));
  assert.ok(result.passed, 'facade browser E2E failed');
  assert.equal(logs.length, 0, 'console/page errors during render');
  console.log('three.js facade browser E2E passed');
} finally {
  await browser?.close();
  server.close();
}
