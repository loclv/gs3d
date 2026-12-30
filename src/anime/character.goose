// A chibi anime girl built from primitives, posed and animated entirely
// through the engine's public API.
//
// The demo exists to exercise the newer API surface on screen:
//
//   - pointer_x/pointer_y steer the head and eyes, pointer_wheel zooms the
//     orbit camera, pointer_down/pressed/released drive jump and orbit-drag;
//   - delta()/unscaled_delta() drive every animation, set_time_scale and
//     set_paused reshape them live (-/= and P);
//   - set_pixel_ratio resizes the drawing buffer mid-run (R cycles it), which
//     the page picks up through the _g3_asset_pixel_ratio export;
//   - set_samples, set_shadow_map_type and set_shadows_enabled configure the
//     renderer (S toggles the shadow master switch).
//
// The look is flat colour on purpose: unlit materials give the drawn, two-tone
// anime read, while the ground stays lit so the character's shadow map is
// visible.

import vec;
import math;
import g3.math;
import g3.mesh;
import g3.scene;
import g3.render;
import g3.engine;

namespace anime;

// Palette — named so a recolour is one edit each.
let SKIN = float4 { 1.00, 0.87, 0.80, 1.0 };
let SKIN_SHADE = float4 { 0.93, 0.76, 0.68, 1.0 };
let HAIR = float4 { 0.20, 0.30, 0.72, 1.0 };
let HAIR_DARK = float4 { 0.13, 0.19, 0.48, 1.0 };
let EYE = float4 { 0.10, 0.07, 0.14, 1.0 };
let WHITE = float4 { 0.97, 0.97, 1.0, 1.0 };
let MOUTH = float4 { 0.72, 0.30, 0.32, 1.0 };
let BLUSH = float4 { 1.00, 0.52, 0.55, 1.0 };
let UNIFORM = float4 { 0.94, 0.94, 0.97, 1.0 };
let ACCENT = float4 { 0.82, 0.16, 0.24, 1.0 };
let SKIRT = float4 { 0.24, 0.38, 0.80, 1.0 };
let SOCK = float4 { 0.92, 0.92, 0.95, 1.0 };
let SHOE = float4 { 0.14, 0.14, 0.19, 1.0 };
let GROUND = float4 { 0.46, 0.52, 0.62, 1.0 };
let STAGE = float4 { 0.62, 0.66, 0.78, 1.0 };
let CLOUD = float4 { 1.0, 1.0, 1.0, 1.0 };

// Node ids. i64 -1 means "not built"; build() fills them once.
var g_char: i64 = -1;      // root: jump height, breathing bob, whole-body yaw
var g_head: i64 = -1;      // head group: nod and look-at-pointer
var g_torso: i64 = -1;
var g_skirt: i64 = -1;
var g_arm_l: i64 = -1;
var g_arm_r: i64 = -1;
var g_eye_l: i64 = -1;
var g_eye_r: i64 = -1;
var g_brow_l: i64 = -1;
var g_brow_r: i64 = -1;
var g_lock_l: i64 = -1;
var g_lock_r: i64 = -1;
var g_ahoge: i64 = -1;

var g_yaw: f32;            // smoothed whole-body turn toward the pointer
var g_vy: f32;             // jump velocity
var g_air_y: f32;          // height above the floor while airborne
var g_press_x: f32;        // pointer position at button-0 press
var g_press_y: f32;
var g_press_valid: bool;

fn part(mesh: i32, parent: i64, pos: float3, scale: float3, color: float4) -> i64 {
    let id = g3::node_add(mesh);
    g3::node_parent(id, parent);
    let n .= g3::node(id);
    n.pos = pos;
    n.scale = scale;
    n.color = color;
    n.unlit = true;
    n.spec = 0.0;
    return id;
}

fn build() {
    // Shared primitives: one mesh per shape, instanced by every part.
    let ball = g3::mesh_sphere(1.0, 12, 20);
    let cube = g3::mesh_cube(0.5);
    let limb = g3::mesh_cylinder(0.5, 1.0, 10, true);
    let cone = g3::mesh_cone(1.0, 1.0, 14);
    let torus = g3::mesh_torus(1.0, 0.22, 14, 8);
    let plane = g3::mesh_plane(60.0, 8);

    // Stage: a lit disc the shadow falls on, over a lit ground plane.
    let ground .= g3::node(g3::node_add(plane));
    ground.pos.y = -0.02;
    ground.color = GROUND;
    ground.spec = 0.04;
    let stage = part(cube, -1, float3 { 0.0, -0.07, 0.0 }, float3 { 3.4, 0.14, 3.4 }, STAGE);
    let st .= g3::node(stage);
    st.unlit = false;
    st.spec = 0.08;

    // A pale sun and two flat clouds, unlit so they read as backdrop.
    part(ball, -1, float3 { 6.0, 7.5, -14.0 }, float3_1 * 1.6, float4 { 1.0, 0.95, 0.75, 1.0 });
    part(ball, -1, float3 { -7.0, 6.5, -16.0 }, float3 { 2.4, 0.9, 1.0 }, CLOUD);
    part(ball, -1, float3 { -5.4, 6.7, -16.0 }, float3 { 1.6, 0.8, 0.9 }, CLOUD);
    part(ball, -1, float3 { 3.5, 8.5, -18.0 }, float3 { 3.0, 1.0, 1.2 }, CLOUD);

    // The character root: everything inherits jump height and body yaw.
    g_char = g3::node_group();
    let root .= g3::node(g_char);
    root.pos = float3 { 0.0, 0.14, 0.0 };

    // Head group at skull height; face features are its children so a nod or
    // a look-at turns the whole face as one.
    g_head = g3::node_group();
    g3::node_parent(g_head, g_char);
    let head .= g3::node(g_head);
    head.pos = float3 { 0.0, 1.62, 0.0 };

    part(ball, g_head, float3_0, float3 { 0.42, 0.47, 0.41 }, SKIN);                     // skull
    part(ball, g_head, float3 { 0.0, 0.03, -0.10 }, float3 { 0.46, 0.52, 0.44 }, HAIR);   // hair mass, pulled back
    // Face, on the +z side of the skull: far enough forward to clear both the
    // skull surface (~0.38-0.41) and the hair mass front (~0.32).
    g_eye_l = part(ball, g_head, float3 { -0.155, 0.03, 0.40 }, float3 { 0.30, 0.46, 0.18 }, float4 { 0.1, 1.0, 0.2, 1.0 });
    g_eye_r = part(ball, g_head, float3 { 0.155, 0.03, 0.40 }, float3 { 0.30, 0.46, 0.18 }, float4 { 0.1, 1.0, 0.2, 1.0 });
    part(ball, g_head, float3 { -0.14, 0.105, 0.425 }, float3_1 * 0.022, WHITE);          // highlights
    part(ball, g_head, float3 { -0.175, 0.005, 0.43 }, float3_1 * 0.014, WHITE);
    part(ball, g_head, float3 { 0.14, 0.105, 0.425 }, float3_1 * 0.022, WHITE);
    part(ball, g_head, float3 { 0.175, 0.005, 0.43 }, float3_1 * 0.014, WHITE);
    g_brow_l = part(cube, g_head, float3 { -0.16, 0.16, 0.39 }, float3 { 0.16, 0.035, 0.05 }, HAIR_DARK);
    g_brow_r = part(cube, g_head, float3 { 0.16, 0.16, 0.39 }, float3 { 0.16, 0.035, 0.05 }, HAIR_DARK);
    g3::node(g_brow_l).rot.z = 0.18;
    g3::node(g_brow_r).rot.z = -0.18;
    part(ball, g_head, float3 { 0.0, -0.14, 0.41 }, float3 { 0.032, 0.02, 0.02 }, MOUTH);
    part(ball, g_head, float3 { -0.30, -0.04, 0.31 }, float3 { 0.065, 0.038, 0.028 }, BLUSH);
    part(ball, g_head, float3 { 0.30, -0.04, 0.31 }, float3 { 0.065, 0.038, 0.028 }, BLUSH);
    // Bangs: a fan of flattened spheres across the forehead.
    for i in 5 {
        let x = -0.30 + i as f32 * 0.15;
        let b = part(ball, g_head, float3 { x, 0.34 - abs(x) * 0.18, 0.34 },
                     float3 { 0.105, 0.075, 0.06 }, if i % 2 == 0 { HAIR } else { HAIR_DARK });
        g3::node(b).rot.z = (x - 0.0) * -0.35;
    }
    // Long side locks reaching past the shoulders.
    g_lock_l = part(ball, g_head, float3 { -0.40, -0.42, -0.02 }, float3 { 0.075, 0.30, 0.07 }, HAIR);
    g_lock_r = part(ball, g_head, float3 { 0.40, -0.42, -0.02 }, float3 { 0.075, 0.30, 0.07 }, HAIR);
    g3::node(g_lock_l).rot.z = 0.10;
    g3::node(g_lock_r).rot.z = -0.10;
    // The ahoge: a thin stick that springs independently of the hair mass.
    g_ahoge = part(cube, g_head, float3 { 0.06, 0.62, 0.0 }, float3 { 0.016, 0.16, 0.016 }, HAIR_DARK);

    // Body, parented to the character root.
    part(limb, g_char, float3 { 0.0, 1.28, 0.0 }, float3 { 0.16, 0.18, 0.16 }, SKIN);          // neck
    part(torus, g_char, float3 { 0.0, 1.22, 0.0 }, float3 { 0.30, 0.30, 0.30 }, ACCENT);      // neckerchief
    g_torso = part(ball, g_char, float3 { 0.0, 0.98, 0.0 }, float3 { 0.36, 0.40, 0.27 }, UNIFORM);
    part(ball, g_char, float3 { 0.0, 1.06, 0.24 }, float3 { 0.10, 0.12, 0.05 }, ACCENT);       // knot
    // Skirt: cone apex buried in the torso, base flared at the knees.
    g_skirt = part(cone, g_char, float3 { 0.0, 0.60, 0.0 }, float3 { 0.46, 0.60, 0.46 }, SKIRT);
    // Legs: thigh-high socks over skin, dark shoes.
    part(limb, g_char, float3 { -0.14, 0.34, 0.0 }, float3 { 0.13, 0.36, 0.13 }, SKIN);
    part(limb, g_char, float3 { 0.14, 0.34, 0.0 }, float3 { 0.13, 0.36, 0.13 }, SKIN);
    part(limb, g_char, float3 { -0.14, 0.14, 0.0 }, float3 { 0.145, 0.16, 0.145 }, SOCK);
    part(limb, g_char, float3 { 0.14, 0.14, 0.0 }, float3 { 0.145, 0.16, 0.145 }, SOCK);
    part(cube, g_char, float3 { -0.14, 0.045, 0.05 }, float3 { 0.14, 0.07, 0.24 }, SHOE);
    part(cube, g_char, float3 { 0.14, 0.045, 0.05 }, float3 { 0.14, 0.07, 0.24 }, SHOE);
    // Arms: white sleeves over skin, hands at the ends.
    g_arm_l = part(limb, g_char, float3 { -0.47, 0.98, 0.0 }, float3 { 0.14, 0.34, 0.14 }, SKIN);
    g_arm_r = part(limb, g_char, float3 { 0.47, 0.98, 0.0 }, float3 { 0.14, 0.34, 0.14 }, SKIN);
    part(limb, g_char, float3 { -0.47, 1.10, 0.0 }, float3 { 0.17, 0.16, 0.17 }, UNIFORM);
    part(limb, g_char, float3 { 0.47, 1.10, 0.0 }, float3 { 0.17, 0.16, 0.17 }, UNIFORM);
    part(ball, g_char, float3 { -0.47, 0.76, 0.0 }, float3_1 * 0.075, SKIN);
    part(ball, g_char, float3 { 0.47, 0.76, 0.0 }, float3_1 * 0.075, SKIN);

    // Stage lighting: warm key with shadows, cool ambient fill.
    g3::clear_lights();
    g3::set_light(float3 { -0.45, -0.8, -0.4 }, float3 { 1.0, 0.96, 0.88 });
    g3::set_ambient(float3 { 0.40, 0.44, 0.55 }, 0.75);
    g3::set_fog(float3 { 0.62, 0.68, 0.80 }, 0.004);
    g3::set_background(float4 { 0.62, 0.68, 0.80, 1.0 });
    g3::set_output_srgb(true);
    g3::set_tone_mapping(false);
    g3::set_fxaa(true);
    g3::set_exposure(1.0);
    g3::set_shadow_map_type(1);
    g3::set_directional_shadows(float3 { 0.0, 0.8, 0.0 }, 2.6, 0.002);
    g3::set_samples(4);

    g3::camera_orbit(0.0, 0.10, 3.7, float3 { 0.0, 1.05, 0.0 });
}

fn blink_scale(t: f64) -> f32 {
    let phase = t - floor(t / 3.7) * 3.7;
    let k = phase - 3.52;
    if k > 0.0 && k < 0.18 { return (1.0 - sin((k / 0.18) * PI) * 0.88) as f32; }
    return 1.0;
}

fn update() {
    let dt = g3::delta() as f32;
    let t = g3::time();
    if dt <= 0.0 { return; }

    // --- controls -------------------------------------------------------
    // Right-drag orbits, the wheel zooms, a left click that did not drag
    // jumps. -/= retime, P pauses, R cycles resolution, S toggles shadows.
    if g3::pointer_down(2) {
        g3::camera_orbit_nudge(g3::mouse_dx() * -0.005, g3::mouse_dy() * 0.005);
    }
    let wheel = g3::pointer_wheel();
    if wheel != 0.0 { g3::camera_zoom(1.0 - wheel * 0.004); }
    if g3::pointer_pressed(0) {
        g_press_x = g3::pointer_x();
        g_press_y = g3::pointer_y();
        g_press_valid = true;
    }
    if g3::pointer_released(0) && g_press_valid {
        let dx = g3::pointer_x() - g_press_x;
        let dy = g3::pointer_y() - g_press_y;
        if dx * dx + dy * dy < 36.0 && g_air_y <= 0.0 { g_vy = 3.4; }
        g_press_valid = false;
    }
    if g3::key_pressed(g3::KEY_MINUS) {
        var s = g3::time_scale() * 0.8;
        if s < 0.1 { s = 0.1; }
        g3::set_time_scale(s);
    }
    if g3::key_pressed(g3::KEY_PLUS) {
        var s = g3::time_scale() * 1.25;
        if s > 8.0 { s = 8.0; }
        g3::set_time_scale(s);
    }
    if g3::key_pressed(g3::KEY_P) { g3::set_paused(!g3::paused()); }
    if g3::key_pressed(g3::KEY_R) {
        let ratios: f32[3] = [1.0, 0.7, 0.5];
        var idx: i32 = 0;
        if g3::pixel_ratio() < 0.6 { idx = 2; }
        else if g3::pixel_ratio() < 0.85 { idx = 1; }
        g3::set_pixel_ratio(ratios[idx]);
    }
    if g3::key_pressed(g3::KEY_S) { g3::set_shadows_enabled(!g3::shadows_enabled()); }

    // --- animation ------------------------------------------------------
    // Pointer position becomes a look direction: NDC x/y steer the head,
    // and the body turns toward it more lazily.
    var look_x: f32 = 0.0;
    var look_y: f32 = 0.0;
    if g3::width() > 0 && g3::height() > 0 {
        look_x = (g3::pointer_x() / g3::width() - 0.5) * 2.0;
        look_y = (0.5 - g3::pointer_y() / g3::height()) * 2.0;
        if look_x > 1.0 { look_x = 1.0; }
        if look_x < -1.0 { look_x = -1.0; }
        if look_y > 1.0 { look_y = 1.0; }
        if look_y < -1.0 { look_y = -1.0; }
    }
    let target_yaw = look_x * 0.55;
    g_yaw += (target_yaw - g_yaw) * min(1.0, dt * 3.0);

    // Jump physics on the scaled clock: pause freezes a leap mid-air.
    if g_air_y > 0.0 || g_vy > 0.0 {
        g_air_y += g_vy * dt;
        g_vy -= 9.8 * dt;
        if g_air_y <= 0.0 { g_air_y = 0.0; g_vy = 0.0; }
    }
    let breathe = sin(t as f32 * 2.1);
    let bob = abs(sin(t as f32 * 1.8)) * 0.025;

    let body .= g3::node(g_char);
    body.pos.y = 0.14 + g_air_y + bob;
    body.rot.y = g_yaw + sin(t as f32 * 0.4) * 0.06;
    body.rot.z = sin(t as f32 * 1.8) * 0.015;

    let head .= g3::node(g_head);
    head.rot.y = look_x * 0.45;
    head.rot.x = -look_y * 0.32 + sin(t as f32 * 1.7) * 0.035;

    let torso .= g3::node(g_torso);
    torso.scale = float3 { 0.36, 0.40 * (1.0 + breathe * 0.018), 0.27 };

    let skirt .= g3::node(g_skirt);
    skirt.rot.x = sin(t as f32 * 1.9) * 0.05;
    skirt.rot.z = cos(t as f32 * 1.6) * 0.04;

    let blink = blink_scale(t);
    for side in 0..2 {
        let eye = if side == 0 { g_eye_l } else { g_eye_r };
        let e .= g3::node(eye);
        e.scale = float3 { 0.30, 0.46 * blink, 0.18 };
        e.pos.y = 0.03 + look_y * 0.018;
        e.pos.x = (if side == 0 { -1.0 } else { 1.0 }) * 0.155 + look_x * 0.022;
    }

    let arm_swing = sin(t as f32 * 1.8);
    let raise = if g_air_y > 0.01 { -1.9 } else { 0.0 };
    let al .= g3::node(g_arm_l);
    al.rot = float3 { arm_swing * 0.18 + raise, 0.0, -0.12 - abs(arm_swing) * 0.05 };
    let ar .= g3::node(g_arm_r);
    ar.rot = float3 { -arm_swing * 0.18 + raise, 0.0, 0.12 + abs(arm_swing) * 0.05 };

    let ll .= g3::node(g_lock_l);
    ll.rot.z = 0.10 + sin(t as f32 * 2.3) * 0.10 + look_x * 0.06;
    ll.rot.x = sin(t as f32 * 2.9 + 1.0) * 0.06;
    let lr .= g3::node(g_lock_r);
    lr.rot.z = -0.10 - sin(t as f32 * 2.3 + 0.7) * 0.10 - look_x * 0.06;
    lr.rot.x = sin(t as f32 * 2.9 + 2.2) * 0.06;

    let ah .= g3::node(g_ahoge);
    ah.rot.z = 0.5 + sin(t as f32 * 3.1) * 0.18;
    ah.rot.x = -0.15 + sin(t as f32 * 2.7) * 0.10;

    let bl .= g3::node(g_brow_l);
    bl.rot.z = 0.18 + max(0.0, -look_y) * 0.12;
    let br .= g3::node(g_brow_r);
    br.rot.z = -0.18 - max(0.0, -look_y) * 0.12;
}

fn timescale() -> f32 { return g3::time_scale() as f32 }
fn paused() -> bool { return g3::paused() }
fn shadows_on() -> bool { return g3::shadows_enabled() }
