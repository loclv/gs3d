// External sounds on physics events: load recorded/downloaded WAV files,
// register them with sound_load_wav, then trigger sound_sample from a
// walking gait and from real physics contacts — the "game downloads a
// footstep sound and physics events play it" path.
//
//   goose build --cc tools/native_cc.sh -o build/sample_external src/sample_external.goose
//   ./build/sample_external [step.wav] [thud.wav] [out.wav]
//
// Defaults: build/step.wav and build/thud.wav for input, build/external_demo.wav
// for output. Missing inputs fall back to the synth presets, so the demo
// always runs — pass build/footsteps.wav as step.wav to hear a real sample.

import std;
import os;
import g3.math;
import g3.scene;
import g3.mesh;
import g3.physics;
import g3.sound;
import g3.sound_wav;

const DEMO_DT = 1.0 / 60.0;

fn render_secs(sec: f64) {
    var t = 0.0;
    while t < sec - 0.0001 {
        g3::sound_render(DEMO_DT);
        t += DEMO_DT;
    }
}

fn main() {
    var step_path: u8[>..] = [];
    step_path.append("build/step.wav");
    var thud_path: u8[>..] = [];
    thud_path.append("build/thud.wav");
    var out_path: u8[>..] = [];
    out_path.append("build/external_demo.wav");
    let argv = args();
    if argv.len > 1 { step_path = argv[1]; }
    if argv.len > 2 { thud_path = argv[2]; }
    if argv.len > 3 { out_path = argv[3]; }

    g3::sound_init(44100.0, 2);
    g3::sound_set_volume(0.9);
    g3::sound_set_echo(0.21, 0.3, 0.15);
    g3::sound_set_reverb(0.25, 0.4);

    let step_id = g3::sound_load_wav(step_path[..]);
    let thud_id = if thud_path == step_path { step_id } else { g3::sound_load_wav(thud_path[..]) };
    if step_id < 0 { print("no step sample at ", step_path, " — synth fallback"); }
    if thud_id < 0 { print("no thud sample at ", thud_path, " — synth fallback"); }

    // --- 1. Walking: the gait clock fires the registered footstep ------
    var i: i64 = 0;
    while i < 8 {
        let pan = if i % 2 == 0 { -0.5 } else { 0.5 };
        let strength = 0.55 + (i % 3) as f32 * 0.12;
        if step_id >= 0 {
            // A little speed jitter keeps steps from sounding looped.
            let speed = 0.92 + (i % 4) as f32 * 0.05;
            g3::sound_sample(step_id, 0.35 + 0.3 * strength, pan, 0.0, speed);
        } else {
            g3::sound_neural_footstep(strength, 1.0, 0.7, pan);
        }
        render_secs(0.55);
        i += 1;
    }
    render_secs(0.6);

    // --- 2. Physics: dropped spheres, contacts fire the registered thud -
    g3::physics_clear();
    let mesh = g3::mesh_cube(0.5);
    let floor_node = g3::node_add(mesh);
    g3::node(floor_node).pos = float3 { 0.0, -0.5, 0.0 };
    g3::physics_body_add(floor_node, float3 { 12.0, 0.5, 12.0 }, 0.0);
    var s: i64 = 0;
    while s < 4 {
        let node = g3::node_add(mesh);
        g3::node(node).pos = float3 { -3.0 + s * 2.0, 2.5 + s * 1.2, 0.0 };
        g3::physics_body_add_sphere(node, 0.4, 1.0);
        s += 1;
    }
    var last_hit: i64 = -100;
    var step_i: i64 = 0;
    while step_i < 480 {  // eight seconds: impacts, then settling silence
        g3::physics_step(DEMO_DT);
        if thud_id >= 0 {
            // Loudest contact this step wins; ~0.17 s cooldown per pair
            // is handled by only firing on the strongest record.
            var best_impact: f32 = 0.0;
            for c in 0..g3::physics_contact_count() {
                let imp = g3::physics_contact(c).impact;
                if imp > best_impact { best_impact = imp; }
            }
            if best_impact > 0.5 && step_i - last_hit > 10 {
                last_hit = step_i;
                g3::sound_sample(thud_id, clamp(best_impact / 8.0, 0.15, 1.0), 0.0);
            }
        } else {
            g3::sound_contacts_neural(1.0, 0.4);
        }
        g3::sound_render(DEMO_DT);
        step_i += 1;
    }
    render_secs(1.5);  // tail

    if g3::sound_write_wav(out_path) {
        print("wrote ", out_path, " (", g3::sound_len() / 2 / 44100, "s stereo)");
    } else {
        print("could not write ", out_path);
    }
}
