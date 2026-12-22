use std::mem::size_of;
use tauri::{Emitter, Manager, WebviewWindow};
use windows::Win32::Foundation::{BOOL, HWND, POINT, RECT};
use windows::Win32::Graphics::Dwm::{
    DwmExtendFrameIntoClientArea, DwmSetWindowAttribute, DWMWA_BORDER_COLOR,
    DWMWA_SYSTEMBACKDROP_TYPE, DWMWA_USE_IMMERSIVE_DARK_MODE, DWMWA_WINDOW_CORNER_PREFERENCE,
    DWMSBT_TRANSIENTWINDOW, DWMWCP_ROUND,
};
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
use windows::Win32::UI::Controls::MARGINS;
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetWindowRect, IsWindowVisible, SetForegroundWindow, SetWindowPos, ShowWindow,
    HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOSIZE, SWP_SHOWWINDOW, SW_HIDE, SW_SHOW, SW_SHOWNOACTIVATE,
};

pub fn extract_hwnd(window: &WebviewWindow) -> Result<HWND, String> {
    let raw = window.hwnd().map_err(|e| format!("HWND error: {e}"))?;
    Ok(HWND(raw.0))
}

/// Matches the native DWM frame (title-bar mode and 1px border) to the light or dark UI.
pub fn apply_window_theme(window: &WebviewWindow, dark: bool) {
    let Ok(hwnd) = extract_hwnd(window) else {
        return;
    };
    // COLORREF is 0x00BBGGRR: dark slate RGB(45, 52, 66) or light grey RGB(198, 200, 206)
    let border_color: u32 = if dark { 0x0042_342D } else { 0x00CE_C8C6 };
    let dark_mode = BOOL(i32::from(dark));
    unsafe {
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE,
            (&dark_mode as *const BOOL).cast(),
            size_of::<BOOL>() as u32,
        );
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_BORDER_COLOR,
            (&border_color as *const u32).cast(),
            size_of::<u32>() as u32,
        );
    }
}

/// Configures native Windows 11 DWM rounded corners and Transient Desktop Acrylic
/// (which stays translucent even when unfocused during an active Explorer file drag).
pub fn apply_win11_glass_effects(window: &WebviewWindow) {
    let Ok(hwnd) = extract_hwnd(window) else {
        return;
    };

    unsafe {
        let corner_pref = DWMWCP_ROUND;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            std::ptr::addr_of!(corner_pref).cast(),
            size_of::<i32>() as u32,
        );

        let margins = MARGINS {
            cxLeftWidth: -1,
            cxRightWidth: -1,
            cyTopHeight: -1,
            cyBottomHeight: -1,
        };
        let _ = DwmExtendFrameIntoClientArea(hwnd, &margins);

        let backdrop = DWMSBT_TRANSIENTWINDOW;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_SYSTEMBACKDROP_TYPE,
            std::ptr::addr_of!(backdrop).cast(),
            size_of::<i32>() as u32,
        );
    }
}

pub fn is_window_visible(window: &WebviewWindow) -> bool {
    let Ok(hwnd) = extract_hwnd(window) else {
        return false;
    };
    unsafe { IsWindowVisible(hwnd).as_bool() }
}

/// Shows QuickDrop near the mouse cursor without covering the cursor or grabbed item,
/// preferring top-right placement and automatically falling back wherever space is available.
/// When `activate == false` (triggered by Mouse-Shake mid-drag), uses `SW_SHOWNOACTIVATE` so
/// Windows Explorer's active OLE drag operation is never interrupted.
pub fn show_window_near_cursor(window: &WebviewWindow, activate: bool) {
    show_window_near_cursor_avoiding(window, activate, None);
}

pub fn show_window_near_cursor_avoiding(
    window: &WebviewWindow,
    activate: bool,
    avoid_origin: Option<POINT>,
) {
    let Ok(hwnd) = extract_hwnd(window) else {
        return;
    };

    // Ensure our IDropTarget is attached to top_hwnd + all WebView2 child HWNDs
    crate::win_ole::ensure_drop_targets_attached(window.app_handle(), hwnd);

    unsafe {
        let mut cursor = POINT::default();
        let _ = GetCursorPos(&mut cursor);

        let mut win_rect = RECT::default();
        let _ = GetWindowRect(hwnd, &mut win_rect);
        let win_w = (win_rect.right - win_rect.left).max(340);
        let win_h = (win_rect.bottom - win_rect.top).max(460);

        let dpi = GetDpiForWindow(hwnd);
        let scale = if dpi > 0 { dpi as f32 / 96.0 } else { 1.0 };
        let gap = (34.0 * scale).round() as i32;
        let pad = (14.0 * scale).round() as i32;

        // Avoid covering both the current cursor and (when nearby) the drag origin
        let (avoid_left, avoid_right, anchor_y) = match avoid_origin {
            Some(origin)
                if (cursor.x - origin.x).abs() <= (240.0 * scale) as i32
                    && (cursor.y - origin.y).abs() <= (240.0 * scale) as i32 =>
            {
                (cursor.x.min(origin.x), cursor.x.max(origin.x), cursor.y)
            }
            _ => (cursor.x, cursor.x, cursor.y),
        };

        let monitor = MonitorFromPoint(cursor, MONITOR_DEFAULTTONEAREST);
        let mut mi = MONITORINFO {
            cbSize: size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };

        let (x, y) = if GetMonitorInfoW(monitor, &mut mi).as_bool() {
            let work = mi.rcWork;
            let min_x = work.left + pad;
            let max_x = (work.right - win_w - pad).max(min_x);
            let min_y = work.top + pad;
            let max_y = (work.bottom - win_h - pad).max(min_y);

            // Prefer opening to the right of the cursor/file; fall back to left if not enough room
            let right_x = avoid_right + gap;
            let left_x = avoid_left - gap - win_w;

            let chosen_x = if right_x + win_w <= work.right - pad {
                right_x
            } else if left_x >= min_x {
                left_x
            } else if (work.right - avoid_right) >= (avoid_left - work.left) {
                max_x
            } else {
                min_x
            };

            // Prefer top-right placement (above/beside the cursor), clamped to available vertical space
            let desired_y = anchor_y - (win_h * 2 / 3);
            let chosen_y = desired_y.clamp(min_y, max_y);

            (chosen_x, chosen_y)
        } else {
            (avoid_right + gap, anchor_y - (win_h * 2 / 3))
        };

        if activate {
            let _ = SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                x,
                y,
                0,
                0,
                SWP_NOSIZE | SWP_SHOWWINDOW,
            );
            let _ = ShowWindow(hwnd, SW_SHOW);
            let _ = SetForegroundWindow(hwnd);
            let _ = window.set_focus();
        } else {
            let _ = SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                x,
                y,
                0,
                0,
                SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        }
    }

    let _ = window.emit("quickdrop://window-shown", activate);
}

pub fn hide_window(window: &WebviewWindow) {
    let Ok(hwnd) = extract_hwnd(window) else {
        return;
    };
    unsafe {
        let _ = ShowWindow(hwnd, SW_HIDE);
    }
    let _ = window.emit("quickdrop://window-hidden", ());
}

pub fn toggle_window_near_cursor(window: &WebviewWindow) {
    if is_window_visible(window) {
        hide_window(window);
    } else {
        show_window_near_cursor(window, true);
    }
}
