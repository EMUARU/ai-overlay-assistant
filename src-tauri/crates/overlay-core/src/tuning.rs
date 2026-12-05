//! Live input tuning per speaker (SPEC F4c): gain and speech-detection
//! sensitivity. Values are shared between the settings (UI thread), the
//! capture callback and the Whisper segmenter, and change while listening
//! without a restart.

use crate::settings::Settings;
use crate::stt::Speaker;
use std::sync::atomic::{AtomicU32, Ordering};

/// An `f32` that can be read and written from any thread.
#[derive(Debug)]
pub struct LiveF32(AtomicU32);

impl LiveF32 {
    pub fn new(v: f32) -> Self {
        Self(AtomicU32::new(v.to_bits()))
    }
    pub fn get(&self) -> f32 {
        f32::from_bits(self.0.load(Ordering::Relaxed))
    }
    pub fn set(&self, v: f32) {
        self.0.store(v.to_bits(), Ordering::Relaxed);
    }
}

/// Gain and VAD threshold for one speaker.
#[derive(Debug)]
pub struct Tuning {
    pub gain: LiveF32,
    /// RMS below this is never speech (VadConfig::min_rms).
    pub min_rms: LiveF32,
    /// The detection threshold actually in use (fixed floor or adaptive noise
    /// floor), published by the Whisper segmenter for the meter; 0 = none
    /// (Deepgram detects speech itself).
    pub threshold: LiveF32,
}

impl Default for Tuning {
    fn default() -> Self {
        Self {
            gain: LiveF32::new(1.0),
            min_rms: LiveF32::new(sensitivity_to_min_rms(DEFAULT_SENSITIVITY)),
            threshold: LiveF32::new(0.0),
        }
    }
}

pub const MIN_SENSITIVITY: u8 = 1;
pub const MAX_SENSITIVITY: u8 = 10;
pub const DEFAULT_SENSITIVITY: u8 = 5;

/// Sensitivity 1 (only loud speech) .. 10 (whispers) to the RMS floor below
/// which audio is silence. 5 is about the old fixed value (0.008); each step
/// is ~3 dB.
pub fn sensitivity_to_min_rms(sensitivity: u8) -> f32 {
    let s = sensitivity.clamp(MIN_SENSITIVITY, MAX_SENSITIVITY);
    0.03 * 0.7f32.powi(i32::from(s) - 1)
}

impl Tuning {
    /// Take the values for `speaker` from the settings.
    pub fn apply(&self, settings: &Settings, speaker: Speaker) {
        let (gain, sensitivity) = match speaker {
            Speaker::Them => (settings.system_gain, settings.system_sensitivity),
            Speaker::Me => (settings.mic_gain, settings.mic_sensitivity),
        };
        self.gain.set(gain);
        self.min_rms.set(sensitivity_to_min_rms(sensitivity));
    }
}

/// Multiply by `gain` and limit to full scale, in place. A soft knee above
/// 0.9 keeps loud peaks from clipping harshly.
pub fn apply_gain(samples: &mut [f32], gain: f32) {
    if (gain - 1.0).abs() < f32::EPSILON {
        return;
    }
    for x in samples {
        *x = soft_limit(*x * gain);
    }
}

fn soft_limit(x: f32) -> f32 {
    const KNEE: f32 = 0.9;
    let a = x.abs();
    if a <= KNEE {
        x
    } else {
        // Map (KNEE, inf) smoothly onto (KNEE, 1).
        let over = (a - KNEE) / (1.0 - KNEE);
        let limited = KNEE + (1.0 - KNEE) * over.tanh();
        limited.copysign(x)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sensitivity_maps_to_a_falling_threshold() {
        assert!((sensitivity_to_min_rms(5) - 0.0072).abs() < 0.0001);
        assert!((sensitivity_to_min_rms(1) - 0.03).abs() < 1e-6);
        for s in 1..10 {
            assert!(sensitivity_to_min_rms(s + 1) < sensitivity_to_min_rms(s));
        }
        assert_eq!(sensitivity_to_min_rms(0), sensitivity_to_min_rms(1));
        assert_eq!(sensitivity_to_min_rms(99), sensitivity_to_min_rms(10));
    }

    #[test]
    fn gain_amplifies_and_never_clips_past_full_scale() {
        let mut quiet = vec![0.01, -0.02, 0.1];
        apply_gain(&mut quiet, 3.0);
        assert!((quiet[0] - 0.03).abs() < 1e-6);
        assert!((quiet[1] + 0.06).abs() < 1e-6);
        assert!((quiet[2] - 0.3).abs() < 1e-6);
        let mut loud = vec![0.5, -0.8, 1.0];
        apply_gain(&mut loud, 8.0);
        for x in &loud {
            assert!(x.abs() <= 1.0 && x.abs() > 0.9, "{x}");
        }
        assert!(loud[1] < 0.0);
        let mut same = vec![0.3];
        apply_gain(&mut same, 1.0);
        assert_eq!(same, vec![0.3]);
    }

    #[test]
    fn tuning_follows_settings_per_speaker() {
        let t = Tuning::default();
        let s = Settings {
            mic_gain: 2.5,
            mic_sensitivity: 8,
            system_gain: 0.5,
            ..Settings::default()
        };
        t.apply(&s, Speaker::Me);
        assert_eq!(t.gain.get(), 2.5);
        assert_eq!(t.min_rms.get(), sensitivity_to_min_rms(8));
        t.apply(&s, Speaker::Them);
        assert_eq!(t.gain.get(), 0.5);
        assert_eq!(t.min_rms.get(), sensitivity_to_min_rms(5));
    }
}
