// Shared headless-browser harness for the caustic-volume tools, on
// rustwright (Playwright's API over a Rust CDP engine — no Node driver).
//
// rustwright's Node binding is a subset of Playwright: it has launch(args),
// newPage, goto, evaluate, screenshot, click/fill/title/textContent and
// close, but NOT viewport options, request routing, console/pageerror
// events, or waitForFunction. This module fills those gaps the same way for
// every tool:
//
//   - viewport        -> --window-size=W,H launch arg (no device metrics,
//                        so --mobile is approximate: size only, no touch)
//   - console/errors  -> a collector <script> injected into served HTML,
//                        read back from window.__rwLogs
//   - waitForFunction -> poll page.evaluate until truthy or deadline
//   - --three=dir     -> the local HTTP server rewrites the CDN importmap
//                        URLs inside served HTML to /__three/*, served
//                        straight from that directory (no request routing)
//
// Browser binary: rustwright resolves RUSTWRIGHT_CHROMIUM / CHROME /
// CHROMIUM, then its caches and installed Chromes; chromePath() mirrors
// web/test_browser_reference.mjs's fallback list as a last resort.

const path = require('path');
const fs = require('fs');
const http = require('http');
const { chromium } = require('rustwright');

const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.wasm': 'application/wasm', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.css': 'text/css',
};

// Captures console.error/warning and uncaught errors/rejections into
// window.__rwLogs. Injected into every served HTML document before its own
// scripts run (module scripts are deferred, so even end-of-head placement
// beats them).
const COLLECTOR = `<script>
window.__rwLogs = [];
(function () {
  var push = function (kind, text) { window.__rwLogs.push(kind + ': ' + text); };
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
</script>`;

async function chromePath() {
  const found = await chromium.executablePath();
  if (found) return found;
  for (const candidate of CHROME_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return '';
}

// Serve `root` over HTTP on an ephemeral port. With `threeDir`, requests for
// /__three/* come from that directory and CDN three.js URLs inside served
// HTML are rewritten to it — the route()-free equivalent of Playwright's
// request interception.
async function startServer(root, { threeDir } = {}) {
  root = path.resolve(root);
  threeDir = threeDir ? path.resolve(threeDir) : null;
  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent(req.url.split('?')[0]);
    let rel = urlPath.replace(/^\/+/, '');
    let base = root;
    if (threeDir && rel.startsWith('__three__/')) {
      base = threeDir;
      rel = rel.slice('__three__/'.length);
    }
    const target = path.join(base, rel);
    if (!target.startsWith(base) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
      res.writeHead(404); res.end('not found'); return;
    }
    const type = MIME[path.extname(target).toLowerCase()] || 'application/octet-stream';
    if (type === 'text/html') {
      let html = fs.readFileSync(target, 'utf8');
      if (threeDir) {
        html = html.replace(/https:\/\/cdn\.jsdelivr\.net\/npm\/three@[^/"]+\//g, '/__three__/');
      }
      const head = html.match(/<head[^>]*>/i);
      html = head ? html.replace(head[0], head[0] + COLLECTOR) : COLLECTOR + html;
      res.writeHead(200, { 'content-type': type });
      res.end(html);
      return;
    }
    res.writeHead(200, { 'content-type': type });
    fs.createReadStream(target).pipe(res);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    server,
    port: server.address().port,
    close: () => new Promise((resolve) => server.close(resolve)),
    // URL for a repo-root-relative path (posix separators).
    url(relPath) {
      return `http://127.0.0.1:${server.address().port}/${String(relPath).split(path.sep).join('/')}`;
    },
  };
}

// Launch headless Chromium with the given extra args and an approximate
// viewport via --window-size (inner size can differ by scrollbar width).
async function launch({ args = [], width = 960, height = 540, executablePath } = {}) {
  const exe = executablePath || (await chromePath());
  const browser = await chromium.launch({
    headless: true,
    executablePath: exe || undefined,
    args: [...args, `--window-size=${width},${height}`, '--no-first-run', '--no-default-browser-check'],
  });
  const page = await browser.newPage();
  return { browser, page };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// waitForFunction equivalent: evaluate `fn` (a function or expression
// string) every `poll` ms until it returns truthy or `timeout` elapses.
async function waitFor(page, fn, { timeout = 120000, poll = 250 } = {}) {
  const source = typeof fn === 'function' ? `(${fn.toString()})()` : String(fn);
  const deadline = Date.now() + timeout;
  for (;;) {
    if (await page.evaluate(source)) return;
    if (Date.now() >= deadline) throw new Error(`waitFor timed out after ${timeout} ms`);
    await sleep(poll);
  }
}

// Console errors/warnings and page errors captured by the injected
// collector. Returns [] on pages that were not served by startServer.
async function pageLogs(page) {
  try {
    return (await page.evaluate('window.__rwLogs || []')) || [];
  } catch {
    return [];
  }
}

module.exports = { startServer, launch, waitFor, sleep, pageLogs, chromePath };
