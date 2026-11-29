// Headless E2E for the JS <-> Goose/wasm bridge: instantiates the real
// gs3d engine bundle (gs3d/app.wasm) in Node with minimal DOM stubs and
// exercises the asset and physics exports end to end. No GL is needed —
// g3_host_start fails at context creation but goose_init still runs, which
// is all these paths require. Run after ./build_web.sh --gs3d.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { PhysicsWorld, RigidBodyDesc, ColliderDesc, CollisionEventQueue, BodyType } from './physics.js';

// gs3d/app.{js,wasm} are build artifacts (./build_web.sh --gs3d) — skip
// cleanly when they have not been built, like the reference wasm test.
if (!existsSync(new URL('./gs3d/app.wasm', import.meta.url)) ||
    !existsSync(new URL('./gs3d/app.js', import.meta.url))) {
  console.log('asset bridge E2E skipped (run ./build_web.sh --gs3d first)');
  process.exit(0);
}

// --- DOM stubs: enough for createGoose3D to instantiate the module ---
const fakeCanvas = {
  getContext: () => null, style: {}, width: 64, height: 64,
  addEventListener() {}, removeEventListener() {},
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 64, height: 64 }),
};
globalThis.window = globalThis;
globalThis.document = {
  createElement: tag => tag === 'canvas' ? fakeCanvas : { style: {}, getContext: () => null },
  createElementNS: () => ({ style: {} }),
  querySelector: () => fakeCanvas,
  querySelectorAll: () => [],
  getElementById: () => null,
  body: { appendChild() {}, removeChild() {} },
  addEventListener() {}, removeEventListener() {},
  documentElement: { style: {} },
};
globalThis.self = globalThis;

const { default: createGoose3D } = await import('./gs3d/app.js');
const wasmBinary = await readFile(new URL('./gs3d/app.wasm', import.meta.url));
const engine = await createGoose3D({
  instantiateWasm: (imports, done) =>
    WebAssembly.instantiate(wasmBinary, imports)
      .then(instance => { done(instance.instance); return instance.instance; }),
});

// goose_init runs inside g3_host_start before the GL surface is created;
// the GL failure is expected headless — what matters is that exported
// functions stop panicking with "goose_init must be called".
try { engine._g3_host_start(64, 64); } catch { /* no WebGL2 in Node */ }

// --- packed slice header: {u32 data @0, u64 len @4}, one ptr per slice arg
const SLICE_HEADER_BYTES = 16;
function writeSliceHeader(engine, headerPtr, dataPtr, len) {
  const dv = new DataView(engine.HEAPU8.buffer, headerPtr, SLICE_HEADER_BYTES);
  dv.setUint32(0, dataPtr, true);
  dv.setBigUint64(4, BigInt(len), true);
  return headerPtr;
}
function readNodeWorld(engine, id) {
  const outPtr = engine._malloc(32 * 4);
  const header = engine._malloc(SLICE_HEADER_BYTES);
  try {
    writeSliceHeader(engine, header, outPtr, 32);
    assert.ok(engine._g3_asset_node_world(id, header), `node_world(${id})`);
    const m = new Float32Array(engine.HEAPF32.buffer, outPtr, 32);
    return { world: Array.from(m.slice(0, 16)), local: Array.from(m.slice(16, 32)) };
  } finally {
    engine._free(outPtr);
    engine._free(header);
  }
}

// --- nodes + single matrix upload ---
const parent = engine._g3_asset_node(-1, -1);
const child = engine._g3_asset_node(-1, parent);
assert.ok(parent >= 0 && child >= 0, 'asset nodes created');
assert.equal(engine._g3_asset_node_parent(child), parent, 'child parent link');

engine._g3_asset_matrix16(parent,
  1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1);
{
  const { local } = readNodeWorld(engine, parent);
  assert.deepEqual(local.slice(12, 15), [10, 0, 0], 'matrix16 local translation');
}

// --- bulk matrix upload: the regression test for the collapsed-scene bug.
// Two slice args -> two header pointers, packed {data@0, len@4} layout.
const grandchild = engine._g3_asset_node(-1, child);
const nodeIds = [child, grandchild];
const nodeCount = nodeIds.length;
const nPtr = engine._malloc(nodeCount * 4);
const mPtr = engine._malloc(nodeCount * 64);
const hdrPtr = engine._malloc(32);
try {
  new Int32Array(engine.HEAPU8.buffer, nPtr, nodeCount).set(nodeIds);
  const mats = new Float32Array(engine.HEAPU8.buffer, mPtr, nodeCount * 16);
  mats.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 2, 3, 1], 0);
  mats.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 4, 5, 6, 1], 16);
  const hd = new DataView(engine.HEAPU8.buffer, hdrPtr, 32);
  hd.setUint32(0, nPtr, true); hd.setBigUint64(4, BigInt(nodeCount), true);
  hd.setUint32(16, mPtr, true); hd.setBigUint64(20, BigInt(nodeCount * 16), true);
  engine._g3_asset_matrix16_bulk(hdrPtr, hdrPtr + 16); // must not throw
} finally {
  engine._free(nPtr); engine._free(mPtr); engine._free(hdrPtr);
}
assert.deepEqual(readNodeWorld(engine, child).local.slice(12, 15), [1, 2, 3], 'bulk local[0]');
assert.deepEqual(readNodeWorld(engine, grandchild).local.slice(12, 15), [4, 5, 6], 'bulk local[1]');

// --- single-element matrix write: matrix(id, index, value) hits local_matrix.m[index] ---
{
  const mm = engine._g3_asset_node(-1, -1);
  engine._g3_asset_matrix(mm, 12, 9.5);
  engine._g3_asset_matrix(mm, 13, 8.5);
  engine._g3_asset_matrix(mm, 14, 7.5);
  const { local } = readNodeWorld(engine, mm);
  assert.deepEqual(local.slice(12, 15), [9.5, 8.5, 7.5], 'element-wise local translation');
  const gen = engine._g3_asset_node_generation(mm);
  const epoch = engine._g3_asset_scene_epoch();
  assert.ok(engine._g3_asset_node_release(mm, gen, epoch), 'scratch node released');
  assert.ok(!engine._g3_asset_node_valid(mm, gen, epoch), 'released node invalid');
}

// Bulk upload clamps to the shorter slice — extra node ids are ignored.
{
  const a = engine._g3_asset_node(-1, -1);
  const b = engine._g3_asset_node(-1, -1);
  const np = engine._malloc(8);
  const mp = engine._malloc(64);
  const hp = engine._malloc(32);
  try {
    new Int32Array(engine.HEAPU8.buffer, np, 2).set([a, b]);
    new Float32Array(engine.HEAPU8.buffer, mp, 16)
      .set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, 3, 3, 1]);
    const hd = new DataView(engine.HEAPU8.buffer, hp, 32);
    hd.setUint32(0, np, true); hd.setBigUint64(4, 2n, true);
    hd.setUint32(16, mp, true); hd.setBigUint64(20, 16n, true);
    engine._g3_asset_matrix16_bulk(hp, hp + 16); // must not throw
  } finally {
    engine._free(np); engine._free(mp); engine._free(hp);
  }
  assert.deepEqual(readNodeWorld(engine, a).local.slice(12, 15), [3, 3, 3], 'bulk writes first node');
  assert.deepEqual(readNodeWorld(engine, b).local.slice(12, 15), [0, 0, 0], 'bulk clamps to matrix count');
}

// (Mesh creation goes through the GL backend — g3p_* calls — even for the
// begin/vertex/triangle path, so it cannot run headless; the browser
// reference tests cover it.)

// --- material + node material binding ---
{
  const mat = engine._g3_asset_material(1, 0, 0, 1, -1, 0, 0.5, 0.5, 0.5,
    -1, -1, 1, -1, 1, 0, 0, 0, -1, 0, 0, 1.5);
  assert.ok(mat >= 0, 'material created');
  const matGen = engine._g3_asset_material_generation(mat);
  assert.ok(engine._g3_asset_material_valid(mat, matGen), 'material handle valid');
  engine._g3_asset_node_material(child, mat);
}

// --- scene state: background/ambient/fog, camera, lights ---
{
  engine._g3_asset_background(0.1, 0.2, 0.3, 1);
  engine._g3_asset_ambient(0.5, 0.5, 0.5, 1);
  engine._g3_asset_fog(0.8, 0.8, 0.8, 0.01);
  const cam = engine._g3_asset_camera_add(0, 5, 10, 0, 0, 0, 0, 1, 0,
    60, 1.5, 0, 10, 0.1, 100);
  assert.ok(cam >= 0, 'camera added');
  assert.ok(engine._g3_asset_camera_select(cam), 'camera selected');
  const cam2 = engine._g3_asset_camera_add_current();
  assert.ok(cam2 >= 0, 'camera_add_current snapshots active camera');
  const set = engine._g3_asset_lights_begin();
  assert.ok(set >= 0, 'light set begun');
  assert.ok(engine._g3_asset_light_directional(0, -1, 0, 1, 1, 1), 'directional light');
  assert.ok(engine._g3_asset_light_point(0, 5, 0, 1, 0.8, 0.6, 20), 'point light');
  assert.equal(engine._g3_asset_lights_active(), set, 'light set is active');
  assert.ok(engine._g3_asset_lights_release(set), 'light set released');

  // Camera update / view offset / remove.
  assert.ok(engine._g3_asset_camera_update(cam, 0, 6, 9, 0, 0, 0, 0, 1, 0,
    60, 1.5, 0, 10, 0.1, 100), 'camera update');
  assert.ok(engine._g3_asset_camera_view_offset(cam, 1920, 1080, 0, 0, 960, 540), 'camera view offset');
  assert.ok(engine._g3_asset_camera_remove(cam), 'camera removed');

  // Render state setters.
  engine._g3_asset_output_srgb(1);
  assert.ok(engine._g3_asset_tone_mapping(1), 'tone mapping mode accepted');
  assert.ok(!engine._g3_asset_tone_mapping(99), 'tone mapping rejects bad mode');
  assert.ok(engine._g3_asset_exposure(1.2), 'exposure accepted');
  assert.ok(!engine._g3_asset_exposure(99), 'exposure rejects out of range');
  engine._g3_asset_fxaa(1);
  assert.ok(engine._g3_asset_environment_lighting(0.2, 0.5, 1.0, 0.1, 0.1, 0.15, 1.0), 'environment lighting');
  assert.ok(engine._g3_asset_environment_rotation(0.75), 'environment rotation');
  engine._g3_asset_environment_map(-1, 1.0); // clears the env-map slot
  assert.ok(engine._g3_asset_shadow_resolution(1024), 'shadow resolution');
  assert.ok(engine._g3_asset_shadow_filter_radius(2), 'shadow filter radius');
}

// Nested light sets: releasing the inner set restores the outer one.
{
  const outer = engine._g3_asset_lights_begin();
  assert.ok(engine._g3_asset_light_directional(0, -1, 0, 1, 1, 1), 'outer directional');
  const inner = engine._g3_asset_lights_begin();
  assert.notEqual(inner, outer, 'nested light set gets its own id');
  assert.ok(engine._g3_asset_light_point(5, 5, 5, 1, 0, 0, 10), 'inner point light');
  assert.ok(engine._g3_asset_lights_release(inner), 'inner set released');
  assert.equal(engine._g3_asset_lights_active(), outer, 'outer set restored as active');
  engine._g3_asset_lights_clear();
}

// --- material extensions on the material created above ---
{
  // Re-create a material handle for the extension calls (mat id from before
  // is still live; reuse via a fresh one for clarity).
  const m = engine._g3_asset_material(0, 1, 0, 1, -1, 0, 0.5, 0.2, 0.8,
    -1, -1, 1, -1, 1, 0.1, 0.1, 0.1, -1, 0, 0, 1.45);
  const gen = engine._g3_asset_material_generation(m);
  assert.ok(engine._g3_asset_material_valid(m, gen), 'ext material valid');
  assert.ok(engine._g3_asset_material_specular(m, 0.5, 1, 1, 1, -1, -1), 'specular');
  assert.ok(engine._g3_asset_material_environment(m, 1.0), 'environment intensity');
  assert.ok(engine._g3_asset_material_uv_transform(m, 0, 0, 0, 1, 1, 0, 0), 'uv transform');
  assert.ok(engine._g3_asset_material_uv_transform(m, 0, 0, 0, 1, 1, 0, 7), 'uv transform slot 7');
  assert.ok(!engine._g3_asset_material_uv_transform(m, 0, 0, 0, 1, 1, 0, 8), 'uv transform rejects texcoord 8');
  assert.ok(engine._g3_asset_material_user(m, 0, 0.5, 0.25, 0.125, 1), 'user uniform slot');
  assert.ok(engine._g3_asset_material_clearcoat(m, 0.5, 0.3, -1, -1, -1, 0.5), 'clearcoat');
  assert.ok(engine._g3_asset_material_sheen(m, 1, 0.5, 0.2, 0.4, -1, -1), 'sheen');
  assert.ok(engine._g3_asset_material_anisotropy(m, 0.7, 0.3, -1), 'anisotropy');
  assert.ok(engine._g3_asset_material_lut(m, -1), 'lut slot cleared');
  assert.ok(engine._g3_asset_material_set_shader(m, -1), 'shader slot cleared');
  assert.ok(!engine._g3_asset_material_set_shader(m, 9999), 'unknown shader rejected');
  assert.ok(engine._g3_asset_release_material(m, gen), 'material release');
  assert.ok(!engine._g3_asset_material_valid(m, gen), 'released material invalid');
}

// --- camera bookkeeping: selection, fallback, and invalid-id rejection ---
{
  assert.ok(!engine._g3_asset_camera_select(-1), 'select rejects invalid camera');
  assert.ok(!engine._g3_asset_camera_update(-1, 0, 0, 0, 0, 0, 0, 0, 1, 0,
    60, 1.5, 0, 10, 0.1, 100), 'update rejects invalid camera');
  assert.ok(!engine._g3_asset_camera_view_offset(-1, 100, 100, 0, 0, 50, 50),
    'view offset rejects invalid camera');
  assert.ok(!engine._g3_asset_camera_remove(-1), 'remove rejects invalid camera');
  const camA = engine._g3_asset_camera_add(0, 0, 8, 0, 0, 0, 0, 1, 0,
    60, 1.5, 0, 10, 0.1, 100);
  assert.ok(camA >= 0, 'camera A added');
  assert.ok(engine._g3_asset_camera_select(camA), 'camera A selected');
  assert.equal(engine._g3_asset_camera_active(), camA, 'active camera is A');
  assert.ok(engine._g3_asset_camera_remove(camA), 'camera A removed');
  assert.notEqual(engine._g3_asset_camera_active(), camA, 'active camera falls back after removal');
  assert.ok(!engine._g3_asset_camera_select(camA), 'removed camera cannot be selected');
  assert.ok(!engine._g3_asset_camera_remove(camA), 'double camera remove rejected');
}

// --- light guards, the eight-light cap, and the two shadow slots per kind ---
{
  const set = engine._g3_asset_lights_begin();
  assert.ok(!engine._g3_asset_light_directional(0, 0, 0, 1, 1, 1), 'zero light direction rejected');
  assert.ok(engine._g3_asset_light_directional(0, -1, 0, 1, 1, 1), 'directional light accepted');
  assert.ok(engine._g3_asset_light_point(1, 5, 0, 1, 1, 1, 10), 'point light accepted');
  assert.ok(!engine._g3_asset_light_point(1, 5, 0, 1, 1, 1, -1), 'negative point range rejected');
  assert.ok(engine._g3_asset_light_spot(0, 5, 0, 0, -1, 0, 1, 1, 1, 10, 0.2, 0.5), 'spot light accepted');
  assert.ok(!engine._g3_asset_light_spot(0, 5, 0, 0, -1, 0, 1, 1, 1, 10, 0.6, 0.5),
    'spot inner >= outer rejected');
  assert.ok(!engine._g3_asset_light_spot(0, 5, 0, 0, 0, 0, 1, 1, 1, 10, 0.2, 0.5),
    'zero spot direction rejected');
  // Fill the set to the eight-light cap: indices 0 dir, 1 point, 2 spot, then 5 points.
  for (let i = 0; i < 5; i++) {
    assert.ok(engine._g3_asset_light_point(i + 2, 5 + i, 0, 1, 1, 1, 10), `fill light ${i}`);
  }
  assert.ok(!engine._g3_asset_light_point(9, 9, 9, 1, 1, 1, 10), 'ninth light rejected');
  // Point-shadow slots: two distinct point lights, third request fails; a
  // directional or spot index cannot take a point slot.
  assert.ok(engine._g3_asset_light_point_shadow(1, 0.001), 'point shadow slot one');
  assert.ok(!engine._g3_asset_light_point_shadow(1, -0.1), 'negative shadow bias rejected');
  assert.ok(engine._g3_asset_light_point_shadow(3, 0.001), 'point shadow slot two');
  assert.ok(!engine._g3_asset_light_point_shadow(4, 0.001), 'third point shadow rejected');
  assert.ok(!engine._g3_asset_light_point_shadow(0, 0.001), 'directional cannot point-shadow');
  assert.ok(engine._g3_asset_light_spot_shadow(2, 0.001), 'spot shadow accepted');
  assert.ok(!engine._g3_asset_light_spot_shadow(1, 0.001), 'point light cannot spot-shadow');
  // The key light and its shadow box.
  engine._g3_asset_light_key(0, -1, 0, 1, 1, 1);
  assert.ok(engine._g3_asset_light_key_shadow(0, 0, 0, 10, 0.001), 'key shadow box accepted');
  assert.ok(!engine._g3_asset_light_key_shadow(0, 0, 0, 0, 0.001), 'zero shadow extent rejected');
  assert.ok(!engine._g3_asset_light_key_shadow(0, 0, 0, 10, -1), 'negative key bias rejected');
  engine._g3_asset_light_key_shadow_clear();
  // Shadow map resolution and PCF radius bounds.
  assert.ok(engine._g3_asset_shadow_resolution(256) && engine._g3_asset_shadow_resolution(512) &&
    engine._g3_asset_shadow_resolution(1024), 'shadow resolutions accepted');
  assert.ok(!engine._g3_asset_shadow_resolution(2048) && !engine._g3_asset_shadow_resolution(0),
    'unsupported shadow resolutions rejected');
  assert.ok(engine._g3_asset_shadow_filter_radius(0) && engine._g3_asset_shadow_filter_radius(2),
    'filter radii accepted');
  assert.ok(!engine._g3_asset_shadow_filter_radius(3) && !engine._g3_asset_shadow_filter_radius(-1),
    'filter radius out of range rejected');
  assert.ok(engine._g3_asset_lights_release(set), 'light set released');
  assert.ok(!engine._g3_asset_lights_release(set), 'double light-set release rejected');
  assert.ok(!engine._g3_asset_lights_release(9999), 'unknown light set rejected');
  engine._g3_asset_lights_clear();
}

// --- environment/exposure guards ---
{
  assert.ok(!engine._g3_asset_environment_lighting(0.5, 0.5, 0.5, 0, 0, 0, -1),
    'negative environment intensity rejected');
  assert.ok(!engine._g3_asset_environment_lighting(0.5, 0.5, 0.5, 0, 0, 0, NaN),
    'NaN environment intensity rejected');
  assert.ok(!engine._g3_asset_environment_rotation(NaN), 'NaN environment rotation rejected');
  assert.ok(!engine._g3_asset_exposure(NaN), 'NaN exposure rejected');
  assert.ok(!engine._g3_asset_exposure(33), 'exposure above 32 rejected');
  assert.ok(engine._g3_asset_exposure(0), 'zero exposure accepted');
  assert.ok(engine._g3_asset_tone_mapping(0) && engine._g3_asset_tone_mapping(2),
    'tone mapping bounds accepted');
  assert.ok(!engine._g3_asset_tone_mapping(-1) && !engine._g3_asset_tone_mapping(3),
    'tone mapping out of range rejected');
}

// --- material guard rejection paths (guards run before any GL work) ---
{
  const m = engine._g3_asset_material(0.2, 0.4, 0.6, 1, -1, 0, 0.5, 0.3, 0.7,
    -1, -1, 1, -1, 1, 0.1, 0.2, 0.3, -1, 1, 0, 1.4);
  const gen = engine._g3_asset_material_generation(m);
  assert.ok(!engine._g3_asset_material_specular(m, 1.5, 1, 1, 1, -1, -1), 'specular factor > 1 rejected');
  assert.ok(!engine._g3_asset_material_specular(m, -0.1, 1, 1, 1, -1, -1), 'specular factor < 0 rejected');
  assert.ok(!engine._g3_asset_material_specular(m, 0.5, Infinity, 0, 0, -1, -1),
    'specular colour overflow rejected');
  assert.ok(!engine._g3_asset_material_sheen(m, 1.5, 0, 0, 0.5, -1, -1), 'sheen colour > 1 rejected');
  assert.ok(!engine._g3_asset_material_sheen(m, 0.5, 0, 0, 1.5, -1, -1), 'sheen roughness > 1 rejected');
  assert.ok(!engine._g3_asset_material_anisotropy(m, 1.5, 0, -1), 'anisotropy strength > 1 rejected');
  assert.ok(!engine._g3_asset_material_clearcoat(m, 1.5, 0.5, -1, -1, -1, 0.5),
    'clearcoat factor > 1 rejected');
  assert.ok(!engine._g3_asset_material_clearcoat(m, 0.5, 1.5, -1, -1, -1, 0.5),
    'clearcoat roughness > 1 rejected');
  assert.ok(!engine._g3_asset_material_clearcoat(m, 0.5, 0.5, -1, -1, -1, NaN),
    'clearcoat normal scale NaN rejected');
  assert.ok(!engine._g3_asset_material_uv_transform(m, 13, 0, 0, 1, 1, 0, 0), 'uv slot 13 rejected');
  assert.ok(!engine._g3_asset_material_uv_transform(m, -1, 0, 0, 1, 1, 0, 0), 'uv slot -1 rejected');
  assert.ok(engine._g3_asset_material_uv_transform(m, 12, 0, 0, 1, 1, 0, 3),
    'uv slot 12 (anisotropy) accepted');
  assert.ok(!engine._g3_asset_material_user(m, 8, 0, 0, 0, 1), 'user uniform index 8 rejected');
  assert.ok(!engine._g3_asset_material_user(m, -1, 0, 0, 0, 1), 'user uniform index -1 rejected');
  assert.ok(engine._g3_asset_material_user(m, 7, 1, 2, 3, 4), 'user uniform index 7 accepted');
  assert.ok(!engine._g3_asset_material_lut(m, 999999), 'lut rejects unknown texture id');
  assert.ok(!engine._g3_asset_material_valid(m, gen + 1), 'wrong material generation invalid');
  assert.ok(!engine._g3_asset_release_material(m, gen + 1), 'release with wrong generation rejected');
  assert.ok(engine._g3_asset_material_lut(m, -1), 'lut slot cleared');
  engine._g3_asset_release_material(m, gen);
  assert.ok(!engine._g3_asset_material_valid(m, gen), 'released material stays invalid');
}

// --- node handle bookkeeping: generation/epoch mismatch and bad ids ---
{
  const epoch = engine._g3_asset_scene_epoch();
  const n = engine._g3_asset_node(-1, -1);
  const gen = engine._g3_asset_node_generation(n);
  assert.ok(!engine._g3_asset_node_valid(n, gen + 1, epoch), 'wrong node generation invalid');
  assert.ok(!engine._g3_asset_node_valid(n, gen, epoch + 1), 'wrong node epoch invalid');
  assert.ok(!engine._g3_asset_node_release(n, gen + 1, epoch), 'release wrong generation rejected');
  assert.ok(!engine._g3_asset_node_release(n, gen, epoch + 1), 'release wrong epoch rejected');
  assert.ok(engine._g3_asset_node_valid(n, gen, epoch), 'node still live after rejected releases');
  assert.equal(engine._g3_asset_node(-1, -1) >= 0, true, 'fresh node created');
  // Bad mesh/parent ids return -1 instead of trapping inside g3::node().
  assert.equal(engine._g3_asset_node(-5, -1), -1, 'node rejects negative mesh id');
  assert.equal(engine._g3_asset_node(999999, -1), -1, 'node rejects out-of-range mesh id');
  assert.equal(engine._g3_asset_node(-1, 999999), -1, 'node rejects unknown parent id');
  assert.equal(engine._g3_asset_node_parent(-1), -1, 'node_parent(-1) reads as root');
  assert.equal(engine._g3_asset_node_parent(999999), -1, 'node_parent rejects bad id');
  // Setters no-op on dead ids and out-of-range matrix indices.
  engine._g3_asset_matrix(-1, 0, 1);
  engine._g3_asset_matrix(n, 16, 1);
  engine._g3_asset_matrix16(-1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
  engine._g3_asset_node_material(-1, 0);
  engine._g3_asset_node_material(n, 999999); // unknown material id ignored
  const dead = engine._g3_asset_node(-1, -1);
  engine._g3_asset_node_release(dead, engine._g3_asset_node_generation(dead), epoch);
  engine._g3_asset_matrix16(dead, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
  const outPtr = engine._malloc(128);
  const hdr = engine._malloc(SLICE_HEADER_BYTES);
  try {
    writeSliceHeader(engine, hdr, outPtr, 32);
    assert.ok(!engine._g3_asset_node_world(-1, hdr), 'node_world rejects id -1');
    assert.ok(!engine._g3_asset_node_world(999999, hdr), 'node_world rejects out-of-range id');
  } finally {
    engine._free(outPtr);
    engine._free(hdr);
  }
  assert.ok(!engine._g3_asset_texture_valid(999999, 0), 'texture_valid rejects out-of-range id');
  engine._g3_asset_node_release(n, gen, epoch);
}

// Bulk upload clamps the other way too: extra matrices beyond the node
// count are ignored.
{
  const only = engine._g3_asset_node(-1, -1);
  const np = engine._malloc(16);
  const mp = engine._malloc(256);
  const hp = engine._malloc(32);
  try {
    new Int32Array(engine.HEAPU8.buffer, np, 1).set([only]);
    const mats = new Float32Array(engine.HEAPU8.buffer, mp, 48);
    mats.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 8, 8, 8, 1], 0);
    mats.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 9, 9, 9, 1], 16);
    mats.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 7, 7, 7, 1], 32);
    const hd = new DataView(engine.HEAPU8.buffer, hp, 32);
    hd.setUint32(0, np, true); hd.setBigUint64(4, 1n, true);
    hd.setUint32(16, mp, true); hd.setBigUint64(20, 32n, true);
    engine._g3_asset_matrix16_bulk(hp, hp + 16); // must not throw
    // Dead ids in the node list are skipped, not trapped on; the live node
    // still receives its (third) matrix.
    new Int32Array(engine.HEAPU8.buffer, np, 3).set([-1, 999999, only]);
    hd.setBigUint64(4, 3n, true);
    hd.setBigUint64(20, 48n, true);
    engine._g3_asset_matrix16_bulk(hp, hp + 16); // must not throw
  } finally {
    engine._free(np); engine._free(mp); engine._free(hp);
  }
  // The second pass wrote the third matrix to the live node and skipped
  // the dead ids without trapping.
  assert.deepEqual(readNodeWorld(engine, only).local.slice(12, 15), [7, 7, 7],
    'bulk skips dead ids and still writes the live one');
}

// --- node lifecycle (on a scratch node — child/grandchild stay live) ---
{
  const epoch = engine._g3_asset_scene_epoch();
  assert.ok(Number.isInteger(epoch), 'scene epoch readable');
  const scratch = engine._g3_asset_node(-1, -1);
  const gen = engine._g3_asset_node_generation(scratch);
  assert.ok(engine._g3_asset_node_valid(scratch, gen, epoch), 'scratch node handle valid');
  assert.ok(engine._g3_asset_node_release(scratch, gen, epoch), 'node release');
  assert.ok(!engine._g3_asset_node_valid(scratch, gen, epoch), 'released node invalid');
}

// World matrices compose in node_update_worlds(), which runs during the
// render/pick pass — trigger it once via a screen pick (no GL needed).
engine._g3_asset_pick(0, 0, 1);
assert.deepEqual(readNodeWorld(engine, child).world.slice(12, 15), [11, 2, 3],
  'world matrix composes parent chain after pick');
assert.deepEqual(readNodeWorld(engine, grandchild).world.slice(12, 15), [15, 7, 9],
  'world matrix composes three levels');
assert.ok(Number.isInteger(engine._g3_asset_pick(0, 0, 1)), 'pick returns a node id');

// --- mesh authoring guards: every rejection returns -1 before any GL work.
// A *valid* mesh_end would upload to GL and throw headless, so only the
// empty/incomplete paths are exercised here.
{
  engine._g3_asset_mesh_begin();
  assert.equal(engine._g3_asset_mesh_end(), -1, 'mesh_end with no geometry rejected');
  engine._g3_asset_mesh_begin();
  engine._g3_asset_triangle(0, 1, 2); // indices without vertices
  assert.equal(engine._g3_asset_mesh_end(), -1, 'mesh_end without vertices rejected');
  engine._g3_asset_mesh_begin();
  // g3_asset_vertex takes 30 floats: pos/normal/uv, uv1..uv7, tangent, color.
  const vert = (x, y, z) => engine._g3_asset_vertex(x, y, z, 0, 1, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 1, 1, 1, 1);
  vert(0, 0, 0); vert(1, 0, 0); vert(0, 1, 0);
  assert.equal(engine._g3_asset_mesh_end(), -1, 'mesh_end without indices rejected');
}

// g3_asset_mesh_upload validates packed layout before touching GL.
{
  const vp = engine._malloc(4 * 4), ip = engine._malloc(4 * 4);
  const vh = engine._malloc(SLICE_HEADER_BYTES), ih = engine._malloc(SLICE_HEADER_BYTES);
  try {
    writeSliceHeader(engine, vh, vp, 31);  // 31 floats: not a multiple of 30
    writeSliceHeader(engine, ih, ip, 3);
    assert.equal(engine._g3_asset_mesh_upload(vh, ih), -1, 'mesh_upload rejects non-30-stride verts');
    writeSliceHeader(engine, vh, vp, 30);
    writeSliceHeader(engine, ih, ip, 4);   // 4 indices: not a multiple of 3
    assert.equal(engine._g3_asset_mesh_upload(vh, ih), -1, 'mesh_upload rejects non-3-stride indices');
    writeSliceHeader(engine, vh, vp, 0);
    writeSliceHeader(engine, ih, ip, 3);
    assert.equal(engine._g3_asset_mesh_upload(vh, ih), -1, 'mesh_upload rejects empty verts');
  } finally {
    engine._free(vp); engine._free(ip); engine._free(vh); engine._free(ih);
  }
  // Mesh handles reject bad ids without trapping.
  assert.ok(!engine._g3_asset_mesh_valid(-1, 0), 'mesh_valid rejects id -1');
  assert.ok(!engine._g3_asset_mesh_valid(999999, 0), 'mesh_valid rejects out-of-range id');
  assert.ok(!engine._g3_asset_release_mesh(-1, 0), 'release_mesh rejects id -1');
  assert.ok(!engine._g3_asset_release_mesh(999999, 0), 'release_mesh rejects out-of-range id');
}

// --- render-target guards: invalid arguments return -1/-1..false before GL.
// Valid creation needs a GL context, so only rejection paths run headless.
{
  assert.equal(engine._g3_asset_render_target_create(0, 64, 0), -1, 'render target width 0 rejected');
  assert.equal(engine._g3_asset_render_target_create(64, -1, 0), -1, 'render target height -1 rejected');
  assert.equal(engine._g3_asset_render_target_create(4097, 64, 0), -1, 'render target >4096 rejected');
  assert.equal(engine._g3_asset_render_target_create(4096, 4096, 0), -1, 'render target over pixel cap rejected');
  assert.equal(engine._g3_asset_render_target_create(64, 64, -1), -1, 'render target format -1 rejected');
  assert.equal(engine._g3_asset_render_target_create(64, 64, 3), -1, 'render target format 3 rejected');
  assert.ok(engine._g3_asset_render_target_select(-1), 'select(-1) restores the window target');
  assert.ok(!engine._g3_asset_render_target_select(999999), 'select rejects unknown target');
  assert.ok(!engine._g3_asset_render_target_resize(999999, 32, 32), 'resize rejects unknown target');
  assert.ok(!engine._g3_asset_render_target_resize(-1, 32, 32), 'resize rejects window target');
  assert.ok(!engine._g3_asset_render_target_release(999999), 'release rejects unknown target');
  const rp = engine._malloc(16), rh = engine._malloc(SLICE_HEADER_BYTES);
  try {
    writeSliceHeader(engine, rh, rp, 16);
    assert.ok(!engine._g3_asset_render_target_read(999999, 0, 0, 2, 2, rh),
      'render_target_read rejects unknown target');
    assert.ok(!engine._g3_asset_render_target_read(-1, 0, 0, 2, 2, rh),
      'render_target_read rejects window target');
  } finally {
    engine._free(rp); engine._free(rh);
  }
}

// --- custom material shaders and raw shader programs (stored, not compiled,
// headless — g3p_* keeps sources until first GL use) ---
{
  const enc = new TextEncoder();
  const header = enc.encode('float g3_extra;'), body = enc.encode('g3_extra = 1.0;'),
        tail = enc.encode('col *= 1.0;');
  const slices = [header, body, tail].map(s => {
    const p = engine._malloc(s.length);
    new Uint8Array(engine.HEAPU8.buffer, p, s.length).set(s);
    return p;
  });
  const headers = [header, body, tail].map((s, i) => {
    const h = engine._malloc(SLICE_HEADER_BYTES);
    writeSliceHeader(engine, h, slices[i], s.length);
    return h;
  });
  try {
    const shader = engine._g3_asset_material_shader_create(headers[0], headers[1], headers[2]);
    assert.ok(shader >= 0, 'material shader created');
    const m = engine._g3_asset_material(0.5, 0.5, 0.5, 1, -1, 0, 0.5, 0, 0.5,
      -1, -1, 1, -1, 1, 0, 0, 0, -1, 0, 0, 1.5);
    assert.ok(engine._g3_asset_material_set_shader(m, shader), 'material accepts custom shader');
    assert.ok(engine._g3_asset_material_shader_release(shader), 'shader released');
    assert.ok(!engine._g3_asset_material_shader_release(shader), 'double shader release rejected');
    assert.ok(!engine._g3_asset_material_set_shader(m, shader), 'released shader rejected on material');
    engine._g3_asset_release_material(m, engine._g3_asset_material_generation(m));

    // Empty sources are rejected.
    const empty = engine._malloc(SLICE_HEADER_BYTES);
    writeSliceHeader(engine, empty, empty, 0);
    assert.equal(engine._g3_asset_material_shader_create(empty, empty, empty), -1,
      'empty shader sources rejected');
    engine._free(empty);
  } finally {
    for (const h of headers) engine._free(h);
    for (const p of slices) engine._free(p);
  }

  // Raw shader program: vertex+fragment stored; uniforms validated both in
  // wasm (kind/len guards) and the backend (name chars, value counts).
  const vs = enc.encode('attribute vec3 p;void main(){gl_Position=vec4(p,1.0);}');
  const fs = enc.encode('void main(){gl_FragColor=vec4(1.0);}');
  const vp = engine._malloc(vs.length), fp = engine._malloc(fs.length);
  new Uint8Array(engine.HEAPU8.buffer, vp, vs.length).set(vs);
  new Uint8Array(engine.HEAPU8.buffer, fp, fs.length).set(fs);
  const vh = engine._malloc(SLICE_HEADER_BYTES), fh = engine._malloc(SLICE_HEADER_BYTES);
  writeSliceHeader(engine, vh, vp, vs.length);
  writeSliceHeader(engine, fh, fp, fs.length);
  const raw = engine._g3_asset_raw_shader_create(vh, fh, 0);
  assert.ok(raw >= 64, `raw shader id is offset (got ${raw})`);
  const m2 = engine._g3_asset_material(0.5, 0.5, 0.5, 1, -1, 0, 0.5, 0, 0.5,
    -1, -1, 1, -1, 1, 0, 0, 0, -1, 0, 0, 1.5);
  assert.ok(engine._g3_asset_material_set_shader(m2, raw), 'material accepts raw shader id');

  // Uniform plumbing: name + kind + values slices.
  const uname = enc.encode('u_color');
  const up = engine._malloc(uname.length);
  new Uint8Array(engine.HEAPU8.buffer, up, uname.length).set(uname);
  const uh = engine._malloc(SLICE_HEADER_BYTES);
  writeSliceHeader(engine, uh, up, uname.length);
  const vals = engine._malloc(16);
  new Float32Array(engine.HEAPF32.buffer, vals, 4).set([1, 0.5, 0.25, 1]);
  const vhh = engine._malloc(SLICE_HEADER_BYTES);
  writeSliceHeader(engine, vhh, vals, 4);
  try {
    assert.ok(engine._g3_asset_raw_shader_uniform(raw, uh, 3, vhh), 'vec4 uniform accepted');
    assert.ok(!engine._g3_asset_raw_shader_uniform(raw, uh, 99, vhh), 'unknown uniform kind rejected');
    const short = engine._malloc(SLICE_HEADER_BYTES);
    writeSliceHeader(engine, short, vals, 3); // 3 floats is not a vec4
    assert.ok(!engine._g3_asset_raw_shader_uniform(raw, uh, 3, short), 'uniform value count mismatch rejected');
    engine._free(short);
    const longname = engine._malloc(70);
    const eh = engine._malloc(SLICE_HEADER_BYTES);
    writeSliceHeader(engine, eh, longname, 70);
    assert.ok(!engine._g3_asset_raw_shader_uniform(raw, eh, 0, vhh), 'over-long uniform name rejected');
    engine._free(longname); engine._free(eh);
    // Sampler uniforms bind a live texture id or -1; bogus ids rejected.
    assert.ok(engine._g3_asset_raw_shader_uniform_texture(raw, uh, -1), 'sampler cleared with -1');
    assert.ok(!engine._g3_asset_raw_shader_uniform_texture(raw, uh, 999999),
      'sampler rejects unknown texture');
  } finally {
    engine._free(up); engine._free(uh); engine._free(vals); engine._free(vhh);
    engine._free(vh); engine._free(fh); engine._free(vp); engine._free(fp);
  }
  assert.ok(engine._g3_asset_raw_shader_release(raw), 'raw shader released');
  assert.ok(!engine._g3_asset_raw_shader_release(raw), 'double raw shader release rejected');
  assert.ok(!engine._g3_asset_material_set_shader(m2, raw), 'released raw shader rejected on material');
  engine._g3_asset_release_material(m2, engine._g3_asset_material_generation(m2));
}

// --- environment map / remaining render-state setters ---
{
  // set_environment_map has no id guard by design (stores the slot); it must
  // not trap on out-of-range ids because no texture exists headless.
  engine._g3_asset_environment_map(-1, 1);
  engine._g3_asset_environment_map(999999, 0.5);
  engine._g3_asset_environment_map(-1, 0);
  assert.ok(!engine._g3_asset_environment_lighting(0.5, -0.1, 0.5, 0, 0, 0, 1),
    'negative sky component rejected');
  assert.ok(!engine._g3_asset_environment_lighting(0.5, 0.5, 0.5, 0, NaN, 0, 1),
    'NaN ground component rejected');
  assert.ok(!engine._g3_asset_environment_lighting(0.5, 0.5, 0.5, 0, 0, 0, Infinity),
    'infinite environment intensity rejected');
  assert.ok(engine._g3_asset_environment_lighting(0.4, 0.5, 0.6, 0.2, 0.2, 0.3, 1),
    'valid hemisphere accepted');
  // Remaining void render-state setters must not trap.
  engine._g3_asset_output_srgb(0);
  engine._g3_asset_fxaa(1);
  engine._g3_asset_background(0, 0, 0, 1);
  engine._g3_asset_ambient(0.1, 0.1, 0.1, 0.5);
  engine._g3_asset_fog(0.5, 0.6, 0.7, 0.02);
}

// --- physics world against the real wasm (exercises _sliceArg read-back) ---
const world = new PhysicsWorld(engine);
const bodyNode = engine._g3_asset_node(-1, -1);
const body = world.addBody({
  node: bodyNode,
  body: RigidBodyDesc.dynamic(),
  collider: ColliderDesc.cuboid(0.5, 0.5, 0.5),
});
assert.ok(body.id >= 0, 'physics body created');
const y0 = body.translation()[1];
for (let i = 0; i < 60; i++) world.step();
const y1 = body.translation()[1];
assert.ok(y1 < y0 - 0.5, `gravity pulls body down (y ${y0} -> ${y1})`);

// Drop a ball onto a fixed floor: it must come to rest near the surface.
const floor = world.addBody({
  node: engine._g3_asset_node(-1, -1),
  body: RigidBodyDesc.fixed(),
  collider: ColliderDesc.cuboid(10, 0.5, 10),
  position: [0, -0.5, 0],
});
const ball = world.addBody({
  node: engine._g3_asset_node(-1, -1),
  body: RigidBodyDesc.dynamic(),
  collider: ColliderDesc.ball(0.5),
  position: [0, 3, 0],
});
for (let i = 0; i < 240; i++) world.step();
const restY = ball.translation()[1];
assert.ok(restY > 0.4 && restY < 1.2, `ball rests on floor (y=${restY.toFixed(3)})`);
assert.ok(world.contacts().length > 0, 'contact reported after landing');

// Raycast straight down through the resting ball onto the floor.
const hit = world.raycast([0, 5, 0], [0, -1, 0], { maxDist: 10 });
assert.ok(hit, 'raycast hits something');
assert.ok(hit.distance > 3.5 && hit.distance < 5, `raycast distance ${hit.distance}`);

// Sleep/wake round-trip on the still-falling first body.
body.sleep();
assert.ok(body.isSleeping(), 'body asleep after sleep()');
body.wakeUp();
assert.ok(!body.isSleeping(), 'body awake after wakeUp()');

// Kinematic position body follows setNextKinematicTranslation, no gravity.
const kin = world.addBody({
  node: engine._g3_asset_node(-1, -1),
  body: RigidBodyDesc.kinematicPositionBased(),
  collider: ColliderDesc.cuboid(0.25, 0.25, 0.25),
  position: [5, 5, 0],
});
// Position-based kinematics consume setNextKinematicTranslation every
// step (Rapier semantics) — drive it like a game loop would.
for (let i = 0; i < 30; i++) {
  kin.setNextKinematicTranslation([5, 4 - i * 0.05, 0]);
  world.step();
}
const kinY = kin.translation()[1];
assert.ok(kinY > 2.0 && kinY < 3.0, `kinematic body tracked target (y=${kinY.toFixed(3)})`);

// CollisionEventQueue reports started pairs on a fresh drop.
const queue = new CollisionEventQueue();
let startedCount = 0;
const drop = world.addBody({
  node: engine._g3_asset_node(-1, -1),
  body: RigidBodyDesc.dynamic(),
  collider: ColliderDesc.ball(0.4),
  position: [2, 6, 0],
});
for (let i = 0; i < 200; i++) {
  world.step(queue);
  queue.drainCollisionEvents((a, b, started) => { if (started) startedCount++; });
}
assert.ok(startedCount > 0, `collisionStarted fired (${startedCount} pairs)`);

// Contact records carry normal/point/penetration.
{
  const cs = world.contacts();
  assert.ok(cs.length > 0, 'contacts present after landing');
  for (const c of cs) {
    assert.equal(c.normal.length, 3, 'contact normal is vec3');
    assert.equal(c.point.length, 3, 'contact point is vec3');
    assert.ok(Number.isFinite(c.penetration), 'contact penetration finite');
  }
}

// Teleport, rotate, torque, kinematic switching, removal.
const mover = world.addBody({
  node: engine._g3_asset_node(-1, -1),
  body: RigidBodyDesc.dynamic(),
  collider: ColliderDesc.ball(0.4),
  position: [-5, 4, 0],
});
mover.setTranslation([3, 4, 0]);
{
  const t = mover.translation();
  assert.ok(Math.abs(t[0] - 3) < 1e-3 && Math.abs(t[1] - 4) < 1e-3, 'setTranslation teleports');
}
mover.setRotation([0, 0, 0.5]);
{
  const r = mover.rotation();
  assert.ok(Math.abs(r[2] - 0.5) < 1e-3, `setRotation euler z (got ${r[2]})`);
}
for (let i = 0; i < 30; i++) { mover.addTorque([0, 0, 20]); world.step(); }
{
  const av = mover.angvel();
  assert.ok(Math.abs(av[2]) > 0.1, `torque spun body (angvel z=${av[2].toFixed(2)})`);
}
mover.setKinematic(true);
assert.ok(mover.isKinematic() && !mover.isDynamic(), 'kinematic switch');
mover.setKinematic(false);
assert.ok(mover.isDynamic() && !mover.isKinematic(), 'dynamic switch back');
mover.setMass(2);
assert.ok(Math.abs(mover.mass() - 2) < 1e-6, 'setMass readback');
mover.setFriction(0.5);
mover.setRestitution(0.9);
mover.applyImpulseAtPoint([0, 5, 0], [0, 0.4, 0]);

const victim = world.addBody({
  node: engine._g3_asset_node(-1, -1),
  body: RigidBodyDesc.dynamic(),
  collider: ColliderDesc.ball(0.4),
  position: [8, 4, 0],
});
victim.remove();
assert.throws(() => victim.translation(), /Unknown physics body/, 'removed body handle fails');

// Water: submerged body is buoyed/dragged instead of free-falling.
world.setWaterLevel(2);
assert.equal(world.waterLevel, 2, 'water level set');
const swimmer = world.addBody({
  node: engine._g3_asset_node(-1, -1),
  body: RigidBodyDesc.dynamic(),
  collider: ColliderDesc.ball(0.4),
  position: [-8, 2.2, 0],
});
for (let i = 0; i < 60; i++) world.step();
const swimY = swimmer.translation()[1];
assert.ok(swimY > 1.0, `buoyancy slowed the fall (y=${swimY.toFixed(2)})`);
world.clearWater();
assert.equal(world.waterLevel, null, 'water cleared');

// Timestep setter round-trips and stepping still works.
world.setTimestep(1 / 120);
assert.equal(world.timestep, 1 / 120, 'timestep set');
world.step();
world.setTimestep(1 / 60);

// Direct collider constructor + node->body transform sync.
const capNode = engine._g3_asset_node(-1, -1);
engine._g3_asset_matrix16(capNode,
  1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -6, 5, 0, 1);
const capId = world.addCapsule(capNode, 0.5, 0.3, 1); // mass 0 would be fixed
assert.ok(capId >= 0, 'capsule body created');
const cap = world.getBody(capId);
cap.setTranslation([-6, 5, 0]); // node pose may not be composed headless
for (let i = 0; i < 30; i++) world.step();
const capY = cap.translation()[1];
assert.ok(capY < 4.5 && capY > 0.4, `capsule falls under gravity (y=${capY.toFixed(3)})`);

const syncNode = engine._g3_asset_node(-1, -1);
const syncer = world.addBody({
  node: syncNode,
  body: RigidBodyDesc.fixed(),
  collider: ColliderDesc.ball(0.4),
});
// Move the node, force world-matrix composition, then pull the pose back.
engine._g3_asset_matrix16(syncNode,
  1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 7, 1, 2, 1);
engine._g3_asset_pick(0, 0, 1);
world.syncFromNode(syncer);
{
  const st = syncer.translation();
  assert.ok(Math.abs(st[0] - 7) < 1e-3 && Math.abs(st[1] - 1) < 1e-3 && Math.abs(st[2] - 2) < 1e-3,
    `syncFromNode picks up node pose (${st})`);
}

// Impulse kicks a resting body upward; excluded raycast skips it.
const kicker = world.addBody({
  node: engine._g3_asset_node(-1, -1),
  body: RigidBodyDesc.dynamic(),
  collider: ColliderDesc.ball(0.4),
  position: [10, 0.4, 0],
});
for (let i = 0; i < 60; i++) world.step();
const settledY = kicker.translation()[1];
assert.ok(settledY > 0.3 && settledY < 0.6, `kicker settled (y=${settledY.toFixed(3)})`);
kicker.applyImpulse([0, 8, 0]);
for (let i = 0; i < 20; i++) world.step();
const kickedY = kicker.translation()[1];
assert.ok(kickedY > settledY + 0.3, `impulse launched body (y ${settledY.toFixed(2)} -> ${kickedY.toFixed(2)})`);

// Raycast excluding the resting ball hits the floor instead.
const ballHit = world.raycast([0, 5, 0], [0, -1, 0], { maxDist: 10 });
const floorHit = world.raycast([0, 5, 0], [0, -1, 0], { maxDist: 10, exclude: ball.id });
assert.ok(floorHit && floorHit.distance > ballHit.distance, 'exclude skips the ball');

// addForce accelerates a body while applied.
const pushed = world.addBody({
  node: engine._g3_asset_node(-1, -1),
  body: RigidBodyDesc.dynamic(),
  collider: ColliderDesc.ball(0.4),
  position: [-10, 3, 0],
});
pushed.addForce([50, 0, 0]);
for (let i = 0; i < 30; i++) world.step();
pushed.resetForces();
const pushedX = pushed.translation()[0];
assert.ok(pushedX > -9.5, `force moved body (+${(pushedX + 10).toFixed(2)} m)`);

// Raycast miss returns null; exclude also accepts a PhysicsBody handle.
assert.equal(world.raycast([0, 50, 0], [0, 1, 0], { maxDist: 10 }), null,
  'raycast into empty space returns null');
{
  const excl = world.raycast([0, 5, 0], [0, -1, 0], { maxDist: 10, exclude: ball });
  assert.ok(excl && excl.distance > ballHit.distance, 'exclude accepts PhysicsBody handle');
}

// Zero gravity: a dynamic body hangs in place.
world.setGravity(0, 0, 0);
const floater = world.addBody({
  node: engine._g3_asset_node(-1, -1),
  body: RigidBodyDesc.dynamic(),
  collider: ColliderDesc.ball(0.4),
  position: [20, 3, 0],
});
for (let i = 0; i < 60; i++) world.step();
{
  const fy = floater.translation()[1];
  assert.ok(Math.abs(fy - 3) < 0.05, `zero gravity floats (y=${fy.toFixed(3)})`);
}
world.setGravity(0, -9.81, 0);

// linvel/angvel setters drive the sim.
const slider = world.addBody({
  node: engine._g3_asset_node(-1, -1),
  body: RigidBodyDesc.dynamic(),
  collider: ColliderDesc.ball(0.4),
  position: [-20, 3, 0],
});
slider.setLinvel([0, 4, 0]);
world.step();
assert.ok(slider.translation()[1] > 3.05, 'setLinvel moves body');
slider.setAngvel([0, 0, 2]);
const rotZ0 = slider.rotation()[2];
for (let i = 0; i < 30; i++) world.step();
assert.ok(Math.abs(slider.rotation()[2] - rotZ0) > 0.1, 'setAngvel rotates body');

// Two overlapping dynamic balls collide with each other, not just the floor.
const duoA = world.addBody({
  node: engine._g3_asset_node(-1, -1),
  body: RigidBodyDesc.dynamic(),
  collider: ColliderDesc.ball(0.4),
  position: [-2, 4, -3],
});
const duoB = world.addBody({
  node: engine._g3_asset_node(-1, -1),
  body: RigidBodyDesc.dynamic(),
  collider: ColliderDesc.ball(0.4),
  position: [-1.4, 4, -3],
});
let duoContact = false;
for (let i = 0; i < 120; i++) {
  world.step();
  duoContact = duoContact || world.contacts().some(
    c => (c.a === duoA.id && c.b === duoB.id) || (c.a === duoB.id && c.b === duoA.id));
}
assert.ok(duoContact, 'ball-ball contact detected');

// Teleporting a resting body away fires collisionStopped.
const stopQ = new CollisionEventQueue();
let stoppedCount = 0;
ball.setTranslation([50, 10, 50]);
for (let i = 0; i < 5; i++) {
  world.step(stopQ);
  stopQ.drainCollisionEvents((a, b, started) => { if (!started) stoppedCount++; });
}
assert.ok(stoppedCount > 0, `collisionStopped fired (${stoppedCount} pairs)`);

// Soak: a pile of bodies settles without tunneling through the floor.
const pile = [];
for (let i = 0; i < 30; i++) {
  pile.push(world.addBody({
    node: engine._g3_asset_node(-1, -1),
    body: RigidBodyDesc.dynamic(),
    collider: ColliderDesc.ball(0.3),
    position: [(i % 6) * 0.7 - 1.75, 3 + Math.floor(i / 6) * 0.65, (i % 3) * 0.7 - 0.7],
  }));
}
for (let i = 0; i < 300; i++) world.step();
for (const b of pile) {
  assert.ok(b.translation()[1] > 0.2, `pile body stays above floor (y=${b.translation()[1].toFixed(2)})`);
}

// API validation rejects bad input before it reaches wasm.
assert.throws(() => world.setTimestep(0), /timestep/, 'timestep 0 rejected');
assert.throws(() => world.setTimestep(2), /timestep/, 'timestep > 1 rejected');
assert.throws(() => world.raycast('nope', [0, 0, -1]), /origin/, 'bad origin rejected');
assert.throws(() => world.addBody({}), /collider/, 'addBody requires collider');

// --- Rapier descriptor surface: ColliderDesc math, density mass, chained state ---
assert.deepEqual(ColliderDesc.cuboid([1, 2, 3]).dims, [1, 2, 3], 'cuboid accepts array half extents');
assert.ok(Math.abs(ColliderDesc.cuboid(1, 2, 3).volume() - 48) < 1e-6, 'cuboid volume is 8hxhyhz');
assert.ok(Math.abs(ColliderDesc.ball(0.5).volume() - (4 / 3) * Math.PI * 0.125) < 1e-6, 'ball volume');
{
  const capVol = ColliderDesc.capsule(0.5, 0.25).volume();
  const expected = Math.PI * 0.0625 * 1.0 + (4 / 3) * Math.PI * 0.015625;
  assert.ok(Math.abs(capVol - expected) < 1e-6, 'capsule volume = cylinder + caps');
}
{
  const descBody = world.addBody({
    node: engine._g3_asset_node(-1, -1),
    body: RigidBodyDesc.dynamic()
      .setTranslation([30, 8, -30])
      .setRotation([0, 0.3, 0])
      .setLinvel([1, 0, 0])
      .setAngvel([0, 0, 1]),
    collider: ColliderDesc.cuboid([0.5, 0.5, 0.5]).setDensity(4),
  });
  // density 4 over a unit cube (8 * 0.125) gives mass 4.
  assert.ok(Math.abs(descBody.mass() - 4) < 1e-4, `density-derived mass (got ${descBody.mass()})`);
  descBody.setBodyType(BodyType.FIXED);
  assert.ok(descBody.isFixed() && !descBody.isDynamic() && !descBody.isKinematic(),
    'setBodyType FIXED');
  assert.equal(descBody.mass(), 0, 'fixed body mass is zero');
  descBody.setBodyType(BodyType.DYNAMIC);
  assert.ok(descBody.isDynamic() && Math.abs(descBody.mass() - 4) < 1e-4,
    'dynamic restores the pre-fixed mass');
  descBody.setBodyType(BodyType.KINEMATIC_VELOCITY);
  assert.ok(descBody.isKinematic() && !descBody.isDynamic(), 'kinematic velocity type');
  assert.throws(() => descBody.setBodyType(99), /body type/, 'unknown body type rejected');
  descBody.setBodyType(BodyType.DYNAMIC);
  assert.ok(descBody.isDynamic(), 'body type round-trips back to dynamic');
  descBody.remove();
}

// Fixed bodies reject every dynamic-only operation.
assert.throws(() => floor.applyImpulse([0, 1, 0]), /impulse/, 'impulse on fixed body rejected');
assert.throws(() => floor.addForce([0, 1, 0]), /force/, 'force on fixed body rejected');
assert.throws(() => floor.addTorque([0, 1, 0]), /torque/, 'torque on fixed body rejected');
assert.throws(() => floor.applyImpulseAtPoint([0, 1, 0], [0, 0, 0]), /impulse/, 'impulse-at-point on fixed rejected');
assert.throws(() => floor.sleep(), /sleep/, 'sleep on fixed body rejected');
assert.throws(() => floor.setMass(-1), /mass/, 'negative mass rejected');

// Kinematic-velocity bodies follow linvel with no gravity and shove dynamics.
world.setGravity(0, 0, 0);
const kinVel = world.addBody({
  node: engine._g3_asset_node(-1, -1),
  // Position goes on the desc: options.position would run after setLinvel
  // and teleport-zero the velocity.
  body: RigidBodyDesc.kinematicVelocityBased()
    .setTranslation([0, 6, -20])
    .setLinvel([4, 0, 0]),
  collider: ColliderDesc.ball(0.4),
});
const shoved = world.addBody({
  node: engine._g3_asset_node(-1, -1),
  body: RigidBodyDesc.dynamic(),
  collider: ColliderDesc.ball(0.4),
  position: [1.5, 6, -20],
});
for (let i = 0; i < 60; i++) world.step();
{
  const kt = kinVel.translation();
  assert.ok(kt[0] > 3.5 && Math.abs(kt[1] - 6) < 0.2,
    `kinematic velocity ignores gravity (pos=${kt.map(v => v.toFixed(2))})`);
  assert.ok(shoved.translation()[0] > 2.2,
    `kinematic body shoved the dynamic ball (x=${shoved.translation()[0].toFixed(2)})`);
}
world.setGravity(0, -9.81, 0);

// A settled body reports sane contact data, then auto-sleeps.
const restBall = world.addBody({
  node: engine._g3_asset_node(-1, -1),
  body: RigidBodyDesc.dynamic(),
  collider: ColliderDesc.ball(0.4),
  position: [5, 2, -5],
});
for (let i = 0; i < 400; i++) world.step();
{
  const ry = restBall.translation()[1];
  assert.ok(ry > 0.3 && ry < 0.6, `rest ball settled on floor (y=${ry.toFixed(3)})`);
  const rc = world.contacts().find(c => c.a === restBall.id || c.b === restBall.id);
  assert.ok(rc, 'resting ball reports a contact');
  assert.ok(Math.abs(Math.hypot(rc.normal[0], rc.normal[1], rc.normal[2]) - 1) < 0.01,
    'contact normal is unit length');
  assert.ok(rc.point[1] > -0.5 && rc.point[1] < 0.5,
    `contact point near the floor plane (y=${rc.point[1].toFixed(3)})`);
  assert.ok(rc.penetration >= -0.01, `contact penetration sane (${rc.penetration})`);
  assert.ok(restBall.isSleeping(), 'settled body auto-sleeps');
}

// Raycast alias, numeric options, and hit payload shape.
assert.ok(world.castRay([0, 5, 0], [0, -1, 0], 10), 'castRay alias hits the floor');
assert.equal(world.raycast([0, 50, 0], [0, 1, 0], 10), null, 'numeric maxDist miss returns null');
{
  const hitInfo = world.raycast([0, 5, 0], [0, -1, 0], { maxDist: 10 });
  assert.ok(hitInfo && Number.isInteger(hitInfo.body) && hitInfo.body >= 0, 'raycast reports a body id');
  assert.ok(Math.abs(Math.hypot(hitInfo.normal[0], hitInfo.normal[1], hitInfo.normal[2]) - 1) < 0.01,
    'raycast normal is unit length');
  assert.ok(hitInfo.point.length === 3 && hitInfo.point.every(Number.isFinite), 'raycast point is vec3');
}

// CollisionEventQueue accumulates across steps and drains exactly once.
{
  const evQ = new CollisionEventQueue();
  const evBall = world.addBody({
    node: engine._g3_asset_node(-1, -1),
    body: RigidBodyDesc.dynamic(),
    collider: ColliderDesc.ball(0.4),
    position: [8, 3, -8],
  });
  const seen = [];
  for (let i = 0; i < 200; i++) world.step(evQ);
  evQ.drainCollisionEvents((a, b, started) => seen.push([a, b, started]));
  assert.ok(seen.length > 0, `events accumulated across steps (${seen.length})`);
  assert.ok(seen.every(([a, b, s]) => Number.isInteger(a) && Number.isInteger(b) && typeof s === 'boolean'),
    'event payload carries body ids and a started flag');
  let second = 0;
  evQ.drainCollisionEvents(() => second++);
  assert.equal(second, 0, 'second drain is empty');
  evBall.remove();
}

// gravity/waterLevel accessors, including the {x,y,z} object form.
assert.deepEqual(world.gravity, [0, -9.81, 0], 'gravity getter');
world.gravity = { x: 0, y: -1, z: 0 };
assert.deepEqual(world.gravity, [0, -1, 0], 'gravity setter accepts {x,y,z}');
world.setGravity(0, -9.81, 0);
world.waterLevel = 1.5;
assert.equal(world.waterLevel, 1.5, 'waterLevel setter');
world.clearWater();
assert.equal(world.waterLevel, null, 'waterLevel cleared');

// removeRigidBody alias and stale-handle rejection.
{
  const aliasBody = world.addBody({
    node: engine._g3_asset_node(-1, -1),
    body: RigidBodyDesc.dynamic(),
    collider: ColliderDesc.ball(0.4),
    position: [70, 5, -20],
  });
  world.removeRigidBody(aliasBody.id);
  assert.throws(() => world.getBody(aliasBody.id).translation(), /Unknown physics body/,
    'removeRigidBody tombstones the id');
  assert.throws(() => world.removeBody(99999), /Unknown physics body/, 'removeBody rejects bad id');
  assert.throws(() => world.addBody({ node: -1, collider: ColliderDesc.ball(0.4) }),
    /create physics body/, 'negative node id rejected');
  assert.throws(() => world.addBody({
    node: engine._g3_asset_node(-1, -1), collider: ColliderDesc.ball(0),
  }), /create physics body/, 'zero-radius collider rejected');
  assert.throws(() => world.setWaterLevel(NaN), /water level/, 'NaN water level rejected');
}

// --- raw g3_phys_* exports: argument guards the JS facade never sends ---
{
  // Timestep bounds at the wasm boundary.
  assert.ok(!engine._g3_phys_set_timestep(0), 'timestep 0 rejected');
  assert.ok(!engine._g3_phys_set_timestep(-0.5), 'negative timestep rejected');
  assert.ok(!engine._g3_phys_set_timestep(1.5), 'timestep > 1 rejected');
  assert.ok(engine._g3_phys_set_timestep(0.25), 'timestep 0.25 accepted');
  engine._g3_phys_set_timestep(1 / 60);

  // ColliderDesc constructors reject bad shapes before allocating a body.
  const nn = engine._g3_asset_node(-1, -1);
  assert.equal(engine._g3_phys_body_cuboid(nn, -0.5, 0.5, 0.5, 1), -1, 'negative cuboid half extent rejected');
  assert.equal(engine._g3_phys_body_cuboid(nn, 0.5, 0.5, 0.5, -1), -1, 'negative mass rejected');
  assert.equal(engine._g3_phys_body_ball(nn, 0, 1), -1, 'zero ball radius rejected');
  assert.equal(engine._g3_phys_body_ball(nn, NaN, 1), -1, 'NaN ball radius rejected');
  assert.equal(engine._g3_phys_body_capsule(nn, -0.5, 0.5, 1), -1, 'negative capsule half length rejected');
  assert.equal(engine._g3_phys_body_ball(-1, 0.5, 1), -1, 'body on node -1 rejected');
  assert.equal(engine._g3_phys_body_ball(nn, 0.5, NaN), -1, 'NaN mass rejected');

  // mass == 0 creates a fixed body; mass > 0 dynamic.
  const fixedId = engine._g3_phys_body_ball(nn, 0.4, 0);
  assert.ok(fixedId >= 0, 'fixed ball body created');
  assert.ok(!engine._g3_phys_body_dynamic(fixedId) && !engine._g3_phys_body_kinematic(fixedId),
    'mass-0 body is neither dynamic nor kinematic');
  assert.equal(engine._g3_phys_body_mass(fixedId), 0, 'fixed body mass reads 0');
  const dynId = engine._g3_phys_body_cuboid(nn, 0.4, 0.4, 0.4, 2);
  assert.ok(engine._g3_phys_body_dynamic(dynId), 'mass>0 body is dynamic');

  // Read-back slices must hold at least 3 floats (contacts 9, raycast 8).
  const small = engine._malloc(8 * 4);
  const sh = engine._malloc(SLICE_HEADER_BYTES);
  try {
    writeSliceHeader(engine, sh, small, 2);
    assert.ok(!engine._g3_phys_body_pos(dynId, sh), 'body_pos rejects 2-float slice');
    assert.ok(!engine._g3_phys_body_vel(dynId, sh), 'body_vel rejects 2-float slice');
    assert.ok(!engine._g3_phys_body_angvel(dynId, sh), 'body_angvel rejects 2-float slice');
    assert.ok(!engine._g3_phys_body_rot(dynId, sh), 'body_rot rejects 2-float slice');
    writeSliceHeader(engine, sh, small, 8);
    assert.ok(!engine._g3_phys_contact(0, sh), 'contact rejects 8-float slice (needs 9)');
    writeSliceHeader(engine, sh, small, 7);
    assert.ok(!engine._g3_phys_raycast(0, 5, 0, 0, -1, 0, 10, sh), 'raycast rejects 7-float slice (needs 8)');
    assert.ok(!engine._g3_phys_raycast_filtered(0, 5, 0, 0, -1, 0, 10, -1, sh),
      'filtered raycast rejects short slice');
    // Out-of-range ids and counts fail cleanly.
    writeSliceHeader(engine, sh, small, 9);
    assert.ok(!engine._g3_phys_contact(999999, sh), 'contact rejects out-of-range index');
    assert.ok(!engine._g3_phys_body_pos(999999, sh), 'body_pos rejects bad id');
    assert.ok(!engine._g3_phys_body_dynamic(999999) && !engine._g3_phys_body_kinematic(999999),
      'type queries reject bad id');
    assert.ok(!engine._g3_phys_body_is_sleeping(999999), 'is_sleeping rejects bad id');
    assert.ok(!engine._g3_phys_body_sleep(999999) && !engine._g3_phys_body_wake(999999),
      'sleep/wake reject bad id');
    assert.ok(!engine._g3_phys_body_remove(999999), 'remove rejects bad id');
    assert.equal(engine._g3_phys_body_mass(999999), 0, 'mass of bad id reads 0');
    // Fixed bodies reject dynamic-only ops at the wasm layer too.
    assert.ok(!engine._g3_phys_body_apply_impulse(fixedId, 0, 1, 0), 'impulse on fixed body rejected');
    assert.ok(!engine._g3_phys_body_add_force(fixedId, 0, 1, 0), 'force on fixed body rejected');
    assert.ok(!engine._g3_phys_body_apply_torque(fixedId, 0, 1, 0), 'torque on fixed body rejected');
    assert.ok(!engine._g3_phys_body_sleep(fixedId), 'sleep on fixed body rejected');
    // Force/torque accumulate on dynamic bodies and reset cleanly.
    assert.ok(engine._g3_phys_body_add_force(dynId, 0, 10, 0), 'force accepted on dynamic body');
    assert.ok(engine._g3_phys_body_apply_torque(dynId, 0, 0, 5), 'torque accepted on dynamic body');
    assert.ok(engine._g3_phys_body_reset_force(dynId) && engine._g3_phys_body_reset_torque(dynId),
      'force/torque reset');
    // set_mass flips dynamic<->fixed; sync pulls the node pose back.
    assert.ok(engine._g3_phys_body_set_mass(dynId, 0), 'set_mass to 0 accepted');
    assert.ok(!engine._g3_phys_body_dynamic(dynId), 'mass-0 body no longer dynamic');
    assert.ok(engine._g3_phys_body_set_mass(dynId, 2), 'set_mass restores dynamic');
    assert.ok(engine._g3_phys_body_sync(dynId), 'body_sync accepted');
    // raycast_filtered honours the exclude id.
    writeSliceHeader(engine, sh, small, 8);
    const f32 = () => new Float32Array(engine.HEAPF32.buffer, small, 8);
    const anyHit = engine._g3_phys_raycast(0, 50, 0, 0, -1, 0, 100, sh);
    const hitBody = anyHit ? f32()[0] : -1;
    const filtered = engine._g3_phys_raycast_filtered(0, 50, 0, 0, -1, 0, 100, dynId, sh);
    if (filtered) assert.notEqual(f32()[0], dynId, 'filtered raycast never returns the excluded body');
    if (hitBody === dynId) assert.ok(filtered, 'exclusion reveals the next body behind it');
  } finally {
    engine._free(small); engine._free(sh);
  }
}

// world.clear() empties the sim; bodies can still be created after.
world.clear();
assert.equal(world.contacts().length, 0, 'clear empties contacts');
const after = world.addBody({
  node: engine._g3_asset_node(-1, -1),
  body: RigidBodyDesc.dynamic(),
  collider: ColliderDesc.ball(0.4),
  position: [0, 5, 0],
});
assert.ok(after.id >= 0, 'body creation survives clear');
world.dispose();

// Releasing a parent node: the handle tombstones but the node stays in the
// compose graph — children keep the released parent's transform.
{
  const rp = engine._g3_asset_node(-1, -1);
  const rc = engine._g3_asset_node(-1, rp);
  engine._g3_asset_matrix16(rp,
    1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1);
  engine._g3_asset_matrix16(rc,
    1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1);
  const epoch = engine._g3_asset_scene_epoch();
  assert.ok(engine._g3_asset_node_release(rp, engine._g3_asset_node_generation(rp), epoch),
    'parent release accepted');
  assert.ok(engine._g3_asset_node_valid(rc, engine._g3_asset_node_generation(rc), epoch),
    'child survives parent release');
  engine._g3_asset_pick(0, 0, 1); // must not trap on the dead parent link
  const { world: cw } = readNodeWorld(engine, rc);
  assert.deepEqual(cw.slice(12, 15), [6, 0, 0],
    'orphaned child keeps released parent transform (5 + 1)');
}

console.log('asset bridge E2E checks passed (nodes, materials+shaders, camera/lights/shadows/render-state, mesh/render-target guards, world compose, matrix16/bulk/element/clamp, physics gravity/collision/raycast/impulse/force/torque/water/velocity/events/sleep/kinematic/body-types/raw-exports/clear)');
process.exit(0);
