// A listenable demo of g3.sound: renders a ~27 second stereo soundscape
// to a WAV file so the synth can be auditioned by ear — math waveforms,
// every preset, learned neural impacts, a tone arpeggio over a noise
// bed, and physics-driven impacts panned by a listener.
//
//   goose build --cc tools/native_cc.sh -o build/sample_sound src/sample_sound.goose
//   ./build/sample_sound        -> writes build/sound_demo.wav
//   ./build/sample_sound out.wav
//
// The sidecar `sample_sound.build` links the same platform C files as the
// tests (scene nodes and physics bodies need no surface, but mesh/scene
// helpers pull the same objects in).

import std;
import vec;
import math;
import os;
import g3.math;
import g3.scene;
import g3.mesh;
import g3.physics;
import g3.sound;
import g3.sound_wav;

const DEMO_DT = 1.0 / 60.0;

// Advance the mixer in frame-sized chunks so event timing stays musical.
fn render_secs(sec: f64) {
    var t = 0.0;
    while t < sec - 0.0001 {
        g3::sound_render(DEMO_DT);
        t += DEMO_DT;
    }
}

fn main() {
    var out_path: u8[>..] = [];
    out_path.append("build/sound_demo.wav");
    let argv = args();
    if argv.len > 1 { out_path = argv[1]; }

    g3::sound_init(44100.0, 2);
    g3::sound_set_volume(1.0);
    // Listener for the physics section: centered on the floor, +X right.
    g3::sound_set_listener(float3 { 0.0, 2.0, -8.0 }, float3 { 1.0, 0.0, 0.0 });

    // --- 1. Math waveforms, dry: the raw oscillators before any bus -----
    // effects, so the processed half can be compared against them.
    var w: i64 = 0;
    while w < 5 {
        let pan = if w % 2 == 0 { -0.6 } else { 0.6 };
        g3::sound_wave(160.0 + w * 30.0, 0.8, 0.7, w as i32,
                       660.0 + w * 80.0, pan);
        render_secs(0.95);
        w += 1;
    }

    // Everything after this runs through echo + reverb at unity-ish gain.
    g3::sound_set_echo(0.21, 0.3, 0.18);
    g3::sound_set_reverb(0.3, 0.4);
    g3::sound_set_volume(0.9);

    // --- 2. Presets -----------------------------------------------------
    g3::sound_footstep(0.7, -0.6); render_secs(0.5);
    g3::sound_footstep(0.8, 0.6);  render_secs(0.5);
    g3::sound_laser(0.8, -0.3);    render_secs(0.7);
    g3::sound_coin(0.8, 0.4);      render_secs(0.9);
    g3::sound_bell(0.7, -0.2);     render_secs(1.4);
    g3::sound_explosion(0.9, 0.2); render_secs(1.6);

    // --- 2b. Learned neural impacts: the ML voice, material swept ----
    // wood -> metal, low -> high pitch, alternating sides.
    var m: i64 = 0;
    while m < 6 {
        let mat = m as f32 / 5.0;
        let pan = if m % 2 == 0 { -0.5 } else { 0.5 };
        g3::sound_neural_impact(0.85, 0.8 + m * 0.15, mat, pan);
        render_secs(0.7);
        m += 1;
    }
    render_secs(0.8);

    // --- 3. Tone arpeggio over a lowpassed noise bed --------------------
    g3::sound_noise(4.5, 0.12, 0.15, 0.0);
    var n: i64 = 0;
    var f: f32 = 220.0;
    while n < 8 {
        g3::sound_tone(f, 0.35, 0.4, f * 1.5,
                       if n % 2 == 0 { -0.5 } else { 0.5 });
        render_secs(0.45);
        f *= 1.26;
        n += 1;
    }
    render_secs(1.0);  // let the reverb tail ring into the impacts

    // --- 4. Physics: spheres dropped at staggered heights ---------------
    // sound_contacts_neural: the learned voice, material derived from
    // each sphere's density (mass / collider volume).
    g3::physics_clear();
    let mesh = g3::mesh_cube(0.5);
    let floor_node = g3::node_add(mesh);
    g3::node(floor_node).pos = float3 { 0.0, -0.5, 0.0 };
    g3::physics_body_add(floor_node, float3 { 12.0, 0.5, 12.0 }, 0.0);
    var s: i64 = 0;
    while s < 5 {
        let node = g3::node_add(mesh);
        g3::node(node).pos = float3 { -4.0 + s * 2.0, 2.5 + s * 1.3, 0.0 };
        g3::physics_body_add_sphere(node, 0.4, 1.0);
        s += 1;
    }
    var step: i64 = 0;
    while step < 600 {  // ten seconds: impacts, then settling silence
        g3::physics_step(DEMO_DT);
        g3::sound_contacts_neural(1.0, 0.4);
        g3::sound_render(DEMO_DT);
        step += 1;
    }
    render_secs(2.0);  // outro tail

    if g3::sound_write_wav(out_path) {
        print("wrote ", out_path, " (", g3::sound_len() / 2 / 44100, "s stereo)");
    } else {
        print("could not write ", out_path);
    }
}
