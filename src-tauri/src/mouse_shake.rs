use std::mem::size_of;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromPoint, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
use windows::Win32::UI::Shell::{
    SHQueryUserNotificationState, QUNS_ACCEPTS_NOTIFICATIONS, QUNS_APP, QUNS_QUIET_TIME,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetAncestor, GetClassNameW, GetClipCursor, GetCursorInfo, GetCursorPos, GetForegroundWindow,
    GetSystemMetrics, GetWindowRect, IsWindowVisible, WindowFromPoint, CURSORINFO, CURSOR_SHOWING,
    GA_ROOT, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
};

#[derive(Debug, Clone, Copy)]
pub struct ShakeDetectorParams {
    pub enabled: bool,
    pub sensitivity: u8,
    pub explorer_only: bool,
}

impl Default for ShakeDetectorParams {
    fn default() -> Self {
        Self {
            enabled: true,
            sensitivity: 3,
            explorer_only: false,
        }
    }
}

pub type SharedShakeParams = Arc<Mutex<ShakeDetectorParams>>;

/// Starts a zero-hook background shake detector thread.
/// Does NOT install WH_MOUSE_LL (zero input lag on 4000/8000Hz gaming mice, zero anti-cheat friction).
/// Polls cursor motion ONLY while the left mouse button is physically held down.
pub fn spawn_mouse_shake_detector(app: AppHandle, params: SharedShakeParams) {
    thread::Builder::new()
        .name("quickdrop-shake-detector".to_string())
        .spawn(move || {
            let mut was_lmb_down = false;
            let mut drag_context_safe = false;
            let mut origin_pt = POINT::default();
            let mut drag_unlocked = false;

            let mut anchor_pt = POINT::default();
            let mut last_dir: Option<(f32, f32)> = None;
            let mut reversals: Vec<Instant> = Vec::with_capacity(8);
            let mut last_trigger = Instant::now() - Duration::from_secs(5);
            let mut dpi_scale: f32 = 1.0;

            loop {
                let cfg = *params.lock().unwrap();
                if !cfg.enabled {
                    was_lmb_down = false;
                    reversals.clear();
                    thread::sleep(Duration::from_millis(120));
                    continue;
                }

                let lmb_down =
                    unsafe { (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) != 0 };

                if !lmb_down {
                    was_lmb_down = false;
                    drag_context_safe = false;
                    drag_unlocked = false;
                    last_dir = None;
                    reversals.clear();
                    thread::sleep(Duration::from_millis(38));
                    continue;
                }

                // Transition: LMB just pressed -> evaluate 4-layer Gaming Protection once for this drag
                if !was_lmb_down {
                    was_lmb_down = true;
                    drag_unlocked = false;
                    last_dir = None;
                    reversals.clear();

                    let mut pt = POINT::default();
                    let _ = unsafe { GetCursorPos(&mut pt) };
                    origin_pt = pt;
                    anchor_pt = pt;
                    dpi_scale = query_point_dpi_scale(pt);

                    let own_hwnd = app
                        .get_webview_window("main")
                        .and_then(|w| crate::win_window::extract_hwnd(&w).ok());

                    drag_context_safe =
                        is_gaming_safe_drag_origin(pt, cfg.explorer_only, own_hwnd);
                    thread::sleep(Duration::from_millis(16));
                    continue;
                }

                if !drag_context_safe {
                    // Stay dormant until LMB is released
                    thread::sleep(Duration::from_millis(45));
                    continue;
                }

                // Re-verify hardware cursor is still visible mid-drag (e.g. clicking into a game window that captures cursor)
                if !is_hardware_cursor_visible() {
                    drag_context_safe = false;
                    thread::sleep(Duration::from_millis(45));
                    continue;
                }

                let mut curr_pt = POINT::default();
                if unsafe { GetCursorPos(&mut curr_pt).is_err() } {
                    thread::sleep(Duration::from_millis(16));
                    continue;
                }

                // Require minimum initial travel from click point so rapid clicks never trigger
                if !drag_unlocked {
                    let dist_from_origin = distance(origin_pt, curr_pt);
                    if dist_from_origin >= 26.0 * dpi_scale {
                        drag_unlocked = true;
                        anchor_pt = curr_pt;
                    } else {
                        thread::sleep(Duration::from_millis(14));
                        continue;
                    }
                }

                // Sensitivity parameters (1 = firm wide shake, 3 = balanced, 5 = light quick wiggle)
                let (min_swing_px, required_reversals, window_ms): (f32, usize, u64) =
                    match cfg.sensitivity.clamp(1, 5) {
                        1 => (68.0 * dpi_scale, 4, 460),
                        2 => (54.0 * dpi_scale, 3, 480),
                        3 => (42.0 * dpi_scale, 3, 500),
                        4 => (33.0 * dpi_scale, 3, 540),
                        _ => (26.0 * dpi_scale, 2, 540),
                    };

                let dx = (curr_pt.x - anchor_pt.x) as f32;
                let dy = (curr_pt.y - anchor_pt.y) as f32;
                let seg_len = (dx * dx + dy * dy).sqrt();

                if seg_len >= min_swing_px {
                    let dir = (dx / seg_len, dy / seg_len);
                    let now = Instant::now();

                    if let Some(prev) = last_dir {
                        let dot = prev.0 * dir.0 + prev.1 * dir.1;
                        // Crisp direction reversal (> ~110 degrees opposite)
                        if dot < -0.35 {
                            reversals.push(now);
                        }
                    }

                    last_dir = Some(dir);
                    anchor_pt = curr_pt;

                    let max_age = Duration::from_millis(window_ms);
                    reversals.retain(|t| now.duration_since(*t) <= max_age);

                    if reversals.len() >= required_reversals
                        && now.duration_since(last_trigger) >= Duration::from_millis(900)
                    {
                        last_trigger = now;
                        reversals.clear();
                        last_dir = None;

                        if let Some(win) = app.get_webview_window("main") {
                            let already_visible = crate::win_window::is_window_visible(&win);
                            if !already_visible {
                                let app_clone = app.clone();
                                let drag_origin = origin_pt;
                                let _ = app.run_on_main_thread(move || {
                                    if let Some(main_win) = app_clone.get_webview_window("main") {
                                        crate::win_window::show_window_near_cursor_avoiding(
                                            &main_win,
                                            false,
                                            Some(drag_origin),
                                        );
                                    }
                                });
                            }
                        }
                    }
                }

                thread::sleep(Duration::from_millis(13));
            }
        })
        .expect("Mouse-Shake-Thread konnte nicht gestartet werden");
}

fn distance(a: POINT, b: POINT) -> f32 {
    let dx = (b.x - a.x) as f32;
    let dy = (b.y - a.y) as f32;
    (dx * dx + dy * dy).sqrt()
}

fn query_point_dpi_scale(pt: POINT) -> f32 {
    unsafe {
        let mon = MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST);
        let mut dpi_x: u32 = 96;
        let mut dpi_y: u32 = 96;
        if GetDpiForMonitor(mon, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y).is_ok() && dpi_x > 0 {
            (dpi_x as f32 / 96.0).clamp(1.0, 3.5)
        } else {
            1.0
        }
    }
}

fn is_hardware_cursor_visible() -> bool {
    unsafe {
        let mut ci = CURSORINFO {
            cbSize: size_of::<CURSORINFO>() as u32,
            ..Default::default()
        };
        GetCursorInfo(&mut ci).is_ok() && (ci.flags.0 & CURSOR_SHOWING.0) != 0
    }
}

/// 4-layer Gaming Protection check evaluated when LMB drag begins:
/// 1. Real Windows cursor must be visible (`CURSOR_SHOWING`) & not confined by `ClipCursor`.
/// 2. `SHQueryUserNotificationState` must not report D3D fullscreen, fullscreen busy app, or presentation mode.
/// 3. Must not originate inside QuickDrop's own window.
/// 4. Blocks borderless-fullscreen non-Explorer windows (catches RTS/MOBA/ARPG games with visible cursors).
fn is_gaming_safe_drag_origin(
    pt: POINT,
    explorer_only: bool,
    own_hwnd: Option<HWND>,
) -> bool {
    // Layer 1A: Hardware cursor visibility
    if !is_hardware_cursor_visible() {
        return false;
    }

    // Layer 1B: Cursor confinement check (ClipCursor used by games)
    unsafe {
        let mut clip = RECT::default();
        if GetClipCursor(&mut clip).is_ok() {
            let vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
            let vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
            let vw = GetSystemMetrics(SM_CXVIRTUALSCREEN);
            let vh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
            let clip_w = clip.right - clip.left;
            let clip_h = clip.bottom - clip.top;
            if vw > 0 && vh > 0 && (clip_w < vw - 4 || clip_h < vh - 4 || clip.left > vx + 4 || clip.top > vy + 4) {
                return false;
            }
        }
    }

    // Layer 2: Windows Shell notification / fullscreen game state
    // Allow normal desktop (QUNS_ACCEPTS_NOTIFICATIONS), Windows Focus-Assist/DND (QUNS_QUIET_TIME), and normal windowed apps (QUNS_APP).
    // Strictly block QUNS_RUNNING_D3D_FULL_SCREEN, QUNS_BUSY (fullscreen app/game), QUNS_PRESENTATION_MODE, QUNS_NOT_PRESENT.
    unsafe {
        if let Ok(state) = SHQueryUserNotificationState() {
            if state != QUNS_ACCEPTS_NOTIFICATIONS
                && state != QUNS_QUIET_TIME
                && state != QUNS_APP
            {
                return false;
            }
        }
    }

    // Layer 3: Ignore drags starting inside QuickDrop itself
    unsafe {
        let hit = WindowFromPoint(pt);
        if hit.0.is_null() {
            return false;
        }
        let root = GetAncestor(hit, GA_ROOT);
        let origin_hwnd = if root.0.is_null() { hit } else { root };

        if let Some(my_hwnd) = own_hwnd {
            if origin_hwnd == my_hwnd && IsWindowVisible(my_hwnd).as_bool() {
                return false;
            }
        }

        // Layer 4: Inspect window class & borderless fullscreen geometry
        let origin_class = get_window_class(origin_hwnd);
        let is_shell_or_explorer = matches!(
            origin_class.as_str(),
            "CabinetWClass" | "ExploreWClass" | "Progman" | "WorkerW" | "Shell_TrayWnd"
        );

        if explorer_only && !is_shell_or_explorer {
            return false;
        }

        if !is_shell_or_explorer {
            // Check both origin root window and foreground window for borderless-fullscreen game dimensions
            if is_window_covering_full_monitor(origin_hwnd) {
                return false;
            }
            let fg = GetForegroundWindow();
            if !fg.0.is_null() && fg != origin_hwnd {
                let fg_class = get_window_class(fg);
                let fg_is_shell = matches!(
                    fg_class.as_str(),
                    "CabinetWClass" | "ExploreWClass" | "Progman" | "WorkerW" | "Shell_TrayWnd"
                );
                if !fg_is_shell && is_window_covering_full_monitor(fg) {
                    return false;
                }
            }
        }
    }

    true
}

fn get_window_class(hwnd: HWND) -> String {
    let mut buf = [0u16; 128];
    let len = unsafe { GetClassNameW(hwnd, &mut buf) };
    if len > 0 {
        String::from_utf16_lossy(&buf[..len as usize])
    } else {
        String::new()
    }
}

fn is_window_covering_full_monitor(hwnd: HWND) -> bool {
    unsafe {
        let mut wr = RECT::default();
        if GetWindowRect(hwnd, &mut wr).is_err() {
            return false;
        }
        let mon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        let mut mi = MONITORINFO {
            cbSize: size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if !GetMonitorInfoW(mon, &mut mi).as_bool() {
            return false;
        }
        let mr = mi.rcMonitor;
        // Maximized normal windows only cover rcWork (excluding taskbar), whereas borderless fullscreen games cover rcMonitor completely.
        wr.left <= mr.left
            && wr.top <= mr.top
            && wr.right >= mr.right
            && wr.bottom >= mr.bottom
    }
}
