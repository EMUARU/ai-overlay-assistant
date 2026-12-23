//! Launch self-test, part 2 (#68): tooltips and `<select>` lists must not show
//! up in a screen capture.
//!
//! The browser's own popups are windows of the WebView2 process, which the app
//! cannot exclude from capture: whether they show depends on the runtime
//! (WebView2Feedback #4544: visible with 124; the one on CI protects them). The
//! app draws its own inside the page instead (`src/inPagePopups.ts`), which
//! works with every version. Each kind is opened with real mouse input; it must
//! open no window, stay out of the capture, and show up in it once protection
//! is off. The browser's own popups are opened the same way as the control: if
//! their windows were not found, "opens no window" would prove nothing.

use crate::smoke::{on_main, EXCLUDE_FROM_CAPTURE};
use crate::WINDOW;
use serde_json::{json, Value};
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// Where the probe element sits in the page (CSS pixels), and the area below
/// it where its popup opens.
const PROBE: (f64, f64, f64, f64) = (30.0, 110.0, 200.0, 30.0);
const BELOW: (f64, f64, f64, f64) = (20.0, 145.0, 380.0, 240.0);

/// Share of pixels that must change for a popup to count as seen, and the most
/// that may change when nothing is there.
const SEEN: f64 = 0.01;
const UNSEEN: f64 = 0.0005;

struct Probe {
    name: &'static str,
    /// The browser's own popup: the control, expected to open a window.
    native: bool,
    /// Opened by a click; otherwise by hovering.
    click: bool,
    /// Creates the element `el` inside the fixed box `box`.
    script: &'static str,
}

const PROBES: [Probe; 4] = [
    Probe {
        name: "nativeTooltip",
        native: true,
        click: false,
        // Inside a shadow root, where the app does not take over `title`.
        script: "const h = document.createElement('div'); box.append(h);
                 const el = document.createElement('button'); el.title = text;
                 h.attachShadow({ mode: 'open' }).append(el);",
    },
    Probe {
        name: "nativeSelect",
        native: true,
        click: true,
        script: "const el = list(); el.style.appearance = 'auto'; box.append(el);",
    },
    Probe {
        name: "tooltip",
        native: false,
        click: false,
        script: "const el = document.createElement('button'); el.title = text; box.append(el);",
    },
    Probe {
        name: "select",
        native: false,
        click: true,
        script: "const el = list(); box.append(el);",
    },
];

fn settle(ms: u64) {
    std::thread::sleep(Duration::from_millis(ms));
}

fn eval(app: &AppHandle, js: String) -> bool {
    on_main(app, move |a| {
        a.get_webview_window(WINDOW).is_some_and(|w| w.eval(js).is_ok())
    }) == Some(true)
}

fn set_protected(app: &AppHandle, on: bool) {
    on_main(app, move |a| {
        a.get_webview_window(WINDOW)
            .map(|w| w.set_content_protected(on).is_ok())
    });
}

fn add_probe(app: &AppHandle, probe: &Probe) -> bool {
    let (x, y, w, h) = PROBE;
    let script = probe.script;
    eval(
        app,
        format!(
            "(() => {{
               const text = Array(6).fill('Smoke test tooltip line that is long enough').join('\\n');
               const list = () => {{
                 const s = document.createElement('select');
                 for (let i = 0; i < 6; i++) s.append(new Option('Smoke test option ' + i));
                 return s;
               }};
               const box = document.createElement('div');
               box.id = 'smoke-probe';
               box.style.cssText = 'position:fixed;z-index:9999;left:{x}px;top:{y}px;width:{w}px;height:{h}px';
               document.body.append(box);
               {script}
               el.style.width = '{w}px';
               el.style.height = '{h}px';
             }})()"
        ),
    )
}

fn remove_probe(app: &AppHandle) {
    eval(app, "document.getElementById('smoke-probe')?.remove()".into());
}

#[cfg(windows)]
mod os {
    use std::collections::HashSet;
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, HWND, INVALID_HANDLE_VALUE, LPARAM, RECT};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MOVE,
        MOUSEINPUT,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetClassNameW, GetLayeredWindowAttributes, GetWindow, GetWindowDisplayAffinity,
        GetWindowLongPtrW, GetWindowRect, GetWindowThreadProcessId, IsWindowVisible, SetCursorPos,
        GWL_EXSTYLE, GW_OWNER, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
    };

    fn mouse(flags: u32, dx: i32) {
        let input = INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx,
                    dy: 0,
                    mouseData: 0,
                    dwFlags: flags,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        };
        // SAFETY: one valid INPUT struct of the given size.
        unsafe { SendInput(1, &input, std::mem::size_of::<INPUT>() as i32) };
    }

    /// Move the pointer to a screen position, with real movement at the end.
    pub fn point_at(x: i32, y: i32) {
        // SAFETY: plain value arguments.
        unsafe { SetCursorPos(x, y) };
        for dx in [2, -2, 2] {
            std::thread::sleep(std::time::Duration::from_millis(50));
            mouse(MOUSEEVENTF_MOVE, dx);
        }
    }

    pub fn click() {
        mouse(MOUSEEVENTF_LEFTDOWN, 0);
        std::thread::sleep(std::time::Duration::from_millis(50));
        mouse(MOUSEEVENTF_LEFTUP, 0);
    }

    /// When a process started, in 100 ns units; `None` if it may not be asked.
    fn started(pid: u32) -> Option<u64> {
        // SAFETY: the handle is checked, used only here and closed; the
        // outputs are valid for the call.
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if process.is_null() {
                return None;
            }
            let mut times: [FILETIME; 4] = std::mem::zeroed();
            let [created, exited, kernel, user] = &mut times;
            let ok = GetProcessTimes(process, created, exited, kernel, user) != 0;
            CloseHandle(process);
            ok.then(|| u64::from(times[0].dwHighDateTime) << 32 | u64::from(times[0].dwLowDateTime))
        }
    }

    /// `root` and everything it started, from (process, parent) pairs. Windows
    /// keeps the parent's number after the parent ended and gives that number
    /// to new processes, so an older process is not a child: on CI a terminal
    /// window once counted as the app's own.
    fn descendants(root: u32, all: &[(u32, u32)], started: impl Fn(u32) -> Option<u64>) -> HashSet<u32> {
        let mut tree = HashSet::from([root]);
        let mut next = vec![root];
        while let Some(parent) = next.pop() {
            let since = started(parent);
            for &(pid, _) in all.iter().filter(|(_, p)| *p == parent) {
                let older = matches!((started(pid), since), (Some(child), Some(since)) if child < since);
                if !older && tree.insert(pid) {
                    next.push(pid);
                }
            }
        }
        tree
    }

    /// This process and everything it started (the WebView2 processes).
    fn process_tree() -> HashSet<u32> {
        let root = std::process::id();
        let mut all: Vec<(u32, u32)> = Vec::new();
        // SAFETY: the snapshot handle is checked, used only here and closed;
        // `entry` has its size set as the API requires.
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snapshot == INVALID_HANDLE_VALUE {
                return HashSet::from([root]);
            }
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            let mut more = Process32FirstW(snapshot, &mut entry);
            while more != 0 {
                all.push((entry.th32ProcessID, entry.th32ParentProcessID));
                more = Process32NextW(snapshot, &mut entry);
            }
            CloseHandle(snapshot);
        }
        descendants(root, &all, started)
    }

    pub struct TopWindow {
        pub handle: isize,
        pub class: String,
        /// Left, top, right, bottom in physical pixels.
        pub rect: (i32, i32, i32, i32),
        pub affinity: u32,
        /// Listed in Alt+Tab: no owner and not a tool window.
        pub in_alt_tab: bool,
    }

    /// tao's window for messages between threads. It has the visible style, but
    /// it is layered and never gets any content, so Windows draws nothing.
    fn never_drawn(hwnd: HWND, class: &str) -> bool {
        // SAFETY: null outputs are allowed; the call fails for a layered window
        // without attributes.
        class == "Tao Thread Event Target"
            && unsafe {
                GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_LAYERED != 0
                    && GetLayeredWindowAttributes(
                        hwnd,
                        std::ptr::null_mut(),
                        std::ptr::null_mut(),
                        std::ptr::null_mut(),
                    ) == 0
            }
    }

    unsafe extern "system" fn collect(hwnd: HWND, out: LPARAM) -> i32 {
        // SAFETY: `out` is the Vec passed by `visible_windows`, alive for the call.
        unsafe { (*(out as *mut Vec<HWND>)).push(hwnd) };
        1
    }

    /// Every visible top-level window with an area that belongs to the app.
    pub fn visible_windows() -> Vec<TopWindow> {
        let tree = process_tree();
        let mut handles: Vec<HWND> = Vec::new();
        // SAFETY: `collect` runs only during this call.
        unsafe { EnumWindows(Some(collect), &mut handles as *mut _ as LPARAM) };
        handles
            .into_iter()
            .filter_map(|hwnd| {
                // SAFETY: a window that closed in the meantime makes these
                // calls fail, which leaves the zeroed defaults.
                unsafe {
                    let mut pid = 0u32;
                    GetWindowThreadProcessId(hwnd, &mut pid);
                    let mut r: RECT = std::mem::zeroed();
                    GetWindowRect(hwnd, &mut r);
                    if !tree.contains(&pid)
                        || IsWindowVisible(hwnd) == 0
                        || r.right <= r.left
                        || r.bottom <= r.top
                    {
                        return None;
                    }
                    let mut name = [0u16; 128];
                    let n = GetClassNameW(hwnd, name.as_mut_ptr(), name.len() as i32).max(0) as usize;
                    let class = String::from_utf16_lossy(&name[..n]);
                    if never_drawn(hwnd, &class) {
                        return None;
                    }
                    let mut affinity = 0u32;
                    GetWindowDisplayAffinity(hwnd, &mut affinity);
                    let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
                    Some(TopWindow {
                        handle: hwnd as isize,
                        class,
                        rect: (r.left, r.top, r.right, r.bottom),
                        affinity,
                        in_alt_tab: GetWindow(hwnd, GW_OWNER).is_null()
                            && ex & (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE) == 0,
                    })
                }
            })
            .collect()
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn a_reused_process_number_is_not_a_parent() {
            // 10 is the app, 11 WebView2, 12 its renderer. 20 is a terminal
            // whose parent ended long ago and also had the number 11.
            let all = [(10, 1), (11, 10), (12, 11), (20, 11), (21, 20), (30, 12)];
            let started = |pid| match pid {
                10 => Some(100),
                11 => Some(101),
                12 => Some(102),
                20 => Some(50),
                _ => None, // may not be asked: counted, to be strict
            };
            assert_eq!(descendants(10, &all, started), HashSet::from([10, 11, 12, 30]));
        }

        #[test]
        fn this_process_has_a_start_time() {
            assert!(started(std::process::id()).is_some());
        }
    }
}

#[cfg(not(windows))]
mod os {
    pub struct TopWindow {
        pub handle: isize,
        pub class: String,
        pub rect: (i32, i32, i32, i32),
        pub affinity: u32,
        pub in_alt_tab: bool,
    }
    pub fn point_at(_x: i32, _y: i32) {}
    pub fn click() {}
    pub fn visible_windows() -> Vec<TopWindow> {
        Vec::new()
    }
}

/// Runs every probe. Returns whether all passed, and the details for the report.
pub fn verify(app: &AppHandle) -> (bool, Value) {
    let place = on_main(app, |a| {
        let w = a.get_webview_window(WINDOW)?;
        Some((w.inner_position().ok()?, w.scale_factor().ok()?))
    })
    .flatten();
    let Some((origin, scale)) = place else {
        return (false, json!({ "error": "無法取得視窗位置" }));
    };
    let px = |v: f64| (v * scale).round() as i32;
    let grab = || {
        let (x, y, w, h) = BELOW;
        crate::screen::capture_rect_raw(origin.x + px(x), origin.y + px(y), px(w) as u32, px(h) as u32)
    };
    let on_probe = (
        origin.x + px(PROBE.0 + PROBE.2 / 2.0),
        origin.y + px(PROBE.1 + PROBE.3 / 2.0),
    );
    // A spot of the window that opens nothing.
    let away = (origin.x + px(210.0), origin.y + px(500.0));

    let run = |probe: &Probe| -> Result<(bool, Value), String> {
        os::point_at(away.0, away.1);
        if !add_probe(app, probe) {
            return Err("probe not added".into());
        }
        settle(500);
        let closed = grab()?;
        let before: Vec<isize> = os::visible_windows().iter().map(|w| w.handle).collect();
        os::point_at(on_probe.0, on_probe.1);
        if probe.click {
            os::click();
        }
        settle(1500);
        let captured = crate::screen::changed_fraction(&closed, &grab()?);
        let windows = os::visible_windows();
        let exposed: Vec<&str> = windows
            .iter()
            .filter(|w| w.affinity != EXCLUDE_FROM_CAPTURE)
            .map(|w| w.class.as_str())
            .collect();
        // The windows this popup opened.
        let opened: Vec<Value> = windows
            .iter()
            .filter(|w| !before.contains(&w.handle))
            .map(|w| json!({ "class": w.class, "rect": w.rect, "affinity": w.affinity }))
            .collect();
        let in_alt_tab: Vec<&str> = windows
            .iter()
            .filter(|w| w.in_alt_tab)
            .map(|w| w.class.as_str())
            .collect();
        // It must really have been open: without protection it can be seen.
        set_protected(app, false);
        settle(800);
        let open = grab()?;
        remove_probe(app);
        os::point_at(away.0, away.1);
        settle(800);
        let shown = crate::screen::changed_fraction(&open, &grab()?);
        if probe.native {
            // `captured` is for information: it depends on the runtime.
            let ok = !opened.is_empty();
            return Ok((
                ok,
                json!({
                    "ok": ok,
                    "captured": captured,
                    "shownUnprotected": shown,
                    "openedWindows": opened,
                    "exposedWindows": exposed,
                }),
            ));
        }
        let ok = captured < UNSEEN
            && shown > SEEN
            && opened.is_empty()
            && exposed.is_empty()
            && in_alt_tab.is_empty();
        Ok((
            ok,
            json!({
                "ok": ok,
                "captured": captured,
                "shownUnprotected": shown,
                "openedWindows": opened,
                "exposedWindows": exposed,
                "inAltTab": in_alt_tab,
            }),
        ))
    };

    let mut passed = true;
    let mut report = serde_json::Map::new();
    report.insert("webview2".into(), json!(tauri::webview_version().ok()));
    for probe in &PROBES {
        let (ok, details) = run(probe).unwrap_or_else(|e| (false, json!({ "ok": false, "error": e })));
        set_protected(app, true);
        remove_probe(app);
        settle(500);
        passed &= ok;
        report.insert(probe.name.into(), details);
    }
    (passed, Value::Object(report))
}
