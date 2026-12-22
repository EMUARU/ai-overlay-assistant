//! Remember the overlay window's position and size between runs (UX §8.8),
//! and put it back only where a monitor still shows it.

use serde::{Deserialize, Serialize};
use std::path::Path;

/// A rectangle in physical pixels (x, y = top-left corner).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

impl Rect {
    fn right(&self) -> i64 {
        self.x as i64 + self.width as i64
    }
    fn bottom(&self) -> i64 {
        self.y as i64 + self.height as i64
    }
    /// Overlapping width and height with `other`.
    fn overlap(&self, other: &Rect) -> (i64, i64) {
        let w = self.right().min(other.right()) - (self.x as i64).max(other.x as i64);
        let h = self.bottom().min(other.bottom()) - (self.y as i64).max(other.y as i64);
        (w.max(0), h.max(0))
    }
}

/// Default window size in logical pixels (tauri.conf.json).
pub const DEFAULT_SIZE: (u32, u32) = (420, 560);
/// Smallest window size in logical pixels (tauri.conf.json).
pub const MIN_SIZE: (u32, u32) = (320, 360);
/// Gap from the monitor's top-left corner for the default position.
pub const MARGIN: i32 = 24;
/// How much of the title bar must be on a monitor to keep a saved position.
const VISIBLE_W: i64 = 120;
const VISIBLE_H: i64 = 32;

/// Back from compact mode (#17): the full height again, moved up when the
/// bottom would be off the screen (the one-line window often sits down there).
pub fn expand(compact: Rect, full_height: u32, work_area: &Rect) -> Rect {
    let height = full_height.min(work_area.height);
    let lowest = work_area.bottom() - height as i64;
    Rect {
        y: (compact.y as i64).min(lowest).max(work_area.y as i64) as i32,
        height,
        ..compact
    }
}

/// Default placement on a monitor's work area, scaled to physical pixels.
pub fn default_rect(work_area: &Rect, scale: f64) -> Rect {
    let px = |v: u32| (v as f64 * scale).round() as u32;
    let margin = (MARGIN as f64 * scale).round() as i32;
    Rect {
        x: work_area.x + margin,
        y: work_area.y + margin,
        width: px(DEFAULT_SIZE.0).min(work_area.width),
        height: px(DEFAULT_SIZE.1).min(work_area.height),
    }
}

/// Where to open the window: the saved rectangle if enough of its title bar
/// (top strip) is on one of the monitors' work areas, shrunk to fit that
/// monitor; otherwise the default rectangle on the primary work area (for
/// example after an external monitor was unplugged).
pub fn place(saved: Option<Rect>, work_areas: &[Rect], primary: &Rect, scale: f64) -> Rect {
    let Some(s) = saved else {
        return default_rect(primary, scale);
    };
    let min_w = (MIN_SIZE.0 as f64 * scale).round() as u32;
    let min_h = (MIN_SIZE.1 as f64 * scale).round() as u32;
    let title = Rect {
        x: s.x,
        y: s.y,
        width: s.width,
        height: VISIBLE_H as u32,
    };
    let host = work_areas.iter().find(|m| {
        let (w, h) = title.overlap(m);
        w >= VISIBLE_W.min(s.width as i64) && h >= VISIBLE_H.min(s.height as i64)
    });
    match host {
        Some(m) => {
            let width = s.width.clamp(min_w.min(m.width), m.width.max(1));
            let height = s.height.clamp(min_h.min(m.height), m.height.max(1));
            // A window shrunk to fit its monitor must also start on it.
            let fit = |pos: i32, size: u32, saved: u32, start: i32, len: u32| {
                if size < saved {
                    pos.clamp(start, start + (len - size) as i32)
                } else {
                    pos
                }
            };
            Rect {
                x: fit(s.x, width, s.width, m.x, m.width),
                y: fit(s.y, height, s.height, m.y, m.height),
                width,
                height,
            }
        }
        None => default_rect(primary, scale),
    }
}

pub fn load(path: &Path) -> Option<Rect> {
    let text = std::fs::read_to_string(path).ok()?;
    let r: Rect = serde_json::from_str(&text).ok()?;
    (r.width > 0 && r.height > 0).then_some(r)
}

/// Write atomically (temp file + rename).
pub fn save(path: &Path, rect: &Rect) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec(rect)?)?;
    std::fs::rename(tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expand_keeps_the_place_and_stays_on_the_screen() {
        let area = Rect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
        };
        let bar = |y| Rect {
            x: 50,
            y,
            width: 420,
            height: 40,
        };
        assert_eq!(
            expand(bar(100), 560, &area),
            Rect {
                height: 560,
                ..bar(100)
            }
        );
        assert_eq!(
            expand(bar(1000), 560, &area),
            Rect {
                height: 560,
                ..bar(480)
            }
        );
        // Saved on a taller screen.
        assert_eq!(
            expand(bar(1000), 2000, &area),
            Rect {
                height: 1040,
                ..bar(0)
            }
        );
    }

    const PRIMARY: Rect = Rect {
        x: 0,
        y: 0,
        width: 1920,
        height: 1040,
    };
    const RIGHT: Rect = Rect {
        x: 1920,
        y: 0,
        width: 2560,
        height: 1400,
    };

    fn r(x: i32, y: i32, width: u32, height: u32) -> Rect {
        Rect { x, y, width, height }
    }

    #[test]
    fn first_run_opens_at_the_default_place() {
        assert_eq!(place(None, &[PRIMARY], &PRIMARY, 1.0), r(24, 24, 420, 560));
        // 150 % scaling: physical pixels.
        assert_eq!(place(None, &[PRIMARY], &PRIMARY, 1.5), r(36, 36, 630, 840));
    }

    #[test]
    fn keeps_a_saved_place_that_is_still_on_screen() {
        let saved = r(2500, 300, 500, 700);
        assert_eq!(place(Some(saved), &[PRIMARY, RIGHT], &PRIMARY, 1.0), saved);
        // Partly off the right edge but the title bar is grabbable.
        let edge = r(1800, 100, 420, 560);
        assert_eq!(place(Some(edge), &[PRIMARY], &PRIMARY, 1.0), edge);
    }

    #[test]
    fn falls_back_when_the_monitor_is_gone() {
        let on_unplugged = r(2500, 300, 500, 700);
        assert_eq!(
            place(Some(on_unplugged), &[PRIMARY], &PRIMARY, 1.0),
            r(24, 24, 420, 560)
        );
        // Title bar above the screen: cannot be dragged back.
        let above = r(100, -400, 420, 560);
        assert_eq!(place(Some(above), &[PRIMARY], &PRIMARY, 1.0), r(24, 24, 420, 560));
    }

    #[test]
    fn shrinks_a_saved_size_to_the_monitor_and_keeps_the_minimum() {
        let huge = r(10, 10, 5000, 3000);
        assert_eq!(place(Some(huge), &[PRIMARY], &PRIMARY, 1.0), r(0, 0, 1920, 1040));
        // Shrunk on the right monitor: moved onto it as well.
        let wide = r(3000, 50, 4000, 800);
        assert_eq!(
            place(Some(wide), &[PRIMARY, RIGHT], &PRIMARY, 1.0),
            r(1920, 50, 2560, 800)
        );
        let tiny = r(10, 10, 50, 50);
        assert_eq!(place(Some(tiny), &[PRIMARY], &PRIMARY, 1.0), r(10, 10, 320, 360));
    }

    #[test]
    fn save_then_load_round_trip_and_bad_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("window.json");
        assert_eq!(load(&path), None);
        let rect = r(-1200, 40, 480, 600);
        save(&path, &rect).unwrap();
        assert_eq!(load(&path), Some(rect));
        std::fs::write(&path, "{oops").unwrap();
        assert_eq!(load(&path), None);
        std::fs::write(&path, r#"{"x":0,"y":0,"width":0,"height":10}"#).unwrap();
        assert_eq!(load(&path), None);
    }
}
