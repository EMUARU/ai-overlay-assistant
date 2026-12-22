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
    /// Device interface path, `\\?\DISPLAY#DEL41A8#5&2b4e0f&0&UID4353#{…}`: the
    /// display's hardware id and the connector it is on. Stays the same when
    /// Windows renumbers the devices, and differs between two of one model.
    pub path: String,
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
    /// Saved in the settings. Only the path identifies the monitor; the
    /// number and the model are there to name it while it is unplugged.
    pub fn id(&self) -> String {
        format!("{}|{}|{}", self.device, self.model, self.path)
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
    // Without a path it could not be told from another one later.
    let mut list: Vec<&Monitor> = monitors.iter().filter(|m| !m.path.is_empty()).collect();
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
    // Neither the number nor the model is enough: after re-plugging, both can
    // belong to another display. A refusal only costs one screenshot.
    let path = chosen.splitn(3, '|').nth(2).unwrap_or_default();
    monitors
        .iter()
        .position(|m| !path.is_empty() && m.path.eq_ignore_ascii_case(path))
        .ok_or_else(|| "設定裡選的螢幕沒有接上".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn monitor(n: u32, model: &str, x: i32, primary: bool) -> Monitor {
        Monitor {
            device: format!(r"\\.\DISPLAY{n}"),
            model: model.into(),
            path: format!(r"\\?\DISPLAY#{model}#UID{n}"),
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

    /// The same display after Windows gave it another number.
    fn renumbered(m: Monitor, n: u32) -> Monitor {
        Monitor {
            device: format!(r"\\.\DISPLAY{n}"),
            ..m
        }
    }

    #[test]
    fn a_renumbered_monitor_is_found() {
        let b = monitor(2, "B", 1920, false);
        let now = [monitor(1, "A", 0, true), renumbered(b.clone(), 5)];
        assert_eq!(pick(&now, &b.id(), 0, 0), Ok(1));
    }

    #[test]
    fn another_monitor_with_the_same_number_or_model_is_never_taken() {
        let missing = |now: &[Monitor], saved: &Monitor| pick(now, &saved.id(), 0, 0).is_err();
        // Two of the same model that swapped numbers: still the right one.
        let (x, y) = (monitor(2, "B", 0, true), monitor(3, "B", 1920, false));
        let swapped = [renumbered(x.clone(), 3), renumbered(y.clone(), 2)];
        assert_eq!(pick(&swapped, &x.id(), 0, 0), Ok(0));
        assert_eq!(pick(&swapped, &y.id(), 0, 0), Ok(1));
        // Only the other one is left, under the number of the chosen one.
        assert!(missing(&[renumbered(y.clone(), 2)], &x));
        // Displays without a model name.
        let (tv, dock) = (monitor(2, "", 0, false), monitor(4, "", 0, false));
        assert!(missing(&[renumbered(dock, 2)], &tv));
        // Another model under its number; unplugged.
        assert!(missing(&[renumbered(monitor(7, "C", 0, true), 2)], &x));
        assert!(missing(&[], &x));
        // No path known, on either side.
        let unknown = Monitor {
            path: String::new(),
            ..x
        };
        assert!(missing(std::slice::from_ref(&unknown), &unknown));
        assert!(options(&[unknown]).is_empty());
    }

    #[test]
    fn options_are_numbered_like_windows() {
        let o = options(&[monitor(2, "", 1920, false), monitor(1, "DELL U2720Q", 0, true)]);
        assert_eq!(o[0].label, "螢幕 1：DELL U2720Q（1920×1080，主螢幕）");
        assert_eq!(o[1].label, "螢幕 2（1920×1080）");
        assert_eq!(o[1].id, r"\\.\DISPLAY2||\\?\DISPLAY##UID2");
    }
}
