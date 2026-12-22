//! Global hotkeys from the user's settings.

use overlay_core::settings::{HotkeyAction, Hotkeys, Settings};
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
/// `HOTKEY_LABELS` in src/hotkeys.ts).
pub fn label(action: HotkeyAction) -> &'static str {
    match action {
        HotkeyAction::Assist => "回答",
        HotkeyAction::Summary => "摘要",
        HotkeyAction::Followup => "反問",
        HotkeyAction::ScrollUp => "回答往上捲",
        HotkeyAction::ScrollDown => "回答往下捲",
        HotkeyAction::PrevAnswer => "上一則回答",
        HotkeyAction::NextAnswer => "下一則回答",
        HotkeyAction::ToggleTranscript => "逐字稿展開 / 收回",
        HotkeyAction::ToggleCompact => "精簡 / 完整",
        HotkeyAction::ToggleClickThrough => "滑鼠穿透",
        HotkeyAction::ClearSession => "清除",
        HotkeyAction::MoveUp => "視窗往上移",
        HotkeyAction::MoveDown => "視窗往下移",
        HotkeyAction::MoveLeft => "視窗往左移",
        HotkeyAction::MoveRight => "視窗往右移",
        HotkeyAction::ToggleListening => "開始 / 停止聆聽",
        HotkeyAction::ToggleOverlay => "顯示 / 隱藏視窗",
        HotkeyAction::ToggleStealth => "隱身開 / 關",
        HotkeyAction::Shorter => "上一個回答改短",
        HotkeyAction::Longer => "上一個回答展開",
    }
}

/// The shortcuts to register now: "only while listening" ones only while listening.
pub fn active(
    settings: &Settings,
    parsed: &[(HotkeyAction, Shortcut)],
    listening: bool,
) -> Vec<(HotkeyAction, Shortcut)> {
    parsed
        .iter()
        .filter(|(a, _)| listening || !settings.hotkey_listening_only(*a))
        .copied()
        .collect()
}

/// Numpad keys that also run an action, on top of its own key. Keyboards
/// without a numpad lose nothing. Only keys that Shift leaves alone: with
/// NumLock on, Shift turns numpad digits into navigation keys.
const NUMPAD_KEYS: &[(HotkeyAction, &str)] = &[
    (HotkeyAction::Shorter, "Ctrl+Shift+Alt+NumpadSubtract"),
    (HotkeyAction::Longer, "Ctrl+Shift+Alt+NumpadAdd"),
];

/// The numpad keys to register along with `active`, except those the user
/// gave to some action.
pub fn numpad_extras(
    parsed: &[(HotkeyAction, Shortcut)],
    active: &[(HotkeyAction, Shortcut)],
) -> Vec<(HotkeyAction, Shortcut)> {
    NUMPAD_KEYS
        .iter()
        .filter(|(action, _)| active.iter().any(|(a, _)| a == action))
        .filter_map(|(action, combo)| Some((*action, combo.parse::<Shortcut>().ok()?)))
        .filter(|(_, s)| !parsed.iter().any(|(_, p)| p.id() == s.id()))
        .collect()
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
    fn meeting_keys_only_while_listening() {
        let settings = Settings::default();
        let parsed = parse_all(&settings.hotkeys).unwrap();
        let idle: Vec<_> = active(&settings, &parsed, false)
            .iter()
            .map(|(a, _)| *a)
            .collect();
        assert_eq!(
            idle,
            [
                HotkeyAction::ToggleListening,
                HotkeyAction::ToggleOverlay,
                HotkeyAction::ToggleStealth
            ]
        );
        assert_eq!(active(&settings, &parsed, true).len(), parsed.len());
        let mut always = settings.clone();
        always.hotkeys_listening_only.insert(HotkeyAction::Assist, false);
        assert!(active(&always, &parsed, false)
            .iter()
            .any(|(a, _)| *a == HotkeyAction::Assist));
    }

    #[test]
    fn one_taken_combo_does_not_disable_the_others() {
        let hotkeys = Hotkeys::default();
        let parsed = parse_all(&hotkeys).unwrap();
        let taken: Shortcut = hotkeys.toggle_stealth.parse().unwrap();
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
        assert!(w.contains("Ctrl+Shift+Alt+P（隱身開 / 關）"), "{w}");
        let (all, none) = register_each(&hotkeys, &parsed, |_| Ok::<(), &str>(()));
        assert_eq!(all.len(), parsed.len());
        assert!(none.is_none());
    }

    #[test]
    fn numpad_keys_follow_their_action_and_yield_to_the_user() {
        let settings = Settings::default();
        let parsed = parse_all(&settings.hotkeys).unwrap();
        let extras = |s: &Settings, listening| {
            let parsed = parse_all(&s.hotkeys).unwrap();
            let on = active(s, &parsed, listening);
            numpad_extras(&parsed, &on)
        };
        assert!(extras(&settings, false).is_empty(), "only while listening");
        let on = extras(&settings, true);
        assert_eq!(on.len(), NUMPAD_KEYS.len(), "every numpad key parses");
        assert!(on
            .iter()
            .all(|(_, s)| parsed.iter().all(|(_, p)| p.id() != s.id())));
        let mut mine = settings.clone();
        mine.hotkeys.clear_session = "Ctrl+Shift+Alt+NumpadAdd".into();
        let actions: Vec<_> = extras(&mine, true).iter().map(|(a, _)| *a).collect();
        assert_eq!(actions, [HotkeyAction::Shorter], "the user's own key wins");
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
        h.assist = "Control+Alt+Shift+KeyS".into(); // same as summary's Ctrl+Shift+Alt+S
        assert!(parse_all(&h).is_err());
    }
}
