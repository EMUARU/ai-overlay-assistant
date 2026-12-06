//! Latency measurement (#36): how long after speech ends its final text
//! reaches the UI. Uses the monotonic clock (`Instant`), never wall time.

use std::time::{Duration, Instant};

/// Longer than this is not a real latency: the engine's stream clock was
/// reset (e.g. a Deepgram reconnect restarts `start` at 0).
pub const MAX_PLAUSIBLE: Duration = Duration::from_secs(60);

/// Maps an engine's stream time (seconds since its audio began) to the
/// monotonic clock, given when that audio began.
#[derive(Debug, Clone, Copy)]
pub struct StreamClock {
    origin: Instant,
}

impl StreamClock {
    pub fn new(origin: Instant) -> Self {
        Self { origin }
    }

    /// Milliseconds from the end of the audio `[start, start + duration)` to
    /// `now`. `None` when the result can't be right: speech "ending" after
    /// now, or implausibly long ago.
    pub fn latency_ms(&self, start: f64, duration: f64, now: Instant) -> Option<u32> {
        let end = start + duration;
        if !end.is_finite() || end < 0.0 {
            return None;
        }
        let speech_end = self.origin.checked_add(Duration::from_secs_f64(end))?;
        let lag = now.checked_duration_since(speech_end)?;
        (lag <= MAX_PLAUSIBLE).then_some(lag.as_millis() as u32)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn measures_from_the_end_of_the_speech() {
        let t0 = Instant::now();
        let clock = StreamClock::new(t0);
        // Speech from 2.0 s to 3.5 s, final text arrives at 4.2 s.
        let now = t0 + Duration::from_millis(4200);
        assert_eq!(clock.latency_ms(2.0, 1.5, now), Some(700));
    }

    #[test]
    fn rejects_impossible_values() {
        let t0 = Instant::now();
        let clock = StreamClock::new(t0);
        let now = t0 + Duration::from_secs(5);
        // Ends after "now": the stream clock is ahead (should not happen).
        assert_eq!(clock.latency_ms(4.0, 2.0, now), None);
        // A reset stream clock makes speech look minutes old.
        let later = t0 + Duration::from_secs(300);
        assert_eq!(clock.latency_ms(1.0, 1.0, later), None);
        assert_eq!(clock.latency_ms(f64::NAN, 1.0, now), None);
        assert_eq!(clock.latency_ms(-5.0, 1.0, now), None);
    }
}
