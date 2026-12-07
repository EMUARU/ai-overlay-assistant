//! Latency measurement (#36): how long after speech ends its final text
//! reaches the UI. Uses the monotonic clock (`Instant`), never wall time.
//!
//! Engines report times as positions in the audio they were given (seconds
//! of 16 kHz samples), not as clock times. Those positions drift from the
//! clock whenever capture pauses: WASAPI loopback sends nothing while no
//! sound plays. So the capture side records, for every chunk it hands to an
//! engine, how many samples came before it and when it was captured
//! ([`SampleClock`]); a position is mapped back through the chunk that
//! contains it.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Engine audio rate.
pub const SAMPLE_RATE: u64 = 16_000;
/// Longer than this is not a real latency (a sanity bound, not a correction).
pub const MAX_PLAUSIBLE: Duration = Duration::from_secs(60);
/// Chunks older than this are forgotten; a final this late isn't measured.
const KEEP: Duration = Duration::from_secs(120);
/// Hard cap on remembered chunks (about 100 per second from WASAPI).
const MAX_MARKS: usize = 20_000;

#[derive(Debug, Default)]
struct Marks {
    /// Samples handed to the engine so far.
    total: u64,
    /// (sample count at the end of a chunk, when that chunk was captured).
    ends: VecDeque<(u64, Instant)>,
    /// Where the oldest remembered chunk starts (end of the last forgotten one).
    forgotten: u64,
}

/// When each part of one speaker's audio stream was captured. Cloned into
/// the capture callback (writer) and the transcript handler (reader).
#[derive(Debug, Clone, Default)]
pub struct SampleClock(Arc<Mutex<Marks>>);

impl SampleClock {
    pub fn new() -> Self {
        Self::default()
    }

    /// A chunk of `samples` samples, whose last sample was captured `at`,
    /// was handed to the engine. Call only for chunks the engine will see.
    pub fn record(&self, samples: usize, at: Instant) {
        let Ok(mut m) = self.0.lock() else { return };
        m.total += samples as u64;
        let total = m.total;
        m.ends.push_back((total, at));
        while m.ends.len() > MAX_MARKS
            || m.ends
                .front()
                .is_some_and(|&(_, t)| at.saturating_duration_since(t) > KEEP)
        {
            if let Some((end, _)) = m.ends.pop_front() {
                m.forgotten = end;
            }
        }
    }

    /// When the sample at `position` (counted from the first recorded
    /// sample) was captured, extrapolated back from the end of its chunk.
    /// `None` when it hasn't been recorded yet or was forgotten.
    pub fn instant_at(&self, position: u64) -> Option<Instant> {
        let m = self.0.lock().ok()?;
        if position < m.forgotten {
            return None;
        }
        let i = m.ends.partition_point(|&(end, _)| end < position);
        let &(end, at) = m.ends.get(i)?;
        let back = Duration::from_secs_f64((end - position) as f64 / SAMPLE_RATE as f64);
        at.checked_sub(back)
    }

    /// Milliseconds from the end of the engine audio `[start, start + duration)`
    /// (seconds) to `now`. `None` when it can't be right.
    pub fn latency_ms(&self, start: f64, duration: f64, now: Instant) -> Option<u32> {
        let end = start + duration;
        if !end.is_finite() || end < 0.0 {
            return None;
        }
        let position = (end * SAMPLE_RATE as f64).round() as u64;
        let speech_end = self.instant_at(position)?;
        let lag = now.checked_duration_since(speech_end)?;
        (lag <= MAX_PLAUSIBLE).then_some(lag.as_millis() as u32)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MS: u64 = SAMPLE_RATE / 1000;

    /// Feeds 10 ms chunks captured back to back from `from`, `count` of them.
    fn feed(clock: &SampleClock, from: Instant, count: u64) -> Instant {
        let mut at = from;
        for _ in 0..count {
            at += Duration::from_millis(10);
            clock.record((10 * MS) as usize, at);
        }
        at
    }

    #[test]
    fn measures_from_the_end_of_the_speech() {
        let t0 = Instant::now();
        let clock = SampleClock::new();
        feed(&clock, t0, 400); // 4 s of audio
                               // Speech from 2.0 s to 3.5 s, final text arrives at 4.2 s.
        assert_eq!(
            clock.latency_ms(2.0, 1.5, t0 + Duration::from_millis(4200)),
            Some(700)
        );
    }

    #[test]
    fn a_silence_gap_in_capture_is_not_counted_as_latency() {
        // Loopback sends nothing while nothing plays: 2 s of audio, a 5 s gap,
        // then 2 s more. The engine only saw 4 s of audio.
        let t0 = Instant::now();
        let clock = SampleClock::new();
        let end_first = feed(&clock, t0, 200);
        let resumed = end_first + Duration::from_secs(5);
        feed(&clock, resumed, 200);
        // Speech in the second part, engine time 2.5 s .. 3.5 s, i.e. captured
        // 1.5 s after the gap ended; final arrives 600 ms after that.
        let speech_end = resumed + Duration::from_millis(1500);
        let now = speech_end + Duration::from_millis(600);
        assert_eq!(clock.latency_ms(2.5, 1.0, now), Some(600));
        // Speech that ended right before the gap is measured against that time.
        assert_eq!(
            clock.latency_ms(1.0, 1.0, end_first + Duration::from_millis(300)),
            Some(300)
        );
    }

    #[test]
    fn rejects_impossible_values() {
        let t0 = Instant::now();
        let clock = SampleClock::new();
        assert_eq!(clock.latency_ms(0.0, 1.0, t0), None, "nothing recorded yet");
        let end = feed(&clock, t0, 500);
        // Ends after the audio recorded so far.
        assert_eq!(clock.latency_ms(4.0, 2.0, end), None);
        assert_eq!(clock.latency_ms(f64::NAN, 1.0, end), None);
        assert_eq!(clock.latency_ms(-5.0, 1.0, end), None);
        // A final arriving more than a minute later is not a latency.
        assert_eq!(clock.latency_ms(1.0, 1.0, end + Duration::from_secs(90)), None);
    }

    #[test]
    fn old_chunks_are_forgotten() {
        let t0 = Instant::now();
        let clock = SampleClock::new();
        feed(&clock, t0, 100); // 0..1 s at t0..t0+1s
        let later = t0 + Duration::from_secs(200);
        let end = feed(&clock, later, 100); // 1..2 s, 200 s later
        assert_eq!(clock.instant_at(8_000), None, "first second was forgotten");
        assert_eq!(clock.instant_at(2 * SAMPLE_RATE), Some(end));
    }
}
