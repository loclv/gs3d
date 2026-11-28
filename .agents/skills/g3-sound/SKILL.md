---
name: g3-sound
description: Use when working with goose-3d procedural audio — the g3.sound PCM synthesizer (thump/tone/noise voices, mono/stereo panning, sound_render, streaming pending/commit view, metering, listener), the g3.sound_wav WAV exporter, or the sound_contacts physics-impact bridge.
---

# Sound in goose-3d

`g3.sound` (`src/g3/sound.goose`) is a heap-free, offline PCM synthesizer —
mono or interleaved stereo. `g3.sound_wav` (`src/g3/sound_wav.goose`)
serializes the buffer to 16-bit WAV through `os`. Neither touches the
`g3p_*` platform seam, a device, or a window — the same code runs headless
and (unexported) could feed wasm later.

## Model

- `sound_init(rate, channels)` once (rate 8000..192000, channels 1 or 2;
  default 48000/1), then per frame: spawn events, `sound_render(dt)`
  appends `round(dt * rate)` frames — 1 sample per channel — to a
  grow-only buffer. Re-init resets buffer, voices and the consumed mark.
- Four voice kinds behind one attack+exponential-decay envelope:
  `SOUND_KIND_THUMP` (pitch-swept sine, the collision body),
  `SOUND_KIND_TONE` (sine, optionally gliding to `freq_end`),
  `SOUND_KIND_NOISE` (white noise through a one-pole lowpass, `cutoff`
  0..1 mix amount), `SOUND_KIND_WAVE` (a math waveform — the phase
  function itself is the oscillator, `sound_wave_sample`):
  `SOUND_WAVE_SINE`/`TRIANGLE`/`SAW`/`SQUARE`/`FOURIER`, the last a
  band-limited square summed from the first 8 odd harmonics scaled 4/π.
  Spawn it with `sound_wave(freq, dur, amp, wave, freq_end, pan)`.
  `SOUND_KIND_NEURAL` is the learned voice (below).
  `SOUND_MAX_VOICES = 64`; a full table steals the
  quietest voice (scheduled `wait` voices score near zero) rather than
  dropping the event — `sound_active_voices()` reports the live count.
- Every event takes `pan` (-1 left .. +1 right, linear law, ignored in
  mono) and `sound_play` takes a `delay` seconds head start (the voice
  idles `wait -= step` before sounding): `sound_impact(strength, pitch,
  pan)` (thump + brightness-scaled click, deterministic ±6% pitch
  jitter), `sound_tone`, `sound_noise`, generic `sound_play`.
  `sound_explosion(strength, pan)` (low noise burst + thump + delayed
  crackle), `sound_footstep(strength, pan)` (noise scuff + jittered
  thump), `sound_laser(strength, pan)` (descending zap + noise burst),
  `sound_coin(strength, pan)` (two-note chime using the scheduling
  delay) and `sound_bell(strength, pan)` (four inharmonic sine
  partials at ~1/2.76/5.4/8.9× base, longest/loudest fundamental) are
  one-call presets — all return false on strength <= 0.
- `sound_neural_impact(strength, pitch = 1.0, material = 0.5, pan = 0.0)`
  and `sound_neural_footstep(strength, pitch = 1.0, surface = 0.5,
  pan = 0.0)` — the ML voices. A factored ridge regression (classical
  ML, fit offline) gives each of 4 modal partials its own learned
  envelope over a 20-term polynomial basis in normalized age, material
  and frequency, plus learned noise and constant terms — ~160
  MACs/sample. Two models share `SOUND_NEURAL_COEF`: model 0 (offset 0)
  is the impact voice with `SOUND_NEURAL_MODAL` ratios, model 1
  (offset `SOUND_NEURAL_COEF_STRIDE`) is the footstep thud+scuff voice
  with `SOUND_NEURAL_MODAL_STEP` ratios; the voice's `model` field
  selects both the coefficient offset and the partial table. The
  footstep preset layers a short heel-strike noise click the model
  deliberately leaves out. `surface` 0 = carpet, 1 = hard tile.
  Coefficients are generated into `src/g3/sound_neural.goose` by
  `tools/train_sound.py` (needs numpy; venv at /tmp/sndml): 2048
  randomized impact examples and 8192 footstep examples, each with
  per-example jitter on decay rate, spectral rolloff, noise amount and
  (footsteps) heel/toe tilt, per-partial amplitude jitter and scuff
  drag, so the learned envelopes cover a distribution of objects. Partial
  phases in the training target are FIXED constants — random phases are
  unlearnable because the model's quadrature coefficients can't see
  them. `sound.goose` must `import g3.sound_neural`; const float
  literals are f64 so coefficient reads need `as f32`.
- `sound_sample_register(pcm: f32[:], rate) -> i64`,
  `sound_load_wav(path) -> i64` (in `g3.sound_wav`: 16-bit PCM WAV,
  stereo downmixed to mono, rate taken from the fmt chunk), and
  `sound_sample(id, gain, pan, delay, speed)` — the sampled-voice path
  (`SOUND_KIND_SAMPLE = 5`): external/recorded/downloaded audio played
  once with linear interpolation, 5 ms fade-in / 10 ms fade-out, gain,
  pan and a speed multiplier. The voice's `freq` field carries the
  source→output sample step and `spos` the playback position; `dur` is
  source duration ÷ speed. Registered samples live in
  `g_sound_sample_pcm`/`g_sound_samples`, persist across `sound_clear`
  (they are assets, not stream state) and are released by
  `sound_samples_clear()`; `sound_sample_count()` reports the table
  size. WAV decode rejects non-RIFF, non-16-bit-PCM and
  non-mono/stereo files with -1.
- `sound_clear()` resets buffer, voices, marks and the contact cooldown.

## Panning, listener and distance

- `sound_set_listener(pos, right)` stores a world position and right
  vector (normalized internally); `sound_clear_listener()` disables.
- `sound_contacts` then pans each impact by `dot(dir(contact - pos),
  right)` and attenuates linearly to `SOUND_LISTENER_RANGE` (25 world
  units) floored at `SOUND_LISTENER_MIN_GAIN` (0.05). Feed it the camera
  position and its right vector each frame.

## Master bus

- `sound_set_volume(v)` — 0..2 gain applied after panning and echo,
  before the [-1,1] clamp. `sound_volume()` reads it back.
- `sound_normalize(target)` — scales the *pending* region so its peak
  hits `target`; boosting can exceed [-1,1] (it's gain on stored audio,
  not a limiter).
- `sound_set_echo(delay_s, feedback, wet)` — feedback-delay on the whole
  mix, one interleaved ring sized `delay_frames × channels`
  (`SOUND_ECHO_MAX_SECONDS` = 0.5). `sound_clear_echo()` /
  `sound_echo_active()`. `sound_clear()` and `sound_init()` disable it —
  set echo again after re-init or clear.
- `sound_set_reverb(wet, damp)` — Freeverb-lite room tail on the mono
  sum: 4 parallel damped feedback combs (~30–44 ms) feeding 2 series
  allpasses. `wet` 0..1 scales the tail added over the dry signal, `damp`
  0..1 darkens it (highs decay faster). `sound_clear_reverb()` /
  `sound_reverb_active()`. Delay lines live in one growable buffer with
  parallel offset/len/pos/filt arrays (Goose arrays cannot hold
  resizable elements, so no per-line structs); `sound_clear()` frees it
  and `sound_init()` disables it — re-set after either.

Effect order per render: voices → panning → echo → reverb on the mono
sum → master volume → `sound_soft_clip` (rational saturation: linear
below 0.8, asymptotes to ±1 — no tanh in the Goose stdlib) → channel
write. `sound_normalize` rescales stored samples and can still exceed
±1.

## Reading the buffer

- `sound_pcm()` — whole buffer slice (interleaved when stereo);
  `sound_len()`/`sound_seconds()` count f32 samples, i.e. frames ×
  channels; `sound_channels()` reports the mode.
- Streaming: `sound_pending()`/`sound_pending_len()` is the unconsumed
  tail since `sound_commit()`; `sound_pending_peak()` is its max |sample|
  for metering/normalisation (`sound_normalize` rescales it). Commit
  after handing samples off.
- WAV: `sound_write_wav(path)` whole buffer;
  `sound_write_wav_pending(path)` / `sound_wav_pending_bytes(out)` only
  the pending region — pair with `sound_commit()` for chunked output.
  The header's channel count, byte rate and block align follow
  `g_sound_channels`.

## Physics bridge

`sound_contacts(scale = 1.0, min_speed = 0.5)` after `physics_step` scans
the step's `BodyContact` records and emits an impact per qualifying pair.
`sound_contacts_neural(scale, min_speed)` is the same scan (shared
`sound_contacts_scan`, separate cooldown marks via `SoundContactMark.
neural`) but emits `sound_neural_impact` voices: pitch still follows the
lighter body's mass, and `material` comes from `sound_body_density` —
mass / collider `volume` of that body, log10-mapped by
`sound_material_from_density` (0.05 → 0, 50 → 1, missing/zero density →
0.5). Density is a genuine physics feature, so denser objects knock
brighter automatically.
Strength is the contact's `impact` field (approach speed in m/s recorded
pre-solve — see `g3-physics`); pitch is `1/sqrt(lighter mass)` clamped
0.4..2.5; pan and distance attenuation come from the listener when set.
A per-pair cooldown
(`SOUND_CONTACT_COOLDOWN = 12` steps, keyed on `pkey`, tracked against
`physics_stats().steps`) prevents repeats while a record persists;
resting contacts have ~0 impact and stay silent. Returns the number of
events emitted.

## Gotchas

- `sound.goose` and `sound_wav.goose` are both `namespace g3`; qualify
  calls `g3::sound_*` from other namespaces. `sound_wav.goose` is the only
  file importing `os` — keep `os`-free consumers on `g3.sound` alone.
- All f32; `sound_render` mixes at the buffer's rate — call it once per
  frame with the frame `dt`, not per physics substep.
- The buffer is grow-only: `sound_commit()` marks consumption but does not
  free prefix samples. Long-running streams should `sound_clear()`
  periodically or accept the growth (48 kHz stereo ≈ 384 KB/s).
- Voice state is per-slot, not per-sound: two impacts in one frame both
  start at the next render boundary and overlap in the mix.
- Changing `sound_init` channels mid-stream changes the sample layout of
  everything rendered afterwards; the pending mark is a sample index, so
  keep the mode fixed for a stream or `sound_clear()` on switch. The echo
  ring is sized for the rate/channels at `sound_set_echo` time — set it
  after `sound_init`, and re-set after any clear. Reverb delay lines are
  sized in frames at `sound_set_reverb` time — same re-set rule.

## Verify

- `goose check src/test_sound.goose` — typechecks the module graph.
- `G3_NATIVE_CC=/usr/bin/cc goose build --cc tools/native_cc.sh -o
  build/test_sound src/test_sound.goose && ./build/test_sound` — 73
  checks: envelopes, bounds, voice-steal cap, WAV header/size (mono +
  stereo), pending/commit, hard-pan channel energy, master
  volume/normalize, echo + reverb tail repeats, scheduling delay,
  presets, soft-clip saturation, math waveforms (incl. Fourier-vs-sine
  harmonic difference), neural impact spawn/render/bounds,
  material-dependent timbre and neural footstep surface response,
  registered-sample playback and WAV load round-trip, listener pan +
  attenuation on a real dropped-sphere impact, neural contacts emitting
  learned impacts and staying silent at rest.
- `./build_native.sh --test` runs it with the rest of the suite.
- Listen by ear: `goose build --cc tools/native_cc.sh -o build/sample_sound
  src/sample_sound.goose && ./build/sample_sound [out.wav]` — a ~31 s
  stereo demo (waveforms, presets, neural impacts sweeping material,
  arpeggio, physics impacts through a listener) written to
  `build/sound_demo.wav` by default; play it with `afplay` or `open`.
  `src/sample_footsteps.goose` does the same for
  `sound_neural_footstep` → `build/footsteps.wav` (~6 s of alternating
  L/R steps, carpet then tile). `src/sample_external.goose` demos the
  sampled path → `build/external_demo.wav` (~14 s): `sound_load_wav`
  registers WAV inputs and `sound_sample` fires them from a gait clock
  and physics contacts, with synth fallback when files are absent —
  `./build/sample_external build/footsteps.wav build/footsteps.wav`
  plays a real sample end to end.
  On machines where the default C compiler is broken, prefix builds
  with `G3_NATIVE_CC=/usr/bin/cc`.
