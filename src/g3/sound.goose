// Procedural sound for the engine: a small PCM synthesizer that turns
// gameplay events — physics impacts above all — into samples.
//
// The module is event-driven and offline. Callers spawn voices with
// sound_impact / sound_tone / sound_noise (or the generic sound_play), then
// advance the mixer once per frame with sound_render(dt). Every render call
// appends `dt * rate` frames of f32 PCM to an internal grow-only buffer —
// mono by default, or interleaved stereo when sound_init selects two
// channels. Voices carry a `pan` (-1 left .. +1 right); sound_set_listener
// gives sound_contacts a world position and right vector so impacts pan by
// where they happen. Read samples back with sound_pcm() or write a
// RIFF/WAVE file with the helpers in g3.sound_wav (sound_write_wav).
// Nothing here touches a device, a window or the platform seam, so it links
// into headless builds unchanged.
//
// Five voice kinds share one envelope shape (short attack, exponential
// decay) and differ in what they oscillate:
//
//   kind 0  thump   — sine swept linearly from freq to freq_end; the
//                     collision body. sound_impact spawns one of these plus
//                     a short noise click.
//   kind 1  tone    — sine swept the same way; UI bleeps, beeps, hums.
//   kind 2  noise   — white noise through a one-pole lowpass whose mix
//                     amount is `cutoff`; impacts, surf, wind.
//   kind 3  wave    — a math waveform (SOUND_WAVE_*): triangle, saw,
//                     square or a band-limited Fourier square built
//                     from odd harmonics. The MathMusic idea — the
//                     function itself is the oscillator.
//   kind 4  neural  — a learned impact model (coefficients in
//                     sound_neural.goose, fit offline by
//                     tools/train_sound.py): factored ridge regression
//                     giving each modal partial its own envelope over
//                     age/material/frequency. Learned modal-impact
//                     synthesis conditioned on physics.
//   kind 5  sample  — a registered external PCM buffer (sound_sample_register
//                     / sound_load_wav) played once with gain, pan, delay
//                     and speed — recorded footsteps, downloaded SFX.
//
// sound_contacts() is the thin bridge to g3.physics: call it after
// physics_step and it turns qualifying contact records into impact events.
// The contact normal convention matches the solver — closing speed is
// -dot(v_b - v_a, normal), positive while the pair approaches — so resting
// and sleeping contacts (closing speed ~ 0) stay silent, and only real
// approach speed above `min_speed` makes a sound.

import std;
import vec;
import math;
import g3.physics;
import g3.sound_neural;

namespace g3;

// Concurrent voices. When the table is full a new event steals the
// quietest voice rather than being dropped.
const SOUND_MAX_VOICES = 64;

// Voice kinds, also the `kind` argument of sound_play.
const SOUND_KIND_THUMP = 0;
const SOUND_KIND_TONE = 1;
const SOUND_KIND_NOISE = 2;
const SOUND_KIND_WAVE = 3;
const SOUND_KIND_NEURAL = 4;
const SOUND_KIND_SAMPLE = 5;

// Learned impact model dimensions — must match PSI / NMODAL in
// tools/train_sound.py (the generated coefficient file assumes them).
const SOUND_NEURAL_PSI = 20;
const SOUND_NEURAL_NMODAL = 4;

// Modal partial ratios for SOUND_KIND_NEURAL voices — must match
// MODAL / FOOT_MODAL in tools/train_sound.py (the network was trained
// on these). Model 1 (footstep) uses the compact damped-thud set.
const SOUND_NEURAL_MODAL = [1.0, 2.76, 5.40, 8.93];
const SOUND_NEURAL_MODAL_STEP = [1.0, 1.98, 3.36, 5.07];
// Coefficients per learned model inside SOUND_NEURAL_COEF:
// NMODAL*2*PSI + 2*PSI — must match MODEL_STRIDE in the trainer.
const SOUND_NEURAL_COEF_STRIDE = 200;

// Waveforms for SOUND_KIND_WAVE, the `wave` argument of sound_wave.
// All are functions of the voice phase in cycles, band-limited where it
// matters (the Fourier square sums the first 8 odd harmonics).
const SOUND_WAVE_SINE = 0;
const SOUND_WAVE_TRIANGLE = 1;
const SOUND_WAVE_SAW = 2;
const SOUND_WAVE_SQUARE = 3;
const SOUND_WAVE_FOURIER = 4;

struct SoundVoice {
    active: bool = false,
    kind: i32 = 0,
    freq: f32 = 0.0,
    freq_end: f32 = 0.0,
    amp: f32 = 0.0,
    dur: f32 = 0.1,
    age: f32 = 0.0,
    phase: f32 = 0.0,       // cycles; wrapped to [0,1)
    seed: u32 = 1,          // noise LFSR state
    lpf: f32 = 0.0,         // noise one-pole lowpass state
    cutoff: f32 = 0.25,     // noise lowpass mix amount, (0,1]
    pan: f32 = 0.0,         // -1 left .. +1 right; ignored in mono
    wait: f32 = 0.0,        // seconds of silence before the voice sounds
    wave: i32 = 0,          // SOUND_WAVE_* for kind WAVE
    mat: f32 = 0.0,         // material 0..1 for kind NEURAL (0 dull .. 1 bright)
    model: i32 = 0,         // learned model inside SOUND_NEURAL_COEF (0 impact, 1 footstep)
    sample: i64 = -1,       // SOUND_KIND_SAMPLE: index into g_sound_samples
    spos: f32 = 0.0,        // SOUND_KIND_SAMPLE: playback position, source samples
    mphase: f32[4],         // modal partial phases, cycles, for kind NEURAL
}

var g_sound_rate: f64 = 48000.0;
var g_sound_channels: i64 = 1;
var g_sound_pcm: f32[>..];
var g_sound_mark: i64 = 0;
var g_sound_voices: SoundVoice[SOUND_MAX_VOICES];
var g_sound_seed: u32 = 1;

// Listener for spatial panning and distance attenuation in sound_contacts:
// world position and the camera's right vector (need not be normalized —
// it is normalized here). Disabled until sound_set_listener is called.
var g_sound_listener_on: bool = false;
var g_sound_listener_pos: float3 = float3_0;
var g_sound_listener_right: float3 = float3 { 1.0, 0.0, 0.0 };

// World units at which listener attenuation reaches its floor.
const SOUND_LISTENER_RANGE = 25.0;
// Gain floor so far-away impacts stay audible rather than vanishing.
const SOUND_LISTENER_MIN_GAIN = 0.05;

// Master volume, applied to the mixed signal before the WAV/PCM clamp.
var g_sound_volume: f32 = 1.0;

// Feedback-delay echo on the master bus: one interleaved ring holding
// `g_echo_frames * channels` samples. Off until sound_set_echo; cleared
// by sound_clear/sound_init (set it again after re-init).
var g_echo_on: bool = false;
var g_echo_frames: i64 = 0;
var g_echo_pos: i64 = 0;
var g_echo_delay_s: f64 = 0.0;
var g_echo_feedback: f32 = 0.0;
var g_echo_mix: f32 = 0.0;
var g_echo_buf: f32[>..];

// Reverb: a Freeverb-style bank — parallel feedback combs with a damping
// one-pole in the loop, then two series allpasses for diffusion. It runs
// on the mono sum of the mix and returns the same wet signal to every
// channel, so stereo stays coherent. Delay lines are allocated at
// sound_set_reverb time for the current rate/channels — set it after
// sound_init, and re-set after sound_clear (which disables it).
const SOUND_REVERB_COMBS = 4;
const SOUND_REVERB_ALLPASS = 2;
// Comb delay times in seconds, shortest to longest.
const SOUND_REVERB_COMB_TIMES = [0.0297, 0.0371, 0.0411, 0.0437];
const SOUND_REVERB_ALLPASS_TIMES = [0.0050, 0.0017];
const SOUND_REVERB_FEEDBACK = 0.82;
const SOUND_REVERB_GAIN = 0.3;

// Delay lines live in one growable buffer; each line is a segment with
// its own ring position, length and filter state (arrays cannot hold
// resizable elements, so the lines are parallel arrays, not structs).
// Lines 0..COMBS-1 are the damped feedback combs, the rest the series
// allpasses.
const SOUND_REVERB_LINES = SOUND_REVERB_COMBS + SOUND_REVERB_ALLPASS;

var g_rev_on: bool = false;
var g_rev_wet: f32 = 0.0;
var g_rev_damp: f32 = 0.0;
var g_rev_buf: f32[>..];
var g_rev_off: i64[SOUND_REVERB_LINES];
var g_rev_len: i64[SOUND_REVERB_LINES];
var g_rev_pos: i64[SOUND_REVERB_LINES];
var g_rev_filt: f32[SOUND_REVERB_LINES];

// Last step each contact pair emitted a sound, for the cooldown in
// sound_contacts. `step` is physics_stats().steps.
struct SoundContactMark { pkey: i64, step: i64, neural: bool }
var g_sound_marks: SoundContactMark[>..];

// Registered external samples for SOUND_KIND_SAMPLE voices — recorded or
// downloaded PCM brought in through sound_sample_register or
// sound_load_wav (g3.sound_wav). `offset`/`len` index g_sound_sample_pcm
// in source samples; `rate` is the source sample rate in Hz. Samples are
// assets, not stream state: they persist across sound_clear, and
// sound_samples_clear releases them.
struct SoundSampleRec { offset: i64, len: i64, rate: f64 }
var g_sound_sample_pcm: f32[>..];
var g_sound_samples: SoundSampleRec[>..];

// Steps between repeat sounds for one contact pair — about 0.2 s at 60 Hz.
const SOUND_CONTACT_COOLDOWN = 12;

// Longest echo delay sound_set_echo accepts, seconds.
const SOUND_ECHO_MAX_SECONDS = 0.5;

// Select the output sample rate (8000..192000, the same range the stdlib
// audio mixer accepts) and channel count (1 mono or 2 interleaved stereo),
// then reset the buffer and voices. Out-of-range arguments are ignored.
fn sound_init(sample_rate: f64 = 48000.0, channels: i64 = 1) {
    guard sample_rate >= 8000.0 && sample_rate <= 192000.0 else { return; }
    guard channels == 1 || channels == 2 else { return; }
    g_sound_rate = sample_rate;
    g_sound_channels = channels;
    sound_clear();
}

fn sound_channels() -> i64 { return g_sound_channels; }

// Set the listener sound_contacts pans against: `pos` is the listener's
// world position, `right` its right vector (e.g. the camera's). A contact
// to the listener's right pans right. Call sound_clear_listener to disable.
fn sound_set_listener(pos: float3, right: float3) {
    g_sound_listener_on = true;
    g_sound_listener_pos = pos;
    let len = length(right);
    if len > 0.0001 { g_sound_listener_right = right / len; }
}

fn sound_clear_listener() { g_sound_listener_on = false; }

// Master volume 0..2, applied after panning and echo. 1.0 is unity.
fn sound_set_volume(v: f32) { g_sound_volume = clamp(v, 0.0, 2.0); }
fn sound_volume() -> f32 { return g_sound_volume; }

// Feedback-delay echo across the whole mix: `delay_s` seconds (up to
// SOUND_ECHO_MAX_SECONDS), `feedback` 0..0.95 repeat decay, `wet` 0..1
// echo level added on top of the dry signal. Returns false on bad
// arguments. Call after sound_init — sound_clear disables the effect.
fn sound_set_echo(delay_s: f64, feedback: f32, wet: f32) -> bool {
    guard delay_s > 0.001 && delay_s <= SOUND_ECHO_MAX_SECONDS else { return false; }
    guard feedback >= 0.0 && feedback < 1.0 && wet >= 0.0 && wet <= 1.0 else { return false; }
    var frames = (delay_s * g_sound_rate + 0.5) as i64;
    if frames < 1 { frames = 1; }
    g_echo_buf.clear();
    for i in 0..frames * g_sound_channels { g_echo_buf.push(0.0); }
    g_echo_frames = frames;
    g_echo_pos = 0;
    g_echo_delay_s = delay_s;
    g_echo_feedback = feedback;
    g_echo_mix = wet;
    g_echo_on = true;
    return true;
}

fn sound_clear_echo() {
    g_echo_on = false;
    g_echo_frames = 0;
    g_echo_pos = 0;
    g_echo_buf.clear();
}

fn sound_echo_active() -> bool { return g_echo_on; }

fn sound_rev_delay(times: const f64[:], i: i64) -> i64 {
    return (times[i] * g_sound_rate + 0.5) as i64;
}

// Append one cleared delay line of `frames` samples to g_rev_buf and
// record its segment. Returns the line index.
fn sound_rev_alloc(frames: i64) -> i64 {
    for i in 0..SOUND_REVERB_LINES {
        if g_rev_len[i] == 0 {
            g_rev_off[i] = g_rev_buf.len;
            g_rev_len[i] = frames;
            g_rev_pos[i] = 0;
            g_rev_filt[i] = 0.0;
            for k in 0..frames { g_rev_buf.push(0.0); }
            return i;
        }
    }
    return -1;
}

// Room reverb on the whole mix: `wet` 0..1 is the effected level added on
// top of the dry signal, `damp` 0..1 darkens the tail (0 bright, 1 fast
// decay of highs). Runs on the mono sum, so it is decorrelated-free mono
// — every channel gets the same wet signal. Returns false on bad
// arguments. Call after sound_init — sound_clear disables the effect and
// frees the delay lines.
fn sound_set_reverb(wet: f32, damp: f32) -> bool {
    guard wet >= 0.0 && wet <= 1.0 && damp >= 0.0 && damp <= 1.0 else { return false; }
    g_rev_buf.clear();
    for i in 0..SOUND_REVERB_LINES { g_rev_len[i] = 0; }
    for c in 0..SOUND_REVERB_COMBS {
        sound_rev_alloc(sound_rev_delay(SOUND_REVERB_COMB_TIMES, c));
    }
    for a in 0..SOUND_REVERB_ALLPASS {
        sound_rev_alloc(sound_rev_delay(SOUND_REVERB_ALLPASS_TIMES, a));
    }
    g_rev_wet = wet;
    g_rev_damp = damp;
    g_rev_on = true;
    return true;
}

fn sound_clear_reverb() {
    g_rev_on = false;
    g_rev_buf.clear();
    for i in 0..SOUND_REVERB_LINES { g_rev_len[i] = 0; }
}

fn sound_reverb_active() -> bool { return g_rev_on; }

// One sample through the comb bank + allpass chain. `input` is the mono
// mix; the return is the wet contribution before the wet gain.
fn sound_reverb_tick(input: f32) -> f32 {
    var acc: f32 = 0.0;
    for c in 0..SOUND_REVERB_COMBS {
        let idx = g_rev_off[c] + g_rev_pos[c];
        let delayed = g_rev_buf[idx];
        // Damping one-pole on the feedback path: highs decay faster.
        g_rev_filt[c] = delayed * (1.0 - g_rev_damp) + g_rev_filt[c] * g_rev_damp;
        g_rev_buf[idx] = input + g_rev_filt[c] * SOUND_REVERB_FEEDBACK;
        acc += delayed;
        g_rev_pos[c] += 1;
        if g_rev_pos[c] >= g_rev_len[c] { g_rev_pos[c] = 0; }
    }
    // Two series allpasses diffuse the comb sum.
    var x = acc / SOUND_REVERB_COMBS;
    for a in SOUND_REVERB_COMBS..SOUND_REVERB_LINES {
        let idx = g_rev_off[a] + g_rev_pos[a];
        let delayed = g_rev_buf[idx];
        g_rev_buf[idx] = x + delayed * 0.5;
        x = delayed - x;
        g_rev_pos[a] += 1;
        if g_rev_pos[a] >= g_rev_len[a] { g_rev_pos[a] = 0; }
    }
    return x * SOUND_REVERB_GAIN * g_rev_wet;
}

// Drop every voice and discard the rendered PCM.
fn sound_clear() {
    g_sound_pcm.clear();
    g_sound_mark = 0;
    g_sound_marks.clear();
    sound_clear_echo();
    sound_clear_reverb();
    for i in SOUND_MAX_VOICES {
        g_sound_voices[i] = SoundVoice { .. };
    }
}

fn sound_rate() -> f64 { return g_sound_rate; }

// Mono samples rendered so far.
fn sound_len() -> i64 { return g_sound_pcm.len; }

fn sound_seconds() -> f64 { return g_sound_pcm.len / g_sound_rate; }

// The rendered mono PCM as a slice. The arena never moves, so the view
// stays valid while the buffer grows.
fn sound_pcm() -> f32[:] { return g_sound_pcm[..]; }

// Samples rendered since the last sound_commit — the streaming view. Pair
// with sound_commit to consume the buffer incrementally (chunked WAV,
// feeding a playback queue) instead of keeping every sample forever.
fn sound_pending() -> f32[:] { return g_sound_pcm[g_sound_mark..]; }

fn sound_pending_len() -> i64 { return g_sound_pcm.len - g_sound_mark; }

// Discard the pending prefix: everything before it is considered consumed.
fn sound_commit() { g_sound_mark = g_sound_pcm.len; }

// Largest |sample| in the pending region, for level meters and
// normalisation. 0.0 when nothing is pending.
fn sound_pending_peak() -> f32 {
    var m: f32 = 0.0;
    for i in g_sound_mark..g_sound_pcm.len {
        let a = abs(g_sound_pcm[i]);
        if a > m { m = a; }
    }
    return m;
}

// Scale the pending region so its peak becomes `target` (clamped to
// [0,1]). Boosting can push samples past [-1,1] — the mix already clipped
// at render, so this is a gain on stored audio, not a limiter. No-op on
// silence.
fn sound_normalize(target: f32) {
    let p = sound_pending_peak();
    guard p > 0.0001 else { return; }
    let g = clamp(target, 0.0, 1.0) / p;
    for i in g_sound_mark..g_sound_pcm.len {
        g_sound_pcm[i] *= g;
    }
}

// Attack-ramp then exponential-decay envelope, 1.0 at the attack's end.
fn sound_envelope(age: f32, dur: f32, attack: f32, decay: f32) -> f32 {
    var e = exp(-decay * age / dur);
    if age < attack { e *= age / attack; }
    return e;
}

// Claim a voice slot. Free slots first; when the table is full the
// quietest voice is stolen — a scheduled wait counts as nearly silent,
// so pending events are the cheapest to lose. Always returns a slot;
// sound_spawn's argument guards are the only rejection path.
fn sound_voice_slot() -> i64 {
    for i in SOUND_MAX_VOICES {
        if !g_sound_voices[i].active { return i; }
    }
    var best: i64 = 0;
    var bl = sound_voice_level(0);
    for i in 1..SOUND_MAX_VOICES {
        let l = sound_voice_level(i);
        if l < bl { bl = l; best = i; }
    }
    return best;
}

// Current contribution of a voice, for steal decisions: amp times the
// same attack/decay envelope the renderer uses. A voice still inside
// its scheduling `wait` has not sounded, so it scores near zero.
fn sound_voice_level(i: i64) -> f32 {
    let v = g_sound_voices[i];
    if v.wait > 0.0 { return v.amp * 0.05; }
    var attack: f32 = 0.001;
    var decay: f32 = 5.0;
    if v.kind == SOUND_KIND_THUMP { attack = 0.003; decay = 7.0; }
    else if v.kind == SOUND_KIND_TONE { attack = 0.005; decay = 3.0; }
    return v.amp * sound_envelope(v.age, v.dur, attack, decay);
}

// How many voices are currently active — for meters and tests.
fn sound_active_voices() -> i64 {
    var n: i64 = 0;
    for i in SOUND_MAX_VOICES {
        if g_sound_voices[i].active { n += 1; }
    }
    return n;
}

// Master-bus soft clipper: transparent below the knee, then a rational
// compression that approaches ±1 asymptotically (never exceeds it, and
// stays C1-continuous with the linear region). Replaces a hard clamp so
// stacked voices saturate musically instead of flattening.
fn sound_soft_clip(x: f32) -> f32 {
    const KNEE: f32 = 0.8;
    let a = abs(x);
    if a <= KNEE { return x; }
    let t = a - KNEE;
    let c = 1.0 - KNEE;
    let y = KNEE + c * t / (c + t);
    return if x > 0.0 { y } else { -y };
}

// One period of a math waveform at `phase` cycles in [0,1). The Fourier
// square is the band-limited version: odd harmonics 1,3,..15 weighted
// 1/k, scaled by 4/π so the fundamental matches a true square's swing.
fn sound_wave_sample(wave: i32, phase: f32) -> f32 {
    if wave == SOUND_WAVE_TRIANGLE {
        return 4.0 * abs(phase - 0.5) - 1.0;
    }
    if wave == SOUND_WAVE_SAW {
        return 2.0 * phase - 1.0;
    }
    if wave == SOUND_WAVE_SQUARE {
        return if phase < 0.5 { 1.0 } else { -1.0 };
    }
    if wave == SOUND_WAVE_FOURIER {
        var s: f32 = 0.0;
        var k: i32 = 1;
        for n in 0..8 {
            s += sin(phase * TAU * k) / k;
            k += 2;
        }
        return s * (4.0 / PI);
    }
    return sin(phase * TAU);
}

// Dot product of one PSI-length coefficient row against the envelope
// basis — one learned envelope (per partial quadrature, noise or
// constant term).
fn sound_neural_env(psi: f32[:], col: i64) -> f32 {
    var e: f32 = 0.0;
    for j in 0..SOUND_NEURAL_PSI {
        e += (SOUND_NEURAL_COEF[col + j] as f32) * psi[j];
    }
    return e;
}

// One evaluation of the learned impact model: a factored ridge
// regression (tools/train_sound.py) giving each modal partial its own
// learned envelope over the psi basis, plus learned noise and constant
// terms. `osc` holds sin/cos pairs per partial (osc[i*2]=sin, [i*2+1]=
// cos). ~160 multiply-adds per call.
fn sound_neural_run(u: f32, mat: f32, f01: f32, osc: f32[:], noise: f32, base: i64) -> f32 {
    // Envelope basis — must match psi_matrix in tools/train_sound.py.
    var psi: f32[SOUND_NEURAL_PSI];
    var u4 = u * u * u * u;
    psi[0] = 1.0;
    psi[1] = u;
    psi[2] = u * u;
    psi[3] = u * u * u;
    psi[4] = u4;
    psi[5] = u4 * u;
    psi[6] = mat;
    psi[7] = mat * u;
    psi[8] = mat * u * u;
    psi[9] = mat * u * u * u;
    psi[10] = mat * u4;
    psi[11] = mat * mat;
    psi[12] = mat * mat * u;
    psi[13] = mat * mat * u * u;
    psi[14] = f01;
    psi[15] = f01 * u;
    psi[16] = f01 * u * u;
    psi[17] = f01 * mat;
    psi[18] = f01 * mat * u;
    psi[19] = f01 * f01;
    var y: f32 = 0.0;
    var col: i64 = base;
    for i in 0..SOUND_NEURAL_NMODAL {
        for s in 0..2 {
            y += sound_neural_env(psi[..], col) * osc[i * 2 + s];
            col += SOUND_NEURAL_PSI;
        }
    }
    y += sound_neural_env(psi[..], col) * noise;
    col += SOUND_NEURAL_PSI;
    y += sound_neural_env(psi[..], col);
    return y;
}

// Start a voice. freq_end <= 0 holds the pitch at freq. `wave` selects
// the SOUND_WAVE_* function for kind WAVE. Returns false only on bad
// arguments — a full voice table steals the quietest voice.
fn sound_spawn(kind: i32, freq: f32, freq_end: f32, dur: f32, amp: f32, cutoff: f32, pan: f32, delay: f32, wave: i32 = 0, mat: f32 = 0.0, model: i32 = 0, sample: i64 = -1) -> bool {
    guard kind >= SOUND_KIND_THUMP && kind <= SOUND_KIND_SAMPLE else { return false; }
    guard dur > 0.0 && amp > 0.0 && delay >= 0.0 else { return false; }
    var fq = freq;
    var fe = freq_end;
    if kind != SOUND_KIND_NOISE {
        guard fq > 0.0 else { return false; }
        if fe <= 0.0 { fe = fq; }
    } else {
        fq = 0.0;
        fe = 0.0;
    }
    let slot = sound_voice_slot();
    if slot < 0 { return false; }
    g_sound_seed = g_sound_seed * 1664525 + 1013904223;
    g_sound_voices[slot] = SoundVoice {
        active: true, kind: kind, freq: fq, freq_end: fe,
        amp: clamp(amp, 0.0, 1.0), dur: dur, age: 0.0, phase: 0.0,
        seed: g_sound_seed | 1, lpf: 0.0, cutoff: cutoff,
        pan: clamp(pan, -1.0, 1.0), wait: delay, wave: wave,
        mat: clamp(mat, 0.0, 1.0), model: model, sample: sample, spos: 0.0,
        mphase: [0.0; 4],
    };
    return true;
}

// Generic escape hatch: kind is SOUND_KIND_*, freq/freq_end in Hz,
// dur in seconds, amp in [0,1], cutoff the noise lowpass amount, pan
// -1..+1 (ignored when the buffer is mono), delay in seconds before the
// voice starts — schedule a sound ahead of the render that should play it.
fn sound_play(kind: i32, freq: f32, freq_end: f32, dur: f32, amp: f32, cutoff: f32 = 0.25, pan: f32 = 0.0, delay: f32 = 0.0) -> bool {
    return sound_spawn(kind, freq, freq_end, dur, amp, cutoff, pan, delay);
}

// A collision thump: a pitch-swept low sine for the body plus a short noise
// click for the contact. `strength` is clamped to [0,1] and drives loudness
// and length; `pitch` scales both voices (1.0 is a mid knock, higher is a
// smaller/lighter object). Returns false only for out-of-range strength.
fn sound_impact(strength: f32, pitch: f32 = 1.0, pan: f32 = 0.0) -> bool {
    let s = clamp(strength, 0.0, 1.0);
    guard s > 0.001 else { return false; }
    // Deterministic per-call jitter so a burst of identical impacts does
    // not sound like one sample repeated.
    g_sound_seed = g_sound_seed * 1664525 + 1013904223;
    let jitter = 0.94 + ((g_sound_seed >> 8) as f32) / 8388608.0 * 0.12;
    let p = clamp(pitch * jitter, 0.25, 4.0);
    var ok = sound_spawn(SOUND_KIND_THUMP, 115.0 * p, 38.0 * p,
                         0.10 + 0.25 * s, 0.85 * s, 0.0, pan, 0.0);
    // Harder hits click brighter.
    ok = sound_spawn(SOUND_KIND_NOISE, 0.0, 0.0,
                     0.015 + 0.03 * s, 0.6 * s, 0.6 + 0.35 * s, pan, 0.0) || ok;
    return ok;
}

// A plain enveloped sine, optionally gliding to freq_end (0 keeps freq).
fn sound_tone(freq: f32, dur: f32, amp: f32, freq_end: f32 = 0.0, pan: f32 = 0.0) -> bool {
    return sound_spawn(SOUND_KIND_TONE, freq, freq_end, dur, amp, 0.0, pan, 0.0);
}

// An enveloped lowpassed noise burst. cutoff is the lowpass mix amount:
// near 1 is bright, near 0 is a low rumble.
fn sound_noise(dur: f32, amp: f32, cutoff: f32 = 0.3, pan: f32 = 0.0) -> bool {
    return sound_spawn(SOUND_KIND_NOISE, 0.0, 0.0, dur, amp, cutoff, pan, 0.0);
}

// A math-waveform voice: `wave` is a SOUND_WAVE_* id — the waveform
// function of the phase is the oscillator, in the spirit of evaluating
// f(t) directly. freq_end glides pitch like sound_tone.
fn sound_wave(freq: f32, dur: f32, amp: f32, wave: i32, freq_end: f32 = 0.0, pan: f32 = 0.0) -> bool {
    guard wave >= SOUND_WAVE_SINE && wave <= SOUND_WAVE_FOURIER else { return false; }
    return sound_spawn(SOUND_KIND_WAVE, freq, freq_end, dur, amp, 0.0, pan, 0.0, wave);
}

// A footstep: heel-strike click, banded sole scuff and a soft low thud —
// the three-layer recipe for a shoe on a hard floor. Pitch jitter keeps
// a walking sequence from sounding sampled.
fn sound_footstep(strength: f32 = 0.5, pan: f32 = 0.0) -> bool {
    let s = clamp(strength, 0.0, 1.0);
    guard s > 0.001 else { return false; }
    g_sound_seed = g_sound_seed * 1664525 + 1013904223;
    let j = 0.9 + ((g_sound_seed >> 8) as f32) / 8388608.0 * 0.2;
    var ok = sound_noise(0.012 + 0.008 * s, 0.45 * s, 0.85, pan);
    ok = sound_noise(0.05 + 0.04 * s, 0.35 * s, 0.45, pan) || ok;
    ok = sound_spawn(SOUND_KIND_THUMP, 115.0 * j, 55.0 * j,
                     0.08 + 0.04 * s, 0.45 * s, 0.0, pan, 0.0) || ok;
    return ok;
}

// An explosion: a deep pitch-swept thump, a long lowpassed roar and two
// delayed crackle bursts.
fn sound_explosion(strength: f32 = 1.0, pan: f32 = 0.0) -> bool {
    let s = clamp(strength, 0.0, 1.0);
    guard s > 0.001 else { return false; }
    var ok = sound_noise(0.45 + 0.25 * s, 0.85 * s, 0.12, pan);
    ok = sound_spawn(SOUND_KIND_THUMP, 85.0, 28.0,
                     0.45 + 0.2 * s, 0.9 * s, 0.0, pan, 0.0) || ok;
    ok = sound_spawn(SOUND_KIND_NOISE, 0.0, 0.0,
                     0.03, 0.45 * s, 0.95, pan, 0.04) || ok;
    ok = sound_spawn(SOUND_KIND_NOISE, 0.0, 0.0,
                     0.025, 0.3 * s, 0.9, pan, 0.09) || ok;
    return ok;
}

// A laser zap: a fast downward pitch sweep plus a short bright noise
// burst for the discharge.
fn sound_laser(strength: f32 = 0.7, pan: f32 = 0.0) -> bool {
    let s = clamp(strength, 0.0, 1.0);
    guard s > 0.001 else { return false; }
    g_sound_seed = g_sound_seed * 1664525 + 1013904223;
    let j = 0.9 + ((g_sound_seed >> 8) as f32) / 8388608.0 * 0.2;
    var ok = sound_play(SOUND_KIND_TONE, 1500.0 * j, 160.0 * j,
                        0.09 + 0.08 * s, 0.5 * s, 0.0, pan, 0.0);
    ok = sound_play(SOUND_KIND_NOISE, 0.0, 0.0,
                    0.035, 0.3 * s, 0.95, pan, 0.0) || ok;
    return ok;
}

// A coin/pickup chime: a short high blip followed by a longer one an
// eighth-note later — the classic two-note pickup.
fn sound_coin(strength: f32 = 0.6, pan: f32 = 0.0) -> bool {
    let s = clamp(strength, 0.0, 1.0);
    guard s > 0.001 else { return false; }
    var ok = sound_play(SOUND_KIND_TONE, 988.0, 0.0, 0.09, 0.45 * s, 0.0, pan, 0.0);
    ok = sound_play(SOUND_KIND_TONE, 1319.0, 0.0, 0.35, 0.45 * s, 0.0, pan, 0.08) || ok;
    return ok;
}

// A struck bell: inharmonic sine partials at ~1, 2.76, 5.4 and 8.9 times
// the base — the additive recipe for metal — each shorter and quieter
// than the last so the higher partials die first.
fn sound_bell(strength: f32 = 0.6, pan: f32 = 0.0) -> bool {
    let s = clamp(strength, 0.0, 1.0);
    guard s > 0.001 else { return false; }
    g_sound_seed = g_sound_seed * 1664525 + 1013904223;
    let j = 0.95 + ((g_sound_seed >> 8) as f32) / 8388608.0 * 0.1;
    let f = 440.0 * j;
    var ok = sound_play(SOUND_KIND_TONE, f, 0.0, 0.9, 0.5 * s, 0.0, pan, 0.0);
    ok = sound_play(SOUND_KIND_TONE, f * 2.76, 0.0, 0.5, 0.28 * s, 0.0, pan, 0.0) || ok;
    ok = sound_play(SOUND_KIND_TONE, f * 5.40, 0.0, 0.3, 0.16 * s, 0.0, pan, 0.0) || ok;
    ok = sound_play(SOUND_KIND_TONE, f * 8.93, 0.0, 0.18, 0.09 * s, 0.0, pan, 0.0) || ok;
    return ok;
}

// A learned impact: a small regression model (tools/train_sound.py,
// coefficients in sound_neural.goose) synthesizes the struck-object
// sound directly from the event parameters — strength, pitch (base
// modal frequency), and `material` 0..1 (0 dull wood, 1 bright metal).
// This is the ML counterpart of sound_impact: physics features in,
// learned waveform out. ~160 multiply-adds per sample per voice.
fn sound_neural_impact(strength: f32, pitch: f32 = 1.0, material: f32 = 0.5, pan: f32 = 0.0) -> bool {
    let s = clamp(strength, 0.0, 1.0);
    guard s > 0.001 else { return false; }
    g_sound_seed = g_sound_seed * 1664525 + 1013904223;
    let jitter = 0.94 + ((g_sound_seed >> 8) as f32) / 8388608.0 * 0.12;
    let p = clamp(pitch * jitter, 0.25, 4.0);
    return sound_spawn(SOUND_KIND_NEURAL, 200.0 * p, 0.0,
                       0.35 + 0.45 * s, 0.9 * s, 0.0, pan, 0.0, 0, material);
}

// A learned footstep: the second model in SOUND_NEURAL_COEF (model 1,
// trained by tools/train_sound.py on a damped shoe/floor thud plus a
// shaped scuff) driven by `surface` 0..1 — 0 carpet, 1 hard tile — plus
// a short deterministic heel-strike click the model deliberately leaves
// out. `pitch` scales the thud fundamental (~95 Hz at 1.0).
fn sound_neural_footstep(strength: f32 = 0.5, pitch: f32 = 1.0, surface: f32 = 0.5, pan: f32 = 0.0) -> bool {
    let s = clamp(strength, 0.0, 1.0);
    guard s > 0.001 else { return false; }
    g_sound_seed = g_sound_seed * 1664525 + 1013904223;
    let jitter = 0.94 + ((g_sound_seed >> 8) as f32) / 8388608.0 * 0.12;
    let p = clamp(pitch * jitter, 0.4, 2.5);
    var ok = sound_spawn(SOUND_KIND_NEURAL, 95.0 * p, 0.0,
                         0.14 + 0.12 * s, 0.85 * s, 0.0, pan, 0.0,
                         0, clamp(surface, 0.0, 1.0), 1);
    // Heel strike: a ~12 ms bright click ahead of the learned thud.
    ok = sound_noise(0.010 + 0.006 * s, 0.35 * s, 0.9, pan) || ok;
    return ok;
}

// Register a mono f32 PCM buffer (samples in [-1,1]) at `rate` Hz and
// return its sample id for sound_sample, or -1 on bad arguments. The
// data is copied into the sample arena — the caller's slice is not
// retained. g3.sound_wav's sound_load_wav decodes a WAV file into this.
fn sound_sample_register(pcm: f32[:], rate: f64) -> i64 {
    guard rate > 0.0 && pcm.len > 0 else { return -1; }
    let id = g_sound_samples.len;
    let off = g_sound_sample_pcm.len;
    for i in 0..pcm.len { g_sound_sample_pcm.push(pcm[i]); }
    g_sound_samples.push(SoundSampleRec { offset: off, len: pcm.len, rate: rate });
    return id;
}

// Release every registered sample. Voices already playing keep their
// id but find no data — call this only when nothing references them.
fn sound_samples_clear() {
    g_sound_sample_pcm.clear();
    g_sound_samples.clear();
}

fn sound_sample_count() -> i64 { return g_sound_samples.len; }

// Play a registered sample once: `gain` is the voice amplitude (0..1),
// `pan` -1..+1, `delay` seconds of head start, `speed` a playback-rate
// multiplier (2.0 is an octave up and half the duration). The voice's
// `freq` field carries the source->output sample step; `dur` is the
// source duration divided by speed. Returns false on a bad id.
fn sound_sample(id: i64, gain: f32 = 1.0, pan: f32 = 0.0, delay: f32 = 0.0, speed: f32 = 1.0) -> bool {
    guard id >= 0 && id < g_sound_samples.len else { return false; }
    guard gain > 0.0 && speed > 0.0 && delay >= 0.0 else { return false; }
    let s = g_sound_samples[id];
    let step = (s.rate * speed / g_sound_rate) as f32;
    let dur = (s.len / s.rate / speed) as f32;
    guard step > 0.0 && dur > 0.0 else { return false; }
    return sound_spawn(SOUND_KIND_SAMPLE, step, 0.0, dur,
                       clamp(gain, 0.0, 1.0), 0.0, pan, delay, 0, 0.0, 0, id);
}

// Mix every live voice for `dt` seconds and append the result to the PCM
// buffer — one sample per channel per frame (mono, or interleaved L/R when
// sound_init selected two channels). Call once per frame after spawning
// that frame's events; events spawned between renders all start at the
// next sample boundary.
fn sound_render(dt: f64) {
    guard dt > 0.0 else { return; }
    var frames = (dt * g_sound_rate + 0.5) as i64;
    guard frames > 0 else { return; }
    let inv_rate = (1.0 / g_sound_rate) as f32;
    let step = (1.0 / g_sound_rate) as f32;
    let stereo = g_sound_channels == 2;
    for s in 0..frames {
        var mix: f32 = 0.0;
        var mix_r: f32 = 0.0;
        var v: i64 = 0;
        while v < SOUND_MAX_VOICES {
            if g_sound_voices[v].active {
                let dur = g_sound_voices[v].dur;
                let age = g_sound_voices[v].age;
                if age >= dur {
                    g_sound_voices[v].active = false;
                } else if g_sound_voices[v].wait > 0.0 {
                    g_sound_voices[v].wait -= step;
                    if g_sound_voices[v].wait < 0.0 { g_sound_voices[v].wait = 0.0; }
                } else {
                    var sample: f32 = 0.0;
                    if g_sound_voices[v].kind == SOUND_KIND_NOISE {
                        g_sound_voices[v].seed = g_sound_voices[v].seed * 1664525 + 1013904223;
                        let white = ((g_sound_voices[v].seed >> 8) as f32) / 8388608.0 - 1.0;
                        let a = clamp(g_sound_voices[v].cutoff, 0.001, 1.0);
                        g_sound_voices[v].lpf += a * (white - g_sound_voices[v].lpf);
                        sample = g_sound_voices[v].lpf * sound_envelope(age, dur, 0.001, 5.0);
                    } else if g_sound_voices[v].kind == SOUND_KIND_NEURAL {
                        // Learned modal impact: four inharmonic partial
                        // phases plus one noise value feed the model,
                        // which returns the unscaled sound — the common
                        // `amp` multiply below restores the strength.
                        // Only a short attack ramp is applied here to
                        // avoid a start click.
                        let u = clamp(age / dur, 0.0, 1.0);
                        let f = g_sound_voices[v].freq +
                            (g_sound_voices[v].freq_end - g_sound_voices[v].freq) * u;
                        var osc: f32[8];
                        for m in 0..SOUND_NEURAL_NMODAL {
                            let ratio = if g_sound_voices[v].model == 1 {
                                SOUND_NEURAL_MODAL_STEP[m] as f32
                            } else {
                                SOUND_NEURAL_MODAL[m] as f32
                            };
                            g_sound_voices[v].mphase[m] += f * ratio * inv_rate;
                            // floor-wrap: a partial can advance several
                            // cycles per sample at low rates/high pitch.
                            g_sound_voices[v].mphase[m] -= floor(g_sound_voices[v].mphase[m]);
                            osc[m * 2] = sin(g_sound_voices[v].mphase[m] * TAU);
                            osc[m * 2 + 1] = cos(g_sound_voices[v].mphase[m] * TAU);
                        }
                        g_sound_voices[v].seed = g_sound_voices[v].seed * 1664525 + 1013904223;
                        let nz = ((g_sound_voices[v].seed >> 8) as f32) / 8388608.0 - 1.0;
                        let base = if g_sound_voices[v].model == 1 {
                            SOUND_NEURAL_COEF_STRIDE
                        } else {
                            0
                        };
                        sample = sound_neural_run(u, g_sound_voices[v].mat, f / 1000.0,
                                                  osc[..], nz, base) *
                                 clamp(age / 0.003, 0.0, 1.0);
                    } else if g_sound_voices[v].kind == SOUND_KIND_SAMPLE {
                        // Registered external PCM, linear-interpolated at
                        // the voice's rate step (freq). Short fades keep
                        // the edges click-free.
                        let s = g_sound_samples[g_sound_voices[v].sample];
                        var sv: f32 = 0.0;
                        let pos = g_sound_voices[v].spos;
                        if pos >= 0.0 && pos < s.len {
                            let i0 = floor(pos) as i64;
                            let frac = pos - i0;
                            let a = g_sound_sample_pcm[s.offset + i0];
                            let b = if i0 + 1 < s.len {
                                g_sound_sample_pcm[s.offset + i0 + 1]
                            } else { a };
                            sv = a + (b - a) * frac;
                        }
                        let fi = clamp(age / 0.005, 0.0, 1.0);
                        let fo = clamp((dur - age) / 0.010, 0.0, 1.0);
                        sample = sv * min(fi, fo);
                        g_sound_voices[v].spos += g_sound_voices[v].freq;
                    } else {
                        let f = g_sound_voices[v].freq +
                            (g_sound_voices[v].freq_end - g_sound_voices[v].freq) * (age / dur);
                        g_sound_voices[v].phase += f * inv_rate;
                        if g_sound_voices[v].phase >= 1.0 { g_sound_voices[v].phase -= 1.0; }
                        let attack = if g_sound_voices[v].kind == SOUND_KIND_THUMP { 0.003 } else { 0.005 };
                        let decay = if g_sound_voices[v].kind == SOUND_KIND_THUMP { 7.0 } else { 3.0 };
                        let osc = if g_sound_voices[v].kind == SOUND_KIND_WAVE {
                            sound_wave_sample(g_sound_voices[v].wave, g_sound_voices[v].phase)
                        } else {
                            sin(g_sound_voices[v].phase * TAU)
                        };
                        sample = osc * sound_envelope(age, dur, attack, decay);
                    }
                    let a = sample * g_sound_voices[v].amp;
                    if stereo {
                        // Linear pan law: center is unity on both sides,
                        // hard left/right is silent on the far side.
                        mix += a * (1.0 - max(g_sound_voices[v].pan, 0.0));
                        mix_r += a * (1.0 + min(g_sound_voices[v].pan, 0.0));
                    } else {
                        mix += a;
                    }
                    g_sound_voices[v].age += step;
                }
            }
            v += 1;
        }
        // Master bus: feedback-delay echo, then volume, then the clamp.
        if g_echo_on {
            for ch in 0..g_sound_channels {
                let idx = g_echo_pos * g_sound_channels + ch;
                let delayed = g_echo_buf[idx];
                let dry = if ch == 0 { mix } else { mix_r };
                g_echo_buf[idx] = dry + delayed * g_echo_feedback;
                if ch == 0 { mix += delayed * g_echo_mix; }
                else { mix_r += delayed * g_echo_mix; }
            }
            g_echo_pos += 1;
            if g_echo_pos >= g_echo_frames { g_echo_pos = 0; }
        }
        // Reverb on the mono sum, returned equally to every channel.
        if g_rev_on {
            let mono_in = if stereo { (mix + mix_r) * 0.5 } else { mix };
            let rev = sound_reverb_tick(mono_in);
            mix += rev;
            if stereo { mix_r += rev; }
        }
        g_sound_pcm.push(sound_soft_clip(mix * g_sound_volume));
        if stereo { g_sound_pcm.push(sound_soft_clip(mix_r * g_sound_volume)); }
    }
}

// Bridge to g3.physics: scan this step's contact records and emit an
// impact for each pair whose recorded approach speed exceeds `min_speed`
// m/s. The solver stores that speed on the contact at detection time —
// before its own impulses cancel the velocity — so resting and sleeping
// contacts stay silent even though their records persist. `scale` multiplies
// approach speed into impact strength (m/s is already a reasonable [0,1]
// input). Pitch follows the lighter body's mass — a heavy crate knocks
// lower than a pebble. When a listener is set with sound_set_listener,
// each impact also pans toward the contact point and attenuates linearly
// to SOUND_LISTENER_RANGE (floored at SOUND_LISTENER_MIN_GAIN). A pair
// re-arms after SOUND_CONTACT_COOLDOWN steps,
// so a bounce that keeps reporting does not machine-gun. Call after
// physics_step; events land on the next sound_render either way. Returns
// the number of events emitted.
fn sound_contacts(scale: f32 = 1.0, min_speed: f32 = 0.5) -> i64 {
    return sound_contacts_scan(scale, min_speed, false);
}

// The learned-voice counterpart of sound_contacts: same contact scan,
// cooldowns and listener panning/attenuation, but each impact is
// synthesized by SOUND_KIND_NEURAL. The `material` argument (0 dull ..
// 1 bright) comes from the impacting body's effective density —
// mass / collider volume — mapped log-scale so foam..metal spans the
// model's range; bodies without a usable density get 0.5. Density is a
// real physics feature, so heavier-than-air objects automatically
// knock brighter. Returns the number of events emitted.
fn sound_contacts_neural(scale: f32 = 1.0, min_speed: f32 = 0.5) -> i64 {
    return sound_contacts_scan(scale, min_speed, true);
}

// Effective density (mass per collider volume) of a body, or -1 when
// the body is missing, static or has no volume — the caller falls back
// to a neutral material then.
fn sound_body_density(id: i64) -> f32 {
    if !physics_body_valid(id) { return -1.0; }
    let b = physics_body(id);
    if b.mass <= 0.0 || b.volume <= 0.0 { return -1.0; }
    return b.mass / b.volume;
}

// Density -> material for the learned voice: log10 map, 0.05 -> 0
// (foam/cork) and 50 -> 1 (lead/metal); anything outside clamps.
fn sound_material_from_density(d: f32) -> f32 {
    if d <= 0.0 { return 0.5; }
    return clamp((log10(d) + 1.3) / 3.0, 0.0, 1.0);
}

fn sound_contacts_scan(scale: f32, min_speed: f32, neural: bool) -> i64 {
    var hits: i64 = 0;
    let step = physics_stats().steps;
    // Drop marks that have aged out of the cooldown window.
    var w: i64 = 0;
    for i in 0..g_sound_marks.len {
        if g_sound_marks[i].neural == neural &&
           step - g_sound_marks[i].step < SOUND_CONTACT_COOLDOWN {
            if w != i { g_sound_marks[w] = g_sound_marks[i]; }
            w += 1;
        }
    }
    while g_sound_marks.len > w { g_sound_marks.pop(); }
    var i: i64 = 0;
    while i < physics_contact_count() {
        let c = physics_contact(i);
        if c.impact > min_speed {
            var marked = false;
            for m in 0..g_sound_marks.len {
                if g_sound_marks[m].pkey == c.pkey &&
                   g_sound_marks[m].neural == neural { marked = true; break; }
            }
            if !marked {
                let ma = if physics_body_valid(c.a) { physics_body(c.a).mass } else { 0.0 };
                let mb = if physics_body_valid(c.b) { physics_body(c.b).mass } else { 0.0 };
                var m: f32 = 0.0;
                var light: i64 = -1;
                if ma > 0.0 && mb > 0.0 {
                    if ma <= mb { m = ma; light = c.a; } else { m = mb; light = c.b; }
                } else if ma > 0.0 { m = ma; light = c.a; }
                else if mb > 0.0 { m = mb; light = c.b; }
                var pitch: f32 = 1.0;
                if m > 0.0 { pitch = 1.0 / sqrt(m); }
                pitch = clamp(pitch, 0.4, 2.5);
                // Pan and attenuate by where the contact sits relative to
                // the listener, when one is set: linear falloff to
                // SOUND_LISTENER_RANGE with a floor of
                // SOUND_LISTENER_MIN_GAIN so far impacts stay audible.
                var pan: f32 = 0.0;
                var att: f32 = 1.0;
                if g_sound_listener_on {
                    let to = c.point - g_sound_listener_pos;
                    let d = length(to);
                    if d > 0.0001 {
                        pan = clamp(dot(to / d, g_sound_listener_right), -1.0, 1.0);
                    }
                    att = clamp(1.0 - d / SOUND_LISTENER_RANGE,
                                SOUND_LISTENER_MIN_GAIN, 1.0);
                }
                let strength = c.impact * scale * att;
                var emitted = false;
                if neural {
                    emitted = sound_neural_impact(strength, pitch,
                                                  sound_material_from_density(
                                                      sound_body_density(light)),
                                                  pan);
                } else {
                    emitted = sound_impact(strength, pitch, pan);
                }
                if emitted {
                    hits += 1;
                    g_sound_marks.push(SoundContactMark { pkey: c.pkey, step: step, neural: neural });
                }
            }
        }
        i += 1;
    }
    return hits;
}
