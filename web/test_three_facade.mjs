// Node checks for the Three.js-compatible facade (web/three.js) against a
// recording mock of the wasm engine bridge. No WebGL is required: the mock
// implements every _g3_* symbol the facade calls.

import assert from 'node:assert/strict';
import * as THREE from './three.js';
import { GLTFLoader } from './gltf-loader.js';

function createMockEngine() {
  const calls = [];
  const record = name => (...args) => { calls.push([name, ...args]); };
  let nextNode = 1, nextMesh = 1, nextMaterial = 1, nextCamera = 1, nextTexture = 1, meshVertices = 0, meshTriangles = 0;
  const engine = {
    calls,
    HEAPU8: new Uint8Array(1 << 20),
    _malloc: size => { engine._mallocSize = size; const p = engine._heapTop; engine._heapTop = p + ((size + 15) & ~15); return p; },
    _heapTop: 4096,
    _free: record('_free'),
    _g3_host_set_canvas: record('_g3_host_set_canvas'),
    _g3_host_start: (w, h) => { calls.push(['_g3_host_start', w, h]); return 1; },
    _g3_app_frame: record('_g3_app_frame'),
    _g3_app_shutdown: record('_g3_app_shutdown'),
    _g3_input_resize: record('_g3_input_resize'),
    _g3_asset_lights_begin: () => 7,
    _g3_asset_lights_clear: record('_g3_asset_lights_clear'),
    _g3_asset_lights_release: record('_g3_asset_lights_release'),
    _g3_asset_lights_active: () => 7,
    _g3_asset_light_directional: record('_g3_asset_light_directional'),
    _g3_asset_light_point: record('_g3_asset_light_point'),
    _g3_asset_light_spot: record('_g3_asset_light_spot'),
    _g3_asset_light_point_shadow: record('_g3_asset_light_point_shadow'),
    _g3_asset_light_spot_shadow: record('_g3_asset_light_spot_shadow'),
    _g3_asset_light_key: record('_g3_asset_light_key'),
    _g3_asset_light_key_shadow: record('_g3_asset_light_key_shadow'),
    _g3_asset_light_key_shadow_clear: record('_g3_asset_light_key_shadow_clear'),
    _g3_asset_shadow_resolution: record('_g3_asset_shadow_resolution'),
    _g3_asset_shadow_filter_radius: record('_g3_asset_shadow_filter_radius'),
    _g3_asset_scene_epoch: () => 1,
    _g3_asset_node: (mesh, parent) => { calls.push(['_g3_asset_node', mesh, parent]); return nextNode++; },
    _g3_asset_node_generation: () => 1,
    _g3_asset_node_valid: () => 1,
    _g3_asset_node_release: record('_g3_asset_node_release'),
    _g3_asset_node_material: record('_g3_asset_node_material'),
    _g3_asset_matrix: record('_g3_asset_matrix'),
    _g3_asset_mesh_begin: () => { meshVertices = 0; meshTriangles = 0; calls.push(['_g3_asset_mesh_begin']); },
    _g3_asset_vertex: (...args) => { meshVertices++; calls.push(['_g3_asset_vertex', ...args]); },
    _g3_asset_triangle: () => { meshTriangles++; },
    _g3_asset_mesh_end: () => { calls.push(['_g3_asset_mesh_end', meshVertices, meshTriangles]); return nextMesh++; },
    _g3_asset_mesh_generation: () => 1,
    _g3_asset_mesh_valid: () => 1,
    _g3_asset_release_mesh: record('_g3_asset_release_mesh'),
    _g3_asset_material: (...args) => { calls.push(['_g3_asset_material', ...args]); return nextMaterial++; },
    _g3_asset_material_specular: record('_g3_asset_material_specular'),
    _g3_host_material_shader_create: (...args) => { calls.push(['_g3_host_material_shader_create', ...args]); return 42; },
    _g3_asset_material_shader_release: record('_g3_asset_material_shader_release'),
    _g3_asset_material_set_shader: record('_g3_asset_material_set_shader'),
    _g3_asset_material_user: record('_g3_asset_material_user'),
    _g3_asset_material_lut: record('_g3_asset_material_lut'),
    _g3_host_texture_3d: (...args) => { calls.push(['_g3_host_texture_3d', ...args]); return nextTexture++; },
    _g3_host_texture_f16: (...args) => { calls.push(['_g3_host_texture_f16', ...args]); return nextTexture++; },
    _g3_host_texture_3d_f16: (...args) => { calls.push(['_g3_host_texture_3d_f16', ...args]); return nextTexture++; },
    _g3_host_raw_shader_create: (...args) => { calls.push(['_g3_host_raw_shader_create', ...args]); return 100; },
    _g3_asset_raw_shader_release: record('_g3_asset_raw_shader_release'),
    _g3_host_raw_shader_uniform: record('_g3_host_raw_shader_uniform'),
    _g3_host_raw_shader_uniform_texture: record('_g3_host_raw_shader_uniform_texture'),
    _g3_asset_material_uv_transform: record('_g3_asset_material_uv_transform'),
    _g3_asset_material_generation: () => 1,
    _g3_asset_material_valid: () => 1,
    _g3_asset_release_material: record('_g3_asset_release_material'),
    _g3_asset_texture: () => nextTexture++,
    _g3_asset_texture_generation: () => 1,
    _g3_asset_texture_valid: () => 1,
    _g3_asset_release_texture: record('_g3_asset_release_texture'),
    _g3_host_texture: record('_g3_host_texture'),
    _g3_host_texture_srgb: record('_g3_host_texture_srgb'),
    _g3_host_texture_wrap: record('_g3_host_texture_wrap'),
    _g3_host_texture_filter: record('_g3_host_texture_filter'),
    _g3_asset_environment_map: record('_g3_asset_environment_map'),
    _g3_asset_environment_rotation: record('_g3_asset_environment_rotation'),
    _g3_asset_material_environment: record('_g3_asset_material_environment'),
    _g3_asset_camera_add: (...args) => { calls.push(['_g3_asset_camera_add', ...args]); return nextCamera++; },
    _g3_asset_camera_update: record('_g3_asset_camera_update'),
    _g3_asset_camera_select: record('_g3_asset_camera_select'),
    _g3_asset_camera_view_offset: record('_g3_asset_camera_view_offset'),
    _g3_asset_camera_remove: record('_g3_asset_camera_remove'),
    _g3_asset_camera_active: () => 1,
    _g3_asset_ambient: record('_g3_asset_ambient'),
    _g3_asset_background: record('_g3_asset_background'),
    _g3_asset_fog: record('_g3_asset_fog'),
    _g3_asset_environment_lighting: record('_g3_asset_environment_lighting'),
    _g3_asset_output_srgb: record('_g3_asset_output_srgb'),
    _g3_asset_tone_mapping: record('_g3_asset_tone_mapping'),
    _g3_asset_exposure: record('_g3_asset_exposure'),
    _g3_asset_render_target_create: () => 77,
    _g3_asset_render_target_select: record('_g3_asset_render_target_select'),
    _g3_host_render_target_read: record('_g3_host_render_target_read'),
  };
  return engine;
}

function createCanvas() {
  return {
    id: '', width: 0, height: 0, style: {},
    getContext: () => null,
    getBoundingClientRect: () => ({ width: 800, height: 600 }),
  };
}

const named = (engine, name) => engine.calls.filter(call => call[0] === name);

// Layers filter each object independently, including lights and raycasts.
{
  const layers = new THREE.Layers();
  layers.enable(31);
  assert.equal(layers.isEnabled(31), true);
  layers.toggle(0);
  assert.equal(layers.isEnabled(0), false);
  layers.disable(31);
  assert.equal(layers.mask, 0);
  layers.enableAll();
  assert.equal(layers.isEnabled(31), true);
  layers.disableAll();
  assert.equal(layers.test(new THREE.Layers()), false);

  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
  const parent = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  const child = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  parent.layers.set(1);
  parent.add(child);
  scene.add(parent);
  const light = new THREE.PointLight();
  light.layers.set(1);
  scene.add(light);
  renderer.render(scene, camera);
  assert.deepEqual(named(engine, '_g3_asset_node').map(c => c[1]), [-1, -1, 1]);
  assert.equal(named(engine, '_g3_asset_light_point').length, 0);
  const raycaster = new THREE.Raycaster(new THREE.Vector3(0, 0, 5));
  assert.equal(raycaster.intersectObject(parent).some(hit => hit.object === child), true);
  assert.equal(raycaster.intersectObject(parent).some(hit => hit.object === parent), false);
  raycaster.layers.set(1);
  assert.equal(raycaster.intersectObject(parent).some(hit => hit.object === parent), true);
  camera.layers.set(1);
  renderer.render(scene, camera);
  assert.equal(named(engine, '_g3_asset_light_point').length, 1);
  assert.ok(named(engine, '_g3_asset_node').slice(3).some(c => c[1] > 0));
  renderer.dispose();
}

{
  const a = new THREE.Layers(), b = new THREE.Layers();
  assert.equal(a.mask, 1);
  assert.equal(a.test(b), true);
  b.set(2);
  assert.equal(a.test(b), false);
  a.enable(2);
  assert.equal(a.test(b), true);
  assert.equal(a.isEnabled(0), true, 'enable preserves other channels');
  a.disable(0);
  assert.equal(a.mask, 4);
  a.toggle(2);
  assert.equal(a.test(b), false);
  a.toggle(2);
  assert.equal(a.test(b), true);
  a.set(31);
  b.set(31);
  assert.equal(a.mask, 0x80000000);
  assert.equal(a.test(b), true, 'highest channel participates in intersections');
  a.enableAll();
  assert.equal(a.mask, 0xffffffff);
  a.disableAll();
  assert.equal(a.isEnabled(31), false);
  assert.notEqual(new THREE.Object3D().layers, new THREE.Object3D().layers);
}

{
  const root = new THREE.Group();
  root.layers.set(3);
  const geometry = new THREE.BoxGeometry();
  const material = new THREE.MeshBasicMaterial();
  const near = new THREE.Mesh(geometry, material);
  const instances = new THREE.InstancedMesh(geometry, material, 1);
  instances.setMatrixAt(0, new THREE.Matrix4());
  instances.position.z = -3;
  instances.layers.set(2);
  root.add(near, instances);
  const raycaster = new THREE.Raycaster(new THREE.Vector3(0, 0, 5));
  assert.deepEqual(raycaster.intersectObject(root, false), []);
  assert.deepEqual(raycaster.intersectObject(root).map(hit => hit.object), [near]);
  raycaster.layers.enable(2);
  const hits = raycaster.intersectObject(root);
  assert.deepEqual(hits.map(hit => hit.object), [near, instances]);
  assert.equal(hits[1].instanceId, 0);
  raycaster.layers.disable(0);
  assert.deepEqual(raycaster.intersectObjects([near, instances]).map(hit => hit.object), [instances]);
  raycaster.layers.disableAll();
  assert.deepEqual(raycaster.intersectObject(root), []);
}

{
  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
  const parent = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  parent.position.x = 7;
  parent.layers.set(1);
  const child = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  parent.add(child);
  const ambient = new THREE.AmbientLight(0xffffff, 0.5);
  ambient.layers.set(1);
  const hidden = new THREE.Group();
  hidden.visible = false;
  hidden.add(new THREE.PointLight());
  scene.add(parent, ambient, hidden);
  renderer.render(scene, camera);
  assert.deepEqual(named(engine, '_g3_asset_ambient').at(-1).slice(1), [0, 0, 0, 1]);
  assert.equal(named(engine, '_g3_asset_light_point').length, 0);
  assert.equal(child.matrixWorld.elements[12], 7, 'filtered parent still transforms child');
  assert.deepEqual(named(engine, '_g3_asset_node').map(call => call[1]), [-1, -1, 1]);

  camera.layers.set(1);
  renderer.render(scene, camera);
  assert.deepEqual(named(engine, '_g3_asset_ambient').at(-1).slice(1), [0.5, 0.5, 0.5, 1]);
  assert.deepEqual(named(engine, '_g3_asset_node').slice(3).map(call => call[1]), [2, -1]);
  assert.ok(named(engine, '_g3_asset_node_release').length >= 2, 'old layer records released');
  camera.layers.enable(0);
  renderer.render(scene, camera);
  assert.ok(named(engine, '_g3_asset_node').at(-1)[1] > 0, 'child returns when camera enables its layer');
  renderer.dispose();
}

{
  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
  const instances = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 2);
  instances.setMatrixAt(0, new THREE.Matrix4());
  instances.setMatrixAt(1, new THREE.Matrix4().makeTranslation(2, 0, 0));
  instances.layers.set(2);
  scene.add(instances);
  renderer.render(scene, camera);
  assert.deepEqual(named(engine, '_g3_asset_node').map(call => call[1]), [-1, -1]);
  camera.layers.enable(2);
  renderer.render(scene, camera);
  assert.deepEqual(named(engine, '_g3_asset_node').slice(2).map(call => call[1]), [1, 1]);
  const releasedBefore = named(engine, '_g3_asset_node_release').length;
  camera.layers.disable(2);
  renderer.render(scene, camera);
  assert.equal(named(engine, '_g3_asset_node_release').length - releasedBefore, 2);
  renderer.dispose();
}

// --- scene graph sync -------------------------------------------------------

{
  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x112233);
  scene.add(new THREE.AmbientLight(0xffffff, 0.5));
  const sun = new THREE.DirectionalLight(0xffeebb, 2);
  sun.position.set(1, 2, 3);
  scene.add(sun);
  const camera = new THREE.PerspectiveCamera(40, 4 / 3, 0.1, 50);
  camera.position.set(0, 0, 5);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
  geometry.setIndex([0, 1, 2]);
  const material = new THREE.MeshStandardMaterial({ color: '#ff0000', metalness: 0.5, roughness: 0.25 });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(1, 2, 3);
  scene.add(mesh);

  renderer.render(scene, camera);

  // Two engine nodes: the scene root (mesh -1, parent -1) and the mesh,
  // parented under the scene node and carrying the uploaded mesh id.
  const nodes = named(engine, '_g3_asset_node');
  assert.equal(nodes.length, 2, 'scene and mesh each get an engine node');
  assert.deepEqual(nodes[0].slice(1), [-1, -1]);
  assert.deepEqual(nodes[1].slice(1), [1, 1]); // mesh id 1, parent node 1

  // The mesh node (engine id 2) receives the uploaded material (id 1).
  const nodeMaterialCalls = named(engine, '_g3_asset_node_material');
  assert.equal(nodeMaterialCalls.length, 1);
  assert.deepEqual(nodeMaterialCalls[0].slice(1), [2, 1]);

  // Geometry upload: 3 vertices, 1 triangle.
  assert.ok(named(engine, '_g3_asset_mesh_end').some(call => call[1] === 3 && call[2] === 1),
    'geometry uploads 3 vertices and 1 triangle');

  // Material upload carries linear-space colour and PBR parameters.
  const materialCalls = named(engine, '_g3_asset_material');
  assert.equal(materialCalls.length, 1);
  const args = materialCalls[0].slice(1);
  assert.ok(Math.abs(args[0] - 1) < 1e-6 && args[1] < 0.01 && args[2] < 0.01, 'red stays red in linear space');
  assert.equal(args[7], 0.5);   // metallic
  assert.equal(args[8], 0.25);  // roughness
  assert.equal(args[18], 0);    // single sided
  assert.equal(args[19], 0);    // lit
  assert.ok(named(engine, '_g3_asset_material_specular').length === 1, 'dielectric specular applied');

  // Camera added once and selected.
  assert.equal(named(engine, '_g3_asset_camera_add').length, 1);
  assert.equal(named(engine, '_g3_asset_camera_select').length, 1);
  const camArgs = named(engine, '_g3_asset_camera_add')[0].slice(1);
  assert.equal(camArgs[9], 40 * Math.PI / 180, 'fov converted to radians');
  assert.ok(Math.abs(camArgs[2] - 5) < 1e-6, 'camera sits at z=5');

  // Lights: ambient sum plus one directional.
  assert.equal(named(engine, '_g3_asset_light_directional').length, 1);
  const ambientCalls = named(engine, '_g3_asset_ambient');
  assert.equal(ambientCalls.length, 1);
  assert.ok(Math.abs(ambientCalls[0][1] - 0.5) < 1e-6, 'ambient intensity folded into colour');

  // Background converted from sRGB hex to linear.
  const bg = named(engine, '_g3_asset_background')[0];
  const expected = c => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  assert.ok(Math.abs(bg[1] - expected(0x11 / 255)) < 1e-4, 'background r linearized');

  // Frame advanced with a sane dt.
  const frames = named(engine, '_g3_app_frame');
  assert.equal(frames.length, 1);
  assert.ok(frames[0][1] > 0 && frames[0][1] <= 0.1);
}

// --- directional light shadows ---------------------------------------------------

{
  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  await renderer.init();

  const scene = new THREE.Scene();
  const sun = new THREE.DirectionalLight(0xffffff, 1);
  sun.position.set(0, 10, 0);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.001;
  sun.shadow.normalBias = 0.02;
  sun.shadow.camera.left = -4;
  sun.shadow.camera.right = 4;
  sun.shadow.camera.top = 4;
  sun.shadow.camera.bottom = -4;
  scene.add(sun);
  renderer.render(scene, new THREE.PerspectiveCamera());

  // The shadow-casting directional is routed to the primary light slot, not
  // the eight-light array: direction is the travel direction (target - pos).
  assert.equal(named(engine, '_g3_asset_light_directional').length, 0,
    'shadow caster leaves the extra-light array');
  const keyCalls = named(engine, '_g3_asset_light_key');
  assert.equal(keyCalls.length, 1);
  assert.deepEqual(keyCalls[0].slice(1, 4), [0, -1, 0], 'key light travels toward the target');

  // Shadow box: centred on the target (origin), extent reaches upstream to
  // the light (distance/2 + 1 = 6 beats the ortho half-size of 4), and the
  // bias folds normalBias into depth units over the extent*4 depth range.
  const shadowCalls = named(engine, '_g3_asset_light_key_shadow');
  assert.equal(shadowCalls.length, 1);
  const sc = shadowCalls[0].slice(1);
  assert.deepEqual(sc.slice(0, 3), [0, 0, 0], 'shadow box centred on target');
  assert.equal(sc[3], 6, 'extent reaches the light at distance 10');
  assert.ok(Math.abs(sc[4] - 0.02 / 24) < 1e-9, 'normalBias converted to depth units');

  assert.deepEqual(named(engine, '_g3_asset_shadow_resolution')[0].slice(1), [1024],
    '2048 map clamps to the largest engine resolution');
  assert.deepEqual(named(engine, '_g3_asset_shadow_filter_radius')[0].slice(1), [2],
    'PCFSoft maps to the 5x5 PCF radius');

  // Turning shadows off restores the default key light and clears the map.
  renderer.shadowMap.enabled = false;
  renderer.render(scene, new THREE.PerspectiveCamera());
  assert.equal(named(engine, '_g3_asset_light_directional').length, 1,
    'without shadows the directional rejoins the light array');
  assert.ok(named(engine, '_g3_asset_light_key_shadow_clear').length >= 1,
    'shadow map cleared when disabled');
  const restore = named(engine, '_g3_asset_light_key').at(-1).slice(1);
  assert.deepEqual(restore.slice(0, 3), [-0.45, -0.8, -0.4], 'default key light restored');
}

// --- transform caching -------------------------------------------------------

{
  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const scene = new THREE.Scene();
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  mesh.geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
  scene.add(mesh);
  const camera = new THREE.PerspectiveCamera();

  renderer.render(scene, camera);
  const firstMatrixWrites = named(engine, '_g3_asset_matrix').length;
  assert.ok(firstMatrixWrites >= 16, 'initial matrices uploaded');

  renderer.render(scene, camera);
  assert.equal(named(engine, '_g3_asset_matrix').length, firstMatrixWrites,
    'unchanged transforms skip matrix uploads');

  mesh.position.x = 9;
  renderer.render(scene, camera);
  assert.ok(named(engine, '_g3_asset_matrix').length > firstMatrixWrites,
    'changed transform rewrites the matrix');
}

// --- geometry versioning -------------------------------------------------------

{
  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const scene = new THREE.Scene();
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  scene.add(mesh);
  renderer.render(scene, new THREE.PerspectiveCamera());
  const uploads = named(engine, '_g3_asset_mesh_end').length;
  assert.equal(uploads, 1);

  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 2, 0, 0, 0, 2, 0], 3));
  renderer.render(scene, new THREE.PerspectiveCamera());
  assert.equal(named(engine, '_g3_asset_mesh_end').length, 2, 'version bump re-uploads geometry');
  assert.equal(named(engine, '_g3_asset_release_mesh').length, 1, 'old mesh released');

  geometry.dispose();
  renderer.render(scene, new THREE.PerspectiveCamera());
  assert.equal(named(engine, '_g3_asset_mesh_end').length, 3, 'dispose re-uploads on next use');
}

// --- visibility and removal -----------------------------------------------------

{
  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const scene = new THREE.Scene();
  const group = new THREE.Group();
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  mesh.geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
  group.add(mesh);
  scene.add(group);
  renderer.render(scene, new THREE.PerspectiveCamera());
  const nodesBefore = named(engine, '_g3_asset_node').length;
  assert.equal(nodesBefore, 3, 'scene + group + mesh nodes');

  mesh.visible = false;
  renderer.render(scene, new THREE.PerspectiveCamera());
  assert.ok(named(engine, '_g3_asset_node_release').length >= 1, 'hidden mesh releases its node');

  mesh.visible = true;
  group.visible = false;
  renderer.render(scene, new THREE.PerspectiveCamera());
  const releasesAfterHide = named(engine, '_g3_asset_node_release').length;
  renderer.render(scene, new THREE.PerspectiveCamera());
  assert.equal(named(engine, '_g3_asset_node_release').length, releasesAfterHide,
    'steady-state hidden subtree does not re-release every frame');
}

// --- material updates ------------------------------------------------------------

{
  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const scene = new THREE.Scene();
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
  const material = new THREE.MeshBasicMaterial({ color: 0x00ff00, transparent: true, opacity: 0.5 });
  const mesh = new THREE.Mesh(geometry, material);
  scene.add(mesh);
  renderer.render(scene, new THREE.PerspectiveCamera());

  const first = named(engine, '_g3_asset_material')[0].slice(1);
  assert.equal(first[3], 0.5, 'opacity reaches material alpha');
  assert.equal(first[5], 2, 'transparent maps to alpha blend');
  assert.equal(first[19], 1, 'basic material is unlit');

  material.opacity = 0.25;
  renderer.render(scene, new THREE.PerspectiveCamera());
  const second = named(engine, '_g3_asset_material')[1].slice(1);
  assert.equal(second[3], 0.25, 'opacity change re-uploads material');
  assert.equal(named(engine, '_g3_asset_release_material').length, 1);
}

// --- custom material shaders ---------------------------------------------------------

{
  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const scene = new THREE.Scene();
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
  const customShader = { header: 'float g3_extra() { return 1.0; }', body: 'base *= g3_extra();' };
  const material = new THREE.MeshStandardMaterial({ color: 0xffffff });
  material.customShader = customShader;
  material.customUniforms = [1, 2, 3, 4, 5, 6, 7, 8];
  scene.add(new THREE.Mesh(geometry, material));
  renderer.render(scene, new THREE.PerspectiveCamera());

  const creates = named(engine, '_g3_host_material_shader_create');
  assert.equal(creates.length, 1, 'shader source uploaded once');
  assert.equal(creates[0].length, 7, 'create receives header, body and tail slices');
  const setCalls = named(engine, '_g3_asset_material_set_shader');
  assert.equal(setCalls.length, 1);
  assert.equal(setCalls[0][2], 42, 'engine shader id bound to material');
  const userCalls = named(engine, '_g3_asset_material_user');
  assert.equal(userCalls.length, 8, 'eight vec4 user slots uploaded');
  assert.deepEqual(userCalls.map(c => c.slice(3)), [[1, 2, 3, 4], [5, 6, 7, 8], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]);

  // A second material sharing the shader object reuses the compiled program.
  const other = new THREE.MeshStandardMaterial({ color: 0xffffff });
  other.customShader = customShader;
  scene.add(new THREE.Mesh(geometry, other));
  renderer.render(scene, new THREE.PerspectiveCamera());
  assert.equal(named(engine, '_g3_host_material_shader_create').length, 1, 'shared shader object compiles once');
  assert.equal(named(engine, '_g3_asset_material_set_shader').length, 2);
}

// --- 3D LUT textures ---------------------------------------------------------------

{
  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const scene = new THREE.Scene();
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
  const data = new Uint8Array(2 * 2 * 2 * 4).fill(128);
  const lut = new THREE.Data3DTexture(data, 2, 2, 2);
  const material = new THREE.MeshStandardMaterial({ color: 0xffffff });
  material.customShader = { header: '', body: 'col += vec3(0.0);', tail: 'col = clamp(col, 0.0, 1.0);' };
  material.lutTexture = lut;
  scene.add(new THREE.Mesh(geometry, material));
  renderer.render(scene, new THREE.PerspectiveCamera());

  const uploads = named(engine, '_g3_host_texture_3d');
  assert.equal(uploads.length, 1, '3D texture uploaded once');
  assert.deepEqual(uploads[0].slice(1, 4), [2, 2, 2], '3D dimensions passed through');
  const lutCalls = named(engine, '_g3_asset_material_lut');
  assert.equal(lutCalls.length, 1, 'lut bound to material');
  assert.equal(lutCalls[0][2], 1, 'lut id is the uploaded 3D texture');
}

// --- ShaderMaterial ---------------------------------------------------------------

{
  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const scene = new THREE.Scene();
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
  const material = new THREE.ShaderMaterial({
    uniforms: {
      sunDirection: { value: new THREE.Vector3(0, 1, 0) },
      tint: { value: new THREE.Color(0xff0000) },
      amount: { value: 0.5 },
      flags: { value: 3 },
      map: { value: null },
    },
    vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform vec3 sunDirection; void main() { gl_FragColor = vec4(sunDirection, 1.0); }\n#include <tonemapping_fragment>\n#include <colorspace_fragment>',
    transparent: true,
    side: THREE.BackSide,
  });
  scene.add(new THREE.Mesh(geometry, material));
  renderer.render(scene, new THREE.PerspectiveCamera());

  const creates = named(engine, '_g3_host_raw_shader_create');
  assert.equal(creates.length, 1, 'raw shader created once');
  assert.ok(creates[0][2] > 0 && creates[0][4] > 0, 'vertex and fragment slices uploaded');
  const setCalls = named(engine, '_g3_asset_material_set_shader');
  assert.equal(setCalls.at(-1)[2], 100, 'raw shader id bound to material');
  const uniforms = named(engine, '_g3_host_raw_shader_uniform');
  const uniformNames = uniforms.map(c => engine.HEAPU8.slice(c[2], c[2] + c[3]).reduce((s, b) => s + String.fromCharCode(b), ''));
  assert.ok(uniformNames.includes('sunDirection'), 'vec3 uniform uploaded');
  assert.ok(uniformNames.includes('tint'), 'color uniform uploaded as vec3');
  assert.ok(uniformNames.includes('amount'), 'float uniform uploaded');
  assert.ok(uniformNames.includes('flags'), 'number uniform uploaded');
  // Two meshes sharing the material reuse the program and skip re-upload.
  scene.add(new THREE.Mesh(geometry, material));
  renderer.render(scene, new THREE.PerspectiveCamera());
  assert.equal(named(engine, '_g3_host_raw_shader_create').length, 1, 'program not rebuilt');
  assert.equal(named(engine, '_g3_host_raw_shader_uniform').length, uniforms.length, 'uniforms not re-uploaded');
}

// --- half-float data textures -------------------------------------------------------

{
  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const scene = new THREE.Scene();
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
  const data = new Uint16Array(4 * 4 * 4);
  const lut = new THREE.Data3DTexture(data, 4, 4, 4);
  lut.type = THREE.HalfFloatType;
  const material = new THREE.ShaderMaterial({
    uniforms: { table: { value: lut } },
    vertexShader: 'void main() { gl_Position = vec4(position, 1.0); }',
    fragmentShader: 'uniform sampler3D table; void main() { gl_FragColor = texture(table, vec3(0.5)); }',
  });
  scene.add(new THREE.Mesh(geometry, material));
  renderer.render(scene, new THREE.PerspectiveCamera());

  const uploads = named(engine, '_g3_host_texture_3d_f16');
  assert.equal(uploads.length, 1, 'half-float 3D texture uploaded');
  assert.deepEqual(uploads[0].slice(1, 4), [4, 4, 4], 'f16 3D dimensions passed through');
  const texUniforms = named(engine, '_g3_host_raw_shader_uniform_texture');
  assert.equal(texUniforms.length, 1, 'sampler uniform bound');
  assert.equal(texUniforms[0][4], 1, 'sampler gets the uploaded texture id');
}

// --- custom vertex attributes -----------------------------------------------------

{
  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const scene = new THREE.Scene();

  // Interleaved position(3) + data(2) in one stride-5 buffer.
  const interleaved = new THREE.InterleavedBuffer(new Float32Array([
    0, 0, 0, 1, 0,
    1, 0, 0, 0, 1,
    0, 1, 0, 1, 1,
  ]), 5);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.InterleavedBufferAttribute(interleaved, 3, 0));
  geometry.setAttribute('dataVec', new THREE.InterleavedBufferAttribute(interleaved, 2, 3));
  geometry.setIndex([0, 1, 2]);

  const material = new THREE.ShaderMaterial({
    uniforms: {},
    defaultAttributeValues: { freshFlag: [0.7] },
    vertexShader: `attribute vec2 dataVec; attribute float freshFlag; attribute vec3 position;
      varying vec2 vData; varying float vFresh;
      void main() {
        vData = dataVec; vFresh = freshFlag;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: 'varying vec2 vData; void main() { gl_FragColor = vec4(vData, vFresh, 1.0); }',
  });
  scene.add(new THREE.Mesh(geometry, material));
  renderer.render(scene, new THREE.PerspectiveCamera());

  // 'dataVec' owns slot 0 (no uv attribute), 'freshFlag' fills slot 1 via
  // defaultAttributeValues since the geometry lacks it.
  const vertexCalls = named(engine, '_g3_asset_vertex');
  assert.equal(vertexCalls.length, 3, 'three vertices uploaded');
  const first = vertexCalls[0];
  assert.equal(first[7], 1, 'dataVec.x lands in slot0.x');
  assert.equal(first[8], 0, 'dataVec.y lands in slot0.y');
  assert.equal(first[9], 0.7, 'freshFlag default lands in slot1.x');
  assert.equal(first[10], 0, 'slot1.y stays zero');
  assert.equal(vertexCalls[1][7], 0, 'second vertex dataVec.x');
  assert.equal(vertexCalls[2][8], 1, 'third vertex dataVec.y');

  // The uploaded vertex source decodes attributes from packed channels and
  // drops the original attribute declarations.
  const create = named(engine, '_g3_host_raw_shader_create')[0];
  const vs = engine.HEAPU8.slice(create[1], create[1] + create[2])
    .reduce((s, b) => s + String.fromCharCode(b), '');
  assert.ok(!/attribute\s+vec2\s+dataVec/.test(vs), 'custom attribute declaration stripped');
  assert.ok(!/attribute\s+vec3\s+position/.test(vs), 'standard attribute declaration stripped');
  assert.ok(/vec2 dataVec = vec2\(_g3_uv01\.x,_g3_uv01\.y\)/.test(vs), 'dataVec decodes slot0');
  assert.ok(/float freshFlag = float\(_g3_uv01\.z\)/.test(vs), 'freshFlag decodes slot1');
}

// --- fog -------------------------------------------------------------------------

{
  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x334455, 0.02);
  scene.add(new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial()));
  renderer.render(scene, new THREE.PerspectiveCamera());
  const fogCalls = named(engine, '_g3_asset_fog');
  assert.equal(fogCalls.length, 1);
  assert.equal(fogCalls[0][4], 0.02, 'FogExp2 density passes through');

  scene.fog = null;
  renderer.render(scene, new THREE.PerspectiveCamera());
  assert.equal(named(engine, '_g3_asset_fog').at(-1)[4], 0, 'clearing fog zeroes density');
}

// --- size / output settings ---------------------------------------------------------

{
  const engine = createMockEngine();
  const canvas = createCanvas();
  const renderer = new THREE.WebGPURenderer({ canvas, engine, pixelRatio: 2 });
  renderer.setSize(400, 300, false);
  assert.equal(canvas.width, 800);
  assert.equal(canvas.height, 600);
  await renderer.init();
  assert.deepEqual(named(engine, '_g3_host_start')[0].slice(1), [800, 600]);

  renderer.setOutputColorSpace(THREE.LinearSRGBColorSpace);
  renderer.render(new THREE.Scene(), new THREE.PerspectiveCamera());
  assert.equal(named(engine, '_g3_asset_output_srgb').at(-1)[1], 0);

  renderer.setToneMapping(THREE.ACESFilmicToneMapping);
  renderer.render(new THREE.Scene(), new THREE.PerspectiveCamera());
  assert.equal(named(engine, '_g3_asset_tone_mapping').at(-1)[1], 2, 'ACES maps to the engine mode');
  renderer.setToneMapping(THREE.ReinhardToneMapping);
  assert.equal(named(engine, '_g3_asset_tone_mapping').at(-1)[1], 1, 'Reinhard maps to the engine mode');

  renderer.dispose();
  assert.equal(named(engine, '_g3_asset_lights_release').at(-1)[1], 7);
  assert.equal(named(engine, '_g3_app_shutdown').length, 1);
}

// --- primitive geometries ---------------------------------------------------------

{
  const box = new THREE.BoxGeometry(2, 3, 4);
  assert.equal(box.attributes.position.count, 24, 'box has 24 vertices');
  assert.equal(box.index.count, 36, 'box has 36 indices');
  const bp = box.attributes.position.array;
  let minX = 1e9, maxX = -1e9;
  for (let i = 0; i < bp.length; i += 3) { minX = Math.min(minX, bp[i]); maxX = Math.max(maxX, bp[i]); }
  assert.ok(Math.abs(minX + 1) < 1e-6 && Math.abs(maxX - 1) < 1e-6, 'box spans width');

  const sphere = new THREE.SphereGeometry(2, 16, 8);
  const sp = sphere.attributes.position.array;
  const sn = sphere.attributes.normal.array;
  assert.equal(sphere.attributes.position.count, (16 + 1) * (8 + 1));
  let maxR = 0, badNormal = 0;
  for (let i = 0; i < sp.length; i += 3) {
    maxR = Math.max(maxR, Math.hypot(sp[i], sp[i + 1], sp[i + 2]));
  }
  for (let i = 0; i < sn.length; i += 3) {
    const l = Math.hypot(sn[i], sn[i + 1], sn[i + 2]);
    if (Math.abs(l - 1) > 1e-3) badNormal++;
  }
  assert.ok(Math.abs(maxR - 2) < 1e-5, 'sphere radius respected');
  assert.equal(badNormal, 0, 'sphere normals are unit length');

  const plane = new THREE.PlaneGeometry(4, 2, 4, 2);
  assert.equal(plane.attributes.position.count, 15);
  assert.equal(plane.index.count, 48);
  assert.ok(Math.abs(plane.attributes.position.array[0] - -2) < 1e-6, 'plane centred on origin');

  const cyl = new THREE.CylinderGeometry(1, 0.5, 2, 12, 1);
  const cp = cyl.attributes.position.array;
  let topY = -1e9, botY = 1e9;
  for (let i = 0; i < cp.length; i += 3) { topY = Math.max(topY, cp[i + 1]); botY = Math.min(botY, cp[i + 1]); }
  assert.ok(Math.abs(topY - 1) < 1e-6 && Math.abs(botY + 1) < 1e-6, 'cylinder height centred');
  const open = new THREE.CylinderGeometry(1, 1, 1, 8, 1, true);
  assert.ok(open.index.count < cyl.index.count, 'openEnded drops the caps');

  const circle = new THREE.CircleGeometry(1, 8);
  assert.equal(circle.attributes.position.count, 10, 'circle fan has centre + seam-duplicated rim');
  const ring = new THREE.RingGeometry(0.5, 1, 8);
  assert.equal(ring.attributes.position.count, 18);
  const torus = new THREE.TorusGeometry(1, 0.25, 8, 16);
  assert.equal(torus.attributes.position.count, 9 * 17);
  assert.equal(torus.index.count, 8 * 16 * 6);

  // Cone reuses the cylinder generator with a zero top radius.
  const cone = new THREE.ConeGeometry(1, 2, 8, 1);
  assert.ok(cone.isConeGeometry);
  assert.equal(cone.index.count, 72, 'cone side + base cap indices');

  const capsule = new THREE.CapsuleGeometry(0.5, 1, 4, 8);
  const capp = capsule.attributes.position.array;
  let capMinY = 1e9, capMaxY = -1e9;
  for (let i = 0; i < capp.length; i += 3) { capMinY = Math.min(capMinY, capp[i + 1]); capMaxY = Math.max(capMaxY, capp[i + 1]); }
  assert.ok(Math.abs(capMinY + 1) < 1e-6 && Math.abs(capMaxY - 1) < 1e-6, 'capsule spans radius+halfLength');

  // Polyhedra: correct face counts and all normals point outward.
  const outward = g => {
    const p = g.attributes.position.array, idx = g.index.array;
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
      const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const cx = (p[a] + p[b] + p[c]) / 3, cy = (p[a + 1] + p[b + 1] + p[c + 1]) / 3, cz = (p[a + 2] + p[b + 2] + p[c + 2]) / 3;
      if (nx * cx + ny * cy + nz * cz < 0) return false;
    }
    return true;
  };
  assert.equal(new THREE.TetrahedronGeometry(1).index.count, 12);
  assert.equal(new THREE.OctahedronGeometry(1).index.count, 24);
  assert.equal(new THREE.IcosahedronGeometry(1).index.count, 60, 'icosahedron has 20 faces');
  assert.equal(new THREE.DodecahedronGeometry(1).index.count, 108, 'dodecahedron has 36 triangles');
  for (const g of [new THREE.TetrahedronGeometry(1), new THREE.OctahedronGeometry(1),
    new THREE.IcosahedronGeometry(1), new THREE.DodecahedronGeometry(1),
    new THREE.IcosahedronGeometry(1, 1), new THREE.DodecahedronGeometry(1, 1)]) {
    assert.ok(outward(g), 'polyhedron faces point outward');
  }

  const knot = new THREE.TorusKnotGeometry(1, 0.3, 16, 8);
  assert.ok(knot.attributes.position.count > 100 && knot.index.count > 0, 'torus knot generated');
  const lathe = new THREE.LatheGeometry([new THREE.Vector2(0, 0), new THREE.Vector2(1, 0), new THREE.Vector2(0.5, 1)], 8);
  assert.ok(lathe.attributes.position.count > 0 && lathe.index.count > 0, 'lathe generated');

  const curve = new THREE.CatmullRomCurve3([[0, 0, 0], [1, 1, 0], [2, 0, 0]]);
  const tube = new THREE.TubeGeometry(curve, 16, 0.2, 6);
  assert.ok(tube.attributes.position.count > 0 && tube.index.count > 0, 'tube generated');
  const mid = curve.getPoint(0.5);
  assert.ok(Math.abs(mid[0] - 1) < 0.6 && mid[1] > 0, 'catmull-rom interpolates');

  // Scene graph helpers use current ancestor transforms and prune hidden trees.
  {
    const root = new THREE.Group();
    root.position.set(10, 0, 0);
    root.rotation.set(0, 0, Math.PI / 2);
    const child = new THREE.Object3D();
    child.position.set(2, 0, 0);
    root.add(child);
    const local = new THREE.Vector3(1, 0, 0);
    const world = child.localToWorld(local.clone());
    assert.ok(world.distanceTo(new THREE.Vector3(10, 3, 0)) < 1e-6);
    assert.ok(child.worldToLocal(world).distanceTo(local) < 1e-6);
    root.updateWorldMatrix(false, true);
    assert.ok(Math.abs(child.matrixWorld.elements[13] - 2) < 1e-6);
    const hidden = new THREE.Group();
    hidden.visible = false;
    hidden.add(new THREE.Object3D());
    root.add(hidden);
    const visited = [];
    root.traverseVisible(object => visited.push(object));
    assert.deepEqual(visited, [root, child]);
    child.removeFromParent();
    assert.equal(child.parent, null);
    const camera = new THREE.PerspectiveCamera();
    camera.lookAt(1, 0, 0);
    assert.ok(camera.getWorldDirection().distanceTo(new THREE.Vector3(1, 0, 0)) < 1e-6);
  }

  // getWorldQuaternion round-trips a rotated parent chain.
  const parent = new THREE.Group();
  parent.rotation.set(0, Math.PI / 2, 0);
  const child = new THREE.Object3D();
  child.rotation.set(0, 0, Math.PI / 4);
  parent.add(child);
  const wq = child.getWorldQuaternion();
  const expected = new THREE.Quaternion()
    .setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2)
    .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 4));
  assert.ok(Math.abs(wq.dot(expected)) > 0.999, 'world quaternion matches euler composition');
  const sq = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 3);
  sq.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 4));
  const m = new Float64Array(16);
  m[0] = 1; m[5] = 1; m[10] = 1; m[15] = 1;
  const qr = new THREE.Quaternion().setFromRotationMatrix(m);
  assert.ok(Math.abs(qr.w - 1) < 1e-6, 'identity matrix -> identity quaternion');

  // Matrix4 + matrixAutoUpdate=false: manual matrix drives the render sync.
  {
  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
  camera.position.set(0, 0, 5);
  const manual = new THREE.Object3D();
  manual.matrixAutoUpdate = false;
  manual.matrix.makeTranslation(7, 8, 9);
  const marker = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  manual.add(marker);
  scene.add(manual);
  renderer.render(scene, camera);
  const matrixCalls = named(engine, '_g3_asset_matrix');
  const at = (node, elem) => matrixCalls.find(c => c[1] === node && c[2] === elem);
  assert.ok(at(2, 12) && Math.abs(at(2, 12)[3] - 7) < 1e-6
    && Math.abs(at(2, 13)[3] - 8) < 1e-6 && Math.abs(at(2, 14)[3] - 9) < 1e-6,
    'manual translation reaches engine');
  assert.ok(marker.matrixWorld.elements[12] === 7, 'matrixWorld reflects manual matrix');
  renderer.dispose();
  }

  // Geometries flow through the facade's upload path unchanged.
  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
  renderer.render(scene, new THREE.PerspectiveCamera());
  const upload = named(engine, '_g3_asset_mesh_end')[0];
  assert.deepEqual(upload.slice(1), [24, 12], 'box uploads 24 vertices and 12 triangles');
}

// --- colour parsing -------------------------------------------------------------------

{
  assert.equal(new THREE.Color(0xff0000).getHex(), 0xff0000);
  assert.equal(new THREE.Color('#00ff00').getHex(), 0x00ff00);
  assert.equal(new THREE.Color('rgb(0, 0, 255)').getHex(), 0x0000ff);
  const c = new THREE.Color(0.5, 0.25, 0.125);
  assert.ok(Math.abs(c.r - 0.5) < 1e-9, 'numeric triples stay linear');
  const linear = new THREE.Color(0xffffff);
  assert.ok(linear.r > 0.99, 'white hex maps to linear white');
  const half = new THREE.Color(0x808080);
  assert.ok(half.r < 0.25 && half.r > 0.2, 'mid grey linearizes below sRGB value');
}

// --- GLTFLoader ---------------------------------------------------------------------

function buildTestGLB() {
  // One triangle, one material, one node with TRS and a child with a matrix.
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const indices = new Uint16Array([0, 1, 2]);
  const binLength = positions.byteLength + normals.byteLength + indices.byteLength;
  const bin = new Uint8Array(binLength);
  bin.set(new Uint8Array(positions.buffer), 0);
  bin.set(new Uint8Array(normals.buffer), positions.byteLength);
  bin.set(new Uint8Array(indices.buffer), positions.byteLength + normals.byteLength);

  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: 'tri', mesh: 0, translation: [1, 2, 3], rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2], children: [1] },
      { name: 'child', mesh: 0, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 4, 5, 6, 1] },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1], metallicFactor: 0.5, roughnessFactor: 0.25 }, doubleSided: true }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 2, componentType: 5123, count: 3, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.byteLength },
      { buffer: 0, byteOffset: positions.byteLength, byteLength: normals.byteLength },
      { buffer: 0, byteOffset: positions.byteLength + normals.byteLength, byteLength: indices.byteLength },
    ],
    buffers: [{ byteLength: binLength }],
  };

  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const binPad = (4 - (bin.length % 4)) % 4;
  const total = 12 + 8 + jsonBytes.length + jsonPad + 8 + bin.length + binPad;
  const glb = new ArrayBuffer(total);
  const view = new DataView(glb);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonBytes.length + jsonPad, true);
  view.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(glb, 20, jsonBytes.length).set(jsonBytes);
  let offset = 20 + jsonBytes.length + jsonPad;
  view.setUint32(offset, bin.length + binPad, true);
  view.setUint32(offset + 4, 0x004e4942, true);
  new Uint8Array(glb, offset + 8, bin.length).set(bin);
  return glb;
}

{
  const glb = buildTestGLB();
  const loader = new GLTFLoader();
  const { json, bin } = (() => {
    // parseGLB is internal; exercise the public path via a .glb sniff in load()
    // is async, so use parse() on the JSON chunk extracted here.
    const view = new DataView(glb);
    const jsonLen = view.getUint32(12, true);
    const jsonText = new TextDecoder().decode(new Uint8Array(glb, 20, jsonLen));
    const binStart = 20 + jsonLen;
    const binLen = view.getUint32(binStart, true);
    return { json: JSON.parse(jsonText), bin: new Uint8Array(glb, binStart + 8, binLen) };
  })();
  const gltf = loader.parse(json, bin);
  assert.ok(gltf.scene, 'gltf.scene exists');
  assert.equal(gltf.animations.length, 0, 'animations unsupported -> empty');

  const root = gltf.scene.children[0];
  assert.equal(root.name, 'tri');
  assert.ok(Math.abs(root.position.x - 1) < 1e-6 && Math.abs(root.position.z - 3) < 1e-6,
    'node translation applied');
  assert.ok(Math.abs(root.rotation.z - Math.PI / 2) < 1e-3, 'quaternion converted to euler z');

  const mesh = root.children[0];
  assert.ok(mesh.isMesh, 'matrix-transformed child became a Mesh');
  assert.ok(Math.abs(mesh.position.x - 4) < 1e-6 && Math.abs(mesh.position.z - 6) < 1e-6,
    'node matrix decomposed to translation');
  assert.equal(mesh.geometry.attributes.position.count, 3);
  assert.equal(mesh.geometry.index.count, 3);
  assert.ok(mesh.material.isMeshStandardMaterial);
  assert.ok(Math.abs(mesh.material.metalness - 0.5) < 1e-6, 'metallic factor mapped');
  assert.ok(Math.abs(mesh.material.roughness - 0.25) < 1e-6, 'roughness factor mapped');
  assert.equal(mesh.material.side, THREE.DoubleSide, 'doubleSided mapped');

  // The parsed scene renders through the facade.
  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const scene = new THREE.Scene();
  scene.add(gltf.scene);
  renderer.render(scene, new THREE.PerspectiveCamera());
  assert.ok(named(engine, '_g3_asset_mesh_end').length >= 1, 'glTF geometry uploads');
}

{
  // glTF textures: samplers, texture slots, TEXCOORD_n and KHR_texture_transform.
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const uvs0 = new Float32Array([0, 0, 1, 0, 0, 1]);
  const uvs1 = new Float32Array([0.5, 0.5, 1, 0.5, 0.5, 1]);
  const indices = new Uint16Array([0, 1, 2]);
  const bin = new Uint8Array(positions.byteLength + uvs0.byteLength + uvs1.byteLength + indices.byteLength + 16);
  bin.set(new Uint8Array(positions.buffer), 0);
  bin.set(new Uint8Array(uvs0.buffer), positions.byteLength);
  bin.set(new Uint8Array(uvs1.buffer), positions.byteLength + uvs0.byteLength);
  bin.set(new Uint8Array(indices.buffer), positions.byteLength + uvs0.byteLength + uvs1.byteLength);
  // Dummy image bytes (never decoded under node; the loader tolerates that).
  bin.set([137, 80, 78, 71], positions.byteLength + uvs0.byteLength + uvs1.byteLength + indices.byteLength);

  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'quad', mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1, TEXCOORD_1: 2 }, indices: 3, material: 0 }] }],
    materials: [{
      pbrMetallicRoughness: {
        baseColorTexture: { index: 0, texCoord: 0 },
        metallicRoughnessTexture: { index: 1 },
      },
      normalTexture: { index: 2, texCoord: 1, scale: 0.8 },
      occlusionTexture: { index: 3, strength: 0.5 },
      emissiveTexture: { index: 4 },
      emissiveFactor: [1, 1, 1],
    }],
    textures: [
      { source: 0, sampler: 0, extensions: { KHR_texture_transform: { offset: [0.25, 0.75], scale: [2, 3], rotation: 0.5, texCoord: 1 } } },
      { source: 1, sampler: 1 },
      { source: 2, sampler: 1 },
      { source: 3, sampler: 1 },
      { source: 3, sampler: 1 },
    ],
    samplers: [
      { wrapS: 33071, wrapT: 10497, minFilter: 9987, magFilter: 9729 },
      { wrapS: 10497, wrapT: 33648 },
    ],
    images: [0, 1, 2, 3].map(() => ({ bufferView: 4, mimeType: 'image/png' })),
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' },
      { bufferView: 2, componentType: 5126, count: 3, type: 'VEC2' },
      { bufferView: 3, componentType: 5123, count: 3, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.byteLength },
      { buffer: 0, byteOffset: positions.byteLength, byteLength: uvs0.byteLength },
      { buffer: 0, byteOffset: positions.byteLength + uvs0.byteLength, byteLength: uvs1.byteLength },
      { buffer: 0, byteOffset: positions.byteLength + uvs0.byteLength + uvs1.byteLength, byteLength: indices.byteLength },
      { buffer: 0, byteOffset: positions.byteLength + uvs0.byteLength + uvs1.byteLength + indices.byteLength, byteLength: 4 },
    ],
    buffers: [{ byteLength: bin.byteLength }],
  };

  const gltf = new GLTFLoader().parse(json, bin);
  const mesh = gltf.scene.children[0];
  const material = mesh.material;

  assert.ok(material.map?.isTexture, 'baseColorTexture -> material.map');
  assert.equal(material.map.colorSpace, 'srgb', 'base color is sRGB');
  assert.equal(material.map.channel, 1, 'KHR_texture_transform texCoord override');
  assert.ok(Math.abs(material.map.offset.x - 0.25) < 1e-6 && Math.abs(material.map.offset.y - 0.75) < 1e-6, 'transform offset');
  assert.ok(Math.abs(material.map.repeat.x - 2) < 1e-6 && Math.abs(material.map.repeat.y - 3) < 1e-6, 'transform scale');
  assert.ok(Math.abs(material.map.rotation + 0.5) < 1e-6, 'transform rotation negated for UV space');
  assert.equal(material.map.wrapS, THREE.ClampToEdgeWrapping, 'sampler wrapS 33071 -> clamp');
  assert.equal(material.map.wrapT, THREE.RepeatWrapping, 'sampler wrapT 10497 -> repeat');
  assert.equal(material.map.minFilter, THREE.LinearMipmapLinearFilter, 'sampler minFilter 9987');

  assert.ok(material.metalnessMap?.isTexture, 'metallicRoughnessTexture -> metalnessMap');
  assert.equal(material.metalnessMap, material.roughnessMap, 'MR texture shared by both maps');
  assert.equal(material.metalnessMap.colorSpace, 'none', 'MR texture is linear');
  assert.ok(material.normalMap?.isTexture, 'normal map assigned');
  assert.equal(material.normalMap.channel, 1, 'normalTexture texCoord');
  assert.ok(Math.abs(material.normalScale.x - 0.8) < 1e-6, 'normalTexture scale');
  assert.ok(material.aoMap?.isTexture, 'occlusionTexture -> aoMap');
  assert.ok(Math.abs(material.aoMapIntensity - 0.5) < 1e-6, 'occlusion strength');
  assert.ok(material.emissiveMap?.isTexture, 'emissiveTexture -> emissiveMap');

  assert.ok(mesh.geometry.attributes.uv, 'TEXCOORD_0 -> uv');
  assert.ok(mesh.geometry.attributes.uv1, 'TEXCOORD_1 -> uv1');
  assert.ok(Math.abs(mesh.geometry.attributes.uv1.array[0] - 0.5) < 1e-6, 'uv1 data uploaded');
}

// --- textures -------------------------------------------------------------------------

{
  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const scene = new THREE.Scene();
  const geometry = new THREE.BoxGeometry(1, 1, 1);

  // 2x2 RGBA checker.
  const pixels = new Uint8Array(2 * 2 * 4);
  for (let i = 0; i < 4; i++) { pixels[i * 4] = 255; pixels[i * 4 + 3] = 255; }
  const texture = new THREE.Texture({ width: 2, height: 2, pixels });
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.repeat.set(2, 2);
  texture.offset.set(0.1, 0.2);
  texture.rotation = 0.5;

  const material = new THREE.MeshStandardMaterial({ map: texture });
  const mesh = new THREE.Mesh(geometry, material);
  scene.add(mesh);
  renderer.render(scene, new THREE.PerspectiveCamera());

  // sRGB upload path chosen by colorSpace.
  assert.equal(named(engine, '_g3_host_texture_srgb').length, 1, 'srgb texture upload');
  assert.equal(named(engine, '_g3_host_texture').length, 0);
  const wrapCall = named(engine, '_g3_host_texture_wrap')[0];
  assert.deepEqual(wrapCall.slice(2), [1, 0], 'wrap modes map repeat->1 clamp->0');

  // Material carries the texture id and UV transform.
  const matArgs = named(engine, '_g3_asset_material')[0].slice(1);
  assert.equal(matArgs[4], 1, 'baseColor texture slot gets texture id');
  const uvCall = named(engine, '_g3_asset_material_uv_transform')[0];
  assert.equal(uvCall[2], 0);            // slot 0 = base color
  assert.ok(Math.abs(uvCall[3] - 0.1) < 1e-6 && Math.abs(uvCall[4] - 0.2) < 1e-6, 'uv offset');
  assert.ok(Math.abs(uvCall[5] - 2) < 1e-6 && Math.abs(uvCall[6] - 2) < 1e-6, 'uv repeat');
  assert.ok(Math.abs(uvCall[7] - 0.5) < 1e-6, 'uv rotation');
  assert.equal(uvCall[8], 0, 'uv texcoord 0');

  // Steady state: no re-upload.
  renderer.render(scene, new THREE.PerspectiveCamera());
  assert.equal(named(engine, '_g3_asset_material').length, 1, 'material cached');
  assert.equal(named(engine, '_g3_host_texture_srgb').length, 1, 'texture cached');

  // needsUpdate bumps version -> texture and material re-upload.
  texture.needsUpdate = true;
  texture.version++;
  renderer.render(scene, new THREE.PerspectiveCamera());
  assert.equal(named(engine, '_g3_host_texture_srgb').length, 2, 'texture re-uploaded');
  assert.equal(named(engine, '_g3_asset_release_texture').length, 1, 'old texture released');
  assert.equal(named(engine, '_g3_asset_material').length, 2, 'material re-uploaded with new texture');

  // Removing the map drops the texture slot.
  material.map = null;
  renderer.render(scene, new THREE.PerspectiveCamera());
  const lastMat = named(engine, '_g3_asset_material').at(-1).slice(1);
  assert.equal(lastMat[4], -1, 'map removal clears texture slot');
}

{
  // PBR map slots: normal, occlusion, emissive and packed metallic-roughness.
  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const scene = new THREE.Scene();
  const geometry = new THREE.BoxGeometry(1, 1, 1);

  const makeTex = () => {
    const pixels = new Uint8Array(4 * 4);
    for (let i = 0; i < 16; i++) { pixels[i * 4] = 128; pixels[i * 4 + 1] = 128; pixels[i * 4 + 2] = 128; pixels[i * 4 + 3] = 255; }
    const t = new THREE.Texture({ width: 2, height: 2, pixels });
    t.needsUpdate = true;
    return t;
  };
  const normalMap = makeTex(); normalMap.channel = 1;
  const aoMap = makeTex();
  const emissiveMap = makeTex();
  const mrMap = makeTex();

  const material = new THREE.MeshStandardMaterial({
    normalMap, normalScale: new THREE.Vector2(0.5, 0.5),
    aoMap, aoMapIntensity: 0.7,
    emissiveMap, metalnessMap: mrMap, roughnessMap: mrMap,
  });
  scene.add(new THREE.Mesh(geometry, material));
  renderer.render(scene, new THREE.PerspectiveCamera());

  const args = named(engine, '_g3_asset_material')[0].slice(1);
  assert.equal(args[9], 1, 'mr texture slot');
  assert.equal(args[10], 2, 'normal texture slot');
  assert.ok(Math.abs(args[11] - 0.5) < 1e-6, 'normal scale');
  assert.equal(args[12], 3, 'occlusion texture slot');
  assert.ok(Math.abs(args[13] - 0.7) < 1e-6, 'occlusion strength');
  assert.equal(args[17], 4, 'emissive texture slot');

  const uvCalls = named(engine, '_g3_asset_material_uv_transform');
  const slots = uvCalls.map(c => c[2]);
  assert.deepEqual(slots.sort((a, b) => a - b), [1, 2, 3, 4], 'uv transforms for slots 1-4');
  const normalUv = uvCalls.find(c => c[2] === 2);
  assert.equal(normalUv[8], 1, 'normal map texcoord channel 1');
}

// --- vertexColors ---------------------------------------------------------------------

{
  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1], 3));
  geometry.setIndex([0, 1, 2]);
  const scene = new THREE.Scene();
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  scene.add(mesh);

  // Default: vertex colors ignored (uploaded as white).
  renderer.render(scene, new THREE.PerspectiveCamera());
  let verts = named(engine, '_g3_asset_vertex').slice(-3);
  assert.deepEqual(verts[0].slice(-4), [1, 1, 1, 1], 'vertexColors off -> white vertex color');

  // Opt-in: color attribute flows through.
  mesh.material.vertexColors = true;
  renderer.render(scene, new THREE.PerspectiveCamera());
  verts = named(engine, '_g3_asset_vertex').slice(-3);
  assert.deepEqual(verts[0].slice(-4), [1, 0, 0, 1], 'vertexColors on -> red channel');
  assert.deepEqual(verts[1].slice(-4), [0, 1, 0, 1], 'vertexColors on -> green channel');
  // A second engine mesh was created for the flagged geometry.
  assert.equal(named(engine, '_g3_asset_mesh_end').length, 2, 'per-flag geometry cache');
}

// --- quaternion -------------------------------------------------------------------------

{
  const o = new THREE.Object3D();
  // Euler writes sync into quaternion on resolve.
  o.rotation.set(0, 0, Math.PI / 2);
  o.getWorldDirection(new THREE.Vector3());
  assert.ok(Math.abs(o.quaternion.z - Math.SQRT1_2) < 1e-6 && Math.abs(o.quaternion.w - Math.SQRT1_2) < 1e-6,
    'euler z-rotation produces quaternion z=w=sqrt(1/2)');

  // Quaternion writes take over and sync the euler back.
  o.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
  const dir = o.getWorldDirection(new THREE.Vector3());
  assert.ok(Math.abs(dir.x + 1) < 1e-6, 'quaternion y-rotation drives world direction');
  assert.ok(Math.abs(o.rotation.y - Math.PI / 2) < 1e-3, 'euler synced from quaternion');

  // slerp halfway between identity and a half-turn about Z.
  const a = new THREE.Quaternion();
  const b = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI);
  a.slerp(b, 0.5).normalize();
  assert.ok(Math.abs(a.z - Math.SQRT1_2) < 1e-3 && Math.abs(a.w - Math.SQRT1_2) < 1e-3, 'slerp midpoint');
}

// --- Raycaster and Box3 -----------------------------------------------------------------

{
  const scene = new THREE.Scene();
  const box = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial());
  box.position.set(0, 0, -5);
  scene.add(box);

  const bounds = new THREE.Box3().setFromObject(box);
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());
  assert.ok(Math.abs(center.x) < 1e-6 && Math.abs(center.z + 5) < 1e-6, 'Box3 center follows object');
  assert.ok(Math.abs(size.x - 2) < 1e-6, 'Box3 size from geometry');
  assert.ok(bounds.containsPoint(new THREE.Vector3(0, 0, -5)), 'Box3 contains center');

  // Ray from origin toward the box.
  const rc = new THREE.Raycaster(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1));
  const hits = rc.intersectObject(scene, true);
  assert.equal(hits.length, 1, 'ray hits the box once');
  assert.ok(Math.abs(hits[0].distance - 4) < 0.5, `hit distance ~4 (got ${hits[0].distance.toFixed(2)})`);
  assert.equal(hits[0].object, box, 'hit reports the mesh');
  assert.ok(hits[0].face.normal.z > 0, 'face normal is the outward geometric normal');

  // Miss: ray along +X.
  const miss = new THREE.Raycaster(new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 0, 0));
  assert.equal(miss.intersectObject(scene, true).length, 0, 'ray misses');

  // setFromCamera: NDC center of a perspective camera looking down -Z.
  const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
  cam.position.set(0, 0, 10);
  const rc2 = new THREE.Raycaster().setFromCamera(new THREE.Vector2(0, 0), cam);
  const hits2 = rc2.intersectObject(scene, true);
  assert.ok(hits2.length >= 1, 'setFromCamera ray hits');
}

// --- scene.environment -------------------------------------------------------------------

{
  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const scene = new THREE.Scene();
  const pixels = new Uint8Array(4 * 4);
  for (let i = 0; i < 16; i++) { pixels[i * 4] = 200; pixels[i * 4 + 3] = 255; }
  const env = new THREE.Texture({ width: 2, height: 2, pixels });
  scene.environment = env;
  scene.environmentIntensity = 0.8;
  scene.environmentRotation = 0.25;
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ envMapIntensity: 0.5 })));
  renderer.render(scene, new THREE.PerspectiveCamera());

  const envCall = named(engine, '_g3_asset_environment_map').at(-1);
  assert.equal(envCall[1], 1, 'environment texture uploaded and bound');
  assert.ok(Math.abs(envCall[2] - 0.8) < 1e-6, 'environmentIntensity passed');
  const rotCall = named(engine, '_g3_asset_environment_rotation').at(-1);
  assert.ok(Math.abs(rotCall[1] - 0.25) < 1e-6, 'environmentRotation passed');
  const matEnv = named(engine, '_g3_asset_material_environment').at(-1);
  assert.ok(Math.abs(matEnv[2] - 0.5) < 1e-6, 'material envMapIntensity passed');

  // Clearing the environment unbinds it.
  scene.environment = null;
  renderer.render(scene, new THREE.PerspectiveCamera());
  assert.equal(named(engine, '_g3_asset_environment_map').at(-1)[1], -1, 'environment cleared');
}

// --- OrbitControls ---------------------------------------------------------------------

{
  const listeners = {};
  const fakeEl = {
    clientHeight: 600, style: {},
    addEventListener: (name, fn) => { (listeners[name] ??= []).push(fn); },
    removeEventListener: () => {},
    setPointerCapture: () => {}, releasePointerCapture: () => {},
  };
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
  camera.position.set(0, 0, 5);
  const controls = new THREE.OrbitControls(camera, fakeEl);
  controls.target.set(0, 0, 0);
  controls.update();
  assert.ok(Math.abs(camera.position.z - 5) < 1e-6, 'controls keep initial radius');

  const fire = (name, event) => (listeners[name] || []).forEach(fn => fn(event));
  fire('pointerdown', { pointerId: 1, clientX: 100, clientY: 100, button: 0, shiftKey: false });
  fire('pointermove', { pointerId: 1, clientX: 200, clientY: 100 });
  assert.ok(camera.position.x !== 0 || camera.position.z !== 5, 'drag orbits the camera');
  const dist = camera.position.length();
  assert.ok(Math.abs(dist - 5) < 1e-3, 'orbit preserves distance to target');

  const before = camera.position.length();
  fire('wheel', { deltaY: 100, deltaMode: 0, preventDefault: () => {} });
  assert.ok(camera.position.length() > before, 'scroll down dollies out');
  fire('wheel', { deltaY: -300, deltaMode: 0, preventDefault: () => {} });
  assert.ok(camera.position.length() < before, 'scroll up dollies in');
  controls.dispose();
}

{
  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const camera = new THREE.PerspectiveCamera();
  const scene = new THREE.Scene();
  for (const angle of [0, Math.PI / 2, Math.PI, 3 * Math.PI / 2, 2 * Math.PI]) {
    camera.position.set(4 * Math.sin(angle), 2, 4 * Math.cos(angle));
    camera.lookAt(new THREE.Vector3());
    renderer.render(scene, camera);
    const args = named(engine, '_g3_asset_camera_update').at(-1);
    const position = args.slice(2, 5), target = args.slice(5, 8), up = args.slice(8, 11);
    const toOrigin = position.map(v => -v / Math.hypot(...position));
    const forward = target.map((v, i) => v - position[i]);
    assert.ok(forward.every((v, i) => Math.abs(v - toOrigin[i]) < 1e-6), `camera faces the rock at ${angle}`);
    assert.ok(up[1] > 0.8, `camera stays upright at ${angle}`);
  }
  renderer.dispose();
}

// Drag the camera through both sides of the rock and across the azimuth seam.
// Inspect the camera sent to the engine, not just the controls' position.
{
  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const listeners = {};
  const element = { clientHeight: 600, style: {},
    addEventListener(name, fn) { listeners[name] = fn; }, removeEventListener() {},
    setPointerCapture() {}, releasePointerCapture() {} };
  const camera = new THREE.PerspectiveCamera();
  const target = new THREE.Vector3(1, 2, -3);
  camera.position.set(0, 2, 4);
  const controls = new THREE.OrbitControls(camera, element);
  controls.target.copy(target);
  controls.update();
  const scene = new THREE.Scene();
  const verify = label => {
    renderer.render(scene, camera);
    const args = named(engine, '_g3_asset_camera_update').at(-1);
    const p = args.slice(2, 5), t = args.slice(5, 8), up = args.slice(8, 11);
    const delta = [target.x - p[0], target.y - p[1], target.z - p[2]];
    const length = Math.hypot(...delta);
    assert.ok(t.every((v, i) => Math.abs(v - p[i] - delta[i] / length) < 1e-6), `${label}: camera faces target`);
    assert.ok(up.every(Number.isFinite) && up[1] > 0, `${label}: camera remains upright`);
  };
  listeners.pointerdown({ pointerId: 1, clientX: 0, clientY: 0, button: 0 });
  for (const x of [150, 300, 450, 600, 750]) {
    listeners.pointermove({ pointerId: 1, clientX: x, clientY: 0 });
    verify(`drag ${x}`);
    if (x === 150) {
      // A quarter turn moves the camera from (1,4,1) to (-3,4,-3).
      const args = named(engine, '_g3_asset_camera_update').at(-1);
      assert.ok(Math.abs(args[2] + 3) < 1e-6 && Math.abs(args[3] - 4) < 1e-6 &&
        Math.abs(args[4] + 3) < 1e-6, '90° drag reaches the side of the rock');
      assert.ok(Math.abs(args[8] - 1 / Math.sqrt(5)) < 1e-6 &&
        Math.abs(args[9] - 2 / Math.sqrt(5)) < 1e-6 && Math.abs(args[10]) < 1e-6,
      '90° drag keeps the camera upright');
    }
    if (x === 300) {
      // A 300px drag over a 600px viewport rotates by exactly pi radians.
      // The camera moves from (1,4,1) to (1,4,-7) around (1,2,-3).
      const args = named(engine, '_g3_asset_camera_update').at(-1);
      assert.ok(Math.abs(args[2] - 1) < 1e-6 && Math.abs(args[3] - 4) < 1e-6 &&
        Math.abs(args[4] + 7) < 1e-6, '180° drag reaches the opposite side of the rock');
      assert.ok(Math.abs(args[8]) < 1e-6 && Math.abs(args[9] - 2 / Math.sqrt(5)) < 1e-6 &&
        Math.abs(args[10] - 1 / Math.sqrt(5)) < 1e-6, '180° drag keeps the camera upright');
    }
    controls.update();
    verify(`repeated update ${x}`);
  }
  listeners.pointerup({ pointerId: 1 });
  controls.dispose();
  renderer.dispose();
}

// At either pole lookAt must remain finite and face the target.
{
  const camera = new THREE.PerspectiveCamera();
  for (const y of [-5, 5]) {
    camera.position.set(0, y, 0);
    camera.lookAt(new THREE.Vector3());
    const direction = camera.getWorldDirection();
    assert.ok([direction.x, direction.y, direction.z].every(Number.isFinite), 'pole direction is finite');
    assert.ok(Math.abs(direction.y + Math.sign(y)) < 1e-6, 'pole direction points at target');
  }
}

// Dragging vertically to 90 degrees (top-down / bottom-up) must clamp away from
// the exact pole so lookAt does not snap or flip the camera up-vector.
{
  const listeners = {};
  const element = { clientHeight: 600, style: {},
    addEventListener(name, fn) { listeners[name] = fn; }, removeEventListener() {},
    setPointerCapture() {}, releasePointerCapture() {} };
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 0, 5);
  const controls = new THREE.OrbitControls(camera, element);
  controls.update();
  listeners.pointerdown({ pointerId: 1, clientX: 0, clientY: 0, button: 0 });
  listeners.pointermove({ pointerId: 1, clientX: 0, clientY: 600 });
  const upTop = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
  assert.ok(upTop.z < -0.99, `top-down drag preserves forward up-vector (got z=${upTop.z})`);
  listeners.pointermove({ pointerId: 1, clientX: 0, clientY: -1200 });
  const upBottom = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
  assert.ok(upBottom.z > 0.99, `bottom-up drag preserves forward up-vector (got z=${upBottom.z})`);
  listeners.pointerup({ pointerId: 1 });
  controls.dispose();
}

// enableDamping applies dampingFactor per update() and converges to the full drag angle.
{
  const listeners = {};
  const element = { clientHeight: 600, style: {},
    addEventListener(name, fn) { listeners[name] = fn; }, removeEventListener() {},
    setPointerCapture() {}, releasePointerCapture() {} };
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 0, 5);
  const controls = new THREE.OrbitControls(camera, element);
  controls.enableDamping = true;
  controls.dampingFactor = 0.1;
  controls.update();
  listeners.pointerdown({ pointerId: 1, clientX: 0, clientY: 0, button: 0 });
  listeners.pointermove({ pointerId: 1, clientX: 150, clientY: 0 });
  listeners.pointerup({ pointerId: 1 });
  const expectedTotal = -(2 * Math.PI * 150) / 600;
  const firstTheta = Math.atan2(camera.position.x, camera.position.z);
  assert.ok(Math.abs(firstTheta - expectedTotal * 0.1) < 1e-6, 'damping applies only dampingFactor on initial drag');
  for (let i = 0; i < 200; i++) controls.update();
  const settledTheta = Math.atan2(camera.position.x, camera.position.z);
  assert.ok(Math.abs(settledTheta - expectedTotal) < 1e-4, 'damping converges to full drag angle');
  controls.dispose();
}

// Ordinary objects look along +Z, unlike cameras and lights which face -Z.
{
  const object = new THREE.Object3D();
  const light = new THREE.DirectionalLight();
  for (const target of [new THREE.Vector3(0, 0, 5), new THREE.Vector3(0, 0, -5), new THREE.Vector3(3, 2, -4)]) {
    const length = target.length();
    for (const [node, sign] of [[object, -1], [light, 1]]) {
      node.lookAt(target);
      const direction = node.getWorldDirection();
      assert.ok(Math.abs(sign * direction.x - target.x / length) < 1e-6 &&
        Math.abs(sign * direction.y - target.y / length) < 1e-6 &&
        Math.abs(sign * direction.z - target.z / length) < 1e-6, 'lookAt uses the correct facing axis');
    }
  }
}

// material.flatShading expands indexed geometry into per-face normals.
{
  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
  camera.position.set(0, 0, 5);
  const geometry = new THREE.BoxGeometry(1, 1, 1); // 24 verts, 12 tris indexed
  const flatMesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ flatShading: true }));
  const smoothMesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
  smoothMesh.position.x = 3;
  scene.add(flatMesh, smoothMesh);
  renderer.render(scene, camera);
  // Flat mesh expands to 36 vertex uploads; smooth mesh keeps 24 indexed.
  const uploads = named(engine, '_g3_asset_mesh_end').map(c => c.slice(1));
  assert.ok(uploads.some(u => u[0] === 36 && u[1] === 12), 'flat mesh expands to 36 verts/12 tris');
  assert.ok(uploads.some(u => u[0] === 24 && u[1] === 12), 'smooth mesh keeps indexed 24/12');
  renderer.dispose();
}

{
  // Vector3.applyQuaternion / applyEuler and Object3D.getObjectByName.
  const v = new THREE.Vector3(1, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
  assert.ok(Math.abs(v.z - 1) < 1e-6 || Math.abs(v.z + 1) < 1e-6, 'applyAxisAngle rotates vector');
  const v2 = new THREE.Vector3(0, 1, 0).applyEuler(new THREE.Euler(0, 0, Math.PI / 2));
  assert.ok(Math.abs(v2.x + 1) < 1e-6 && Math.abs(v2.y) < 1e-6, 'applyEuler rotates vector');
  const root = new THREE.Group();
  const named_node = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  named_node.name = 'hero';
  const wrap = new THREE.Group();
  wrap.add(named_node);
  root.add(wrap);
  assert.equal(root.getObjectByName('hero'), named_node, 'getObjectByName finds nested node');
  assert.equal(root.getObjectByName('missing'), null, 'getObjectByName returns null');
}

{
  // Shape/ShapeGeometry/ExtrudeGeometry.
  const sqPath = new THREE.Shape();
  sqPath.moveTo(0, 0).lineTo(1, 0).lineTo(1, 1).lineTo(0, 1).closePath();
  const sqGeo = new THREE.ShapeGeometry(sqPath);
  assert.equal(sqGeo.index.count / 3, 2, 'square shape -> 2 triangles');
  const heart = new THREE.Shape();
  heart.moveTo(0.5, 0); heart.bezierCurveTo(0.5, 0.4, 0, 0.4, 0, 0.7);
  heart.bezierCurveTo(0, 1.0, 0.5, 1.3, 0.5, 1.6);
  heart.bezierCurveTo(0.5, 1.3, 1.0, 1.0, 1.0, 0.7);
  heart.bezierCurveTo(1.0, 0.4, 0.5, 0.4, 0.5, 0).closePath();
  const hg = new THREE.ShapeGeometry(heart, 8);
  assert.equal(hg.index.count, (hg.attributes.position.count - 2) * 3, 'shape ear-clips n-2 triangles');
  const exg = new THREE.ExtrudeGeometry(heart, { depth: 1 });
  assert.ok(exg.index.count > 0 && !exg.attributes.position.array.some(Number.isNaN), 'extrude generates');
  const hole = new THREE.Path();
  hole.moveTo(0.25, 0.25).lineTo(0.75, 0.25).lineTo(0.75, 0.75).lineTo(0.25, 0.75).closePath();
  sqPath.holes.push(hole);
  const holed = new THREE.ShapeGeometry(sqPath);
  assert.ok(holed.index.count > 0, 'shape with hole still produces geometry');
}

{
  // Vector2 math, Color HSL, ancestor traversal.
  const v2 = new THREE.Vector2(3, 4);
  assert.ok(Math.abs(v2.length() - 5) < 1e-9, 'Vector2.length');
  assert.ok(Math.abs(v2.distanceTo(new THREE.Vector2(0, 0)) - 5) < 1e-9, 'Vector2.distanceTo');
  const c = new THREE.Color(0xff0000);
  const hsl = c.getHSL({ h: 0, s: 0, l: 0 });
  assert.ok(hsl.h < 0.05 && hsl.s > 0.9, 'red -> hue ~0, high saturation');
  const shifted = c.clone().offsetHSL(1 / 3, 0, 0);
  const hsl2 = shifted.getHSL({ h: 0, s: 0, l: 0 });
  assert.ok(Math.abs(hsl2.h - 1 / 3) < 0.05, 'offsetHSL rotates hue');
  const root = new THREE.Group();
  const mid = new THREE.Group();
  const leaf = new THREE.Object3D();
  mid.add(leaf); root.add(mid);
  assert.equal(leaf.getObjectByProperty('isObject3D', true) !== null, true, 'getObjectByProperty');
  assert.deepEqual(leaf.ancestors.map(o => o.isGroup), [true, true], 'ancestors chain');
}

{
  // PMREMGenerator: renders six cubemap faces into a render target and
  // stitches an equirectangular DataTexture; RoomEnvironment builds a scene.
  const engine = createMockEngine();
  let readCalls = 0;
  engine._g3_host_render_target_read = (rt, x, y, w, h, ptr, len) => {
    readCalls++;
    const view = new Uint8Array(engine.HEAPU8.buffer, ptr, len);
    for (let i = 0; i < len; i++) view[i] = (i * 3 + readCalls * 17) & 0xff;
    return true;
  };
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const env = new THREE.RoomEnvironment();
  assert.ok(env.isRoomEnvironment && env.children.length >= 5, 'RoomEnvironment builds softbox scene');
  const pmrem = new THREE.PMREMGenerator(renderer);
  const result = pmrem.fromScene(env, 0, 0.1, 100, { size: 64 });
  assert.equal(result.texture.image.width, 64, 'equirect width');
  assert.equal(result.texture.image.height, 32, 'equirect height = size/2');
  assert.equal(result.texture.image.data.length, 64 * 32 * 4, 'RGBA8 pixels');
  assert.equal(readCalls, 6, 'six face readbacks');
  const selects = named(engine, '_g3_asset_render_target_select').map(c => c[1]);
  assert.deepEqual(selects, [77, -1, 77, -1, 77, -1, 77, -1, 77, -1, 77, -1],
    'each face render selects the target and restores the screen');
  assert.ok(result.texture.image.data.some(v => v !== 0), 'stitched pixels non-zero');
  // fromEquirectangular passes the texture through unchanged.
  const tex = new THREE.DataTexture(new Uint8Array(4 * 4 * 4), 4, 4);
  assert.equal(pmrem.fromEquirectangular(tex).texture, tex, 'equirect passthrough');
  // WebGLRenderer alias for three.js-style imports.
  assert.equal(THREE.WebGLRenderer, THREE.WebGPURenderer, 'WebGLRenderer alias');
}

{
  // camera.setViewOffset drives the engine's off-axis frustum export, and
  // clearViewOffset disables it; the call fires only when the offset changes.
  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 2, 0.1, 50);
  renderer.render(scene, camera);
  renderer.render(scene, camera);
  assert.equal(named(engine, '_g3_asset_camera_view_offset').length, 0, 'no offset -> no calls');
  camera.setViewOffset(2048, 1536, 512, 256, 1024, 768);
  renderer.render(scene, camera);
  renderer.render(scene, camera);
  const calls = named(engine, '_g3_asset_camera_view_offset');
  assert.equal(calls.length, 1, 'offset applied once across frames');
  assert.deepEqual(calls[0].slice(2), [2048, 1536, 512, 256, 1024, 768], 'view offset args');
  camera.clearViewOffset();
  renderer.render(scene, camera);
  const last = named(engine, '_g3_asset_camera_view_offset').at(-1);
  assert.deepEqual(last.slice(2), [0, 0, 0, 0, 0, 0], 'clear disables tiling');
}

{
  // onBeforeCompile: a three-style chunk-splicing callback is translated into
  // the engine's customShader contract — uniforms become u_user slots, the
  // sampler2D uniform rides emissiveMap, varyings decode from packed attrs,
  // and three built-ins become locals with a write-back epilogue.
  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const scene = new THREE.Scene();
  const surfaceTex = new THREE.DataTexture(new Uint8Array(4 * 4 * 4), 4, 4);
  surfaceTex.needsUpdate = true;
  const uniforms = {
    rockGrain: { value: 0.5 },
    rockSeed: { value: new THREE.Vector3(1, 2, 3) },
    rockSurfaceMap: { value: surfaceTex },
  };
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
  geometry.setAttribute('surfaceData', new THREE.Float32BufferAttribute([1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 1, 1], 4));
  const material = new THREE.MeshStandardMaterial({ color: 0xffffff });
  material.onBeforeCompile = shader => {
    shader.uniforms.rockGrain = uniforms.rockGrain;
    shader.uniforms.rockSeed = uniforms.rockSeed;
    shader.uniforms.rockSurfaceMap = uniforms.rockSurfaceMap;
    shader.vertexShader = 'attribute vec4 surfaceData; varying vec4 vSurface; varying vec3 vRockPoint; ' +
      shader.vertexShader.replace('#include <begin_vertex>',
        '#include <begin_vertex>\n vSurface=surfaceData; vRockPoint=position;');
    shader.fragmentShader = 'varying vec4 vSurface; varying vec3 vRockPoint; ' +
      'uniform float rockGrain; uniform vec3 rockSeed; uniform sampler2D rockSurfaceMap; ' +
      'vec3 helper(vec3 p) { return p * rockGrain + rockSeed; }\n' +
      shader.fragmentShader
        .replace('#include <color_fragment>',
          '#include <color_fragment>\n diffuseColor.rgb *= helper(vRockPoint).x + vSurface.x; totalEmissiveRadiance += vSurface.rgb;')
        .replace('#include <roughnessmap_fragment>',
          '#include <roughnessmap_fragment>\n roughnessFactor = vSurface.x;')
        .replace('#include <lights_physical_fragment>',
          '#include <lights_physical_fragment>\n material.roughness *= 0.5;')
        .replace('#include <colorspace_fragment>',
          '#include <colorspace_fragment>\n gl_FragColor.rgb *= rockGrain;');
  };
  scene.add(new THREE.Mesh(geometry, material));
  renderer.render(scene, new THREE.PerspectiveCamera());

  const creates = named(engine, '_g3_host_material_shader_create');
  assert.equal(creates.length, 1, 'onBeforeCompile shader uploaded once');
  const c = creates[0];
  const decode = (ptr, len) => new TextDecoder().decode(engine.HEAPU8.slice(ptr, ptr + len));
  const header = decode(c[1], c[2]), body = decode(c[3], c[4]), tail = decode(c[5], c[6]);
  assert.ok(header.includes('#define rockGrain'), 'uniform float -> u_user define');
  assert.ok(header.includes('#define rockSeed'), 'uniform vec3 -> u_user define');
  assert.ok(header.includes('#define rockSurfaceMap u_emissive_tex'), 'sampler2D -> emissive slot');
  assert.ok(header.includes('#define vSurface'), 'varying -> packed decode define');
  assert.ok(header.includes('vec3 helper(vec3 p)'), 'header functions preserved');
  assert.ok(body.includes('vec4 diffuseColor = vec4(base, 1.0)'), 'diffuseColor local');
  assert.ok(body.includes('diffuseColor.rgb *='), 'chunk body spliced');
  assert.ok(body.includes('totalEmissiveRadiance +='), 'emissive body spliced');
  assert.ok(body.includes('g3_emissive_extra = totalEmissiveRadiance'), 'emissive write-back');
  assert.ok(body.includes('n = transpose(mat3(u_view)) * normal'), 'normal write-back');
  assert.ok(body.indexOf('roughnessFactor = vSurface.x') < body.indexOf('material.roughness = roughnessFactor'), 'map roughness initializes physical material');
  assert.ok(body.indexOf('material.roughness = roughnessFactor') < body.indexOf('material.roughness *= 0.5'), 'physical material edits follow initialization');
  assert.ok(body.includes('mr.y = material.roughness'), 'resolved physical roughness reaches engine');
  assert.ok(!tail.includes('gl_FragColor'), 'gl_FragColor translated in tail');
  assert.ok(tail.includes('col *='), 'tail writes col');
  const userCalls = named(engine, '_g3_asset_material_user');
  assert.ok(userCalls.length >= 8, 'u_user slots uploaded');
  const flat = [];
  for (const call of userCalls) flat.push(...call.slice(3));
  assert.equal(flat[0], 0.5, 'rockGrain value uploaded');
  assert.deepEqual(flat.slice(1, 4), [1, 2, 3], 'rockSeed components packed after rockGrain');
  uniforms.rockGrain.value = 0.25;
  renderer.render(scene, new THREE.PerspectiveCamera());
  const lastUser = named(engine, '_g3_asset_material_user').at(-1);
  assert.equal(lastUser[3], 0.25, 'live uniform update reaches engine');
}

{
  // ShaderMaterial honors additive and premultiplied custom blending modes,
  // and syncCamera re-selects cameras when alternating across passes.
  const engine = createMockEngine();
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const geo = new THREE.PlaneGeometry(1, 1);
  const additive = new THREE.ShaderMaterial({
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    vertexShader: 'void main() { gl_Position = vec4(position, 1.0); }',
    fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }',
  });
  const premul = new THREE.ShaderMaterial({
    transparent: true,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    vertexShader: 'void main() { gl_Position = vec4(position, 1.0); }',
    fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }',
  });
  const sceneA = new THREE.Scene();
  sceneA.add(new THREE.Mesh(geo, additive));
  const sceneB = new THREE.Scene();
  sceneB.add(new THREE.Mesh(geo, premul));
  const camA = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
  const camB = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
  renderer.render(sceneA, camA);
  renderer.render(sceneB, camB);
  renderer.render(sceneA, camA);
  const matAlphaModes = named(engine, '_g3_asset_material').map(c => c[6]);
  assert.deepEqual(matAlphaModes, [3, 4], 'raw ShaderMaterial maps additive and premultiplied custom blending');
  const camSelects = named(engine, '_g3_asset_camera_select').map(c => c[1]);
  assert.equal(camSelects.length, 3, 'switching cameras re-selects in engine');
  assert.notEqual(camSelects[0], camSelects[1], 'distinct camera ids selected');
  assert.equal(camSelects[0], camSelects[2], 'switching back re-selects camA');
}

{
  // ShaderMaterial.defines injects #define lines, and InstancedMesh creates
  // per-instance child nodes with per-instance transforms and optional colors.
  const engine = createMockEngine();
  let rawSources = [];
  engine._g3_host_raw_shader_create = (vp, vl, fp, fl) => {
    const dec = new TextDecoder();
    rawSources.push({
      v: dec.decode(engine.HEAPU8.subarray(vp, vp + vl)),
      f: dec.decode(engine.HEAPU8.subarray(fp, fp + fl)),
    });
    return rawSources.length;
  };
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const scene = new THREE.Scene();
  const mat = new THREE.ShaderMaterial({
    defines: { USE_WAVE: true, STEPS: 8, SKIP: false },
    vertexShader: 'void main() { gl_Position = vec4(position, 1.0); }',
    fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }',
  });
  scene.add(new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat));
  const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0xffffff }), 3);
  inst.setMatrixAt(0, new THREE.Matrix4().makeTranslation(1, 0, 0));
  inst.setMatrixAt(1, new THREE.Matrix4().makeTranslation(2, 0, 0));
  inst.setMatrixAt(2, new THREE.Matrix4().makeTranslation(3, 0, 0));
  inst.setColorAt(1, new THREE.Color(1, 0, 0));
  inst.count = 2;
  scene.add(inst);
  renderer.render(scene, new THREE.PerspectiveCamera());
  assert.ok(rawSources[0].v.includes('#define USE_WAVE\n'), 'boolean true define injected');
  assert.ok(rawSources[0].f.includes('#define STEPS 8\n'), 'numeric define injected in fragment');
  assert.ok(!rawSources[0].f.includes('SKIP'), 'false define omitted');
  const readBack = new THREE.Matrix4();
  inst.getMatrixAt(1, readBack);
  assert.equal(readBack.elements[12], 2, 'getMatrixAt reads instance translation');
  const readCol = new THREE.Color();
  inst.getColorAt(1, readCol);
  assert.equal(readCol.r, 1, 'getColorAt reads instance color');
  const meshNodes = named(engine, '_g3_asset_node').filter(c => c[1] >= 0);
  // 1 ShaderMaterial Mesh + 2 active InstancedMesh instances (count=2, third skipped)
  assert.equal(meshNodes.length, 3, 'InstancedMesh syncs active instance count');

  // #version 300 es stays on the first line when defines are injected.
  const v300Mat = new THREE.ShaderMaterial({
    defines: { FOO: 1 },
    vertexShader: '#version 300 es\nvoid main() { gl_Position = vec4(position, 1.0); }',
    fragmentShader: '#version 300 es\nout vec4 fragColor;\nvoid main() { fragColor = vec4(1.0); }',
  });
  scene.add(new THREE.Mesh(new THREE.PlaneGeometry(1, 1), v300Mat));
  // Replacing InstancedMesh.material invalidates cached tinted materials.
  inst.material = new THREE.MeshStandardMaterial({ color: 0x00ff00 });
  renderer.render(scene, new THREE.PerspectiveCamera());
  assert.ok(rawSources[1].f.startsWith('#version 300 es\n#define FOO 1\n'), '#version stays first line before defines');
  assert.equal(inst._instances[1].material.color.r, 0, 'material swap invalidates tinted cache');
}

{
  // BufferGeometry.computeBoundingBox/scale/center, Ray box/triangle tests,
  // and Raycaster exact non-uniform scale distance, OrthographicCamera, InstancedMesh, UVs, and side.
  const geo = new THREE.BoxGeometry(2, 2, 2);
  geo.scale(1, 2, 0.5);
  geo.translate(4, 0, 0);
  geo.computeBoundingBox();
  const sz = geo.boundingBox.getSize(new THREE.Vector3());
  assert.ok(Math.abs(sz.x - 2) < 1e-6 && Math.abs(sz.y - 4) < 1e-6 && Math.abs(sz.z - 1) < 1e-6, 'scale updates boundingBox');
  geo.center();
  const ctr = geo.boundingBox.getCenter(new THREE.Vector3());
  assert.ok(Math.hypot(ctr.x, ctr.y, ctr.z) < 1e-6, 'center recenters geometry');

  const ray = new THREE.Ray(new THREE.Vector3(0, 0, 5), new THREE.Vector3(0, 0, -1));
  const boxHit = ray.intersectBox(geo.boundingBox, new THREE.Vector3());
  assert.ok(boxHit && Math.abs(boxHit.z - 0.5) < 1e-6, 'Ray.intersectBox hits front face');
  assert.equal(ray.intersectsBox(geo.boundingBox), true, 'Ray.intersectsBox returns true');

  const scaledScene = new THREE.Scene();
  const scaledBox = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  scaledBox.position.set(0, 0, -5);
  scaledBox.scale.set(1, 1, 4);
  scaledScene.add(scaledBox);
  const rcScaled = new THREE.Raycaster(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1));
  const scaledHits = rcScaled.intersectObject(scaledScene, true);
  assert.equal(scaledHits.length, 1, 'non-uniformly scaled box hit');
  assert.ok(Math.abs(scaledHits[0].distance - 3) < 1e-5, `exact world distance 3 (got ${scaledHits[0].distance})`);
  assert.ok(scaledHits[0].uv !== null, 'UV interpolated on hit');
  assert.equal(typeof scaledHits[0].faceIndex, 'number', 'faceIndex reported on hit');

  // BackSide vs FrontSide on a single-sided plane facing +Z.
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial({ side: THREE.FrontSide }));
  const backRay = new THREE.Raycaster(new THREE.Vector3(0, 0, -2), new THREE.Vector3(0, 0, 1));
  assert.equal(backRay.intersectObject(plane).length, 0, 'FrontSide culls back-facing ray');
  plane.material.side = THREE.DoubleSide;
  assert.equal(backRay.intersectObject(plane).length, 1, 'DoubleSide hits back-facing ray');

  // OrthographicCamera raycasting.
  const ortho = new THREE.OrthographicCamera(-5, 5, 5, -5, 0.1, 100);
  ortho.position.set(0, 0, 10);
  const rcOrtho = new THREE.Raycaster().setFromCamera(new THREE.Vector2(0, 0), ortho);
  assert.equal(rcOrtho.intersectObject(scaledScene, true).length, 1, 'OrthographicCamera setFromCamera hits');

  // InstancedMesh raycasting and Box3.setFromObject.
  const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 2);
  inst.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 0, -10));
  inst.setMatrixAt(1, new THREE.Matrix4().makeTranslation(0, 0, -4));
  const instHits = new THREE.Raycaster(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1)).intersectObject(inst);
  assert.equal(instHits.length, 2, 'InstancedMesh hits both aligned instances');
  assert.equal(instHits[0].instanceId, 1, 'nearest instanceId sorted first');
  assert.equal(instHits[1].instanceId, 0, 'farther instanceId sorted second');
  const instBounds = new THREE.Box3().setFromObject(inst);
  assert.ok(Math.abs(instBounds.min.z + 10.5) < 1e-6 && Math.abs(instBounds.max.z + 3.5) < 1e-6, 'Box3.setFromObject spans InstancedMesh');
}

{
  // Sphere, Box3 extensions, Ray.intersectSphere, BufferGeometry.clone/applyMatrix4/groups, and checkerTexture.
  const sphere = new THREE.Sphere(new THREE.Vector3(0, 0, -5), 2);
  assert.equal(sphere.containsPoint(new THREE.Vector3(0, 0, -4)), true, 'Sphere.containsPoint inside');
  assert.equal(sphere.containsPoint(new THREE.Vector3(0, 0, 0)), false, 'Sphere.containsPoint outside');
  const ray = new THREE.Ray(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1));
  const hitPt = ray.intersectSphere(sphere, new THREE.Vector3());
  assert.ok(hitPt && Math.abs(hitPt.z + 3) < 1e-6, 'Ray.intersectSphere hits front of sphere');
  assert.equal(ray.intersectsSphere(sphere), true, 'Ray.intersectsSphere returns true');

  const box = new THREE.Box3().setFromArray([-1, -2, -3, 1, 2, 3]);
  assert.equal(box.intersectsSphere(sphere), true, 'Box3.intersectsSphere detects overlap');
  const bs = box.getBoundingSphere(new THREE.Sphere());
  assert.ok(Math.abs(bs.radius - Math.hypot(1, 2, 3)) < 1e-6, 'Box3.getBoundingSphere radius');

  const baseGeo = new THREE.BoxGeometry(1, 1, 1);
  baseGeo.addGroup(0, 6, 1);
  const cloned = baseGeo.clone();
  cloned.applyMatrix4(new THREE.Matrix4().makeTranslation(10, 0, 0));
  cloned.computeBoundingBox();
  assert.ok(Math.abs(cloned.boundingBox.min.x - 9.5) < 1e-6, 'applyMatrix4 translates cloned geometry');
  baseGeo.computeBoundingBox();
  assert.ok(Math.abs(baseGeo.boundingBox.min.x + 0.5) < 1e-6, 'clone leaves original geometry untouched');
  assert.equal(cloned.groups.length, 1, 'clone copies groups');
  cloned.clearGroups();
  assert.equal(cloned.groups.length, 0, 'clearGroups empties groups');
  assert.ok(cloned.getIndex() !== null, 'getIndex returns index');
  cloned.deleteAttribute('uv');
  assert.equal(cloned.getAttribute('uv'), undefined, 'deleteAttribute removes attribute');

  const tex = THREE.checkerTexture(0xffffff, 0x000000, 4, 16);
  assert.equal(tex.isDataTexture, true, 'checkerTexture returns DataTexture');
  assert.equal(tex.image.width, 16, 'checkerTexture width');
  assert.equal(tex.image.data[0], 255, 'checkerTexture top-left pixel is colorA');
  assert.equal(tex.image.data[4 * 4], 0, 'checkerTexture next cell is colorB');

  // Vector3, Matrix4, and Box3 parity helpers.
  const vA = new THREE.Vector3(1, 2, 3);
  const vB = new THREE.Vector3(4, 5, 6);
  assert.equal(new THREE.Vector3().subVectors(vB, vA).equals(new THREE.Vector3(3, 3, 3)), true, 'subVectors');
  assert.equal(new THREE.Vector3().addVectors(vA, vB).equals(new THREE.Vector3(5, 7, 9)), true, 'addVectors');
  assert.equal(new THREE.Vector3().crossVectors(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0)).equals(new THREE.Vector3(0, 0, 1)), true, 'crossVectors');
  const mScale = new THREE.Matrix4().makeScale(2, 3, 4);
  assert.equal(vA.clone().applyMatrix4(mScale).equals(new THREE.Vector3(2, 6, 12)), true, 'Vector3.applyMatrix4');
  const mRot = new THREE.Matrix4().makeRotationZ(Math.PI / 2);
  const dir = new THREE.Vector3(1, 0, 0).transformDirection(mRot);
  assert.ok(Math.abs(dir.x) < 1e-6 && Math.abs(dir.y - 1) < 1e-6, 'Vector3.transformDirection');
  const mLook = new THREE.Matrix4().lookAt(new THREE.Vector3(0, 0, 5), new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 1, 0));
  assert.ok(Math.abs(mLook.elements[10] - 1) < 1e-6, 'Matrix4.lookAt aligns +Z toward eye');
  const b3 = new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1))
    .applyMatrix4(new THREE.Matrix4().makeTranslation(5, 0, 0))
    .translate(new THREE.Vector3(0, 2, 0));
  assert.ok(b3.min.equals(new THREE.Vector3(4, 1, -1)) && b3.max.equals(new THREE.Vector3(6, 3, 1)), 'Box3.applyMatrix4 and translate');
}

{
  // Bulk matrix (_g3_asset_matrix16) and bulk geometry (_g3_host_mesh_upload) paths.
  const engine = createMockEngine();
  engine.HEAPF32 = new Float32Array(engine.HEAPU8.buffer);
  engine.HEAPU32 = new Uint32Array(engine.HEAPU8.buffer);
  let bulkMeshes = 0;
  let bulkMatrices = 0;
  engine._g3_host_mesh_upload = (vp, fc, ip, ic) => {
    bulkMeshes++;
    assert.ok(fc > 0 && fc % 30 === 0, 'bulk vertex float count is multiple of 30');
    assert.ok(ic > 0 && ic % 3 === 0, 'bulk index count is multiple of 3');
    return 100 + bulkMeshes;
  };
  engine._g3_asset_matrix16 = (id, ...m) => {
    bulkMatrices++;
    assert.equal(m.length, 16, 'matrix16 passes 16 floats');
  };
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const scene = new THREE.Scene();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  mesh.position.set(1, 2, 3);
  scene.add(mesh);
  renderer.render(scene, new THREE.PerspectiveCamera());
  assert.equal(bulkMeshes, 1, 'uses bulk mesh upload when available');
  assert.equal(bulkMatrices, 2, 'uses matrix16 for scene and mesh');
  assert.equal(named(engine, '_g3_asset_vertex').length, 0, 'skips per-vertex bridge calls');
  assert.equal(named(engine, '_g3_asset_matrix').length, 0, 'skips per-element matrix calls');

  // WebGLRenderer / BufferGeometry / WebGLRenderTarget parity properties.
  const rt = new THREE.WebGLRenderTarget(64, 32);
  assert.equal(rt.textures[0], rt.texture, 'WebGLRenderTarget.textures[0] aliases texture');
  assert.equal(rt.viewport.z, 64, 'WebGLRenderTarget.viewport tracks width');
  rt.setSize(128, 96);
  assert.equal(rt.viewport.w, 96, 'WebGLRenderTarget.setSize updates viewport height');
  const gRange = new THREE.BufferGeometry().setDrawRange(0, 3);
  assert.equal(gRange.drawRange.count, 3, 'BufferGeometry.setDrawRange sets count');
  assert.equal(typeof renderer.getContext, 'function', 'renderer.getContext exists');
  assert.equal(renderer.autoClear, true, 'renderer.autoClear defaults to true');
  assert.equal(typeof renderer.properties.get(rt), 'object', 'renderer.properties.get returns record');
  await renderer.compileAsync(scene, new THREE.PerspectiveCamera());
}

{
  // Bulk matrix path: _g3_asset_matrix16_bulk receives two slice-header
  // pointers, each the packed wasm layout {u32 data @0, u64 len @4} — the
  // exact ABI whose misuse collapsed every node to the origin. The mock
  // decodes the headers so the test verifies what wasm would read.
  const engine = createMockEngine();
  engine.HEAPF32 = new Float32Array(engine.HEAPU8.buffer);
  const bulkCalls = [];
  engine._g3_asset_matrix16_bulk = (nodesHdr, matsHdr) => {
    const dv = new DataView(engine.HEAPU8.buffer);
    const nData = dv.getUint32(nodesHdr, true);
    const nLen = Number(dv.getBigUint64(nodesHdr + 4, true));
    const mData = dv.getUint32(matsHdr, true);
    const mLen = Number(dv.getBigUint64(matsHdr + 4, true));
    assert.equal(mLen, nLen * 16, 'matrix slice len is 16 floats per node');
    bulkCalls.push({
      ids: Array.from(new Int32Array(engine.HEAPU8.buffer, nData, nLen)),
      mats: Array.from(new Float32Array(engine.HEAPU8.buffer, mData, mLen)),
    });
  };
  const renderer = new THREE.WebGPURenderer({ canvas: createCanvas(), engine });
  await renderer.init();
  const scene = new THREE.Scene();
  const hasTranslation = (mats, p) => mats.some((_, i) =>
    i % 16 === 12 && Math.abs(mats[i] - p[0]) < 1e-6 &&
    Math.abs(mats[i + 1] - p[1]) < 1e-6 && Math.abs(mats[i + 2] - p[2]) < 1e-6);

  // Scene graph: >=3 changed nodes take the deferred bulk flush.
  const positions = [[1, 0, 0], [0, 2, 0], [0, 0, 3]];
  for (const p of positions) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    m.position.set(...p);
    scene.add(m);
  }
  renderer.render(scene, new THREE.PerspectiveCamera());
  assert.ok(bulkCalls.length >= 1, 'scene graph uses matrix16_bulk');
  const sceneIds = new Set();
  const sceneMats = [];
  for (const c of bulkCalls) { c.ids.forEach(i => sceneIds.add(i)); sceneMats.push(...c.mats); }
  assert.ok(sceneIds.size >= 3, 'bulk covers the moved nodes');
  for (const p of positions) {
    assert.ok(hasTranslation(sceneMats, p), `bulk matrix carries translation ${p}`);
  }

  // InstancedMesh: per-instance matrices flush through the same export.
  const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshBasicMaterial(), 4);
  const ip = [[4, 0, 0], [0, 5, 0], [0, 0, 6], [7, 8, 9]];
  ip.forEach((p, i) => inst.setMatrixAt(i, new THREE.Matrix4().makeTranslation(...p)));
  scene.add(inst);
  bulkCalls.length = 0;
  renderer.render(scene, new THREE.PerspectiveCamera());
  assert.equal(bulkCalls.length, 1, 'instanced sync makes one bulk call');
  assert.equal(bulkCalls[0].ids.length, 4, 'one matrix per instance');
  assert.equal(bulkCalls[0].mats.length, 64, '16 floats per instance');
  for (const p of ip) {
    assert.ok(hasTranslation(bulkCalls[0].mats, p), `instance matrix carries translation ${p}`);
  }

  // Dirty tracking: a clean re-render uploads nothing.
  const camera = new THREE.PerspectiveCamera();
  let singleUploads = 0;
  engine._g3_asset_matrix16 = () => { singleUploads++; };
  bulkCalls.length = 0;
  renderer.render(scene, camera);
  assert.equal(bulkCalls.length + singleUploads, 0, 'clean re-render uploads nothing');

  // Below the bulk threshold (n < 3 changed nodes) stays per-node.
  scene.children[0].position.x = 9;
  bulkCalls.length = 0; singleUploads = 0;
  renderer.render(scene, camera);
  assert.equal(singleUploads, 1, 'one moved node uses matrix16');
  assert.equal(bulkCalls.length, 0, 'below threshold stays per-node');

  // Three moved nodes flip back to the bulk flush (children[0] needs a new
  // value too — it was already synced at x=9).
  scene.children[0].position.set(10, 5, 0);
  scene.children[1].position.x = 8;
  scene.children[2].position.y = 7;
  bulkCalls.length = 0; singleUploads = 0;
  renderer.render(scene, camera);
  assert.equal(bulkCalls.length, 1, 'three moved nodes take bulk flush');
  assert.equal(singleUploads, 0, 'bulk path skips per-node uploads');
  assert.equal(bulkCalls[0].ids.length, 3, 'bulk covers exactly the moved nodes');

  // InstancedMesh update ranges sync only the covered instances.
  inst.instanceMatrix.addUpdateRange(0, 1);
  inst.setMatrixAt(0, new THREE.Matrix4().makeTranslation(42, 0, 0));
  bulkCalls.length = 0; singleUploads = 0;
  renderer.render(scene, camera);
  assert.equal(bulkCalls.length, 1, 'ranged instance update makes one bulk call');
  assert.equal(bulkCalls[0].ids.length, 1, 'only the ranged instance re-syncs');
  assert.ok(hasTranslation(bulkCalls[0].mats, [42, 0, 0]), 'ranged matrix carries new translation');
}

{
  // Animation: keyframe tracks, property bindings, mixer loop modes.
  const scene = new THREE.Scene();
  const node = new THREE.Object3D();
  node.name = 'slider';
  scene.add(node);

  const track = new THREE.VectorKeyframeTrack('slider.position', [0, 1], [0, 0, 0, 10, 0, 0]);
  const clip = new THREE.AnimationClip('move', 1, [track]);
  assert.equal(clip.duration, 1, 'clip duration from track times');
  const mixer = new THREE.AnimationMixer(scene);
  mixer.clipAction(clip).play();
  mixer.update(0.5);
  assert.ok(Math.abs(node.position.x - 5) < 1e-5, 'vector track midpoint');
  mixer.update(0.25);
  assert.ok(Math.abs(node.position.x - 7.5) < 1e-5, 'vector track quarter');
  mixer.update(0.2);
  assert.ok(Math.abs(node.position.x - 9.5) < 1e-5, 'vector track near end');
  mixer.update(0.05);
  assert.ok(Math.abs(node.position.x) < 1e-5, 'loop repeat wraps to start');

  // LoopOnce + clampWhenFinished + finished event.
  mixer.stopAllAction();
  let finished = 0;
  mixer.addEventListener('finished', () => finished++);
  const onceTrack = new THREE.VectorKeyframeTrack('slider.position', [0, 1], [0, 0, 0, 4, 0, 0]);
  const once = mixer.clipAction(new THREE.AnimationClip('once', 1, [onceTrack]));
  once.setLoop(THREE.LoopOnce);
  once.clampWhenFinished = true;
  once.play();
  mixer.update(0.5);
  assert.ok(Math.abs(node.position.x - 2) < 1e-5, 'loopOnce mid');
  mixer.update(0.5);
  mixer.update(0.5);
  assert.equal(finished, 1, 'finished event fired once');
  assert.ok(Math.abs(node.position.x - 4) < 1e-5, 'clampWhenFinished holds final pose');

  // Quaternion track: identity -> 180deg about Y, midpoint is 90deg.
  const rotor = new THREE.Object3D();
  rotor.name = 'rotor';
  scene.add(rotor);
  const qTrack = new THREE.QuaternionKeyframeTrack('rotor.quaternion',
    [0, 1], [0, 0, 0, 1, 0, 1, 0, 0]);
  const qmixer = new THREE.AnimationMixer(scene);
  qmixer.clipAction(new THREE.AnimationClip('spin', 1, [qTrack])).setLoop(THREE.LoopOnce).play();
  qmixer.update(0.5);
  assert.ok(Math.abs(rotor.quaternion.y - Math.SQRT1_2) < 1e-4, 'quaternion slerp midpoint');
  assert.ok(Math.abs(rotor.quaternion.w - Math.SQRT1_2) < 1e-4, 'quaternion slerp w');
  qmixer.update(0.5);
  assert.ok(Math.abs(rotor.quaternion.y - 1) < 1e-4 && Math.abs(rotor.quaternion.w) < 1e-4, 'quaternion slerp end');

  // Material color track through "mesh.material.color".
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
  mesh.name = 'box';
  scene.add(mesh);
  const cTrack = new THREE.ColorKeyframeTrack('box.material.color', [0, 1], [1, 0, 0, 0, 0, 1]);
  const cmixer = new THREE.AnimationMixer(scene);
  cmixer.clipAction(new THREE.AnimationClip('tint', 1, [cTrack])).setLoop(THREE.LoopOnce).play();
  cmixer.update(0.5);
  assert.ok(Math.abs(mesh.material.color.r - 0.5) < 1e-4 && Math.abs(mesh.material.color.b - 0.5) < 1e-4, 'material color midpoint');

  // Weight blending: two actions at 0.5/0.5 average the result.
  mixer.stopAllAction();
  const a1 = mixer.clipAction(new THREE.AnimationClip('a', 1, [new THREE.VectorKeyframeTrack('slider.position', [0, 1], [0, 0, 0, 10, 0, 0])])).setLoop(THREE.LoopOnce);
  const a2 = mixer.clipAction(new THREE.AnimationClip('b', 1, [new THREE.VectorKeyframeTrack('slider.position', [0, 1], [0, 0, 0, 0, 0, 20])])).setLoop(THREE.LoopOnce);
  a1.setEffectiveWeight(0.5); a1.fadeIn(0); a1.play();
  a2.setEffectiveWeight(0.5); a2.fadeIn(0); a2.play();
  mixer.update(1);
  assert.ok(Math.abs(node.position.x - 5) < 1e-4 && Math.abs(node.position.z - 10) < 1e-4, 'weighted blend averages tracks');

  // Clock and track-name parsing.
  const clock = new THREE.Clock(false);
  assert.equal(clock.getDelta(), 0, 'stopped clock reports zero delta');
  clock.start();
  assert.ok(clock.getDelta() >= 0, 'running clock reports non-negative delta');
  const parsed = THREE.parseTrackName ? null : null;
  assert.equal(typeof THREE.parseTrackName, 'function', 'parseTrackName exported');
}

{
  // Frustum, Triangle and EdgesGeometry/WireframeGeometry.
  const proj = new THREE.Matrix4().makePerspective(60, 1, 0.1, 100);
  const frustum = new THREE.Frustum().setFromProjectionMatrix(proj);
  assert.equal(frustum.containsPoint(new THREE.Vector3(0, 0, -1)), true, 'frustum contains centre point');
  assert.equal(frustum.containsPoint(new THREE.Vector3(0, 100, -1)), false, 'frustum rejects far point');
  const tri = new THREE.Triangle(new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0));
  assert.ok(Math.abs(tri.getArea() - 0.5) < 1e-6, 'triangle area');
  assert.ok(tri.containsPoint(new THREE.Vector3(0.25, 0.25, 0)), 'triangle contains interior point');
  assert.ok(!tri.containsPoint(new THREE.Vector3(0.75, 0.75, 0)), 'triangle rejects exterior point');
  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  const edges = new THREE.EdgesGeometry(boxGeo);
  const wire = new THREE.WireframeGeometry(boxGeo);
  assert.ok(edges.attributes.position.count > 0, 'EdgesGeometry emits positions');
  assert.ok(wire.attributes.position.count > edges.attributes.position.count, 'WireframeGeometry emits more edges than EdgesGeometry on a box');
}

{
  // LoadingManager + FileLoader + material class flags.
  const manager = new THREE.LoadingManager();
  let loads = 0, all = 0;
  manager.onLoad = () => loads++;
  manager.onLoadAll = () => all++;
  const loader = new THREE.FileLoader(manager);
  loader.load('data:text/plain,hello', data => {
    assert.equal(data, 'hello', 'FileLoader fetches text');
  });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(loads, 1, 'manager onLoad fired');
  assert.equal(all, 1, 'manager onLoadAll fired');
  assert.equal(manager.itemsLoaded, 1, 'manager item count');
  assert.ok(new THREE.MeshPhongMaterial().isMeshPhongMaterial, 'MeshPhongMaterial flag');
  assert.ok(new THREE.MeshLambertMaterial().isMeshLambertMaterial, 'MeshLambertMaterial flag');
  assert.ok(new THREE.LineDashedMaterial().isLineDashedMaterial, 'LineDashedMaterial flag');
  const obj = new THREE.Object3D();
  assert.ok(obj.id >= 0 && typeof obj.uuid === 'string', 'Object3D id/uuid');
}

console.log('three.js facade checks passed');
