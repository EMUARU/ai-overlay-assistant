mod audio;
mod hotkeys;
mod listening;
mod logging;
mod mirror;
mod recovery;
mod screen;
mod secrets;
mod smoke;
mod smoke_popups;
mod smoke_recovery;
mod soak;

use overlay_core::models;
use overlay_core::settings::{self, HotkeyAction, Settings, WhisperModel};
use overlay_core::vision::EncodedImage;
use overlay_core::window_state;
use secrets::{SecretName, SecretSource};
use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::menu::{CheckMenuItem, Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, State, WebviewWindow};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tracing::{error, info, warn};

const WINDOW: &str = "overlay";
const MOVE_STEP: i32 = 60;

pub struct AppState {
    log: logging::Log,
    recovery: recovery::Shared,
    /// Questions to practise again (#79), encrypted.
    practice: overlay_core::sealed_file::SealedFile,
    settings: Mutex<Settings>,
    settings_path: PathBuf,
    /// Last window position and size (window_state, UX §8.8).
    window_path: PathBuf,
    /// Bumped on every move / resize; a save runs once it stays put.
    window_moves: Arc<std::sync::atomic::AtomicU64>,
    models_dir: PathBuf,
    knowledge: Arc<overlay_core::knowledge_search::KnowledgeBase>,
    answers: overlay_core::answer_bank::AnswerBank,
    /// Shortcut id -> action, for the global shortcut handler.
    shortcuts: Mutex<HashMap<u32, HotkeyAction>>,
    session: Mutex<Option<listening::Session>>,
    /// Whether `session` is set, changed under its lock. For the main thread:
    /// the lock itself is held for seconds while a Whisper model loads.
    listening: AtomicBool,
    /// Meter-only capture of the setup wizard's device step.
    meter: Mutex<Vec<audio::CaptureHandle>>,
    whisper_cache: listening::WhisperCache,
    /// Live gain / sensitivity, kept in step with the settings.
    tunings: listening::Tunings,
    click_through: AtomicBool,
    /// A mock interview is open: the hotkey too starts the microphone alone (#19).
    mic_only: AtomicBool,
    /// Full window height in logical pixels while in compact mode (#17).
    full_height: Mutex<Option<f64>>,
    download_cancel: Arc<AtomicBool>,
    downloading: AtomicBool,
    pub(crate) frontend_ready: AtomicBool,
    /// Hotkeys another program holds (they are skipped), for the UI.
    hotkey_warning: Mutex<Option<String>>,
    /// All global hotkeys are off while a hotkey field in Settings is being
    /// recorded, so pressing a combo records it instead of running it.
    hotkeys_suspended: AtomicBool,
    /// Set when the settings file was corrupt and moved aside at startup.
    settings_backup: Mutex<Option<PathBuf>>,
    /// Default hotkeys moved to a newer scheme at this start (shown once).
    hotkeys_migrated: bool,
    /// Tray menu checkbox mirroring the stealth setting.
    stealth_item: Mutex<Option<CheckMenuItem<tauri::Wry>>>,
}

/// Write the settings file, once nothing in the old one can be lost (#28).
fn store_settings(path: &std::path::Path, settings: &Settings) -> Result<(), String> {
    let login = overlay_core::net::parse_proxy(&settings.proxy)
        .ok()
        .flatten()
        .is_some_and(|p| p.credentials.is_some());
    secrets::settle_proxy(login)?;
    settings::save(path, settings).map_err(|e| e.to_string())
}

/// The proxy with its stored password.
pub(crate) fn proxy_config(settings: &Settings) -> Result<Option<overlay_core::net::ProxyConfig>, String> {
    overlay_core::net::proxy_with_password(&settings.proxy, secrets::get(SecretName::Proxy).as_deref())
}

fn overlay(app: &AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window(WINDOW)
        .ok_or_else(|| "找不到浮動視窗".to_string())
}

// ---- window behaviour --------------------------------------------------------

/// Mark the overlay as a tool window so it is not listed in Alt+Tab or
/// Win+Tab (skipTaskbar alone only removes the taskbar button).
///
/// Setting the style once is not enough: the windowing library rewrites the
/// extended style from its own flags whenever the window is shown or its
/// click-through state changes. A window subclass therefore enforces the
/// style on every `WM_STYLECHANGING`, whoever makes the change.
#[cfg(windows)]
fn hide_from_task_switcher(win: &WebviewWindow) {
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE, STYLESTRUCT, WM_STYLECHANGING, WS_EX_APPWINDOW,
        WS_EX_TOOLWINDOW,
    };

    unsafe extern "system" fn keep_tool_window(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _id: usize,
        _data: usize,
    ) -> LRESULT {
        if msg == WM_STYLECHANGING && wparam as i32 == GWL_EXSTYLE && lparam != 0 {
            // SAFETY: for WM_STYLECHANGING, lparam points to a STYLESTRUCT
            // that the system lets us modify before the change applies.
            let ss = unsafe { &mut *(lparam as *mut STYLESTRUCT) };
            ss.styleNew = (ss.styleNew | WS_EX_TOOLWINDOW) & !WS_EX_APPWINDOW;
        }
        // SAFETY: forwarding the message unchanged to the next handler.
        unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
    }

    if let Ok(hwnd) = win.hwnd() {
        let hwnd = hwnd.0 as HWND;
        // SAFETY: hwnd is our own live window and this runs on the thread
        // that created it (Tauri's setup hook runs on the main thread).
        unsafe {
            SetWindowSubclass(hwnd, Some(keep_tool_window), 1, 0);
            let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let style = (style | WS_EX_TOOLWINDOW as isize) & !(WS_EX_APPWINDOW as isize);
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, style);
        }
    }
}

#[cfg(not(windows))]
fn hide_from_task_switcher(_win: &WebviewWindow) {}

#[cfg(windows)]
pub(crate) fn is_tool_window(win: &WebviewWindow) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetWindowLongPtrW, GWL_EXSTYLE, WS_EX_TOOLWINDOW};
    win.hwnd()
        // SAFETY: hwnd is our own live window.
        .map(|h| unsafe { GetWindowLongPtrW(h.0 as _, GWL_EXSTYLE) } & WS_EX_TOOLWINDOW as isize != 0)
        .unwrap_or(false)
}

#[cfg(not(windows))]
pub(crate) fn is_tool_window(_win: &WebviewWindow) -> bool {
    false
}

fn stealth_enabled(app: &AppHandle) -> bool {
    app.state::<AppState>()
        .settings
        .lock()
        .map(|s| s.stealth)
        .unwrap_or(true)
}

/// Stealth mode = capture exclusion (SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)).
fn apply_stealth(app: &AppHandle, enabled: bool) {
    if let Ok(win) = overlay(app) {
        let _ = win.set_content_protected(enabled);
    }
    if let Ok(item) = app.state::<AppState>().stealth_item.lock() {
        if let Some(item) = item.as_ref() {
            let _ = item.set_checked(enabled);
        }
    }
    refresh_tray(app);
}

/// The taskbar is not part of our window, so a shared screen shows the tray
/// icon: hide it in stealth mode (#70). It stays when the show / hide hotkey is
/// not registered (taken by another program), or a hidden window could never
/// be brought back.
fn refresh_tray(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.hotkeys_suspended.load(Ordering::SeqCst) {
        return; // only while a hotkey is being recorded: keep it as it is
    }
    let hide = state
        .settings
        .lock()
        .map(|s| s.stealth && s.hide_tray_in_stealth)
        .unwrap_or(false);
    let can_reopen = state
        .shortcuts
        .lock()
        .map(|m| m.values().any(|a| *a == HotkeyAction::ToggleOverlay))
        .unwrap_or(false);
    if let Some(tray) = app.tray_by_id("main") {
        let _ = tray.set_visible(!(hide && can_reopen));
    }
}

/// Flip stealth mode, persist it and tell the UI.
fn toggle_stealth(app: &AppHandle) {
    let state = app.state::<AppState>();
    let next = match state.settings.lock() {
        Ok(s) => Settings {
            stealth: !s.stealth,
            ..s.clone()
        },
        Err(_) => return,
    };
    // Applies even when it cannot be saved: hiding must never wait for a file.
    if let Err(e) = store_settings(&state.settings_path, &next) {
        let _ = app.emit("app-error", e);
    }
    if let Ok(mut s) = state.settings.lock() {
        *s = next.clone();
    }
    apply_stealth(app, next.stealth);
    let _ = app.emit("settings-changed", next);
}

fn show_overlay(app: &AppHandle, focus: bool) {
    if let Ok(win) = overlay(app) {
        let _ = win.show();
        // Re-assert the capture setting every time the window is shown.
        let _ = win.set_content_protected(stealth_enabled(app));
        if focus {
            let _ = win.set_focus();
        }
    }
}

fn toggle_overlay(app: &AppHandle) {
    if let Ok(win) = overlay(app) {
        if win.is_visible().unwrap_or(false) {
            let _ = win.hide();
        } else {
            show_overlay(app, true);
        }
    }
}

fn move_overlay(app: &AppHandle, dx: i32, dy: i32) {
    if let Ok(win) = overlay(app) {
        if let Ok(pos) = win.outer_position() {
            let _ = win.set_position(PhysicalPosition::new(pos.x + dx, pos.y + dy));
        }
    }
}

fn monitor_rect(r: &tauri::PhysicalRect<i32, u32>) -> window_state::Rect {
    window_state::Rect {
        x: r.position.x,
        y: r.position.y,
        width: r.size.width,
        height: r.size.height,
    }
}

/// Open where the window was last time, if a monitor still shows it.
fn restore_window_placement(app: &AppHandle, win: &WebviewWindow) {
    let saved = window_state::load(&app.state::<AppState>().window_path);
    place_window(win, saved);
}

fn place_window(win: &WebviewWindow, saved: Option<window_state::Rect>) {
    let Ok(Some(primary)) = win.primary_monitor() else {
        return;
    };
    let areas: Vec<window_state::Rect> = win
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| monitor_rect(m.work_area()))
        .collect();
    let rect = window_state::place(
        saved,
        &areas,
        &monitor_rect(primary.work_area()),
        primary.scale_factor(),
    );
    // Position first: moving onto a monitor with another DPI rescales the
    // window, which would undo a size set before the move.
    let _ = win.set_position(PhysicalPosition::new(rect.x, rect.y));
    let _ = win.set_size(PhysicalSize::new(rect.width, rect.height));
}

/// Save once the window has stayed put for 500 ms (trailing debounce, so the
/// final position of a drag is the one saved).
fn schedule_window_save(app: &AppHandle) {
    let moves = app.state::<AppState>().window_moves.clone();
    let mine = moves.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(500));
        if moves.load(Ordering::SeqCst) == mine {
            save_window_placement(&app);
        }
    });
}

/// Save the current position and size (not while maximized or minimized).
fn save_window_placement(app: &AppHandle) {
    let state = app.state::<AppState>();
    let Ok(win) = overlay(app) else { return };
    if win.is_maximized().unwrap_or(false) || win.is_minimized().unwrap_or(false) {
        return;
    }
    if let (Ok(pos), Ok(size)) = (win.outer_position(), win.outer_size()) {
        let rect = window_state::Rect {
            x: pos.x,
            y: pos.y,
            width: size.width,
            // Compact mode is a setting of its own: remember the full height.
            height: match (state.full_height.lock().ok().and_then(|h| *h), win.scale_factor()) {
                (Some(h), Ok(scale)) => (h * scale).round() as u32,
                _ => size.height,
            },
        };
        let _ = window_state::save(&state.window_path, &rect);
    }
}

/// Compact mode (#17): `Some(height)` in logical pixels makes the window that
/// low, `None` gives back the height it had before.
fn apply_compact(app: &AppHandle, height: Option<f64>) -> Result<(), String> {
    let win = overlay(app)?;
    let err = |e: tauri::Error| e.to_string();
    let scale = win.scale_factor().map_err(err)?;
    let size = win.outer_size().map_err(err)?;
    let min_width = window_state::MIN_SIZE.0 as f64;
    let state = app.state::<AppState>();
    let mut full = state.full_height.lock().map_err(|_| "狀態鎖定失敗")?;
    if let Some(height) = height {
        if !height.is_finite() || height <= 0.0 {
            return Err("視窗高度無效".into());
        }
        if full.is_none() {
            *full = Some(size.height as f64 / scale);
        }
        drop(full); // resizing runs the window's event handlers
        win.set_min_size(Some(LogicalSize::new(min_width, height)))
            .map_err(err)?;
        return win
            .set_size(PhysicalSize::new(size.width, (height * scale).round() as u32))
            .map_err(err);
    }
    let Some(full_height) = *full else {
        return Ok(());
    };
    drop(full);
    let pos = win.outer_position().map_err(err)?;
    let compact = window_state::Rect {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
    };
    let rect = match win.current_monitor() {
        Ok(Some(m)) => window_state::expand(
            compact,
            (full_height * scale).round() as u32,
            &monitor_rect(m.work_area()),
        ),
        _ => window_state::Rect {
            height: (full_height * scale).round() as u32,
            ..compact
        },
    };
    win.set_position(PhysicalPosition::new(rect.x, rect.y))
        .map_err(err)?;
    win.set_size(PhysicalSize::new(rect.width, rect.height))
        .map_err(err)?;
    win.set_min_size(Some(LogicalSize::new(min_width, window_state::MIN_SIZE.1 as f64)))
        .map_err(err)?;
    // Last: a save in between still writes the full height.
    *state.full_height.lock().map_err(|_| "狀態鎖定失敗")? = None;
    Ok(())
}

#[tauri::command]
fn set_compact(app: AppHandle, height: Option<f64>) -> Result<(), String> {
    apply_compact(&app, height)
}

fn apply_click_through(app: &AppHandle, enabled: bool) -> Result<(), String> {
    let win = overlay(app)?;
    win.set_ignore_cursor_events(enabled).map_err(|e| e.to_string())?;
    app.state::<AppState>()
        .click_through
        .store(enabled, Ordering::SeqCst);
    let _ = app.emit("click-through", enabled);
    Ok(())
}

// ---- listening -----------------------------------------------------------------

/// `mic_only`: hear the user and nobody else, whatever the settings say (#19).
/// `fresh`: recognition got stuck (#75). The stuck worker may hold the cached
/// Whisper engine for good, so a new one is loaded.
fn start_listening_inner(app: &AppHandle, mic_only: bool, fresh: bool) -> Result<(), String> {
    let state = app.state::<AppState>();
    let mut session = state.session.lock().map_err(|_| "狀態鎖定失敗")?;
    if session.is_some() {
        return Ok(());
    }
    // A wizard meter test holds the same devices: listening replaces it.
    stop_level_test_inner(&state);
    let settings = state.settings.lock().map_err(|_| "狀態鎖定失敗")?.clone();
    // Loading a Whisper model can take seconds: tell the UI now, so the
    // status line counts the wait (also for hotkey starts, #42).
    let _ = app.emit("listening-starting", ());
    if fresh {
        warn!("sound but no transcript: starting with a new engine");
        if let Ok(mut cache) = state.whisper_cache.lock() {
            *cache = None;
        }
    }
    match listening::start(
        app,
        &settings,
        &state.models_dir,
        &state.whisper_cache,
        &state.tunings,
        mic_only,
    ) {
        Ok(s) => {
            *session = Some(s);
            state.listening.store(true, Ordering::SeqCst);
        }
        Err(e) => {
            error!("listening did not start: {e}");
            let _ = app.emit("listening", false);
            return Err(e);
        }
    }
    drop(session);
    listening_changed(app);
    Ok(())
}

/// Bring the hotkeys (meeting ones exist only while listening, UX §9.2a) and
/// the UI in step with the listening state. Both read the state on the main
/// thread, so when a start and a stop overlap, the last one to run is right.
fn listening_changed(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let state = handle.state::<AppState>();
        let on = state.listening.load(Ordering::SeqCst);
        // Meeting keys are registered only now: a taken one is reported now (F2.6).
        if let (Ok(Some(warning)), true) = (refresh_hotkeys(&handle), on) {
            let _ = handle.emit("app-error", warning);
        }
        // Its hotkey is gone, so click-through must not stay on (UX §9.2a).
        if !on && state.click_through.load(Ordering::SeqCst) {
            let _ = apply_click_through(&handle, false);
        }
        let _ = handle.emit("listening", on);
    });
}

fn stop_listening_inner(app: &AppHandle) {
    let state = app.state::<AppState>();
    let old = state.session.lock().ok().and_then(|mut s| {
        state.listening.store(false, Ordering::SeqCst);
        s.take()
    });
    if old.is_some() {
        info!("listening stopped");
        // Dropping joins the capture threads; engines finish asynchronously.
        drop(old);
        listening_changed(app);
    }
}

fn stop_level_test_inner(state: &AppState) {
    let old = state
        .meter
        .lock()
        .map(|mut m| std::mem::take(&mut *m))
        .unwrap_or_default();
    // Dropping joins the capture threads.
    drop(old);
}

/// Setup wizard: show level meters for these devices without transcribing.
/// Does nothing while listening (the session already reports levels; the
/// wizard says so instead of showing them).
#[tauri::command]
async fn start_level_test(
    app: AppHandle,
    output_device: String,
    input_device: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        // Held while the devices open, so listening cannot start in between
        // (start_listening_inner takes this lock first, then `meter`).
        let session = state.session.lock().map_err(|_| "狀態鎖定失敗")?;
        if session.is_some() {
            return Ok(());
        }
        stop_level_test_inner(&state);
        let captures = listening::start_meter(&app, &output_device, input_device.as_deref(), &state.tunings)?;
        *state.meter.lock().map_err(|_| "狀態鎖定失敗")? = captures;
        drop(session);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn stop_level_test(app: AppHandle) {
    let _ =
        tauri::async_runtime::spawn_blocking(move || stop_level_test_inner(&app.state::<AppState>())).await;
}

/// Name of the GPU local Whisper would use, for the wizard's model suggestion
/// (small with a GPU, base without). None in builds without GPU support.
#[tauri::command]
async fn detect_gpu() -> Option<String> {
    tauri::async_runtime::spawn_blocking(gpu_name)
        .await
        .ok()
        .flatten()
}

fn gpu_name() -> Option<String> {
    #[cfg(feature = "vulkan")]
    {
        overlay_core::whisper::first_gpu()
    }
    #[cfg(not(feature = "vulkan"))]
    {
        None
    }
}

/// Text of a resume / job description the user picked in Settings (#16).
/// The file's bytes come as the raw request body (no JSON number array), the
/// extension in the `x-file-ext` header. Parsed here; nothing leaves the machine.
#[tauri::command]
async fn extract_document(
    request: tauri::ipc::Request<'_>,
) -> Result<overlay_core::document::Extracted, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("檔案沒有傳過來".into());
    };
    let ext = request
        .headers()
        .get("x-file-ext")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        overlay_core::document::extract(&format!("file{ext}"), &bytes)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

/// Files of the personal knowledge base (#51), by name.
#[tauri::command]
async fn knowledge_list(state: State<'_, AppState>) -> Result<Vec<overlay_core::knowledge::DocInfo>, String> {
    let knowledge = state.knowledge.clone();
    tauri::async_runtime::spawn_blocking(move || knowledge.list())
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// Adds a file to the knowledge base: raw bytes as in [`extract_document`],
/// the name URI-encoded in `x-file-name` (headers are ASCII only).
#[tauri::command]
async fn knowledge_add(
    request: tauri::ipc::Request<'_>,
    state: State<'_, AppState>,
) -> Result<overlay_core::knowledge::DocInfo, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("檔案沒有傳過來".into());
    };
    let name = request
        .headers()
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .map(overlay_core::net::percent_decode)
        .unwrap_or_default();
    let bytes = bytes.clone();
    let knowledge = state.knowledge.clone();
    tauri::async_runtime::spawn_blocking(move || knowledge.add(&name, &bytes))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// Passages that fit a question, picked on this computer (#52).
#[tauri::command]
async fn knowledge_search(
    question: String,
    state: State<'_, AppState>,
) -> Result<Vec<overlay_core::knowledge_search::Snippet>, String> {
    let knowledge = state.knowledge.clone();
    tauri::async_runtime::spawn_blocking(move || knowledge.search(&question))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn knowledge_remove(id: String, state: State<'_, AppState>) -> Result<(), String> {
    state.knowledge.remove(&id).map_err(|e| e.to_string())
}

/// The user's own answers (#114), newest first.
#[tauri::command]
fn answers_list(state: State<'_, AppState>) -> Result<Vec<overlay_core::answer_bank::OwnAnswer>, String> {
    state.answers.list().map_err(|e| e.to_string())
}

/// Adds an answer, or changes the one with the id `edited`.
#[tauri::command]
fn answers_save(
    edited: Option<String>,
    question: String,
    answer: String,
    state: State<'_, AppState>,
) -> Result<overlay_core::answer_bank::Saved, String> {
    state
        .answers
        .save(edited.as_deref(), &question, &answer)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn answers_remove(id: String, state: State<'_, AppState>) -> Result<(), String> {
    state.answers.remove(&id).map_err(|e| e.to_string())
}

/// Own answers to questions of the same kind, picked on this computer.
#[tauri::command]
fn answers_search(
    question: String,
    state: State<'_, AppState>,
) -> Result<Vec<overlay_core::answer_bank::OwnAnswer>, String> {
    state.answers.search(&question).map_err(|e| e.to_string())
}

/// Questions to practise again (#79), as the page wrote them. A damaged file
/// is nothing to keep: the next report fills the list again.
#[tauri::command]
fn practice_load(state: State<'_, AppState>) -> Result<Option<String>, String> {
    use overlay_core::sealed_file::Content;
    match state.practice.read().map_err(|e| e.to_string())? {
        Content::Text(text) => Ok(Some(text)),
        Content::Nothing => Ok(None),
        Content::Damaged => {
            tracing::warn!("the list of questions to practise can't be read");
            Ok(None)
        }
    }
}

/// Empty = nothing left to practise, so the file goes too.
#[tauri::command]
fn practice_save(content: String, state: State<'_, AppState>) -> Result<(), String> {
    if content.is_empty() {
        return state.practice.delete().map_err(|e| e.to_string());
    }
    state.practice.save(&content)
}

/// Runs on the main thread, so it must not wait for the `session` lock while
/// a model loads (#83).
fn toggle_listening(app: &AppHandle) {
    if app.state::<AppState>().listening.load(Ordering::SeqCst) {
        stop_listening_inner(app);
    } else {
        // Pressed again while loading: this start waits for the first one and
        // then has nothing to do. The UI already says the model is loading.
        // Starting can take seconds (loading a Whisper model): keep it off the
        // UI thread, which runs the hotkey handler.
        let app = app.clone();
        std::thread::spawn(move || {
            let mic_only = app.state::<AppState>().mic_only.load(Ordering::SeqCst);
            if let Err(e) = start_listening_inner(&app, mic_only, false) {
                show_overlay(&app, false);
                let _ = app.emit("app-error", e);
            }
        });
    }
}

// ---- hotkeys -------------------------------------------------------------------

fn on_hotkey(app: &AppHandle, action: HotkeyAction) {
    match action {
        HotkeyAction::ToggleOverlay => toggle_overlay(app),
        HotkeyAction::Assist
        | HotkeyAction::Summary
        | HotkeyAction::Followup
        | HotkeyAction::Shorter
        | HotkeyAction::Longer => {
            show_overlay(app, false);
            let _ = app.emit("hotkey", action);
        }
        // Handled by the UI, which works without focus (UX §9.2a).
        HotkeyAction::ClearSession
        | HotkeyAction::ScrollUp
        | HotkeyAction::ScrollDown
        | HotkeyAction::PrevAnswer
        | HotkeyAction::NextAnswer
        | HotkeyAction::ToggleTranscript
        | HotkeyAction::ToggleCompact => {
            let _ = app.emit("hotkey", action);
        }
        HotkeyAction::ToggleListening => toggle_listening(app),
        HotkeyAction::ToggleClickThrough => {
            let now = app.state::<AppState>().click_through.load(Ordering::SeqCst);
            let _ = apply_click_through(app, !now);
        }
        HotkeyAction::MoveUp => move_overlay(app, 0, -MOVE_STEP),
        HotkeyAction::MoveDown => move_overlay(app, 0, MOVE_STEP),
        HotkeyAction::MoveLeft => move_overlay(app, -MOVE_STEP, 0),
        HotkeyAction::MoveRight => move_overlay(app, MOVE_STEP, 0),
        HotkeyAction::ToggleStealth => toggle_stealth(app),
    }
}

/// Register the hotkeys for the current settings (see `register_hotkeys`).
/// Main thread only.
fn refresh_hotkeys(app: &AppHandle) -> Result<Option<String>, String> {
    let settings = app
        .state::<AppState>()
        .settings
        .lock()
        .map_err(|_| "狀態鎖定失敗")?
        .clone();
    register_hotkeys(app, &settings)
}

/// Main thread only (sync commands, the hotkey handler and the tray run
/// there; from other threads use `run_on_main_thread`). That is what keeps
/// read state -> unregister -> register from interleaving. Do not add a lock
/// instead: off the main thread the global-shortcut plugin blocks until the
/// main thread has run each call, so a lock held across it can freeze the app.
///
/// Register the hotkeys for the current state: "only while listening" keys
/// only while listening (UX §9.2a), so other programs get them back.
/// Err only when they don't parse; a combo another program holds is skipped
/// (the rest still work) and reported in the Ok value.
fn register_hotkeys(app: &AppHandle, settings: &Settings) -> Result<Option<String>, String> {
    let parsed = hotkeys::parse_all(&settings.hotkeys).map_err(|e| e.join("；"))?;
    let state = app.state::<AppState>();
    let active = if state.hotkeys_suspended.load(Ordering::SeqCst) {
        Vec::new()
    } else {
        hotkeys::active(settings, &parsed, state.listening.load(Ordering::SeqCst))
    };
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    let (mut map, warning) = hotkeys::register_each(&settings.hotkeys, &active, |s| gs.register(s));
    // Extras: when one is taken, the action's own key still works, so say nothing.
    for (action, shortcut) in hotkeys::numpad_extras(&parsed, &active) {
        if gs.register(shortcut).is_ok() {
            map.insert(shortcut.id(), action);
        }
    }
    *state.shortcuts.lock().map_err(|_| "狀態鎖定失敗")? = map;
    *state.hotkey_warning.lock().map_err(|_| "狀態鎖定失敗")? = warning.clone();
    refresh_tray(app);
    Ok(warning)
}

// ---- commands ------------------------------------------------------------------

/// Settings: a hotkey field got (true) or lost (false) focus. While true no
/// global hotkey is registered, so the field receives the keys (#65 review:
/// recording Ctrl+Shift+Alt+… while listening ran the action instead).
#[tauri::command]
fn set_hotkeys_suspended(app: AppHandle, state: State<AppState>, suspended: bool) -> Result<(), String> {
    if state.hotkeys_suspended.swap(suspended, Ordering::SeqCst) == suspended {
        return Ok(());
    }
    refresh_hotkeys(&app).map(|_| ())
}

#[tauri::command]
fn get_settings(state: State<AppState>) -> Result<Settings, String> {
    Ok(state.settings.lock().map_err(|_| "狀態鎖定失敗")?.clone())
}

#[tauri::command]
/// Ok carries a warning when some new hotkeys are held by another program.
fn save_settings(
    app: AppHandle,
    state: State<AppState>,
    settings: Settings,
) -> Result<Option<String>, String> {
    settings.validate().map_err(|e| e.join("；"))?;
    hotkeys::parse_all(&settings.hotkeys).map_err(|e| e.join("；"))?;
    let old = state.settings.lock().map_err(|_| "狀態鎖定失敗")?.clone();
    store_settings(&state.settings_path, &settings)?;
    *state.settings.lock().map_err(|_| "狀態鎖定失敗")? = settings.clone();
    // Parsing was checked above, so only a taken combo can be reported. The UI
    // shows it from the return value (an event would be cleared by the form).
    let warning =
        if old.hotkeys != settings.hotkeys || old.hotkeys_listening_only != settings.hotkeys_listening_only {
            refresh_hotkeys(&app).ok().flatten()
        } else {
            None
        };
    // Gain and sensitivity apply at once, also to a running session.
    state.tunings.apply(&settings);
    state.log.set_level(&settings.log_level);
    if old.stealth != settings.stealth {
        apply_stealth(&app, settings.stealth);
    } else if old.hide_tray_in_stealth != settings.hide_tray_in_stealth {
        refresh_tray(&app);
    }
    let _ = app.emit("settings-changed", settings);
    Ok(warning)
}

#[derive(Serialize)]
struct SecretStatus {
    anthropic: SecretSource,
    deepgram: SecretSource,
    proxy: SecretSource,
}

#[tauri::command]
fn secret_status() -> SecretStatus {
    SecretStatus {
        anthropic: secrets::source(SecretName::Anthropic),
        deepgram: secrets::source(SecretName::Deepgram),
        proxy: secrets::source(SecretName::Proxy),
    }
}

#[tauri::command]
fn set_secret(name: SecretName, value: String) -> Result<SecretStatus, String> {
    secrets::set(name, &value)?;
    Ok(secret_status())
}

/// The frontend calls Claude directly with the official SDK, so it needs the key.
#[tauri::command]
fn get_anthropic_key() -> Option<String> {
    secrets::get(SecretName::Anthropic)
}

#[tauri::command]
async fn capture_screen(app: AppHandle) -> Result<EncodedImage, String> {
    let win = overlay(&app)?;
    let pos = win.outer_position().map_err(|e| e.to_string())?;
    let size = win.outer_size().map_err(|e| e.to_string())?;
    let (cx, cy) = (pos.x + size.width as i32 / 2, pos.y + size.height as i32 / 2);
    let chosen = get_settings(app.state())?.capture_monitor;
    tauri::async_runtime::spawn_blocking(move || screen::capture(&chosen, cx, cy))
        .await
        .map_err(|e| e.to_string())?
}

/// Monitors to choose from in Settings (#24).
#[tauri::command]
async fn monitors() -> Result<Vec<overlay_core::monitors::MonitorOption>, String> {
    tauri::async_runtime::spawn_blocking(screen::list)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn audio_devices() -> audio::DeviceList {
    tauri::async_runtime::spawn_blocking(audio::list_devices)
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn start_listening(app: AppHandle, mic_only: Option<bool>, fresh: Option<bool>) -> Result<(), String> {
    let mic_only = mic_only.unwrap_or(false);
    app.state::<AppState>().mic_only.store(mic_only, Ordering::SeqCst);
    // Loading a Whisper model can take seconds; do not block the UI thread.
    tauri::async_runtime::spawn_blocking(move || {
        start_listening_inner(&app, mic_only, fresh.unwrap_or(false))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Off the main thread: during a start this waits until the model has loaded (#83).
#[tauri::command]
async fn stop_listening(app: AppHandle) {
    app.state::<AppState>().mic_only.store(false, Ordering::SeqCst);
    let _ = tauri::async_runtime::spawn_blocking(move || stop_listening_inner(&app)).await;
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UiState {
    listening: bool,
    click_through: bool,
    settings_backup: Option<String>,
    hotkey_warning: Option<String>,
    hotkeys_migrated: bool,
    /// The proxy password of an older settings file could not be stored (#28).
    proxy_password_unsaved: bool,
}

#[tauri::command]
fn ui_state(state: State<AppState>) -> UiState {
    UiState {
        listening: state.listening.load(Ordering::SeqCst),
        click_through: state.click_through.load(Ordering::SeqCst),
        settings_backup: state
            .settings_backup
            .lock()
            .ok()
            .and_then(|b| b.as_ref().map(|p| p.display().to_string())),
        hotkey_warning: state.hotkey_warning.lock().ok().and_then(|w| w.clone()),
        hotkeys_migrated: state.hotkeys_migrated,
        proxy_password_unsaved: secrets::proxy_pending(),
    }
}

#[tauri::command]
fn set_click_through(app: AppHandle, enabled: bool) -> Result<(), String> {
    apply_click_through(&app, enabled)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ModelStatus {
    #[serde(flatten)]
    info: models::ModelInfo,
    installed: bool,
}

#[tauri::command]
fn whisper_models(state: State<AppState>) -> Vec<ModelStatus> {
    models::MODELS
        .iter()
        .map(|m| ModelStatus {
            info: *m,
            installed: models::is_installed(&state.models_dir, m.id),
        })
        .collect()
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadProgress {
    model: WhisperModel,
    done: u64,
    total: Option<u64>,
}

#[tauri::command]
async fn download_model(app: AppHandle, model: WhisperModel) -> Result<(), String> {
    let state = app.state::<AppState>();
    if state.downloading.swap(true, Ordering::SeqCst) {
        return Err("已有模型正在下載".into());
    }
    state.download_cancel.store(false, Ordering::SeqCst);
    let info = models::info(model);
    let dest = models::path_in(&state.models_dir, model);
    let cancel = state.download_cancel.clone();
    let mut last_emit = 0u64;
    let proxy = state
        .settings
        .lock()
        .ok()
        .map(|s| s.clone())
        .and_then(|s| proxy_config(&s).ok().flatten());
    let result = models::download(
        &models::url(model),
        &dest,
        info.sha256,
        proxy.as_ref(),
        &cancel,
        |done, total| {
            // Throttle to about every 1 MB.
            if done == 0 || done - last_emit >= 1 << 20 || Some(done) == total {
                last_emit = done;
                let _ = app.emit("model-download", DownloadProgress { model, done, total });
            }
        },
    )
    .await;
    state.downloading.store(false, Ordering::SeqCst);
    match &result {
        Ok(_) => info!(?model, "model downloaded"),
        Err(e) => warn!(?model, "model download failed: {e}"),
    }
    result.map_err(|e| e.to_string())
}

#[tauri::command]
fn cancel_download(state: State<AppState>) {
    state.download_cancel.store(true, Ordering::SeqCst);
}

#[tauri::command]
fn hide_overlay(app: AppHandle) {
    if let Ok(w) = overlay(&app) {
        let _ = w.hide();
    }
}

#[tauri::command]
fn toggle_maximize(app: AppHandle) -> Result<bool, String> {
    let win = overlay(&app)?;
    let maximized = win.is_maximized().map_err(|e| e.to_string())?;
    if maximized {
        win.unmaximize().map_err(|e| e.to_string())?;
    } else {
        win.maximize().map_err(|e| e.to_string())?;
    }
    Ok(!maximized)
}

/// Back to the default size at the top-left of the primary monitor.
#[tauri::command]
fn reset_window(app: AppHandle) -> Result<(), String> {
    let win = overlay(&app)?;
    if win.is_maximized().unwrap_or(false) {
        win.unmaximize().map_err(|e| e.to_string())?;
    }
    place_window(&win, None);
    save_window_placement(&app);
    Ok(())
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    save_window_placement(&app);
    stop_and_exit(&app);
}

/// Quit without waiting for a model that is still loading (#83).
fn stop_and_exit(app: &AppHandle) {
    if app.state::<AppState>().listening.load(Ordering::SeqCst) {
        stop_listening_inner(app);
    }
    app.exit(0);
}

#[tauri::command]
fn frontend_ready(state: State<AppState>) {
    state.frontend_ready.store(true, Ordering::SeqCst);
}

// ---- setup ---------------------------------------------------------------------

fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let toggle = MenuItem::with_id(app, "toggle", "顯示 / 隱藏", true, None::<&str>)?;
    let stealth = CheckMenuItem::with_id(
        app,
        "stealth",
        "隱身模式（截圖、分享看不到）",
        true,
        stealth_enabled(app.handle()),
        None::<&str>,
    )?;
    let settings = MenuItem::with_id(app, "settings", "設定", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "結束", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&toggle, &stealth, &settings, &quit])?;
    if let Ok(mut slot) = app.state::<AppState>().stealth_item.lock() {
        *slot = Some(stealth.clone());
    }
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("AI Overlay Assistant")
        .menu(&menu)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "toggle" => toggle_overlay(app),
            "stealth" => toggle_stealth(app),
            "settings" => {
                show_overlay(app, true);
                let _ = app.emit("open-settings", ());
            }
            "quit" => stop_and_exit(app),
            _ => {}
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    let action = app
                        .state::<AppState>()
                        .shortcuts
                        .lock()
                        .ok()
                        .and_then(|m| m.get(&shortcut.id()).copied());
                    if let Some(action) = action {
                        on_hotkey(app, action);
                    }
                })
                .build(),
        )
        .setup(|app| {
            let config_dir = app.path().app_config_dir()?;
            let data_dir = app.path().app_data_dir()?;
            let settings_path = config_dir.join("settings.json");
            let loaded = settings::load(&settings_path);
            let log = logging::start(app.path().app_log_dir()?, &loaded.settings.log_level);
            if loaded.backup.is_some() {
                warn!("the settings file could not be read; kept a copy and using the defaults");
            }
            // An older file still has the proxy password (#28). If it cannot be
            // stored, the file stays as it is; saving and the next start try again.
            let password_stored = match &loaded.proxy_password {
                Some(p) => secrets::migrate_proxy(p)
                    .map_err(|e| warn!("could not store the proxy password: {e}"))
                    .is_ok(),
                None => true,
            };
            if password_stored && (loaded.hotkeys_migrated || loaded.proxy_password.is_some()) {
                // Save now so the one-time notice is not shown again next start.
                if let Err(e) = settings::save(&settings_path, &loaded.settings) {
                    warn!("could not save migrated settings: {e}");
                }
            }
            let startup_settings = loaded.settings.clone();
            let tunings = listening::Tunings::default();
            tunings.apply(&loaded.settings);
            app.manage(AppState {
                log,
                // Not the roaming folder: that can be copied to a server.
                practice: overlay_core::sealed_file::SealedFile::new(
                    app.path().app_local_data_dir()?.join("practice.bin"),
                    recovery::DPAPI,
                ),
                recovery: Arc::new(Mutex::new(overlay_core::recovery::Recovery::new(
                    &app.path().app_local_data_dir()?.join("recovery"),
                    recovery::DPAPI,
                ))),
                settings: Mutex::new(loaded.settings),
                settings_path,
                window_path: config_dir.join("window.json"),
                window_moves: Arc::new(std::sync::atomic::AtomicU64::new(0)),
                models_dir: data_dir.join("models"),
                knowledge: Arc::new(overlay_core::knowledge_search::KnowledgeBase::new(
                    overlay_core::knowledge::Library::new(overlay_core::knowledge::library_dir(&data_dir)),
                )),
                answers: overlay_core::answer_bank::AnswerBank::new(overlay_core::answer_bank::bank_path(
                    &data_dir,
                )),
                shortcuts: Mutex::new(HashMap::new()),
                session: Mutex::new(None),
                listening: AtomicBool::new(false),
                meter: Mutex::new(Vec::new()),
                whisper_cache: Default::default(),
                tunings,
                click_through: AtomicBool::new(false),
                mic_only: AtomicBool::new(false),
                full_height: Mutex::new(None),
                download_cancel: Arc::new(AtomicBool::new(false)),
                downloading: AtomicBool::new(false),
                frontend_ready: AtomicBool::new(false),
                hotkey_warning: Mutex::new(None),
                hotkeys_suspended: AtomicBool::new(false),
                settings_backup: Mutex::new(loaded.backup),
                hotkeys_migrated: loaded.hotkeys_migrated,
                stealth_item: Mutex::new(None),
            });

            // The window is created here rather than from tauri.conf.json so the
            // user's proxy setting can be applied to the webview (Claude requests).
            let proxy = overlay_core::net::parse_proxy(
                &app.state::<AppState>()
                    .settings
                    .lock()
                    .map(|s| s.proxy.clone())
                    .unwrap_or_default(),
            )
            .ok()
            .flatten();
            let window_config = app
                .config()
                .app
                .windows
                .iter()
                .find(|w| w.label == WINDOW)
                .cloned()
                .ok_or_else(|| std::io::Error::other("overlay window config missing"))?;
            // Autofill suggestions open in a window that screen capture can see (#68).
            let mut builder = tauri::WebviewWindowBuilder::from_config(app.handle(), &window_config)?
                .general_autofill_enabled(false);
            if let Some(p) = &proxy {
                if let Ok(url) = tauri::Url::parse(&format!("http://{}:{}", p.host, p.port)) {
                    builder = builder.proxy_url(url);
                }
            }
            let win = builder.build()?;
            restore_window_placement(app.handle(), &win);
            let save_handle = app.handle().clone();
            win.on_window_event(move |e| {
                if matches!(e, tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_)) {
                    schedule_window_save(&save_handle);
                }
            });

            let handle = app.handle().clone();
            // A taken combo is kept in `hotkey_warning` and shown once the UI is up.
            if let Err(e) = register_hotkeys(&handle, &startup_settings) {
                // Unparsable (hand-edited file): fall back to the defaults.
                warn!("hotkeys from settings failed ({e}); using defaults");
                let _ = register_hotkeys(&handle, &Settings::default());
            }

            // contentProtected is on in tauri.conf.json (so the window is never
            // visible to capture, even briefly); stealth off turns it off here.
            // On Windows this is SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE).
            let win = overlay(&handle).map_err(std::io::Error::other)?;
            win.set_content_protected(stealth_enabled(&handle))?;
            hide_from_task_switcher(&win);

            build_tray(app)?;
            refresh_tray(&handle);
            mirror::watch(handle.clone());

            if let Some(report) = std::env::var_os("OVERLAY_SOAK_REPORT") {
                soak::spawn(handle.clone(), report.into());
            }
            if let Ok(report_path) = std::env::var("OVERLAY_SMOKE_TEST") {
                match smoke_recovery::step().as_str() {
                    "crash" => smoke_recovery::crash(handle),
                    _ => smoke::spawn(handle, PathBuf::from(report_path)),
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            save_settings,
            set_hotkeys_suspended,
            secret_status,
            set_secret,
            get_anthropic_key,
            capture_screen,
            monitors,
            audio_devices,
            start_listening,
            stop_listening,
            start_level_test,
            stop_level_test,
            detect_gpu,
            extract_document,
            knowledge_list,
            knowledge_add,
            knowledge_remove,
            knowledge_search,
            answers_list,
            answers_save,
            answers_remove,
            answers_search,
            ui_state,
            set_click_through,
            set_compact,
            whisper_models,
            download_model,
            cancel_download,
            hide_overlay,
            toggle_maximize,
            reset_window,
            quit_app,
            frontend_ready,
            practice_load,
            practice_save,
            recovery::recovery_load,
            recovery::recovery_save,
            recovery::recovery_decided,
            logging::log_frontend_error,
            logging::export_diagnostics
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // Every way out (✕, tray "結束", Alt+F4) saves where the window was.
            match event {
                tauri::RunEvent::ExitRequested { .. } => save_window_placement(app),
                tauri::RunEvent::Exit => recovery::finish(&app.state::<AppState>().recovery),
                _ => {}
            }
        });
}
