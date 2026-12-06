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

#[cfg(test)]
#[allow(clippy::field_reassign_with_default)]
mod tests {
    use super::*;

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
