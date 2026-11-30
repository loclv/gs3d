#!/usr/bin/env node
// Browser E2E via Stagehand (local Chromium + Gemini): the AI primitives
// (act/observe/extract) complement the deterministic Page API. Run:
//
//   GEMINI_API_KEY=... node web/test_browser_stagehand.mjs [--chrome PATH]
//
// Requires web/viewer/app.{js,wasm} (./build_web.sh --viewer). Stagehand
// launches its own Chromium over CDP — no Playwright dependency — but the
// AI steps need a model key; without GEMINI_API_KEY only the deterministic
// section runs (pass --ai-only to require it).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Stagehand, localBrowser } from '@browserbasehq/stagehand';
import { z } from 'zod';

const webDir = fileURLToPath(new URL('.', import.meta.url));
const arg = (name, dflt) => {
  const hit = process.argv.find(a => a.startsWith(`--${name}=`));
  return hit ? hit.split('=')[1] : dflt;
};
const W = 960, H = 540;
const AI_ONLY = process.argv.includes('--ai-only');

for (const f of ['viewer/app.js', 'viewer/app.wasm']) {
  if (!existsSync(join(webDir, f))) {
    console.log(`stagehand E2E skipped (missing web/${f} — run ./build_web.sh --viewer)`);
    process.exit(0);
  }
}

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.wasm': 'application/wasm', '.json': 'application/json', '.glb': 'model/gltf-binary',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.css': 'text/css',
};
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
  const file = join(webDir, rel);
  if (!file.startsWith(webDir) || !existsSync(file)) {
    res.writeHead(404); res.end('not found'); return;
  }
  res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
  res.end(await readFile(file));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

function findChrome() {
  const explicit = arg('chrome', process.env.G3_CHROME || process.env.CHROME || '');
  if (explicit) return explicit;
  for (const c of ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) {
    if (existsSync(c)) return c;
  }
  return '';
}

const checks = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
};

const browser = await localBrowser.launch({
  headless: true,
  executablePath: findChrome() || undefined,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist', '--enable-webgl', `--window-size=${W},${H}`],
  viewport: { width: W, height: H },
});

let stagehand = null;
try {
  stagehand = await Stagehand.create({
    browser,
    model: { modelName: 'google/gemini-2.5-flash', apiKey: process.env.GEMINI_API_KEY },
  });
  const page = await browser.context.newPage();
  const t0 = Date.now();
  await page.goto(`${base}/viewer/index.html`);
  await page.waitForFunction(
    `document.querySelector('#status')?.textContent?.startsWith('Playing Turntable')`,
    undefined, { timeout: 60000 });
  check('viewer loads the sample model', true, `${Date.now() - t0}ms`);

  // Deterministic: click the canvas centre — the turntable starts centred.
  const rect = await page.evaluate(`(() => {
    const r = document.querySelector('#canvas').getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  })()`);
  await page.click(rect.x + rect.w / 2, rect.y + rect.h / 2);
  await delay(300);
  const sel = await page.evaluate(`(() => ({
    status: document.querySelector('#status').textContent,
    previews: document.querySelector('#texture-previews').childElementCount,
  }))()`);
  check('canvas click selects the textured turntable',
    sel.status.startsWith('Selected ') && sel.previews > 0, JSON.stringify(sel));

  // AI: natural-language click on the cube after reloading the view.
  if (process.env.GEMINI_API_KEY || !AI_ONLY) {
    try {
      // Deselect first so act() must actually hit the cube, not inherit the
      // deterministic click's selection.
      await page.click(rect.x + 8, rect.y + 8);
      await delay(200);
      const t1 = Date.now();
      const act = await stagehand.act('click on the textured cube in the middle of the 3D canvas');
      await delay(300);
      const sel2 = await page.evaluate(`(() => ({
        status: document.querySelector('#status').textContent,
        previews: document.querySelector('#texture-previews').childElementCount,
      }))()`);
      check('stagehand.act clicks the cube', sel2.status.startsWith('Selected ') && sel2.previews > 0,
        `${Date.now() - t1}ms → ${JSON.stringify(sel2)}`);

      const { data: extracted } = await stagehand.extract(
        'extract the viewer status bar text and whether texture previews are shown',
        z.object({ status: z.string(), previewsShown: z.boolean() }));
      check('stagehand.extract reads viewer state',
        typeof extracted?.status === 'string' && extracted.status.length > 0,
        JSON.stringify(extracted));
    } catch (error) {
      check('stagehand AI primitives', false, String(error?.message || error));
      if (AI_ONLY) throw error;
    }
  }
} finally {
  if (stagehand) await stagehand.close().catch(() => {});
  await browser.close().catch(() => {});
  server.close();
}

const failed = checks.filter(c => !c.ok);
if (failed.length) {
  console.log(`stagehand E2E FAILED (${failed.length}/${checks.length})`);
  process.exitCode = 1;
} else {
  console.log(`stagehand E2E passed (${checks.length} checks)`);
}
