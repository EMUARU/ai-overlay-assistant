//! Global hotkeys from the user's settings.

use overlay_core::settings::{HotkeyAction, Hotkeys};
use std::collections::HashMap;
use tauri_plugin_global_shortcut::Shortcut;

/// Parse every hotkey, reporting each one that is not a valid accelerator.
pub fn parse_all(hotkeys: &Hotkeys) -> Result<Vec<(HotkeyAction, Shortcut)>, Vec<String>> {
    let mut ok = Vec::new();
    let mut errors = Vec::new();
    for (action, combo) in hotkeys.entries() {
        match combo.parse::<Shortcut>() {
            Ok(s) => ok.push((action, s)),
            Err(e) => errors.push(format!("快捷鍵「{combo}」無法辨識：{e}")),
        }
    }
    // Two spellings of the same keys parse to the same shortcut.
    let mut ids: HashMap<u32, HotkeyAction> = HashMap::new();
    for (action, s) in &ok {
        if let Some(prev) = ids.insert(s.id(), *action) {
            errors.push(format!("快捷鍵重複：{prev:?} 與 {action:?}"));
        }
    }
    if errors.is_empty() {
        Ok(ok)
    } else {
        Err(errors)
    }
}

/// The action's name as the settings page shows it (keep in step with
/// `HOTKEY_LABELS` in src/app.ts).
pub fn label(action: HotkeyAction) -> &'static str {
    match action {
        HotkeyAction::ToggleOverlay => "顯示 / 隱藏",
        HotkeyAction::Assist => "建議回答",
        HotkeyAction::ToggleListening => "開始 / 停止聆聽",
        HotkeyAction::ToggleClickThrough => "滑鼠穿透",
        HotkeyAction::ClearSession => "清除對話並重新開始",
        HotkeyAction::MoveUp => "往上移",
        HotkeyAction::MoveDown => "往下移",
        HotkeyAction::MoveLeft => "往左移",
        HotkeyAction::MoveRight => "往右移",
        HotkeyAction::ToggleStealth => "隱身模式開 / 關",
        HotkeyAction::RestartListening => "重新開始聆聽",
    }
}

/// Register each shortcut on its own, so one combo that another program
/// already holds does not take the others down with it. Returns the
/// registered shortcut ids and, when some failed, one message naming them.
pub fn register_each<E: std::fmt::Display>(
    hotkeys: &Hotkeys,
    parsed: &[(HotkeyAction, Shortcut)],
    mut register: impl FnMut(Shortcut) -> Result<(), E>,
) -> (HashMap<u32, HotkeyAction>, Option<String>) {
    let mut map = HashMap::new();
    let mut failed = Vec::new();
    for (action, shortcut) in parsed {
        match register(*shortcut) {
            Ok(()) => {
                map.insert(shortcut.id(), *action);
            }
            Err(_) => {
                let combo = hotkeys
                    .entries()
                    .into_iter()
                    .find(|(a, _)| a == action)
                    .map(|(_, c)| c.to_string())
                    .unwrap_or_default();
                failed.push(format!("{combo}（{}）", label(*action)));
            }
        }
    }
    let warning = (!failed.is_empty()).then(|| {
        format!(
            "快捷鍵 {} 被其他程式占用，暫時不能用；其他快捷鍵正常。可以到設定 → 快捷鍵換一組，或關掉占用的程式後重開本程式。",
            failed.join("、")
        )
    });
    (map, warning)
}

#[cfg(test)]
#[allow(clippy::field_reassign_with_default)]
mod tests {
    use super::*;

    #[test]
    fn one_taken_combo_does_not_disable_the_others() {
        let hotkeys = Hotkeys::default();
        let parsed = parse_all(&hotkeys).unwrap();
        let taken: Shortcut = hotkeys.restart_listening.parse().unwrap();
        let (map, warning) = register_each(&hotkeys, &parsed, |s| {
            if s.id() == taken.id() {
                Err("already registered")
            } else {
                Ok(())
            }
        });
        assert_eq!(map.len(), parsed.len() - 1);
        assert!(!map.contains_key(&taken.id()));
        let w = warning.unwrap();
        assert!(w.contains("Ctrl+Alt+R（重新開始聆聽）"), "{w}");
        let (all, none) = register_each(&hotkeys, &parsed, |_| Ok::<(), &str>(()));
        assert_eq!(all.len(), parsed.len());
        assert!(none.is_none());
    }

    #[test]
    fn default_hotkeys_parse() {
        let parsed = parse_all(&Hotkeys::default()).unwrap();
        assert_eq!(parsed.len(), Hotkeys::default().entries().len());
    }

    #[test]
    fn invalid_hotkey_reported() {
        let mut h = Hotkeys::default();
        h.assist = "Ctrl+Banana".into();
        let errs = parse_all(&h).unwrap_err();
        assert_eq!(errs.len(), 1);
        assert!(errs[0].contains("Ctrl+Banana"));
    }

    #[test]
    fn alias_duplicates_detected() {
        let mut h = Hotkeys::default();
        h.assist = "Control+\\".into(); // same as Ctrl+Backslash
        assert!(parse_all(&h).is_err());
    }
}
