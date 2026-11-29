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
  // renderer.info.render mirrors the engine's per-frame stats.
  check('renderer.info.render reports draws and triangles',
    renderer.info.render.calls > 0 && renderer.info.render.triangles > 0 &&
    renderer.info.render.frame >= 1,
    JSON.stringify(renderer.info.render));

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

  // --- shadows: the shadow map must change what reaches the framebuffer ---
  mesh.material = new THREE.MeshStandardMaterial({ color: 0xff5533, roughness: 0.5, metalness: 0.1 });
  mesh.position.set(0, 0, 0);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(14, 14),
    new THREE.MeshStandardMaterial({ color: 0xdddddd, roughness: 0.95 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -1.4;
  floor.receiveShadow = true;
  scene.add(floor);
  mesh.castShadow = true;
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6, near: 0.5, far: 30 });
  renderer.shadowMap.enabled = false;
  renderer.render(scene, camera);
  const noShadowPx = readFrame(gl, ${W}, ${H});
  renderer.shadowMap.enabled = true;
  renderer.render(scene, camera);
  const shadowPx = readFrame(gl, ${W}, ${H});
  {
    let diff = 0;
    for (let i = 0; i < noShadowPx.length; i += 4) {
      if (Math.abs(noShadowPx[i] - shadowPx[i]) + Math.abs(noShadowPx[i+1] - shadowPx[i+1]) +
          Math.abs(noShadowPx[i+2] - shadowPx[i+2]) > 12) diff++;
    }
    check('shadow map changes the frame', diff > 50, diff + ' px differ');
    check('no GL error with shadows', gl.getError() === gl.NO_ERROR);
  }

  // --- point light shadows: castShadow on a PointLight must reach the cube-map path ---
  {
    const lamp = new THREE.PointLight(0xffffff, 30, 0, 2);
    lamp.position.set(0, 4, 1);
    lamp.castShadow = true;
    lamp.shadow.mapSize.set(512, 512);
    scene.add(lamp);
    renderer.render(scene, camera);
    const ptShadowPx = readFrame(gl, ${W}, ${H});
    lamp.castShadow = false;
    renderer.render(scene, camera);
    const ptNoShadowPx = readFrame(gl, ${W}, ${H});
    let diff = 0;
    for (let i = 0; i < ptShadowPx.length; i += 4) {
      if (Math.abs(ptShadowPx[i] - ptNoShadowPx[i]) + Math.abs(ptShadowPx[i+1] - ptNoShadowPx[i+1]) +
          Math.abs(ptShadowPx[i+2] - ptNoShadowPx[i+2]) > 12) diff++;
    }
    check('point light shadow changes the frame', diff > 20, diff + ' px differ');
    lamp.castShadow = true;
    scene.remove(lamp);
    check('no GL error with point shadow', gl.getError() === gl.NO_ERROR);
  }

  // --- textures: a DataTexture must reach the shader ---
  {
    const td = new Uint8Array(8 * 8 * 4);
    for (let i = 0; i < 64; i++) td.set([255, 0, 0, 255], i * 4); // solid red
    const tex = new THREE.DataTexture(td, 8, 8);
    tex.needsUpdate = true;
    mesh.material = new THREE.MeshBasicMaterial({ map: tex });
    renderer.render(scene, camera);
    const tp = readFrame(gl, ${W}, ${H});
    // White material × red map must come out red — proves the texture upload
    // and sampling path, not just the material colour.
    const cx = Math.floor(${W} / 2), cy = Math.floor(${H} / 2);
    const o = (cy * ${W} + cx) * 4;
    const isTexel = tp[o] > 150 && tp[o+1] < 100 && tp[o+2] < 100;
    check('data texture reaches the fragment shader', isTexel,
      'centre px rgb=' + [tp[o], tp[o+1], tp[o+2]].join(','));
  }

  // --- render targets: offscreen render + ABI read-back (GL-only path) ---
  {
    const rt = new THREE.WebGLRenderTarget(64, 64);
    renderer.setRenderTarget(rt);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    const eng = renderer._engine;
    const rw = 64, rh = 64;
    const pxPtr = eng._malloc(rw * rh * 4), hdr = eng._malloc(16);
    const dv = new DataView(eng.HEAPU8.buffer);
    dv.setUint32(hdr, pxPtr, true); dv.setBigUint64(hdr + 4, BigInt(rw * rh * 4), true);
    const readOk = eng._g3_asset_render_target_read(rt._rtId, 0, 0, rw, rh, hdr);
    let lit = 0;
    if (readOk) {
      const px = new Uint8Array(eng.HEAPU8.buffer, pxPtr, rw * rh * 4);
      for (let i = 0; i < px.length; i += 4)
        if (px[i] + px[i+1] + px[i+2] > 30) lit++;
    }
    eng._free(pxPtr); eng._free(hdr);
    check('render target read-back returns pixels', readOk && lit > 100,
      'lit=' + lit);
    rt.dispose();
    // Canvas rendering still works after the target round-trip.
    renderer.render(scene, camera);
    check('no GL error after render target', gl.getError() === gl.NO_ERROR);
  }

  // --- InstancedMesh: five boxes in a row must spread across the frame ---
  {
    const im = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.4, 0.4, 0.4),
      new THREE.MeshBasicMaterial({ color: 0x2288ff }), 5);
    const m4 = new THREE.Matrix4();
    for (let i = 0; i < 5; i++) {
      m4.makeTranslation(-1.6 + i * 0.8, -0.5, 0);
      im.setMatrixAt(i, m4);
    }
    im.instanceMatrix.needsUpdate = true;
    scene.add(im);
    renderer.render(scene, camera);
    const ipx = readFrame(gl, ${W}, ${H});
    // Instances are unlit blue (0x2288ff); the floor and other meshes are
    // not, so count blue-dominant pixels per region.
    const litAt = ([x0, x1]) => {
      let n = 0;
      for (let y = 0; y < ${H}; y++) for (let x = Math.floor(${W} * x0); x < ${W} * x1; x++) {
        const o = (y * ${W} + x) * 4;
        if (ipx[o+2] > 140 && ipx[o+2] > ipx[o] + 40 && ipx[o+2] > ipx[o+1] + 20) n++;
      }
      return n;
    };
    check('instanced mesh spreads blue instances across the frame',
      litAt([0.15, 0.4]) > 50 && litAt([0.6, 0.85]) > 50,
      'L=' + litAt([0.15, 0.4]) + ' R=' + litAt([0.6, 0.85]));
  }

  // --- orthographic camera renders the same scene ---
  {
    const oc = new THREE.OrthographicCamera(-3, 3, 2, -2, 0.1, 50);
    oc.position.set(0, 0, 6);
    renderer.render(scene, oc);
    const opx = readFrame(gl, ${W}, ${H});
    let lit = 0;
    for (let i = 0; i < opx.length; i += 4)
      if (opx[i] + opx[i+1] + opx[i+2] > 90) lit++;
    check('orthographic camera renders', lit > 500, lit + ' lit px');
  }

  // --- tone mapping changes the output encoding ---
  {
    mesh.material = new THREE.MeshStandardMaterial({ color: 0xff8844, roughness: 0.6 });
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.render(scene, camera);
    const tmA = readFrame(gl, ${W}, ${H});
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.render(scene, camera);
    const tmB = readFrame(gl, ${W}, ${H});
    let diff = 0;
    for (let i = 0; i < tmA.length; i += 4)
      if (Math.abs(tmA[i] - tmB[i]) + Math.abs(tmA[i+1] - tmB[i+1]) + Math.abs(tmA[i+2] - tmB[i+2]) > 12) diff++;
    check('ACES tone mapping changes the frame', diff > 50, diff + ' px differ');
    renderer.toneMapping = THREE.NoToneMapping;
  }

  // --- animation loop drives RAF callbacks ---
  {
    let frames = 0;
    renderer.setAnimationLoop(() => { frames++; renderer.render(scene, camera); });
    await new Promise(r => setTimeout(r, 350));
    renderer.setAnimationLoop(null);
    check('setAnimationLoop ticks via RAF', frames > 3, frames + ' frames');
  }

  // --- device pixel ratio scales the drawing buffer ---
  {
    renderer.setPixelRatio(2);
    renderer.setSize(120, 75, false);
    check('pixelRatio 2 doubles the buffer', canvas.width === 240 && canvas.height === 150,
      canvas.width + 'x' + canvas.height);
    renderer.setPixelRatio(1);
    renderer.setSize(${W}, ${H}, false);
  }

  // --- resize + dispose ---
  renderer.setSize(240, 150, false);
  renderer.render(scene, camera);
  {
    const small = readFrame(gl, 240, 150);
    let lit = 0;
    for (let i = 0; i < small.length; i += 4)
      if (small[i] + small[i+1] + small[i+2] > 60) lit++;
    check('resized render still draws', lit > 200, lit + ' lit px');
  }
  renderer.dispose();
  check('renderer.dispose shuts the engine down cleanly', true);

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
