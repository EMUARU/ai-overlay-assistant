//! Audio conversion: any device format -> 16 kHz mono.
//!
//! Capture devices deliver interleaved frames at their own rate (44.1 kHz,
//! 48 kHz, 96 kHz...) and channel count. Speech-to-text engines want 16 kHz
//! mono. [`MonoResampler`] does both steps and keeps state between chunks, so a
//! stream processed in arbitrary pieces gives the same output as one big chunk.

/// Sample rate every STT engine in this app consumes.
pub const TARGET_RATE: u32 = 16_000;

/// Average interleaved frames down to one channel, appending to `out`.
/// A trailing partial frame is ignored.
pub fn downmix_into(interleaved: &[f32], channels: usize, out: &mut Vec<f32>) {
    if channels <= 1 {
        out.extend_from_slice(interleaved);
        return;
    }
    let scale = 1.0 / channels as f32;
    out.extend(
        interleaved
            .chunks_exact(channels)
            .map(|frame| frame.iter().sum::<f32>() * scale),
    );
}

/// Convert float samples in [-1, 1] to signed 16-bit, clamping out-of-range values.
pub fn f32_to_i16(samples: &[f32]) -> Vec<i16> {
    samples
        .iter()
        .map(|&s| (s.clamp(-1.0, 1.0) * i16::MAX as f32).round() as i16)
        .collect()
}

/// Little-endian bytes of 16-bit samples (the `linear16` wire format).
pub fn i16_to_le_bytes(samples: &[i16]) -> Vec<u8> {
    samples.iter().flat_map(|s| s.to_le_bytes()).collect()
}

/// Streaming windowed-sinc resampler for one channel.
///
/// When downsampling, the kernel's cutoff is lowered to the output Nyquist
/// frequency so content above it is filtered out instead of aliasing into the
/// speech band.
#[derive(Debug, Clone)]
pub struct Resampler {
    in_rate: u64,
    out_rate: u64,
    /// Cutoff as a fraction of the input Nyquist frequency.
    cutoff: f64,
    half_taps: i64,
    /// Retained input samples; `buf[0]` has absolute index `buf_start`.
    buf: Vec<f32>,
    buf_start: i64,
    /// Number of output samples produced so far.
    produced: u64,
}

impl Resampler {
    const HALF_TAPS: i64 = 24;

    pub fn new(in_rate: u32, out_rate: u32) -> Self {
        assert!(in_rate > 0 && out_rate > 0, "sample rates must be positive");
        let ratio = out_rate as f64 / in_rate as f64;
        // A little below Nyquist leaves room for the window's transition band.
        let cutoff = if ratio < 1.0 { ratio * 0.92 } else { 0.92 };
        Self {
            in_rate: in_rate as u64,
            out_rate: out_rate as u64,
            cutoff,
            half_taps: Self::HALF_TAPS,
            buf: Vec::new(),
            buf_start: 0,
            produced: 0,
        }
    }

    /// Input position (in input samples) of output sample `n`.
    fn position(&self, n: u64) -> f64 {
        // Integer product keeps the position exact however long the stream runs.
        (n as u128 * self.in_rate as u128) as f64 / self.out_rate as f64
    }

    fn kernel(&self, d: f64) -> f64 {
        let h = self.half_taps as f64;
        if d.abs() >= h {
            return 0.0;
        }
        let x = self.cutoff * d;
        let sinc = if x.abs() < 1e-12 {
            1.0
        } else {
            (std::f64::consts::PI * x).sin() / (std::f64::consts::PI * x)
        };
        // Blackman window over [-h, h].
        let t = (d + h) / (2.0 * h);
        let w = 0.42 - 0.5 * (2.0 * std::f64::consts::PI * t).cos()
            + 0.08 * (4.0 * std::f64::consts::PI * t).cos();
        self.cutoff * sinc * w
    }

    /// Resample `input`, appending every output sample that can be computed so far.
    pub fn process(&mut self, input: &[f32], out: &mut Vec<f32>) {
        if self.in_rate == self.out_rate {
            out.extend_from_slice(input);
            return;
        }
        self.buf.extend_from_slice(input);
        let available_end = self.buf_start + self.buf.len() as i64; // exclusive

        loop {
            let t = self.position(self.produced);
            let center = t.floor() as i64;
            let last = center + self.half_taps;
            if last >= available_end {
                break;
            }
            let first = center - self.half_taps + 1;
            let mut acc = 0.0f64;
            let mut weight_sum = 0.0f64;
            for k in first..=last {
                let w = self.kernel(t - k as f64);
                weight_sum += w;
                if k >= self.buf_start {
                    acc += self.buf[(k - self.buf_start) as usize] as f64 * w;
                }
            }
            // Normalising makes the DC gain exactly 1 at every fractional offset.
            out.push(if weight_sum.abs() > 1e-12 {
                (acc / weight_sum) as f32
            } else {
                0.0
            });
            self.produced += 1;
        }

        // Drop input that no future output sample can reach.
        let next_center = self.position(self.produced).floor() as i64;
        let keep_from = (next_center - self.half_taps + 1).max(self.buf_start);
        let drop = (keep_from - self.buf_start) as usize;
        if drop > 0 {
            self.buf.drain(..drop.min(self.buf.len()));
            self.buf_start = keep_from;
        }
    }
}

/// Interleaved device audio -> 16 kHz mono, in one stateful step.
#[derive(Debug, Clone)]
pub struct MonoResampler {
    channels: usize,
    resampler: Resampler,
    scratch: Vec<f32>,
}

impl MonoResampler {
    pub fn new(in_rate: u32, channels: u16) -> Self {
        Self {
            channels: channels.max(1) as usize,
            resampler: Resampler::new(in_rate, TARGET_RATE),
            scratch: Vec::new(),
        }
    }

    pub fn process(&mut self, interleaved: &[f32]) -> Vec<f32> {
        self.scratch.clear();
        downmix_into(interleaved, self.channels, &mut self.scratch);
        let mut out = Vec::with_capacity(self.scratch.len() / 2 + 8);
        self.resampler.process(&self.scratch, &mut out);
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::PI;

    fn sine(freq: f64, rate: u32, secs: f64, amp: f32) -> Vec<f32> {
        let n = (rate as f64 * secs) as usize;
        (0..n)
            .map(|i| amp * (2.0 * PI * freq * i as f64 / rate as f64).sin() as f32)
            .collect()
    }

    /// Power of `freq` in `x` (Goertzel), normalised so a unit sine gives ~0.25.
    fn tone_power(x: &[f32], rate: u32, freq: f64) -> f64 {
        let w = 2.0 * PI * freq / rate as f64;
        let coeff = 2.0 * w.cos();
        let (mut s1, mut s2) = (0.0f64, 0.0f64);
        for &v in x {
            let s0 = v as f64 + coeff * s1 - s2;
            s2 = s1;
            s1 = s0;
        }
        let p = s1 * s1 + s2 * s2 - coeff * s1 * s2;
        p / (x.len() as f64).powi(2)
    }

    fn rms(x: &[f32]) -> f64 {
        (x.iter().map(|&v| (v as f64).powi(2)).sum::<f64>() / x.len() as f64).sqrt()
    }

    #[test]
    fn downmix_averages_channels() {
        let mut out = Vec::new();
        downmix_into(&[1.0, 0.0, 0.5, 0.5, -1.0, 1.0], 2, &mut out);
        assert_eq!(out, vec![0.5, 0.5, 0.0]);
    }

    #[test]
    fn downmix_six_channels_ignores_partial_frame() {
        let mut out = Vec::new();
        let frame = [0.6f32; 6];
        let mut data = frame.to_vec();
        data.extend_from_slice(&[1.0, 1.0]); // partial frame
        downmix_into(&data, 6, &mut out);
        assert_eq!(out.len(), 1);
        assert!((out[0] - 0.6).abs() < 1e-6);
    }

    #[test]
    fn mono_passthrough() {
        let mut out = Vec::new();
        downmix_into(&[0.1, 0.2], 1, &mut out);
        assert_eq!(out, vec![0.1, 0.2]);
    }

    #[test]
    fn f32_to_i16_clamps_and_rounds() {
        assert_eq!(
            f32_to_i16(&[0.0, 1.0, -1.0, 2.0, -2.0, 0.5]),
            vec![0, 32767, -32767, 32767, -32767, 16384]
        );
    }

    #[test]
    fn le_bytes() {
        assert_eq!(i16_to_le_bytes(&[1, -2]), vec![1, 0, 0xFE, 0xFF]);
    }

    #[test]
    fn output_length_matches_ratio() {
        for &rate in &[8_000u32, 22_050, 44_100, 48_000, 96_000] {
            let mut r = Resampler::new(rate, TARGET_RATE);
            let input = vec![0.0f32; rate as usize * 2];
            let mut out = Vec::new();
            r.process(&input, &mut out);
            let expected = 2 * TARGET_RATE as usize;
            // Only the last half_taps input samples are held back.
            let held = (Resampler::HALF_TAPS as usize * TARGET_RATE as usize) / rate as usize + 2;
            assert!(
                out.len() <= expected && out.len() + held >= expected,
                "rate {rate}: got {}",
                out.len()
            );
        }
    }

    #[test]
    fn preserves_in_band_tone_frequency_and_level() {
        for &rate in &[44_100u32, 48_000, 96_000, 8_000] {
            let input = sine(1_000.0, rate, 1.0, 0.5);
            let mut r = Resampler::new(rate, TARGET_RATE);
            let mut out = Vec::new();
            r.process(&input, &mut out);
            let body = &out[200..out.len() - 200];
            let p1k = tone_power(body, TARGET_RATE, 1_000.0);
            let p1500 = tone_power(body, TARGET_RATE, 1_500.0);
            assert!(p1k > 100.0 * p1500, "rate {rate}: tone not dominant");
            let level = rms(body);
            let expected = 0.5 / 2f64.sqrt();
            assert!(
                (level - expected).abs() < 0.02,
                "rate {rate}: rms {level} vs {expected}"
            );
        }
    }

    #[test]
    fn attenuates_content_above_output_nyquist() {
        // 12 kHz would alias to 4 kHz with naive decimation from 48 kHz.
        let input = sine(12_000.0, 48_000, 1.0, 0.8);
        let mut r = Resampler::new(48_000, TARGET_RATE);
        let mut out = Vec::new();
        r.process(&input, &mut out);
        let body = &out[200..out.len() - 200];
        assert!(rms(body) < 0.01, "aliased energy rms {}", rms(body));
    }

    #[test]
    fn chunked_processing_matches_single_pass() {
        let input = sine(440.0, 44_100, 0.5, 0.7);
        let mut whole = Vec::new();
        Resampler::new(44_100, TARGET_RATE).process(&input, &mut whole);

        let mut chunked = Vec::new();
        let mut r = Resampler::new(44_100, TARGET_RATE);
        let sizes = [1usize, 7, 480, 13, 1024, 3, 441];
        let mut i = 0;
        let mut s = 0;
        while i < input.len() {
            let n = sizes[s % sizes.len()].min(input.len() - i);
            r.process(&input[i..i + n], &mut chunked);
            i += n;
            s += 1;
        }
        assert_eq!(whole.len(), chunked.len());
        for (a, b) in whole.iter().zip(&chunked) {
            assert!((a - b).abs() < 1e-6);
        }
    }

    #[test]
    fn same_rate_is_identity() {
        let mut r = Resampler::new(16_000, 16_000);
        let mut out = Vec::new();
        r.process(&[0.1, 0.2, 0.3], &mut out);
        assert_eq!(out, vec![0.1, 0.2, 0.3]);
    }

    #[test]
    fn mono_resampler_handles_stereo_48k() {
        let left = sine(1_000.0, 48_000, 0.5, 0.5);
        let interleaved: Vec<f32> = left.iter().flat_map(|&s| [s, s]).collect();
        let mut m = MonoResampler::new(48_000, 2);
        let mut out = Vec::new();
        for chunk in interleaved.chunks(960) {
            out.extend(m.process(chunk));
        }
        assert!((out.len() as i64 - 8_000).abs() < 40);
        let body = &out[200..out.len() - 200];
        assert!((rms(body) - 0.5 / 2f64.sqrt()).abs() < 0.02);
    }

    #[test]
    fn long_stream_does_not_grow_buffer() {
        let mut r = Resampler::new(44_100, TARGET_RATE);
        let chunk = vec![0.0f32; 441];
        let mut out = Vec::new();
        for _ in 0..10_000 {
            out.clear();
            r.process(&chunk, &mut out);
        }
        assert!(r.buf.len() < 200, "buffer grew to {}", r.buf.len());
    }
}
