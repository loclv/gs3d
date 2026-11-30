---
name: g3-e2e-testing
description: Use when adding or running end-to-end tests in goose-3d — the headless wasm↔JS bridge suite, the browser/CDP checks, and the caustic-volume rustwright harness with its API gaps.
---

# E2E testing in goose-3d

Three layers, cheapest first:

## 1. Headless bridge suite — `web/test_*.mjs` (primary)

`node web/test_asset_bridge.mjs` instantiates the engine's wasm and drives the
real `web/src/three` JS facade in Node — no browser. This is where new export
surface should be covered first: camera, lights, materials, nodes, physics
(`PhysicsWorld`). Assertions use the `check(...)` helper in-file; run with
`node web/test_asset_bridge.mjs`, and check `web/package.json`'s `npm test`
script for the full list. Tests must not trap the wasm — a bad-id export that
reaches `g3::node(-1)` crashes the instance, not the test.

`web/test_browser_reference.mjs` is the other browser-adjacent suite: it talks
raw CDP over WebSocket to a headless Chrome it launches itself (no test
framework), comparing `web/src/three` against `web/three.js`. Extend it when
the facade and the bundled build diverge.

`web/test_browser_three.mjs` (`npm run test:three-browser`) is the real-browser
E2E for the facade: rustwright + SwiftShader renders actual scenes through
`web/three.js` → `web/gs3d/app.wasm` and asserts on framebuffer pixels —
lighting/materials, mesh sync, shadows, DataTexture upload, WebGLRenderTarget
read-back, InstancedMesh bulk-matrix upload, OrthographicCamera, tone
mapping, setAnimationLoop/RAF, devicePixelRatio, resize and dispose. This is the only suite that covers GL-only
paths (textures, render targets, shadow maps); use it when a change needs
real WebGL — the mock-engine suite can't catch render-path bugs.
Self-contained (own HTTP server + inline page + log collector); needs
`./build_web.sh --gs3d` and `npm run build:three` first.

`web/test_browser_stagehand.mjs` (`npm run test:stagehand`) is an optional
AI-assisted layer on **Stagehand** (`@browserbasehq/stagehand`): it launches
local Chromium over CDP itself (no Playwright), drives the viewer page with
the deterministic `Page` API (`goto/click/evaluate/waitForFunction`), and
demonstrates `act`/`extract` natural-language steps via Gemini
(`GEMINI_API_KEY`; model `google/gemini-2.5-flash`). Not part of `npm test` —
AI calls are slow (~3s act, up to minutes on extract retries), cost tokens,
and are non-deterministic. Use it for exploratory/UX checks, never as the
assertion backbone: canvas apps need pixel-exact input and framebuffer
readback that `act` cannot target reliably.

## 2. Browser sample checks — `samples/caustic-volume/tools/`

`test-lite.cjs`, `test-sandbox.cjs`, `dbg-lite.cjs` render the demos on
SwiftShader software WebGL and screenshot to `shots/`. Run from
`samples/caustic-volume`: `npm test`, `npm run test:cpu`, `npm run
test:sandbox` (slow — software GL), or `node tools/test-lite.cjs --only=a,b`
for a single view.

Browser automation is **rustwright** (Playwright's API on a Rust CDP engine),
not Playwright. Its Node binding is a subset — bridged: `launch(args)`,
`newPage/newContext`, `goto`, `evaluate` (function or string, args
round-trip), `screenshot`, `click/fill/title/textContent`, timeout setters,
`close`. NOT bridged: viewport/deviceScaleFactor/isMobile options, `page.route`
request interception, `console`/`pageerror` events, `waitForFunction`, locators,
mouse/keyboard dispatch, downloads, workers.

**Always go through `tools/browser.cjs`** — it fills the gaps the same way
for every tool:

- `startServer(root, { threeDir })` — local HTTP server (modules and wasm
  need a real origin). With `threeDir` it serves `/__three/*` from that dir
  and rewrites the CDN three.js URLs inside served HTML — the route()-free
  equivalent of `page.route` for the `--three=` flag.
- `launch({ args, width, height })` — `--window-size` approximates a
  viewport (inner size differs by scrollbar width; no touch/device metrics).
- `waitFor(page, fn)` — polls `evaluate` until truthy; replaces
  `waitForFunction`.
- `pageLogs(page)` — console error/warning and uncaught errors are captured
  by a `<script>` the server injects into served HTML into
  `window.__rwLogs`. Requires the page to be served by `startServer`;
  returns `[]` otherwise.

Software-GL flags are required for WebGL in headless Chromium:
`--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader
--ignore-gpu-blocklist`. Browser resolution: `RUSTWRIGHT_CHROMIUM` / `CHROME` /
`CHROMIUM`, rustwright's own caches, installed Chromes, then the fallback
list in `browser.cjs` (`chromePath`).

## 3. Manual/visual checks

Screenshot views (`shots/`) are the visual regression evidence; `--out=dir`,
`--only=a,b,c`, `--views=1,2,3`, `--q=low`, `--frames=N` keep runs fast.
Deterministic stepping uses `?test=1` (fixed 1/60 s ticks) — always set it in
headless runs.

## Writing a new E2E check

1. Prefer `web/test_*.mjs` — pure Node, no browser, seconds not minutes.
   Reach for browser tests only when the behavior needs real WebGL/DOM.
2. For sample demos, add a view/flag to the existing tool script rather than
   a new file; keep `?test=1` determinism and report `glErrors`.
3. Anything needing a missing rustwright API goes in `tools/browser.cjs`, not
   per-script workarounds — and document the limitation there.
4. `AGENTS.md` rule: commit after changing code.
