mod audio;
mod llm;
mod stt;

use tauri::Manager;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

/// Ask the LLM a question, with the live transcript as context.
#[tauri::command]
async fn ask_llm(prompt: String, context: String) -> Result<String, String> {
    llm::ask(&prompt, &context).await.map_err(|e| e.to_string())
}

fn toggle_overlay(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("overlay") {
        if win.is_visible().unwrap_or(false) {
            let _ = win.hide();
        } else {
            let _ = win.show();
            let _ = win.set_focus();
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Ctrl+\ shows / hides the overlay from anywhere.
    let toggle = Shortcut::new(Some(Modifiers::CONTROL), Code::Backslash);

    tauri::Builder::default()
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    if shortcut == &toggle && event.state() == ShortcutState::Pressed {
                        toggle_overlay(app);
                    }
                })
                .build(),
        )
        .setup(move |app| {
            app.global_shortcut().register(toggle)?;

            // Belt and braces: contentProtected is also set in tauri.conf.json.
            // On Windows this calls SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE),
            // so screen share / screenshots show nothing where the window is.
            if let Some(win) = app.get_webview_window("overlay") {
                win.set_content_protected(true)?;
            }

            // Placeholder pipeline: system audio -> STT -> "transcript" events.
            audio::start_loopback_capture(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![ask_llm])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
