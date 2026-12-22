//! Hide the overlay while the display is duplicated to a projector or a
//! wireless display (#70, SPEC F1.2e). Capture exclusion does not help there:
//! the second display shows the same picture as the first.

/// A display source (adapter, source id), once per display that shows it.
pub type Source = (i64, u32);

/// Two active displays show the same source: Win+P "Duplicate" or a mirrored
/// wireless display.
pub fn is_mirrored(active: &[Source]) -> bool {
    active.iter().enumerate().any(|(i, s)| active[..i].contains(s))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MirrorAction {
    None,
    Hide,
    Show,
}

/// Decides when to hide and when to bring the window back.
#[derive(Debug, Default)]
pub struct MirrorGuard {
    /// Mirrored with stealth on, at the last step.
    at_risk: bool,
    /// Hidden by the guard and not shown by the user since.
    hidden: bool,
}

impl MirrorGuard {
    /// Call regularly. Acts only on a change, so a user who shows the window
    /// again while mirrored keeps it, and one they hid themselves stays hidden.
    pub fn step(&mut self, mirrored: bool, stealth: bool, visible: bool) -> MirrorAction {
        let at_risk = mirrored && stealth;
        let started = at_risk && !self.at_risk;
        let ended = !at_risk && self.at_risk;
        self.at_risk = at_risk;
        if visible {
            self.hidden = false;
        }
        if started && visible {
            self.hidden = true;
            return MirrorAction::Hide;
        }
        if ended && std::mem::take(&mut self.hidden) {
            return MirrorAction::Show;
        }
        MirrorAction::None
    }
}

#[cfg(test)]
mod tests {
    use super::MirrorAction::{Hide, None, Show};
    use super::*;

    #[test]
    fn mirrored_when_two_displays_share_a_source() {
        assert!(!is_mirrored(&[]));
        assert!(!is_mirrored(&[(1, 0)]));
        assert!(!is_mirrored(&[(1, 0), (1, 1)])); // extended
        assert!(!is_mirrored(&[(1, 0), (2, 0)])); // two graphics cards
        assert!(is_mirrored(&[(1, 0), (1, 1), (1, 0)]));
    }

    #[test]
    fn hides_while_mirrored_and_comes_back() {
        let mut g = MirrorGuard::default();
        assert_eq!(g.step(false, true, true), None);
        assert_eq!(g.step(true, true, true), Hide);
        assert_eq!(g.step(true, true, false), None);
        assert_eq!(g.step(false, true, false), Show);
        assert_eq!(g.step(false, true, true), None);
    }

    #[test]
    fn does_nothing_without_stealth_and_ends_when_it_is_turned_off() {
        let mut g = MirrorGuard::default();
        assert_eq!(g.step(true, false, true), None);
        assert_eq!(g.step(true, true, true), Hide); // stealth on while mirrored
        assert_eq!(g.step(true, false, false), Show);
    }

    #[test]
    fn respects_what_the_user_does() {
        let mut g = MirrorGuard::default();
        // Hidden before mirroring: it stays hidden afterwards.
        assert_eq!(g.step(true, true, false), None);
        assert_eq!(g.step(false, true, false), None);
        // Shown again while mirrored: not hidden a second time…
        assert_eq!(g.step(true, true, true), Hide);
        assert_eq!(g.step(true, true, true), None);
        // …and if they hide it themselves, it is not brought back.
        assert_eq!(g.step(true, true, false), None);
        assert_eq!(g.step(false, true, false), None);
    }
}
