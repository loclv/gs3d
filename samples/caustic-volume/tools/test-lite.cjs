// Headless check for CAUSTIC//LITE: renders a set of views on software WebGL (or the CPU fallback),
// saves screenshots, and reports the renderer, frame rate and any console errors.
//   node tools/test-lite.cjs [file] [--cpu] [--nogl] [--mobile] [--perf] [--out=dir] [--w=960] [--h=540] [--three=dir]
//   --cpu     force the CPU fallback          --nogl   launch with WebGL disabled (automatic fallback)
//   --mobile  phone-sized viewport (window size only — rustwright has no touch/device metrics)
//   --perf    let the resolution adapt and print fps for 16 s
//   --three   serve three.js from a local copy (e.g. node_modules/three) instead of the CDN
//   --only=a,b  just these views
//
// Browser automation is rustwright (Playwright's API on a Rust CDP engine);
// tools/browser.cjs covers the API pieces it does not bridge yet.
const path = require('path'); const fs = require('fs');
const { startServer, launch, waitFor, sleep, pageLogs } = require('./browser.cjs');
const arg = (k, d) => { const a = process.argv.find((s) => s.startsWith('--' + k + '=')); return a ? a.split('=')[1] : d; };
const file = path.resolve(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : path.join(__dirname, '..', 'lite', 'index.html'));
const cpu = process.argv.includes('--cpu'), perf = process.argv.includes('--perf');
const W = +arg('w', 960), H = +arg('h', 540), OUT = arg('out', 'shots/lite'), THREE_DIR = arg('three', ''), ONLY = arg('only', '');
fs.mkdirSync(OUT, { recursive: true });
const VIEWS = [
  { n: 'hero' }, { n: 'low', pitch: 0.07, yaw: 0.2, dist: 5.2 }, { n: 'top', pitch: 1.3, dist: 5.5 },
  { n: 'close', pitch: 0.55, dist: 3.8, yaw: 1.2 }, { n: 'sunset', elev: 9, az: 200 }, { n: 'calm', waves: 0.3, turb: 0 },
  { n: 'storm', waves: 2, turb: 1 }, { n: 'lamp', lamp: true }, { n: 'lamp-low', lamp: true, pitch: 0.1, yaw: 0.3, dist: 5.4 },
  { n: 'ripples', ripples: true, turb: 0.1 }, { n: 'duck', pitch: 0.5, dist: 3.8, yaw: 0.5, duck: [0.1, 0.1] },
  { n: 'duck-calm', pitch: 0.75, dist: 4.2, yaw: 0.3, waves: 0, turb: 0.6, duck: [0, 0], wait: 4000 },
  { n: 'duck-top', pitch: 1.25, dist: 3.4, yaw: 0.3, duck: [0, 0], wait: 3000 }, { n: 'no-duck', duck: false },
];
(async () => {
  const nogl = process.argv.includes('--nogl'), mobile = process.argv.includes('--mobile');
  const { browser, page: p } = await launch({
    args: nogl ? ['--disable-3d-apis'] : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    width: mobile ? 390 : W, height: mobile ? 844 : H,
  });
  // The page imports the gs3d engine from the folder above this one, so serve
  // that folder over HTTP: modules and the engine's Wasm need a real origin.
  // With --three the server also rewrites the CDN importmap to local files.
  const root = path.resolve(__dirname, '..', '..', '..');
  const server = await startServer(root, { threeDir: THREE_DIR || null });
  try {
    const url = server.url(path.relative(root, file)) + (cpu ? '?cpu' : '');
    await p.goto(url);
    await waitFor(p, () => window.lite && window.lite.R, { timeout: 120000 });
    await sleep(1500);
    console.log('renderer:', await p.evaluate(() => window.lite.R.name));
    if (perf) {
      for (let i = 0; i < 8; i++) { await sleep(2000); console.log(await p.evaluate(() => document.getElementById('stats').textContent)); }
    } else {
      // fixed resolution for comparable shots
      await p.evaluate((c) => { const L = window.lite; L.R.minScale = L.R.maxScale = L.state.scale = c ? 0.5 : 1; }, cpu);
      for (const v of VIEWS.filter((v) => !ONLY || ONLY.split(',').includes(v.n))) {
        await p.evaluate((v) => {
          const L = window.lite, set = (id, x) => { const el = document.getElementById(id); el.value = x; el.dispatchEvent(new Event('input')); };
          L.R.setView(v.yaw ?? 0.62, v.pitch ?? 0.34, v.dist ?? 6.4);
          set('elev', v.elev ?? 50); set('az', v.az ?? 225); set('waves', v.waves ?? 1); set('turb', v.turb ?? 0.5);
          L.setLamp(!!v.lamp);
          if (L.DUCK) {
            L.DUCK.on = v.duck !== false; document.getElementById('duck').checked = L.DUCK.on;
            if (Array.isArray(v.duck)) Object.assign(L.DUCK, { x: v.duck[0], z: v.duck[1] });
          }
          if (v.ripples) { L.addRipple(-0.6, 0.1, 8); L.addRipple(0.7, -0.3, 8); }
        }, v);
        await sleep(v.wait ?? (v.ripples ? 1600 : 1200));
        await p.screenshot({ path: `${OUT}/${v.n}.png`, timeout: 180000 });
        console.log('shot', v.n);
      }
    }
    const logs = await pageLogs(p);
    console.log(logs.filter((l) => l.startsWith('error') || l.startsWith('warning') || l.startsWith('pageerror')).slice(0, 8).join('\n') || 'no console errors');
  } finally {
    await server.close();
    await browser.close();
  }
})();
