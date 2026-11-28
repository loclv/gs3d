// WAV export for the sound module's PCM buffer: serialize the mono f32
// samples as a 16-bit PCM RIFF/WAVE file, and decode 16-bit PCM WAV
// files back into registered samples. Split from sound.goose so the
// synthesizer stays linkable where `os` file output is not wanted;
// import g3.sound_wav alongside g3.sound.
//
//   sound_write_wav("impact.wav")          // whole buffer
//   sound_write_wav_pending("chunk.wav")   // only since last sound_commit
//   var bytes: u8[>..] = [];
//   sound_wav_bytes(bytes);                // same bytes, for your own sink
//   var id = sound_load_wav("step.wav");   // decode + register a sample
//   sound_sample(id, 0.8, -0.5);           // play it as a voice

import os;
import g3.sound;

namespace g3;

fn sound_wav_u16(out: u8[>..]&, v: u16) {
    out.push((v & 0xff) as u8);
    out.push((v >> 8) as u8);
}

fn sound_wav_u32(out: u8[>..]&, v: u32) {
    out.push((v & 0xff) as u8);
    out.push((v >> 8) as u8);
    out.push((v >> 16) as u8);
    out.push((v >> 24) as u8);
}

fn sound_wav_tag(out: u8[>..]&, tag: const u8[:]) {
    for i in 0..tag.len { out.push(tag[i]); }
}

// Append a complete WAV file image for g_sound_pcm[start..]: 44-byte
// canonical header, `g_sound_channels` channels (mono or interleaved
// stereo), 16-bit samples, little-endian.
fn sound_wav_samples(out: u8[>..]&, start: i64) {
    var n = g_sound_pcm.len - start;
    if n < 0 { n = 0; }
    let data_bytes = n * 2;
    let channels = g_sound_channels as u16;
    sound_wav_tag(out, "RIFF");
    sound_wav_u32(out, (36 + data_bytes) as u32);
    sound_wav_tag(out, "WAVE");
    sound_wav_tag(out, "fmt ");
    sound_wav_u32(out, 16);
    sound_wav_u16(out, 1);                        // PCM
    sound_wav_u16(out, channels);
    sound_wav_u32(out, g_sound_rate as u32);
    sound_wav_u32(out, (g_sound_rate as u32) * channels * 2); // byte rate
    sound_wav_u16(out, channels * 2);             // block align
    sound_wav_u16(out, 16);                       // bits per sample
    sound_wav_tag(out, "data");
    sound_wav_u32(out, data_bytes as u32);
    for i in start..g_sound_pcm.len {
        let s = clamp(g_sound_pcm[i], -1.0, 1.0);
        // Signed 16-bit PCM: negative values wrap to two's complement
        // through the u16 write below.
        sound_wav_u16(out, (s * 32767.0) as i64 as u16);
    }
}

// Append a WAV file image for the whole rendered buffer.
fn sound_wav_bytes(out: u8[>..]&) {
    sound_wav_samples(out, 0);
}

// Append a WAV file image for the pending region only — the samples since
// the last sound_commit. Does not consume them; call sound_commit after a
// successful write to move the mark.
fn sound_wav_pending_bytes(out: u8[>..]&) {
    sound_wav_samples(out, g_sound_mark);
}

// Write the current PCM buffer to `path` as a WAV file. Returns false when
// the file cannot be written; the reason is not distinguished, matching
// os::write_file.
fn sound_write_wav(path: const u8[:]) -> bool {
    var bytes: u8[>..] = [];
    sound_wav_bytes(bytes);
    return write_file(path, bytes[..]);
}

// Write only the pending region (since the last sound_commit) to `path`.
// Pair with sound_commit to stream the buffer out in WAV chunks.
fn sound_write_wav_pending(path: const u8[:]) -> bool {
    var bytes: u8[>..] = [];
    sound_wav_pending_bytes(bytes);
    return write_file(path, bytes[..]);
}

fn sound_wav_u16_at(b: u8[:], i: i64) -> i64 {
    return b[i] | ((b[i + 1] as i64) << 8);
}

fn sound_wav_u32_at(b: u8[:], i: i64) -> i64 {
    return b[i] | ((b[i + 1] as i64) << 8) |
           ((b[i + 2] as i64) << 16) | ((b[i + 3] as i64) << 24);
}

fn sound_wav_tag_at(b: u8[:], i: i64, tag: const u8[:]) -> bool {
    if i + tag.len > b.len { return false; }
    for k in 0..tag.len {
        if b[i + k] != tag[k] { return false; }
    }
    return true;
}

// Load a 16-bit PCM WAV file (mono or stereo) and register its audio as
// a g3.sound sample — returns the id for sound_sample, or -1 when the
// file is missing, not RIFF/WAVE, or not 16-bit PCM. Stereo is downmixed
// to mono; the sample rate comes from the fmt chunk, so sound_sample
// plays it at the right pitch regardless of the output rate.
fn sound_load_wav(path: const u8[:]) -> i64 {
    var bytes: u8[>..] = [];
    if !read_file(path, bytes) { return -1; }
    let n = bytes.len;
    guard n > 12 else { return -1; }
    if !sound_wav_tag_at(bytes[..], 0, "RIFF") ||
       !sound_wav_tag_at(bytes[..], 8, "WAVE") { return -1; }
    var fmt_ok = false;
    var audio_fmt: i64 = 0;
    var channels: i64 = 0;
    var rate: i64 = 0;
    var bits: i64 = 0;
    var data_off: i64 = -1;
    var data_len: i64 = 0;
    var off: i64 = 12;
    while off + 8 <= n {
        let size = sound_wav_u32_at(bytes[..], off + 4);
        let payload = off + 8;
        if payload > n { break; }
        if sound_wav_tag_at(bytes[..], off, "fmt ") {
            audio_fmt = sound_wav_u16_at(bytes[..], payload);
            channels = sound_wav_u16_at(bytes[..], payload + 2);
            rate = sound_wav_u32_at(bytes[..], payload + 4);
            bits = sound_wav_u16_at(bytes[..], payload + 14);
            fmt_ok = true;
        } else if sound_wav_tag_at(bytes[..], off, "data") && data_off < 0 {
            data_off = payload;
            data_len = min(size, n - payload);
        }
        off = payload + size + (size & 1);  // chunks are word-aligned
    }
    guard fmt_ok && data_off >= 0 && rate > 0 else { return -1; }
    guard audio_fmt == 1 && bits == 16 else { return -1; }
    guard channels == 1 || channels == 2 else { return -1; }
    let frames = data_len / (channels * 2);
    var pcm: f32[>..] = [];
    for i in 0..frames {
        var sum: f32 = 0.0;
        for c in 0..channels {
            let j = data_off + (i * channels + c) * 2;
            let v = sound_wav_u16_at(bytes[..], j);
            let s = if v >= 32768 { v - 65536 } else { v };
            sum += s / 32768.0;
        }
        pcm.push(sum / channels);
    }
    return sound_sample_register(pcm[..], rate);
}
