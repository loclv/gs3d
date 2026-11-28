// The sound module's unit test: envelopes and PCM bounds, voice exhaustion,
// WAV bytes, and the physics-contact bridge — all hand-checkable numbers,
// no backend and no device.
//
//   goose build -o build/test_sound src/test_sound.goose && ./build/test_sound
//   ./build_native.sh --test                                builds and runs it
//
// Like test_math, this root never reaches a g3p_* platform call: scene
// nodes and physics bodies are pure arena state, so no surface is linked.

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
import testing;

fn peak(pcm: f32[:]) -> f32 {
    var m: f32 = 0.0;
    for i in 0..pcm.len {
        let a = abs(pcm[i]);
        if a > m { m = a; }
    }
    return m;
}

fn main() {
    // --- config and buffer basics -------------------------------------
    g3::sound_init(8000.0);
    testing::check(g3::sound_rate() == 8000.0, "sound_init sets the rate");
    g3::sound_init(1.0);
    testing::check(g3::sound_rate() == 8000.0, "out-of-range rate is ignored");
    g3::sound_clear();
    testing::check(g3::sound_len() == 0 && g3::sound_seconds() == 0.0, "clear empties the buffer");

    // --- tone: length, bounds, envelope -------------------------------
    g3::sound_clear();
    testing::check(g3::sound_tone(440.0, 0.05, 0.5), "tone spawns");
    g3::sound_render(0.05);
    testing::check(g3::sound_len() == 400, "render appends rate*dt samples");
    let pcm = g3::sound_pcm();
    testing::check(pcm.len == 400 && peak(pcm) > 0.1 && peak(pcm) <= 1.0,
                   "tone stays in [-1,1] and is audible");
    testing::check(abs(pcm[0]) < 0.01, "attack ramp starts near zero");
    testing::check(abs(pcm[399]) < abs(pcm[100]), "envelope decays");

    // --- impact and noise ----------------------------------------------
    g3::sound_clear();
    testing::check(g3::sound_impact(0.8, 1.0), "impact spawns voices");
    testing::check(!g3::sound_impact(0.0), "zero-strength impact is silent");
    g3::sound_render(0.30);
    testing::check(g3::sound_len() == 2400 && peak(g3::sound_pcm()) > 0.2,
                   "impact renders a body and a click");
    g3::sound_clear();
    testing::check(g3::sound_noise(0.02, 0.4, 0.5), "noise spawns");
    g3::sound_render(0.02);
    testing::check(g3::sound_len() == 160 && peak(g3::sound_pcm()) <= 1.0,
                   "noise renders in range");

    // --- generic play and voice exhaustion ------------------------------
    g3::sound_clear();
    var spawned: i64 = 0;
    for i in g3::SOUND_MAX_VOICES + 8 {
        if g3::sound_play(g3::SOUND_KIND_TONE, 220.0, 0.0, 10.0, 0.5) { spawned += 1; }
    }
    // A full table steals the quietest voice instead of dropping: every
    // spawn succeeds and the active count stays capped.
    testing::check(spawned == g3::SOUND_MAX_VOICES + 8 &&
                   g3::sound_active_voices() == g3::SOUND_MAX_VOICES,
                   "full table steals, active voices stay capped");
    testing::check(!g3::sound_play(g3::SOUND_KIND_TONE, -1.0, 0.0, 0.1, 0.5) &&
                   !g3::sound_play(g3::SOUND_KIND_TONE, 440.0, 0.0, -0.1, 0.5),
                   "bad arguments still reject");
    g3::sound_clear();

    // --- WAV export ------------------------------------------------------
    g3::sound_clear();
    g3::sound_init(8000.0);
    g3::sound_tone(440.0, 0.01, 0.5);
    g3::sound_render(0.01);
    let n = g3::sound_len();
    testing::check(g3::sound_write_wav("build/test_sound.wav"), "wav writes");
    var bytes: u8[>..] = [];
    g3::sound_wav_bytes(bytes);
    testing::check(bytes.len == 44 + n * 2, "wav size is header plus PCM16");
    testing::check(bytes[0] == 'R' && bytes[1] == 'I' && bytes[2] == 'F' && bytes[3] == 'F' &&
                   bytes[8] == 'W' && bytes[9] == 'A' && bytes[10] == 'V' && bytes[11] == 'E',
                   "wav starts with a RIFF/WAVE tag");
    var on_disk: u8[>..] = [];
    testing::check(read_file("build/test_sound.wav", on_disk) && on_disk.len == bytes.len,
                   "wav on disk matches the byte builder");

    // --- streaming view: pending / commit / peak ------------------------
    g3::sound_clear();
    g3::sound_tone(440.0, 0.01, 0.5);
    g3::sound_render(0.01);
    testing::check(g3::sound_pending_len() == g3::sound_len(), "pending covers the buffer");
    testing::check(g3::sound_pending_peak() > 0.0, "pending peak meters the signal");
    g3::sound_commit();
    testing::check(g3::sound_pending_len() == 0, "commit consumes the pending region");
    g3::sound_render(0.005);
    testing::check(g3::sound_pending_len() == 40, "pending regrows after commit");
    var pbytes: u8[>..] = [];
    g3::sound_wav_pending_bytes(pbytes);
    testing::check(pbytes.len == 44 + 40 * 2, "pending wav covers only new samples");

    // --- stereo and panning ------------------------------------------------
    g3::sound_init(8000.0, 2);
    testing::check(g3::sound_channels() == 2, "stereo init selects two channels");
    g3::sound_tone(440.0, 0.01, 0.5, 0.0, 1.0);
    g3::sound_render(0.01);
    testing::check(g3::sound_len() == 160, "stereo render writes interleaved L/R");
    let spcm = g3::sound_pcm();
    var el: f32 = 0.0;
    var er: f32 = 0.0;
    for i in 0..spcm.len / 2 {
        el += abs(spcm[i * 2]);
        er += abs(spcm[i * 2 + 1]);
    }
    testing::check(er > 0.0 && el == 0.0, "pan=+1 puts all energy on the right");
    var sb: u8[>..] = [];
    g3::sound_wav_pending_bytes(sb);
    testing::check(sb.len == 44 + 160 * 2, "stereo wav size is header plus PCM16");
    testing::check(sb[22] == 2 && sb[23] == 0, "wav header says two channels");
    testing::check(sb[32] == 4 && sb[33] == 0, "wav block align is 4 bytes");
    g3::sound_init(8000.0);
    testing::check(g3::sound_channels() == 1, "re-init returns to mono");

    // --- master bus: volume, normalize, echo ------------------------------
    g3::sound_clear();
    g3::sound_set_volume(0.5);
    g3::sound_tone(440.0, 0.02, 0.8);
    g3::sound_render(0.02);
    testing::check(g3::sound_pending_peak() < 0.45, "master volume scales the mix");
    g3::sound_normalize(0.5);
    testing::check(abs(g3::sound_pending_peak() - 0.5) < 0.02, "normalize hits the target peak");
    g3::sound_set_volume(1.0);
    testing::check(!g3::sound_set_echo(0.0, 0.5, 0.5) && !g3::sound_set_echo(0.1, 1.5, 0.5) &&
                   !g3::sound_set_echo(0.1, 0.5, 1.5), "echo rejects bad arguments");
    g3::sound_clear();
    testing::check(g3::sound_set_echo(0.01, 0.8, 0.9) && g3::sound_echo_active(),
                   "echo engages");
    g3::sound_tone(440.0, 0.005, 0.8);
    g3::sound_render(0.05);
    var tail_peak: f32 = 0.0;
    let epcm = g3::sound_pcm();
    for i in 300..epcm.len {
        let a = abs(epcm[i]);
        if a > tail_peak { tail_peak = a; }
    }
    testing::check(tail_peak > 0.001, "echo repeats past the dry tail");
    g3::sound_clear_echo();
    testing::check(!g3::sound_echo_active(), "clear_echo disables");

    // --- reverb ------------------------------------------------------------
    g3::sound_clear();
    testing::check(!g3::sound_set_reverb(1.5, 0.5) && !g3::sound_set_reverb(0.5, -0.1),
                   "reverb rejects bad arguments");
    testing::check(g3::sound_set_reverb(0.8, 0.3) && g3::sound_reverb_active(),
                   "reverb engages");
    g3::sound_tone(440.0, 0.005, 0.8);
    g3::sound_render(0.08);
    var rev_tail: f32 = 0.0;
    let rpcm = g3::sound_pcm();
    for i in 400..rpcm.len {
        let a = abs(rpcm[i]);
        if a > rev_tail { rev_tail = a; }
    }
    testing::check(rev_tail > 0.001, "reverb tail rings past the dry sound");
    g3::sound_clear_reverb();
    testing::check(!g3::sound_reverb_active(), "clear_reverb disables");

    // --- scheduling delay ----------------------------------------------------
    g3::sound_clear();
    g3::sound_play(g3::SOUND_KIND_TONE, 440.0, 0.0, 0.01, 0.8, 0.0, 0.0, 0.02);
    g3::sound_render(0.01);
    var early_peak: f32 = 0.0;
    let dpcm = g3::sound_pcm();
    for i in 0..dpcm.len {
        let a = abs(dpcm[i]);
        if a > early_peak { early_peak = a; }
    }
    testing::check(early_peak < 0.01, "delayed voice stays silent before its time");
    g3::sound_render(0.02);
    testing::check(g3::sound_pending_peak() > 0.1, "delayed voice sounds after the wait");

    // --- presets --------------------------------------------------------------
    g3::sound_clear();
    testing::check(g3::sound_footstep(0.6, 0.0) && g3::sound_explosion(0.9, 0.0) &&
                   !g3::sound_footstep(0.0), "presets spawn and reject silence");
    g3::sound_render(0.8);
    testing::check(g3::sound_len() == 6400 && g3::sound_pending_peak() > 0.1,
                   "presets render a long tail within bounds");

    // --- more presets ---------------------------------------------------------
    g3::sound_clear();
    testing::check(g3::sound_laser(0.8, 0.0) && g3::sound_coin(0.7, 0.0) &&
                   !g3::sound_laser(0.0) && !g3::sound_coin(-1.0),
                   "laser and coin presets spawn and reject silence");
    g3::sound_render(0.5);
    testing::check(g3::sound_pending_peak() > 0.1, "laser and coin render audibly");

    // --- soft clip limiter ----------------------------------------------------
    g3::sound_clear();
    // Eight full-volume tones sum far past ±1; the soft clipper must keep
    // every sample inside [-1,1] without the flat-top of a hard clamp.
    for i in 0..8 { g3::sound_tone(300.0 + i * 60.0, 0.05, 1.0); }
    g3::sound_render(0.05);
    var clipped: f32 = 0.0;
    let scpcm = g3::sound_pcm();
    for i in 0..scpcm.len {
        let a = abs(scpcm[i]);
        if a > clipped { clipped = a; }
    }
    testing::check(clipped <= 1.0 && clipped > 0.9,
                   "soft clip saturates smoothly under 1.0");
    g3::sound_clear();

    // --- math waveforms -----------------------------------------------------
    g3::sound_clear();
    var waves_ok = true;
    for w in 0..5 {
        if !g3::sound_wave(220.0, 0.02, 0.6, w as i32) { waves_ok = false; }
    }
    testing::check(waves_ok && !g3::sound_wave(220.0, 0.02, 0.6, 9) &&
                   !g3::sound_wave(220.0, 0.02, 0.6, -1),
                   "all five waveforms spawn, bad ids reject");
    g3::sound_render(0.02);
    testing::check(g3::sound_pending_peak() > 0.1, "waveforms render audibly");

    // Fourier square should differ from a plain sine at the same pitch —
    // it carries odd harmonics. Render each alone and compare a window.
    g3::sound_clear();
    g3::sound_wave(220.0, 0.02, 0.8, g3::SOUND_WAVE_SINE);
    g3::sound_render(0.02);
    var sine_pcm: f32[>..] = [];
    for s in g3::sound_pcm() { sine_pcm.push(s); }
    g3::sound_clear();
    g3::sound_wave(220.0, 0.02, 0.8, g3::SOUND_WAVE_FOURIER);
    g3::sound_render(0.02);
    var four_pcm: f32[>..] = [];
    for s in g3::sound_pcm() { four_pcm.push(s); }
    var diff: f32 = 0.0;
    for i in 40..sine_pcm.len {
        diff += abs(sine_pcm[i] - four_pcm[i]);
    }
    testing::check(diff > 1.0, "fourier square differs harmonically from sine");

    // --- bell preset ---------------------------------------------------------
    g3::sound_clear();
    testing::check(g3::sound_bell(0.7, 0.0) && !g3::sound_bell(0.0),
                   "bell preset spawns and rejects silence");
    g3::sound_render(0.5);
    testing::check(g3::sound_pending_peak() > 0.1, "bell rings audibly");

    // --- learned neural impact ---------------------------------------------
    g3::sound_clear();
    testing::check(g3::sound_neural_impact(0.8, 1.0, 0.5, 0.0) &&
                   !g3::sound_neural_impact(0.0),
                   "neural impact spawns and rejects silence");
    g3::sound_render(0.8);
    var npk = g3::sound_pending_peak();
    testing::check(npk > 0.1 && npk <= 1.0,
                   "neural impact renders audibly within bounds");
    // Material must change the sound: wood (0) and metal (1) render
    // differently even at the same strength and pitch.
    g3::sound_clear();
    g3::sound_neural_impact(0.9, 1.0, 0.0, 0.0);
    g3::sound_render(0.4);
    var wpcm: f32[>..] = [];
    for s in g3::sound_pcm() { wpcm.push(s); }
    g3::sound_clear();
    g3::sound_neural_impact(0.9, 1.0, 1.0, 0.0);
    g3::sound_render(0.4);
    var mdiff: f32 = 0.0;
    let mpcm = g3::sound_pcm();
    for i in 0..wpcm.len {
        mdiff += abs(wpcm[i] - mpcm[i]);
    }
    testing::check(mdiff > 1.0, "material parameter changes the neural timbre");

    // --- learned neural footstep ------------------------------------------
    g3::sound_clear();
    testing::check(g3::sound_neural_footstep(0.7, 1.0, 0.5, 0.0) &&
                   !g3::sound_neural_footstep(0.0),
                   "neural footstep spawns and rejects silence");
    g3::sound_render(0.4);
    testing::check(g3::sound_pending_peak() > 0.05,
                   "neural footstep renders audibly");
    // Surface must change the sound: carpet (0) vs tile (1).
    g3::sound_clear();
    g3::sound_neural_footstep(0.8, 1.0, 0.0, 0.0);
    g3::sound_render(0.25);
    var cpcm: f32[>..] = [];
    for s in g3::sound_pcm() { cpcm.push(s); }
    g3::sound_clear();
    g3::sound_neural_footstep(0.8, 1.0, 1.0, 0.0);
    g3::sound_render(0.25);
    var sdiff: f32 = 0.0;
    let tpcm = g3::sound_pcm();
    for i in 0..cpcm.len {
        sdiff += abs(cpcm[i] - tpcm[i]);
    }
    testing::check(sdiff > 0.5, "surface parameter changes the neural footstep");

    // --- registered samples ------------------------------------------------
    g3::sound_clear();
    g3::sound_samples_clear();
    // A short sine burst registered as external PCM.
    var regpcm: f32[>..] = [];
    for i in 0..2205 {
        regpcm.push(sin(i as f32 * 0.05) * 0.5);
    }
    let sid = g3::sound_sample_register(regpcm[..], 22050.0);
    testing::check(sid == 0 && g3::sound_sample_count() == 1 &&
                   g3::sound_sample_register([], 22050.0) < 0,
                   "sample register stores PCM and rejects empty");
    testing::check(g3::sound_sample(sid, 0.8, 0.0) &&
                   !g3::sound_sample(99, 0.8) && !g3::sound_sample(sid, 0.0),
                   "sample voice spawns and rejects bad args");
    g3::sound_render(0.2);
    testing::check(g3::sound_pending_peak() > 0.1,
                   "registered sample plays audibly");
    // Round-trip: write the buffer to WAV, load it back as a sample.
    g3::sound_clear();
    g3::sound_tone(440.0, 0.1, 0.5);
    g3::sound_render(0.15);
    testing::check(g3::sound_write_wav("build/test_reload.wav"),
                   "reload fixture wav writes");
    let lid = g3::sound_load_wav("build/test_reload.wav");
    testing::check(lid >= 0, "sound_load_wav decodes our own writer");
    testing::check(g3::sound_load_wav("build/does_not_exist.wav") < 0,
                   "sound_load_wav rejects a missing file");
    if lid >= 0 {
        g3::sound_clear();
        g3::sound_sample(lid, 0.9, 0.0);
        g3::sound_render(0.15);
        testing::check(g3::sound_pending_peak() > 0.1,
                       "loaded wav sample plays audibly");
    }
    g3::sound_samples_clear();

    // --- physics bridge --------------------------------------------------
    // Static floor box, dynamic sphere dropped onto it. The first contact
    // step has real closing speed; once the sphere rests, contacts stay
    // silent.
    g3::physics_clear();
    let mesh = g3::mesh_cube(0.5);
    let floor_node = g3::node_add(mesh);
    g3::node(floor_node).pos = float3 { 0.0, -0.5, 0.0 };
    g3::physics_body_add(floor_node, float3 { 10.0, 0.5, 10.0 }, 0.0);
    let ball_node = g3::node_add(mesh);
    g3::node(ball_node).pos = float3 { 0.0, 2.0, 0.0 };
    g3::physics_body_add_sphere(ball_node, 0.5, 1.0);
    // Stereo + a listener off to the contact's left: the impact should pan
    // right (positive pan -> right channel).
    g3::sound_init(8000.0, 2);
    g3::sound_set_listener(float3 { -3.0, 0.5, -3.0 }, float3 { 0.0, 0.0, 1.0 });
    g3::sound_clear();
    var emitted: i64 = 0;
    var n_emitted: i64 = 0;
    var landed = false;
    for step in 240 {
        g3::physics_step(1.0 / 60.0);
        emitted += g3::sound_contacts(1.0, 0.5);
        n_emitted += g3::sound_contacts_neural(1.0, 0.5);
        if g3::physics_contact_count() > 0 { landed = true; }
        g3::sound_render(1.0 / 60.0);
        if landed && g3::node(ball_node).pos.y < 1.0 { break; }
    }
    testing::check(landed, "sphere lands on the floor");
    testing::check(emitted >= 1, "impact contact emits a sound event");
    testing::check(n_emitted >= 1, "neural contacts emit a learned impact");
    testing::check(g3::sound_len() > 0 && peak(g3::sound_pcm()) > 0.0,
                   "physics-driven render produced audible PCM");
    var el2: f32 = 0.0;
    var er2: f32 = 0.0;
    let pall = g3::sound_pcm();
    for i in 0..pall.len / 2 {
        el2 += abs(pall[i * 2]);
        er2 += abs(pall[i * 2 + 1]);
    }
    testing::check(er2 > el2, "listener pans the impact toward its side");
    g3::sound_clear_listener();
    // A settled scene must not keep firing: drain contacts while resting.
    var rest_hits: i64 = 0;
    var n_rest: i64 = 0;
    for step in 60 {
        g3::physics_step(1.0 / 60.0);
        rest_hits += g3::sound_contacts(1.0, 0.5);
        n_rest += g3::sound_contacts_neural(1.0, 0.5);
    }
    testing::check(rest_hits == 0, "resting contacts stay silent");
    testing::check(n_rest == 0, "resting contacts stay silent for neural too");

    if !testing::finish() { exit(1); }
}
