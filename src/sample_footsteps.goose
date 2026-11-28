// A listenable demo of just the footstep preset: ten alternating steps
// panned left/right at a walking pace, so the gait can be auditioned.
//
//   goose build --cc tools/native_cc.sh -o build/sample_footsteps src/sample_footsteps.goose
//   ./build/sample_footsteps        -> writes build/footsteps.wav
//   ./build/sample_footsteps out.wav

import std;
import os;
import g3.sound;
import g3.sound_wav;

const STEP_DT = 1.0 / 60.0;

fn render_secs(sec: f64) {
    var t = 0.0;
    while t < sec - 0.0001 {
        g3::sound_render(STEP_DT);
        t += STEP_DT;
    }
}

fn main() {
    var out_path: u8[>..] = [];
    out_path.append("build/footsteps.wav");
    let argv = args();
    if argv.len > 1 { out_path = argv[1]; }

    g3::sound_init(44100.0, 2);
    g3::sound_set_volume(0.9);

    // Ten steps, alternating feet, ~0.55 s apart, strength wandering a
    // little like real gait. Pan follows the foot side.
    var i: i64 = 0;
    while i < 10 {
        let side = if i % 2 == 0 { -0.55 } else { 0.55 };
        let strength = 0.55 + (i % 3) as f32 * 0.12;
        g3::sound_footstep(strength, side);
        render_secs(0.55);
        i += 1;
    }
    render_secs(0.8);  // tail

    if g3::sound_write_wav(out_path) {
        print("wrote ", out_path, " (", g3::sound_len() / 2 / 44100, "s stereo)");
    } else {
        print("could not write ", out_path);
    }
}
