//! Energy-based voice activity detection that cuts a 16 kHz stream into
//! utterances for engines that transcribe whole segments (local Whisper).
//!
//! A frame counts as speech when its RMS is above both an absolute floor and a
//! multiple of the adaptive noise floor. A segment ends after enough trailing
//! silence, or is cut when it reaches the maximum length.

use crate::dsp::TARGET_RATE;

#[derive(Debug, Clone, PartialEq)]
pub struct VadConfig {
    pub sample_rate: u32,
    pub frame_ms: u32,
    /// RMS below this is always silence (full scale = 1.0).
    pub min_rms: f32,
    /// Speech must be this many times louder than the noise floor.
    pub noise_ratio: f32,
    /// How fast the noise floor may rise, per second (multiplicative).
    /// It falls instantly to any quieter frame.
    pub noise_rise_per_sec: f32,
    /// Trailing silence that ends a segment.
    pub min_silence_ms: u32,
    /// Segments are cut at this length even mid-speech.
    pub max_segment_ms: u32,
    /// Segments with less speech than this are dropped (clicks, coughs).
    pub min_speech_ms: u32,
    /// Audio kept from before speech starts, so the first syllable is not clipped.
    pub pre_roll_ms: u32,
}

impl Default for VadConfig {
    fn default() -> Self {
        Self {
            sample_rate: TARGET_RATE,
            frame_ms: 30,
            min_rms: 0.008,
            noise_ratio: 3.0,
            noise_rise_per_sec: 1.25,
            min_silence_ms: 700,
            max_segment_ms: 15_000,
            min_speech_ms: 250,
            pre_roll_ms: 300,
        }
    }
}

/// A finished segment with where it sits in the stream (#36).
#[derive(Debug, Clone, PartialEq)]
pub struct Segment {
    pub samples: Vec<f32>,
    /// Stream position (samples since the first one pushed) of `samples[0]`.
    pub start: u64,
    /// Stream position right after the last frame that counted as speech:
    /// excludes the trailing silence the segmenter waited for.
    pub speech_end: u64,
}

#[derive(Debug, Clone)]
pub struct Segmenter {
    cfg: VadConfig,
    frame_len: usize,
    pending: Vec<f32>,
    noise_floor: f32,
    rise_per_frame: f32,
    pre_roll: std::collections::VecDeque<f32>,
    segment: Vec<f32>,
    in_speech: bool,
    speech_frames: u32,
    silence_frames: u32,
    /// Samples run through `frame` so far.
    pos: u64,
    seg_start: u64,
    speech_end: u64,
}

impl Segmenter {
    pub fn new(cfg: VadConfig) -> Self {
        let frame_len = (cfg.sample_rate * cfg.frame_ms / 1000) as usize;
        Self {
            frame_len,
            pending: Vec::new(),
            noise_floor: cfg.min_rms / cfg.noise_ratio,
            rise_per_frame: cfg.noise_rise_per_sec.powf(cfg.frame_ms as f32 / 1000.0),
            pre_roll: std::collections::VecDeque::new(),
            segment: Vec::new(),
            in_speech: false,
            speech_frames: 0,
            silence_frames: 0,
            pos: 0,
            seg_start: 0,
            speech_end: 0,
            cfg,
        }
    }

    /// Change the silence floor while running (sensitivity setting). The
    /// adaptive noise floor keeps its current estimate.
    pub fn set_min_rms(&mut self, min_rms: f32) {
        if min_rms.is_finite() && min_rms > 0.0 {
            self.cfg.min_rms = min_rms;
        }
    }

    fn ms_to_frames(&self, ms: u32) -> u32 {
        ms.div_ceil(self.cfg.frame_ms)
    }

    fn samples(&self, ms: u32) -> usize {
        (self.cfg.sample_rate as u64 * ms as u64 / 1000) as usize
    }

    /// Feed samples; returns every segment completed by them.
    pub fn push(&mut self, samples: &[f32]) -> Vec<Vec<f32>> {
        self.push_timed(samples).into_iter().map(|s| s.samples).collect()
    }

    /// End of stream: return the segment in progress, if it has enough speech.
    pub fn flush(&mut self) -> Option<Vec<f32>> {
        self.flush_timed().map(|s| s.samples)
    }

    /// Like `push`, with each segment's position in the stream.
    pub fn push_timed(&mut self, samples: &[f32]) -> Vec<Segment> {
        self.pending.extend_from_slice(samples);
        let mut done = Vec::new();
        let mut offset = 0;
        while self.pending.len() - offset >= self.frame_len {
            let frame: Vec<f32> = self.pending[offset..offset + self.frame_len].to_vec();
            offset += self.frame_len;
            if let Some(seg) = self.frame(&frame) {
                done.push(seg);
            }
        }
        self.pending.drain(..offset);
        done
    }

    /// Like `flush`, with the segment's position in the stream.
    pub fn flush_timed(&mut self) -> Option<Segment> {
        let rest = std::mem::take(&mut self.pending);
        self.pos += rest.len() as u64;
        if self.in_speech {
            self.segment.extend_from_slice(&rest);
            return self.finish();
        }
        None
    }

    /// The RMS a frame must exceed to count as speech right now: the fixed
    /// floor or the adaptive noise floor times the ratio, whichever is higher.
    pub fn threshold(&self) -> f32 {
        self.cfg.min_rms.max(self.noise_floor * self.cfg.noise_ratio)
    }

    fn is_speech(&mut self, frame: &[f32]) -> bool {
        let rms = (frame.iter().map(|v| v * v).sum::<f32>() / frame.len() as f32).sqrt();
        let speech = rms > self.threshold();
        // Minimum tracking: drop to any quieter frame at once, otherwise creep
        // up slowly. Pauses between words keep the floor near the background
        // while someone talks; steady noise (a fan) pulls it up within seconds.
        if rms < self.noise_floor {
            self.noise_floor = rms.max(1e-6);
        } else {
            self.noise_floor *= self.rise_per_frame;
        }
        speech
    }

    fn frame(&mut self, frame: &[f32]) -> Option<Segment> {
        let speech = self.is_speech(frame);
        self.pos += frame.len() as u64;
        if speech {
            self.speech_end = self.pos;
        }
        if !self.in_speech {
            if speech {
                self.in_speech = true;
                self.seg_start = self.pos - (frame.len() + self.pre_roll.len()) as u64;
                self.segment.clear();
                self.segment.extend(self.pre_roll.drain(..));
                self.segment.extend_from_slice(frame);
                self.speech_frames = 1;
                self.silence_frames = 0;
            } else {
                self.pre_roll.extend(frame.iter().copied());
                let max = self.samples(self.cfg.pre_roll_ms);
                while self.pre_roll.len() > max {
                    self.pre_roll.pop_front();
                }
            }
            return None;
        }

        self.segment.extend_from_slice(frame);
        if speech {
            self.speech_frames += 1;
            self.silence_frames = 0;
        } else {
            self.silence_frames += 1;
        }

        if self.silence_frames >= self.ms_to_frames(self.cfg.min_silence_ms) {
            return self.finish();
        }
        if self.segment.len() >= self.samples(self.cfg.max_segment_ms) {
            // Cut here and keep listening: the speaker has not paused.
            let seg = self.finish();
            self.in_speech = true;
            self.seg_start = self.pos;
            self.speech_frames = 0;
            self.silence_frames = 0;
            return seg;
        }
        None
    }

    fn finish(&mut self) -> Option<Segment> {
        self.in_speech = false;
        let samples = std::mem::take(&mut self.segment);
        let seg = Segment {
            start: self.seg_start,
            speech_end: self.speech_end.max(self.seg_start),
            samples,
        };
        let enough = self.speech_frames >= self.ms_to_frames(self.cfg.min_speech_ms);
        self.speech_frames = 0;
        self.silence_frames = 0;
        self.pre_roll.clear();
        enough.then_some(seg)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(ms: u32, amp: f32) -> Vec<f32> {
        let n = (16_000 * ms / 1000) as usize;
        (0..n)
            .map(|i| amp * (2.0 * std::f32::consts::PI * 300.0 * i as f32 / 16_000.0).sin())
            .collect()
    }

    /// Speech-like signal: 200 ms bursts separated by 60 ms near-silent gaps.
    fn speech(ms: u32) -> Vec<f32> {
        let mut out = Vec::new();
        while (out.len() as u32) < 16 * ms {
            out.extend(tone(200, 0.3));
            out.extend(vec![0.001; 16 * 60]);
        }
        out.truncate((16 * ms) as usize);
        out
    }

    fn silence(ms: u32) -> Vec<f32> {
        vec![0.0; (16_000 * ms / 1000) as usize]
    }

    fn noise(ms: u32, amp: f32) -> Vec<f32> {
        // Deterministic pseudo-noise.
        let mut x: u32 = 12345;
        (0..(16_000 * ms / 1000))
            .map(|_| {
                x = x.wrapping_mul(1_103_515_245).wrapping_add(12_345);
                amp * ((x >> 16) as f32 / 32_768.0 - 1.0)
            })
            .collect()
    }

    #[test]
    fn sensitivity_decides_whether_quiet_speech_counts() {
        // Quiet speech (RMS ~0.004 in tone bursts): below the default floor.
        let quiet: Vec<f32> = speech(1_200).iter().map(|x| x * 0.02).collect();
        let mut s = Segmenter::new(VadConfig::default());
        let mut segs = s.push(&quiet);
        segs.extend(s.push(&silence(1_000)));
        assert!(segs.is_empty(), "default sensitivity ignores it");
        let mut s = Segmenter::new(VadConfig::default());
        s.set_min_rms(crate::tuning::sensitivity_to_min_rms(10));
        let mut segs = s.push(&quiet);
        segs.extend(s.push(&silence(1_000)));
        assert_eq!(segs.len(), 1, "highest sensitivity hears it");
    }

    #[test]
    fn threshold_rises_with_steady_background_noise() {
        let mut s = Segmenter::new(VadConfig::default());
        let quiet = s.threshold();
        assert_eq!(quiet, VadConfig::default().min_rms);
        s.push(&noise(5_000, 0.05)); // a fan: well above the fixed floor
        assert!(s.threshold() > 2.0 * quiet, "{} vs {quiet}", s.threshold());
    }

    #[test]
    fn silence_yields_nothing() {
        let mut s = Segmenter::new(VadConfig::default());
        assert!(s.push(&silence(5_000)).is_empty());
        assert!(s.flush().is_none());
    }

    #[test]
    fn one_utterance_then_pause() {
        let mut s = Segmenter::new(VadConfig::default());
        let mut segs = s.push(&silence(1_000));
        segs.extend(s.push(&speech(1_200)));
        segs.extend(s.push(&silence(1_000)));
        assert_eq!(segs.len(), 1);
        let secs = segs[0].len() as f32 / 16_000.0;
        // pre-roll (0.3) + speech (1.2) + silence until cut (0.7)
        assert!((1.8..=2.4).contains(&secs), "segment length {secs}s");
    }

    #[test]
    fn two_utterances() {
        let mut s = Segmenter::new(VadConfig::default());
        let mut segs = Vec::new();
        for _ in 0..2 {
            segs.extend(s.push(&speech(800)));
            segs.extend(s.push(&silence(900)));
        }
        assert_eq!(segs.len(), 2);
    }

    #[test]
    fn short_pause_does_not_split() {
        let mut s = Segmenter::new(VadConfig::default());
        let mut segs = s.push(&speech(600));
        segs.extend(s.push(&silence(300)));
        segs.extend(s.push(&speech(600)));
        segs.extend(s.push(&silence(1_000)));
        assert_eq!(segs.len(), 1);
    }

    #[test]
    fn long_speech_is_cut_at_max_length() {
        let mut s = Segmenter::new(VadConfig::default());
        let mut segs = s.push(&speech(40_000));
        segs.extend(s.flush());
        assert!(
            segs.len() >= 3,
            "got {} segments: {:?}",
            segs.len(),
            segs.iter().map(Vec::len).collect::<Vec<_>>()
        );
        for seg in &segs {
            assert!(seg.len() <= 16_000 * 15 + 16_000 * 30 / 1000);
        }
        let total: usize = segs.iter().map(Vec::len).sum();
        assert!(total >= 16_000 * 40 - 16_000, "audio lost: {total}");
    }

    #[test]
    fn clicks_are_dropped() {
        let mut s = Segmenter::new(VadConfig::default());
        let mut segs = s.push(&tone(60, 0.5));
        segs.extend(s.push(&silence(1_500)));
        assert!(segs.is_empty());
    }

    #[test]
    fn steady_background_noise_is_not_speech() {
        let mut s = Segmenter::new(VadConfig::default());
        // Noise louder than the absolute floor, e.g. a fan close to the mic.
        // After the floor has adapted (warm-up), the noise is ignored.
        s.push(&noise(10_000, 0.04));
        let mut segs = s.push(&noise(10_000, 0.04));
        assert!(segs.is_empty(), "noise produced {} segments", segs.len());
        // Speech over the same noise is still found. (Real pauses between
        // words contain the background noise, not digital silence.)
        let talk: Vec<f32> = speech(1_000)
            .iter()
            .zip(noise(1_000, 0.04))
            .map(|(a, b)| a + b)
            .collect();
        segs.extend(s.push(&talk));
        segs.extend(s.push(&noise(1_500, 0.04)));
        assert_eq!(segs.len(), 1, "got {} segments", segs.len());
    }

    #[test]
    fn flush_returns_in_progress_speech() {
        let mut s = Segmenter::new(VadConfig::default());
        assert!(s.push(&speech(1_000)).is_empty());
        assert!(s.flush().is_some());
    }

    #[test]
    fn arbitrary_chunking_gives_same_segments() {
        let mut audio = silence(500);
        audio.extend(tone(900, 0.3));
        audio.extend(silence(1_000));
        audio.extend(tone(700, 0.3));
        audio.extend(silence(1_000));

        let mut a = Segmenter::new(VadConfig::default());
        let whole = a.push(&audio);

        let mut b = Segmenter::new(VadConfig::default());
        let mut pieces = Vec::new();
        for chunk in audio.chunks(333) {
            pieces.extend(b.push(chunk));
        }
        assert_eq!(whole, pieces);
    }

    #[test]
    fn segment_reports_where_speech_ended_not_the_silence_after_it() {
        let mut s = Segmenter::new(VadConfig::default());
        let mut segs = s.push_timed(&silence(1_000));
        segs.extend(s.push_timed(&speech(1_200)));
        segs.extend(s.push_timed(&silence(1_000)));
        assert_eq!(segs.len(), 1);
        let seg = &segs[0];
        let frame = 16_000 * VadConfig::default().frame_ms as u64 / 1000;
        // Speech ran from 1.0 s to 2.2 s; the segment closed ~0.7 s later.
        assert!(seg.speech_end.abs_diff(35_200) <= frame, "{}", seg.speech_end);
        // The segment itself still holds the ~0.7 s of silence (Whisper needs no less).
        let tail = seg.start + seg.samples.len() as u64 - seg.speech_end;
        assert!((700 * 16..=700 * 16 + 2 * frame).contains(&tail), "{tail}");
        assert!(
            seg.start <= 16_000 && seg.start + 16 * VadConfig::default().pre_roll_ms as u64 >= 16_000 - frame
        );
    }

    #[test]
    fn positions_continue_across_segments_and_cuts() {
        let mut s = Segmenter::new(VadConfig::default());
        let mut segs = s.push_timed(&speech(600));
        segs.extend(s.push_timed(&silence(1_000)));
        segs.extend(s.push_timed(&speech(16_000)));
        segs.extend(s.flush_timed());
        assert!(segs.len() >= 3, "{}", segs.len());
        for w in segs.windows(2) {
            assert!(w[1].start >= w[0].start + w[0].samples.len() as u64 - 16 * 300);
        }
        let cut = &segs[1];
        assert_eq!(
            cut.speech_end,
            cut.start + cut.samples.len() as u64,
            "a length cut has no silence tail"
        );
    }
}
