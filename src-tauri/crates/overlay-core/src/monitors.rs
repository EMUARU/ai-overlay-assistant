//! Which monitor to screenshot (#24): the one the overlay is on, or one the
//! user picked in Settings. Never another one instead: that could send a
//! screen the user did not mean to share with the AI.

use crate::window_state::Rect;
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Monitor {
    /// Windows device name, `\\.\DISPLAY2`.
    pub device: String,
    /// Model name from the display, `DELL U2720Q`; empty when unknown.
    pub model: String,
    pub rect: Rect,
    pub primary: bool,
}

/// One entry of the list in Settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MonitorOption {
    pub id: String,
    pub label: String,
}

impl Monitor {
    /// Saved in the settings. Windows renumbers devices when displays are
    /// plugged in again, so the model is part of it.
    pub fn id(&self) -> String {
        format!("{}|{}", self.device, self.model)
    }

    fn number(&self) -> &str {
        let digits = self.device.trim_end_matches(|c: char| c.is_ascii_digit()).len();
        &self.device[digits..]
    }

    pub fn label(&self) -> String {
        let name = if self.model.is_empty() {
            String::new()
        } else {
            format!("：{}", self.model)
        };
        let primary = if self.primary { "，主螢幕" } else { "" };
        format!(
            "螢幕 {}{name}（{}×{}{primary}）",
            self.number(),
            self.rect.width,
            self.rect.height
        )
    }

    fn contains(&self, x: i32, y: i32) -> bool {
        let r = &self.rect;
        x >= r.x
            && y >= r.y
            && (x as i64) < r.x as i64 + r.width as i64
            && (y as i64) < r.y as i64 + r.height as i64
    }
}

pub fn options(monitors: &[Monitor]) -> Vec<MonitorOption> {
    let mut list: Vec<&Monitor> = monitors.iter().collect();
    list.sort_by_key(|m| m.number().parse::<u32>().unwrap_or(u32::MAX));
    list.iter()
        .map(|m| MonitorOption {
            id: m.id(),
            label: m.label(),
        })
        .collect()
}

/// Index of the monitor to capture. `chosen` empty = the one that contains
/// (x, y), or the primary one when the point is off every screen.
pub fn pick(monitors: &[Monitor], chosen: &str, x: i32, y: i32) -> Result<usize, String> {
    if chosen.is_empty() {
        return monitors
            .iter()
            .position(|m| m.contains(x, y))
            .or_else(|| monitors.iter().position(|m| m.primary))
            .or(if monitors.is_empty() { None } else { Some(0) })
            .ok_or_else(|| "找不到螢幕".into());
    }
    if let Some(i) = monitors.iter().position(|m| m.id() == chosen) {
        return Ok(i);
    }
    // Same model under another number, as long as there is only one of it.
    let model = chosen.split_once('|').map_or("", |(_, m)| m);
    let mut same = monitors
        .iter()
        .enumerate()
        .filter(|(_, m)| !model.is_empty() && m.model == model);
    match (same.next(), same.next()) {
        (Some((i, _)), None) => Ok(i),
        _ => Err("設定裡選的螢幕沒有接上".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn monitor(n: u32, model: &str, x: i32, primary: bool) -> Monitor {
        Monitor {
            device: format!(r"\\.\DISPLAY{n}"),
            model: model.into(),
            rect: Rect {
                x,
                y: 0,
                width: 1920,
                height: 1080,
            },
            primary,
        }
    }

    #[test]
    fn default_is_the_monitor_under_the_overlay() {
        let m = [monitor(1, "A", 0, true), monitor(2, "B", -1920, false)];
        assert_eq!(pick(&m, "", 100, 100), Ok(0));
        assert_eq!(pick(&m, "", -1, 100), Ok(1));
        assert_eq!(
            pick(&m, "", 1920, 100),
            Ok(0),
            "off every screen: the primary one"
        );
        assert!(pick(&[], "", 0, 0).is_err());
    }

    #[test]
    fn a_chosen_monitor_is_used_wherever_the_overlay_is() {
        let m = [monitor(1, "A", 0, true), monitor(2, "B", 1920, false)];
        assert_eq!(pick(&m, &m[1].id(), 100, 100), Ok(1));
    }

    #[test]
    fn renumbered_is_found_by_model_but_never_guessed() {
        let saved = monitor(2, "B", 0, false).id();
        assert_eq!(
            pick(
                &[monitor(1, "A", 0, true), monitor(5, "B", 1920, false)],
                &saved,
                0,
                0
            ),
            Ok(1)
        );
        // The number now belongs to another display.
        assert!(pick(
            &[monitor(1, "A", 0, true), monitor(2, "C", 1920, false)],
            &saved,
            0,
            0
        )
        .is_err());
        // Two of the same model: which one is unknown.
        assert!(pick(
            &[monitor(3, "B", 0, true), monitor(4, "B", 1920, false)],
            &saved,
            0,
            0
        )
        .is_err());
        // Unplugged, and displays without a model name do not match each other.
        assert!(pick(&[monitor(1, "A", 0, true)], &saved, 0, 0).is_err());
        assert!(pick(&[monitor(1, "", 0, true)], &monitor(2, "", 0, false).id(), 0, 0).is_err());
    }

    #[test]
    fn options_are_numbered_like_windows() {
        let o = options(&[monitor(2, "", 1920, false), monitor(1, "DELL U2720Q", 0, true)]);
        assert_eq!(o[0].label, "螢幕 1：DELL U2720Q（1920×1080，主螢幕）");
        assert_eq!(o[1].label, "螢幕 2（1920×1080）");
        assert_eq!(o[1].id, r"\\.\DISPLAY2|");
    }
}
