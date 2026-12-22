//! Ordering and batching of finished utterances for a local STT engine
//! (SPEC F4b.10). Model free, so it is unit tested without Whisper.
//!
//! Each listening session has one [`PriorityGate`] shared by its two workers:
//! the other side's ("them", high priority) and the user's ("me", low
//! priority). The low worker waits while the high one has speech queued or
//! being transcribed. The gate belongs to the session, never to the cached
//! engine, so a worker from a stopped session that finishes late cannot
//! disturb the next session.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, Sender, TryRecvError};

/// One finished utterance: 16 kHz samples and the stream position (samples)
/// where its speech ended, before the VAD's trailing silence (#36).
pub type Utterance = (Vec<f32>, usize);

/// Queued utterances are merged into one model run up to this length.
pub const MAX_BATCH_SECS: usize = 15;
const MAX_BATCH: usize = MAX_BATCH_SECS * 16_000;

/// Silence (0.2 s) between merged utterances.
pub const GAP_SAMPLES: usize = 3_200;

/// Tells the low-priority worker whether the high-priority one is busy.
#[derive(Debug, Default)]
pub struct PriorityGate {
    pending: AtomicUsize,
    closed: AtomicBool,
}

impl PriorityGate {
    pub fn new() -> Self {
        Self::default()
    }

    /// High-priority utterances queued or being transcribed.
    pub fn pending(&self) -> usize {
        self.pending.load(Ordering::SeqCst)
    }

    /// The low-priority worker should wait.
    pub fn busy(&self) -> bool {
        !self.closed.load(Ordering::SeqCst) && self.pending() > 0
    }

    fn queued(&self) {
        self.pending.fetch_add(1, Ordering::SeqCst);
    }

    /// Never goes below zero, whatever the caller passes.
    fn finished(&self, n: usize) {
        let mut current = self.pending();
        while let Err(actual) = self.pending.compare_exchange_weak(
            current,
            current.saturating_sub(n),
            Ordering::SeqCst,
            Ordering::SeqCst,
        ) {
            current = actual;
        }
    }

    /// The high-priority worker has ended: never block the other one again.
    fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
        self.pending.store(0, Ordering::SeqCst);
    }
}

/// Producer side: queue one utterance. Returns false once the consumer is gone.
pub fn enqueue(
    tx: &Sender<Utterance>,
    gate: &PriorityGate,
    high_priority: bool,
    utterance: Utterance,
) -> bool {
    if high_priority {
        gate.queued();
    }
    let ok = tx.send(utterance).is_ok();
    if !ok && high_priority {
        gate.finished(1);
    }
    ok
}

/// Closes the gate however the high-priority consumer ends (even by panic).
struct CloseOnDrop<'a>(&'a PriorityGate);

impl Drop for CloseOnDrop<'_> {
    fn drop(&mut self) {
        self.0.close();
    }
}

/// Consumer side: until the producer hangs up, take utterances, merge what
/// queued up (up to [`MAX_BATCH_SECS`]) and hand each batch to `run` with the
/// sample index where it ends.
///
/// The low-priority consumer waits while `gate` is busy, calling `wait` in
/// between (a short sleep in production), keeps merging its own speech
/// meanwhile and keeps only the latest [`MAX_BATCH_SECS`]: old lines are no
/// use live. It stops waiting when its own producer hangs up.
pub fn drain(
    rx: Receiver<Utterance>,
    gate: &PriorityGate,
    high_priority: bool,
    mut wait: impl FnMut(),
    mut run: impl FnMut(Vec<f32>, usize),
) {
    let _close = high_priority.then(|| CloseOnDrop(gate));
    let mut carry: Option<Utterance> = None;
    while let Some((mut seg, mut end)) = carry.take().or_else(|| rx.recv().ok()) {
        let mut merged = 1usize;
        while let Ok((next, next_end)) = rx.try_recv() {
            if seg.len() + GAP_SAMPLES + next.len() <= MAX_BATCH {
                append(&mut seg, next);
                end = next_end;
                merged += 1;
            } else {
                carry = Some((next, next_end));
                break;
            }
        }
        if !high_priority {
            'waiting: while gate.busy() {
                wait();
                if let Some((next, next_end)) = carry.take() {
                    append(&mut seg, next);
                    end = next_end;
                }
                loop {
                    match rx.try_recv() {
                        Ok((next, next_end)) => {
                            append(&mut seg, next);
                            end = next_end;
                        }
                        Err(TryRecvError::Empty) => break,
                        Err(TryRecvError::Disconnected) => break 'waiting,
                    }
                }
                if seg.len() > MAX_BATCH {
                    seg.drain(..seg.len() - MAX_BATCH);
                }
            }
        }
        run(seg, end);
        if high_priority {
            gate.finished(merged);
        }
    }
}

fn append(seg: &mut Vec<f32>, next: Vec<f32>) {
    seg.extend(std::iter::repeat_n(0.0, GAP_SAMPLES));
    seg.extend(next);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::channel;

    fn secs(n: usize, value: f32) -> Vec<f32> {
        vec![value; n * 16_000]
    }

    #[test]
    fn merges_queued_utterances_up_to_the_limit() {
        let (tx, rx) = channel();
        let gate = PriorityGate::new();
        for i in 0..3 {
            assert!(enqueue(&tx, &gate, true, (secs(6, i as f32), (i + 1) * 100)));
        }
        drop(tx);
        let mut runs = Vec::new();
        drain(rx, &gate, true, || {}, |seg, end| runs.push((seg.len(), end)));
        // 6 + gap + 6 fits in 15 s; the third goes in its own run.
        assert_eq!(runs, vec![(12 * 16_000 + GAP_SAMPLES, 200), (6 * 16_000, 300)]);
        assert_eq!(gate.pending(), 0);
    }

    #[test]
    fn low_priority_waits_and_keeps_the_latest_speech() {
        let gate = PriorityGate::new();
        let (them_tx, _them_rx) = channel();
        enqueue(&them_tx, &gate, true, (secs(1, 0.0), 1)); // the other side is talking
        let (tx, rx) = channel();
        enqueue(&tx, &gate, false, (secs(5, 1.0), 10));
        let mut tx = Some(tx);
        let mut waits = 0;
        let mut runs: Vec<(Vec<f32>, usize)> = Vec::new();
        drain(
            rx,
            &gate,
            false,
            || {
                waits += 1;
                if waits <= 3 {
                    // We keep talking while their speech is transcribed.
                    let tx = tx.as_ref().unwrap();
                    enqueue(tx, &gate, false, (secs(5, 2.0 + waits as f32), 10 + waits));
                } else {
                    gate.finished(1); // their speech is done
                    tx = None; // and we stop listening
                }
            },
            |seg, end| runs.push((seg, end)),
        );
        assert_eq!(waits, 4);
        assert_eq!(runs.len(), 1, "one run after waiting, not one per utterance");
        let (seg, end) = &runs[0];
        assert_eq!(*end, 13);
        assert_eq!(seg.len(), MAX_BATCH, "only the latest 15 s are kept");
        assert_eq!(seg[0], 3.0, "the oldest speech was dropped");
        assert_eq!(*seg.last().unwrap(), 5.0);
    }

    #[test]
    fn low_priority_stops_waiting_when_its_session_stops() {
        let gate = PriorityGate::new();
        let (them_tx, _them_rx) = channel();
        enqueue(&them_tx, &gate, true, (secs(1, 0.0), 1)); // never finishes
        let (tx, rx) = channel();
        enqueue(&tx, &gate, false, (secs(1, 1.0), 5));
        let mut tx = Some(tx);
        let mut runs = 0;
        drain(rx, &gate, false, || tx = None, |_, _| runs += 1);
        assert_eq!(runs, 1);
    }

    #[test]
    fn a_late_worker_from_a_stopped_session_cannot_block_the_next() {
        // Stopped session: its "them" worker finishes late and closes its gate.
        let old = PriorityGate::new();
        let (old_tx, old_rx) = channel();
        enqueue(&old_tx, &old, true, (secs(1, 0.0), 1));
        // New session started meanwhile with its own gate.
        let new = PriorityGate::new();
        let (new_tx, new_rx) = channel();
        enqueue(&new_tx, &new, true, (secs(1, 0.0), 1));
        drop(old_tx);
        drain(old_rx, &old, true, || {}, |_, _| {});
        assert!(!old.busy());
        assert_eq!(new.pending(), 1, "the old session must not touch the new one");
        drop(new_tx);
        drain(new_rx, &new, true, || {}, |_, _| {});
        assert_eq!(new.pending(), 0);
        assert!(!new.busy());
    }

    #[test]
    fn counter_never_underflows() {
        let gate = PriorityGate::new();
        gate.queued();
        gate.finished(3);
        assert_eq!(gate.pending(), 0);
        gate.queued();
        gate.close();
        assert!(!gate.busy());
    }

    #[test]
    fn high_priority_gate_closes_when_the_consumer_ends_early() {
        let gate = PriorityGate::new();
        let (tx, rx) = channel();
        enqueue(&tx, &gate, true, (secs(1, 0.0), 1));
        enqueue(&tx, &gate, true, (secs(20, 0.0), 2)); // too long to merge
        drop(tx);
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            drain(rx, &gate, true, || {}, |_, _| panic!("engine crashed"));
        }));
        assert!(result.is_err());
        assert!(!gate.busy(), "a crashed worker must not block the mic");
    }
}
