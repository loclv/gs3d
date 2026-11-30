# Toward a Three.js alternative

Goose 3D has the foundation of a small 3D renderer, but it does not yet cover
the range of applications and assets supported by [Three.js](https://threejs.org/).
The immediate goal is a useful subset: load a real model, render its supported
materials correctly, and let a user interact with it. This roadmap describes
capabilities to build, not a promise of API or visual compatibility with Three.js.

The engine already provides a scene hierarchy, transforms, perspective and
orthographic cameras, primitive and custom meshes, multiple light types,
shadows, RGB and HDR textures, transparency, frustum culling, WebGL2 rendering,
and a headless CPU renderer. The CPU backend and pixel tests provide a useful
reference for rendering changes.

## Gaps

| Area | Goose 3D today | Missing capabilities |
|---|---|---|
| Assets | Built-in primitives, custom geometry, a browser glTF/GLB loader, a native GLB/JSON glTF loader with selected scene hierarchy, mesh instances, selectable perspective/orthographic cameras, `KHR_lights_punctual`, TRS, morph-weight and skeletal animation clips with LINEAR/STEP/CUBICSPLINE sampling, up to 16 external or base64 data-URI buffers, native PPM P6/PNG/JPEG decoding with checked handles and queryable errors, dense and sparse geometry/color/index accessors, automatic core and supported extension material texture import from GLB buffer views, safe external URIs or data URIs, sampler state and independent UV0 transforms, plus Radiance HDR image loading; the browser path supports shared static primitive uploads, `EXT_mesh_gpu_instancing`, selectable scenes and cameras, opt-in `KHR_lights_punctual`, WebP fallback, quantized geometry, vertex colours, materials, morph and skeletal animations, dense and sparse accessors, and reusable asset-owned slots | Broader glTF extension coverage, general resource ownership and fragmentation control; see [assets.md](assets.md) |
| Materials | Shared glTF materials with `COLOR_0`, metallic-roughness, tangent-space normal, occlusion, emissive, specular, clearcoat, sheen and anisotropy maps, authored and morphed tangents, eight texture-coordinate sets, double-sided rendering, selectable `KHR_materials_variants`, per-material environment intensity, rotatable equirectangular environment maps, `KHR_materials_unlit`, `KHR_materials_ior`, `KHR_materials_clearcoat`, `KHR_materials_specular`, `KHR_materials_sheen`, `KHR_materials_anisotropy`, `KHR_materials_emissive_strength`, per-texture `KHR_texture_transform` on `TEXCOORD_0` through `_7`, GGX-prefiltered equirectangular reflections, a split-sum BRDF LUT, and Reinhard/ACES tone mapping with exposure | Run the headless browser suite and capture reference images on target GPUs |
| Lighting | Directional, point and spot lights; primary directional shadows, one selected point shadow, and one selected spot shadow with configurable 256/512/1024 maps and hard, 3×3 or 5×5 PCF; ambient, browser-controllable hemispherical fill, and rotatable RGB or HDR equirectangular fill | Run the headless browser suite and capture reference images on target GPUs |
| Animation | glTF transform, morph-weight and skeletal clips with LINEAR/STEP/CUBICSPLINE sampling; WebGL joint-palette skinning and POSITION/NORMAL/TANGENT morph textures, including combined skin+morph meshes; CPU geometry retained for picking | Browser rendering validation and representative deformation measurements; GPU morph targets fall back to CPU above 64 targets or device texture limits |
| Scene management | Parent hierarchy, checked node, ordinary mesh and ordinary texture removal with reusable geometry spans; asset-owned mesh descriptor reuse; explicit live-geometry compaction; selectable perspective or orthographic cameras with stable removable IDs | Shrinking grow-only backing arrays; ordinary mesh IDs remain permanent for compatibility |
| Interaction | Keyboard and mouse input, triangle raycasting, reusable browser orbit, pan, pinch and keyboard camera controls, viewer selection; package subpath with TypeScript declarations, fake-canvas tests, and headless Chrome checks for orbit, pan, pinch, zoom, keyboard orbit, selection, and viewer controls | Validate touch behavior on physical devices |
| Rendering | WebGL2, view-volume clipping, adjacent compatible opaque items batched with GPU instancing, instanced shadow casters, FXAA-style full-screen post-processing, basic user render targets, built-in post-processing, bounded fragment shader extension; headless Chrome validates shader and framebuffer output in CI | Capture reference images on target GPUs; CPU reference renderer still processes draw items individually |
| Developer experience | Goose API, custom browser host, typed browser asset and orbit-control helpers with package subpaths, runnable consumer example, package tests, and automated headless rendering checks | Publish the browser package |

## Recommended next sequence

The browser renderer and asset API are the primary product surface. The native
loader also supports core node transform, morph-weight, and four-influence
skeletal animation. Prioritize work in this order:

1. Close the browser validation gaps. Repeatable headless rendering and
   viewer interaction checks now run in CI for textured materials, environment
   lighting, point and spot shadows, animation, camera switching, and asset
   disposal. Keep CPU pixel tests as fast regression checks; still capture
   reference images on target GPUs and validate touch behavior on physical
   devices, since SwiftShader cannot establish hardware-specific output or
   touch ergonomics.
2. Complete — native scene contract. The supported glTF subset and
   failure behavior are documented in [assets.md](assets.md). Native tests
   cover queryable load errors, GLB binary data, external and base64 buffers, GLB buffer-view,
   external and data-URI images, malformed and unsafe paths, PPM/PNG/JPEG/HDR
   image loading, rollback, scene disposal, and repeated-load reuse. Native CPU
   skinning updates retained geometry and bounds; the browser path uses GPU
   palettes. Add matching fixtures and lifecycle checks when expanding this
   supported subset. Native loaders reject malformed or unsupported required
   extension lists before creating scene resources.
3. Finish package adoption. The local consumer example at
   `web/examples/model-loader/` uses both package subpaths, accepts a CORS-
   enabled remote model URL, reports load errors, preserves the current model
   after failed replacements, disposes superseded results, and protects
   in-flight loads during page teardown. It defaults to the RobotExpressive
   remote GLB, with CC0 1.0 source and license
   attribution beside the viewer, and offers the bundled textured sample for
   offline use. Package files, subpaths, declarations, and prepublish tests are
   ready under Apache-2.0. Publish the package and verify an installed consumer
   against the registry artifact.
4. Expand Three.js coverage from demonstrated use cases. Add renderer or
   asset features when a concrete viewer or game needs them. Record unsupported
   extensions and rendering differences in the docs instead of implying full
   Three.js API or visual compatibility. The facade's export and
   prototype-member surface now matches three r180 (verified by
   `web/check_three_compat.mjs`); remaining work is behavioral depth —
   engine-backed implementations for stubbed classes (audio, `BatchedMesh`,
   compressed/external textures) and visual parity, not API surface.

This order makes “Three.js alternative” mean a usable browser workflow for the
engine's documented subset, with a reliable native subset alongside it. It
does not make API-for-API compatibility the completion criterion.

Three.js's [fundamentals](https://threejs.org/manual/pages/fundamentals.html),
[glTF loader](https://threejs.org/docs/pages/GLTFLoader.html), and
[post-processing guide](https://threejs.org/manual/pages/how-to-use-post-processing.html)
illustrate the range of capabilities its users can draw on.

## Milestones

The order reflects dependencies: resource ownership and rendering correctness
make model loading reliable; materials and light transport build on those
foundations. Each milestone should include automated checks on the CPU backend
and a browser integration check for behavior exposed through WebGL.

### 1. Reliable model viewer

* Implemented: view-volume clipping and inverse-transpose normals for
  non-uniform scale. Continue expanding CPU and browser rendering checks.
* Partly implemented: asset-owned slots are reused, adjacent free mesh
  spans are split and coalesced, ordinary mesh creation reuses released spans,
  checked ordinary mesh removal releases backend geometry, ordinary textures
  can be removed when no live node, material or environment references them,
  and browser asset handles check generation. Node handles also check scene
  epoch, and ordinary nodes can be removed with checked handles. Explicit
  compaction packs and reuploads live geometry. Repeated asset load/dispose
  cycles reuse mesh descriptors and keep geometry arena lengths bounded. Ordinary
  mesh IDs stay permanent, and Goose growable arrays cannot shrink, so explicit
  compaction reuses the packed tail without returning backing storage. Revisit
  physical reclamation only with an API and runtime design that preserves handle
  safety and stable ordinary IDs.
* Implemented: texture alpha, wrapping, filtering, and opt-in sRGB output,
  including glTF base-colour decoding and per-texture sampler settings. The
  supported material maps and extensions are listed below; broader glTF
  extension support remains future work.
* Implemented: dense and sparse accessors, including zero-initialized
  sparse-only data and validated sparse indices, ranges, component alignment,
  vertex-only byte strides and normalized flags. Continue expanding validation
  for the rest of the glTF specification.
* Implemented: node matrices and TRS transforms, texture transforms, camera
  projection values, default morph weights, and unbounded material scalars are
  checked against the engine's finite float32 range before they cross the
  JavaScript-to-Wasm boundary. Derived camera planes and orthographic view height
  are checked too; animation results are checked when sampled.
* Implemented: `KHR_mesh_quantization` decodes quantized base and morph
  position, normal, tangent and texture-coordinate accessors into engine floats.
  Quantized assets must declare the extension as required.
* Implemented: the browser loader selects the glTF default scene or an
  explicit scene index. When `scenes` is omitted, it builds an implicit scene
  from unparented nodes and reports scene index `-1`; invalid selections and
  cyclic implicit hierarchies fail before engine resource creation.
* Implemented: `EXT_texture_webp` loads its WebP source when decodable and
  falls back to the core source when fetching or decoding WebP fails.
* Partly implemented: native Goose programs can load selected scene static
  mesh instances and their node hierarchy beneath a checked scene group, or
  load and dispose every primitive on one selected GLB/glTF node beneath its checked group root,
  including float and required `KHR_mesh_quantization` positions, normals,
  tangents and `TEXCOORD_0`, plus normalized `COLOR_0` and triangle
  indices, the node instance's world transform composed through its ancestors,
  scalar material factors and flags, automatic base-colour PNG/JPEG textures,
  sampler state and UV0 `KHR_texture_transform`, plus declared `KHR_materials_unlit`,
  `KHR_materials_emissive_strength`, `KHR_materials_ior`, and factor-only
  `KHR_materials_specular`, `KHR_materials_clearcoat`, `KHR_materials_sheen`,
  and `KHR_materials_anisotropy`. JSON `.gltf` documents can use up to 16 safe
  relative or base64 data-URI buffers. Native PPM P6, PNG, JPEG, and Radiance
  HDR image loading are available. Selected scene cameras support perspective and
  orthographic projection; selected scene `KHR_lights_punctual` nodes import
  directional, point, and spot lights with physical attenuation. Scene disposal
  restores prior cameras and lights. Core base-colour, metallic-roughness,
  normal, occlusion, and emissive maps plus `KHR_materials_specular`,
  `KHR_materials_clearcoat`, `KHR_materials_sheen`, and
  `KHR_materials_anisotropy` maps import with per-map UV0 transforms and
  correct sRGB/linear channel treatment. Dense and sparse geometry, colour,
  and index accessors are supported, including zero-initialized sparse-only
  accessors; native scene clips animate translation, rotation, scale, and
  morph weights with LINEAR, STEP, and CUBICSPLINE sampling. Native POSITION,
  NORMAL, and TANGENT morph deltas update retained CPU geometry and backend
  meshes, including bounds. Native scene skins accept one four-influence
  `JOINTS_0`/`WEIGHTS_0` set with optional inverse-bind matrices; standalone
  primitive APIs remain static.
* Implemented: glTF `doubleSided` materials disable face culling in colour
  and shadow passes and reverse back-face normals before colour lighting.
  Validate these paths against browser reference images.
* Implemented: `KHR_materials_unlit` maps to the engine's unlit material
  path; unsupported required extensions are rejected with an asset error.
* Implemented: `KHR_materials_emissive_strength` scales emissive factors,
  including values above 1 for HDR emission.
* Implemented: `KHR_materials_ior` sets dielectric Fresnel reflectance for
  direct and environment lighting; glTF's default IOR of 1.5 preserves the
  existing dielectric response.
* Implemented: `KHR_materials_specular` scales and tints dielectric
  reflections with factors and optional strength/colour maps in both backends;
  metallic specular response remains driven by base colour.
* Implemented: `KHR_materials_clearcoat` factors, R/G strength and
  roughness maps, and a tangent-space normal map layer direct and environment
  specular highlights and Fresnel-attenuate the base layer in both backends.
* Implemented: `KHR_materials_sheen` colour and roughness factors/maps use
  independent texture transforms and add a Charlie-style grazing response to
  direct lighting and a roughness-blurred reflection from environment maps in
  both backends.
* Implemented: `KHR_materials_anisotropy` validates and loads the strength,
  rotation, and optional linear RG direction/B strength map with its UV
  transform. Both backends apply anisotropic GGX to direct lights; environment
  reflections use the bent-normal single-sample approximation. Browser reference
  validation remains outstanding.
* Implemented: `KHR_materials_variants` loads each referenced material,
  switches mapped primitives by variant name or index, and restores the
  original materials when passed `null`.
* Implemented: glTF `COLOR_0` multiplies material base colour on both
  backends; `VEC3` and `VEC4` float or normalized unsigned-byte/unsigned-short
  attributes are supported, and vertex alpha participates in mask and blend
  alpha.
* Implemented: `KHR_texture_transform` applies independent offset,
  rotation, scale and coordinate-set selection to each texture slot on
  `TEXCOORD_0` through `_7` in the browser loader and both rendering backends.
* Implemented: glTF meshes use authored `TANGENT` frames for normal maps;
  skinning and tangent morph deltas deform tangent directions alongside
  positions and normals. Meshes without authored tangents use the derivative
  frame. Validate browser references.
* Partly implemented: triangle picking and an example viewer with reusable
  orbit, pan and pinch controls, selection, camera switching, selectable point
  or spot shadow casters, and reload. Its bundled textured animation sample
  includes perspective and orthographic cameras, point and spot lights, and a
  shadow receiver. A local browser check page exercises WebGL frame output,
  malformed glTF errors, standalone raster and Radiance HDR image decoding and
  errors, checked texture disposal, raster sampling, HDR environment-map output,
  animation, camera selection and restoration, imported point and spot light
  activation and shadows, repeated model disposal and page teardown during
  pending loads, and animated GPU skinning with changed rendered pixels,
  render targets, post-processing, and custom fragment shaders; it compares
  rendered pixels when those paths change. Build it with
  `./build_web.sh --reference-checks --serve`. A dependency-free headless
  Chrome runner consumes its machine-readable result; run it with
  `npm run test:browser` from `web/`. The runner builds and serves the reference
  page locally, uses SwiftShader, and fails on a failed check, page exception,
  or timeout. The same runner opens the model viewer and checks camera, clip,
  shadow, variant and environment controls, orbit drag, right-drag pan, wheel
  zoom, keyboard orbit, pinch emulation, textured mesh selection, previews, and
  model reload. It also opens the package consumer
  with the offline sample, verifies a malformed replacement keeps the current
  model usable, and reloads the sample without contacting the remote default.
  `.github/workflows/browser-reference.yml` runs CPU renderer tests and this
  browser suite on pushes and pull requests with a checksum-verified Goose
  compiler and a headless Chrome install. Capture additional reference images
  on representative target GPUs. The reference page checks that an animated
  skinned mesh changes WebGL pixels; CI also compares rendered pixels across
  animation frames in the 64-target morph benchmark and records its model-update
  and engine-frame timing sample.
  The browser model API
  exposes the selected glTF node hierarchy, mesh/skin references, and checked
  primitive handles plus default and variant material summaries; material
  summaries expose texture bindings and a bounded preview API, and the viewer
  displays maps for the selected material and variant. The bundled turntable
  offers a Blue paint `KHR_materials_variants` choice with clearcoat and
  specular extensions, and the browser reference check compares its factors and
  rendered output with the default material. The material
  selector controls per-material environment intensity, hemisphere fill
  intensity, and HDR equirectangular environment yaw. Validate these controls
  and actual WebGL output in a browser.

Done when: a documented example loads a static textured GLB, orbits it,
selects a mesh with a click, and repeatedly loads and disposes models without
unbounded memory growth. Native and headless browser tests cover malformed files,
selection, orbit interaction, model reload, and WebGL rendering.

### 2. Materials and lighting

* Implemented: shared materials, metallic-roughness, normal, occlusion,
  emissive, specular, clearcoat, and sheen maps. Static and skinned non-morphed
  meshes use authored glTF
  tangents when provided; morphed geometry without tangents uses a UV-derived
  frame.
  Equirectangular maps add diffuse fill, GGX importance-sampled specular mips,
  a split-sum BRDF integration LUT, and a radians-based world-up yaw control
  shared by CPU and WebGL sampling. Reinhard and ACES tone mapping, exposure
  controls, and browser/native Radiance HDR environment loading are implemented.
* Implemented: shadows from the primary directional light, one
  selected extra point light, and one selected spot light. Point shadows use a
  six-face cube map; spot shadows use a perspective map. Both backends use
  256, 512, or 1024-pixel maps, opaque and masked casters, and optional 3×3 or
  5×5 PCF. Equirectangular maps provide diffuse fill and GGX-prefiltered
  reflections; browser and native Radiance RGBE loading retain HDR radiance.
  CPU pixel regressions now verify that point and spot casters darken their
  projected ground footprints while nearby illuminated samples remain lit.
* Implemented: browser Radiance HDR environment image loading. The CPU
  backend composites in floating point; WebGL uses a floating-point render
  target when supported and has an inline fallback. Verify colour output
  against browser reference images. The reference page checks hand-derived
  linear output, sRGB encoding, Reinhard and ACES tone mapping, and exposure
  pixels.
* Implemented: browser applications can set linear sky and ground RGB
  hemisphere colours and intensity independently from the equirectangular map.
  Inputs are checked for finite non-negative float32 values; verify the visual
  result against browser reference images.

Done when: representative glTF materials and a shadow-casting scene render
with documented limitations in both backends, with pixel tests for lighting and
shadow behavior and browser reference images for the GPU path.

### 3. Animated assets and richer scenes

* Partly implemented: glTF translation, rotation, scale, morph-weight and
  skeletal clips support LINEAR, STEP and CUBICSPLINE sampling with play, pause,
  seek, stop and loop controls. WebGL skin palettes and POSITION/NORMAL/TANGENT morph
  textures avoid pose-driven vertex-buffer uploads, including combined
  skin+morph meshes when both GPU uploads succeed. Retained CPU geometry stays
  synchronized for picking; unsupported target counts or failed uploads use
  CPU deformation. A local browser benchmark now measures `model.update()` and
  engine frame times separately on 32 instances of a 64-target, 2,048-vertex
  GLB, sharing one mesh and morph upload. CI verifies the benchmark loads and
  reports its timings; validate animated WebGL output and record measurements on
  representative characters and devices.
  The native scene loader samples translation, rotation, scale, and morph-weight
  tracks with the same interpolation modes; POSITION/NORMAL/TANGENT morph
  deformation keeps CPU geometry and bounds synchronized. Native skinning is
  also supported through CPU geometry updates using one JOINTS_0/WEIGHTS_0 set;
  the browser path continues to use joint-palette textures.
* Partly implemented: selectable perspective and orthographic cameras have
  stable IDs, active-camera fallback, and removal. The browser glTF loader
  imports perspective and orthographic cameras, applies node and animated
  parent transforms and authored aspect framing, and restores the previous view
  when a model camera is deselected or disposed. Reusable orbit, pinch, pan and
  keyboard controls are available; validate camera switching and input in a
  real browser.
* Partly implemented: the browser loader reads `KHR_lights_punctual` and
  can apply eight scene lights with nested, out-of-order-safe restoration and
  animated node transforms. Imported point and spot lights use inverse-square
  attenuation and omit the lighting cutoff when `range` is absent. Shadows
  remain opt-in through `model.applyLights({ pointShadow, spotShadow, bias })`;
  unbounded lights use a 1000-unit shadow projection far plane when selected.

Done when: an imported animated character plays, pauses, and switches
clips, and a scene can switch between perspective and orthographic cameras.
Tests cover animation interpolation, skinning, and camera projection.

### 4. Larger scenes and integration

* Partly implemented: the WebGL backend batches adjacent opaque items when
  mesh and complete material state match, and uses the same instance matrices
  for directional, point and spot shadow passes. Blended items retain their
  sorted order and draw individually. The CPU backend remains the reference
  path and does not instance. The viewer reports actual WebGL scene-pass draw
  calls. `EXT_mesh_gpu_instancing` creates transformed engine nodes over shared
  static mesh geometry, and ordinary repeated glTF nodes reuse that geometry.
  Instances of one morphing node also share one CPU/GPU mesh upload because
  they use the same morph weights; separate nodes retain separate deformed
  meshes for independent animation. The current loader supports up to 65,536
  unskinned instances per node. A
  repeated-mesh benchmark page reports draw calls, browser frame rate,
  and engine-call median and p95; capture results across representative browser
  and GPU configurations before selecting further optimisations.
* Implemented: optional FXAA-style luma edge smoothing runs as a full-screen
  WebGL output pass and in the CPU reference renderer.
* Partly implemented: user render targets have explicit creation, selection, resizing, checked handles, and disposal; the texture can be sampled by later frames. Both backends render linear RGBA8 clamped to 0..1 with opaque alpha, use target dimensions for camera projection, and bypass screen tone mapping, sRGB encoding, and FXAA. Resizing clears target contents. Sampling the active target is suppressed to avoid framebuffer feedback, and `Stats.feedback_items_suppressed` plus the browser HUD report how many draw items were skipped. The dedicated browser reference build checks a known linear colour under screen effects, resize, later-frame sampling, active-target feedback suppression, and disposal; the headless runner executes these checks in CI.
* Partly implemented: `post_process_run(source, destination, effect)` provides copy, grayscale, invert, and FXAA passes over explicit texture inputs and render-target outputs; the fixed eight-entry queue executes built-in or custom passes in order. The browser reference page checks each built-in effect's pixel output and a grayscale-then-invert queue result. Keep the existing FXAA convenience switch as a built-in pass.
* Partly implemented: WebGL2 supports a bounded fragment-body post-process with one source texture, UVs, and a colour value; shader creation, execution, and disposal are explicit, with fixed input/output resources and no custom vertex stage or uniforms. The CPU backend returns unsupported. The browser reference page checks a custom shader output, verifies invalid shader diagnostics reach the page, and checks that ordinary rendering recovers from a failed queued pass; the headless runner executes these checks in CI. Define a pass-list integration before expanding uniforms or stages.
* Partly implemented: the browser asset package documents loading, ownership,
  and errors. `npm test` runs parser and lifecycle checks against a fake engine,
  plus orbit-control input checks against a fake canvas through the published
  package subpath; the repository-only `test_build_exports.mjs` check verifies
  that the WebAssembly build exports the host functions the helpers call.
  A runnable consumer example loads a CC0 remote model and accepts other remote
  URLs; it documents CORS and lifecycle behavior. Publication is prepared: the
  npm file allowlist ships only the two browser helper subpaths and declarations,
  package tests install the generated tarball in an offline consumer project,
  and `prepublishOnly` runs the package suite and blocks publishing until a
  license is set (and a license file is included for open-source choices).
  Publishing and registry-consumer verification remain to do. The bundled
  sample and local browser check page now exercise
  the core integration paths, and a dependency-free headless Chrome runner
  executes the WebGL checks locally and in GitHub Actions on pushes and pull
  requests. Native asset loading is available for selected primitives and
  scenes; extend its supported glTF subset when native applications need more
  formats or extensions.

Done when: a documented benchmark demonstrates instancing and resource
reuse, and published examples build and run through the supported API.

## Validation principles

* Preserve existing behavior unless a change is intentional and documented.
* Test new math and asset validation with known inputs, and rendering with
  hand-derived pixel checks. Run browser tests for actual shader compilation,
  texture uploads, and interaction; a successful WebAssembly build alone does
  not verify them.
* For render targets, test target dimensions and resize, rendering a known colour
  into a target, sampling that target on a later draw, target disposal, and
  rejection of invalid or feedback-loop use. Compare linear/display conversion
  and alpha behavior between the CPU reference and WebGL. A target must not
  inherit screen-only tone mapping or FXAA unless the caller explicitly runs
  those as passes.
* For post-processing, test pass order and input/output selection with small
  hand-derived images. A failed or unsupported pass should produce a readable
  error and leave the default render path usable.
* State backend differences, supported glTF features, and limits explicitly;
  update [assets.md](assets.md), the ABI documentation, and examples as APIs
  evolve.

Physics exists engine-side as `g3.physics` with a RapierPhysics-style
facade (`g3.rapier`) — oriented box/sphere/capsule rigid bodies with
linear and angular dynamics, static, dynamic and kinematic modes,
automatic sleeping, per-body removal, contact queries and raycasts, and
a water-level plane giving submerged bodies displaced-water buoyancy
and hydrodynamic drag; a `goose3d` package binding (`goose3d/physics`) and
audio can follow if needed.
They are useful for games, but are not prerequisites for a 3D rendering
library.
