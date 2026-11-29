const path = require('path'), fs = require('fs');
const { startServer, launch, waitFor, sleep } = require('./browser.cjs');
const root = path.resolve(__dirname, '..', '..'); // caustic-volume's parent = g3d
(async () => {
  const { browser, page: p } = await launch({
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    width: 960, height: 540,
  });
  const server = await startServer(root);
  try {
    await p.goto(server.url('caustic-volume/lite/index.html'));
    await waitFor(p, () => window.lite && window.lite.R, { timeout: 120000 });
    await sleep(2000);
    console.log('R=', await p.evaluate(() => window.lite && window.lite.R && window.lite.R.name));
  } finally {
    await server.close();
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
