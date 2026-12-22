//! Thin cross-platform facade so `lib.rs` never touches Win32 or AppKit directly.
//! Windows: `win_window`, `win_ole`, `win_clipboard`. macOS: `mac_window`, `mac_dnd`, `mac_clipboard`.

use std::sync::mpsc::Sender;
use tauri::{AppHandle, WebviewWindow};

#[cfg(target_os = "windows")]
pub use crate::win_clipboard::ClipboardContent;
#[cfg(target_os = "macos")]
pub use crate::mac_clipboard::ClipboardContent;

pub type DragResultSender = Sender<Result<String, String>>;

// ---------------------------------------------------------------- Windows

#[cfg(target_os = "windows")]
mod imp {
    use super::*;
    use crate::{win_clipboard, win_ole, win_window};

    pub fn apply_glass_effects(window: &WebviewWindow) {
        win_window::apply_win11_glass_effects(window);
    }
    pub fn apply_window_theme(window: &WebviewWindow, dark: bool) {
        win_window::apply_window_theme(window, dark);
    }
    pub fn install_drop_target(app: &AppHandle, window: &WebviewWindow) -> Result<(), String> {
        win_ole::install_window_drop_target(app, window)
    }
    pub fn ensure_drop_target(app: &AppHandle, window: &WebviewWindow) {
        if let Ok(hwnd) = win_window::extract_hwnd(window) {
            win_ole::ensure_drop_targets_attached(app, hwnd);
        }
    }
    pub fn is_window_visible(window: &WebviewWindow) -> bool {
        win_window::is_window_visible(window)
    }
    pub fn show_window_near_cursor(window: &WebviewWindow, activate: bool) {
        win_window::show_window_near_cursor(window, activate);
    }
    pub fn hide_window(window: &WebviewWindow) {
        win_window::hide_window(window);
    }
    pub fn toggle_window_near_cursor(window: &WebviewWindow) {
        win_window::toggle_window_near_cursor(window);
    }
    /// Must run on the main (STA) thread. `DoDragDrop` blocks until the drag ends.
    pub fn start_files_drag(paths: Vec<String>, ids: Vec<String>, tx: DragResultSender) {
        let _ = tx.send(win_ole::start_native_files_drag_on_sta(paths, ids));
    }
    pub fn start_text_drag(text: String, id: String, tx: DragResultSender) {
        let _ = tx.send(win_ole::start_native_text_drag_on_sta(text, id));
    }
    pub fn clipboard_set_files(w: &WebviewWindow, paths: &[String], is_cut: bool) -> Result<(), String> {
        win_clipboard::set_clipboard_files(win_window::extract_hwnd(w)?, paths, is_cut)
    }
    pub fn clipboard_set_text(w: &WebviewWindow, text: &str) -> Result<(), String> {
        win_clipboard::set_clipboard_text(win_window::extract_hwnd(w)?, text)
    }
    pub fn clipboard_read(w: &WebviewWindow) -> Result<ClipboardContent, String> {
        win_clipboard::read_clipboard(win_window::extract_hwnd(w)?)
    }
}

// ---------------------------------------------------------------- macOS

#[cfg(target_os = "macos")]
mod imp {
    use super::*;
    use crate::{mac_clipboard, mac_dnd, mac_window};

    pub fn apply_glass_effects(window: &WebviewWindow) {
        mac_window::apply_glass_effects(window);
    }
    /// The vibrancy view follows the window appearance by itself.
    pub fn apply_window_theme(_window: &WebviewWindow, _dark: bool) {}
    pub fn install_drop_target(app: &AppHandle, window: &WebviewWindow) -> Result<(), String> {
        mac_dnd::install(app, window)
    }
    pub fn ensure_drop_target(_app: &AppHandle, _window: &WebviewWindow) {}
    pub fn is_window_visible(window: &WebviewWindow) -> bool {
        window.is_visible().unwrap_or(false)
    }
    pub fn show_window_near_cursor(window: &WebviewWindow, activate: bool) {
        mac_window::show_window_near_cursor(window, activate);
    }
    pub fn hide_window(window: &WebviewWindow) {
        mac_window::hide_window(window);
    }
    pub fn toggle_window_near_cursor(window: &WebviewWindow) {
        if is_window_visible(window) {
            hide_window(window);
        } else {
            show_window_near_cursor(window, true);
        }
    }
    /// Must run on the main thread. Returns immediately; the result is sent when the session ends.
    pub fn start_files_drag(paths: Vec<String>, ids: Vec<String>, tx: DragResultSender) {
        mac_dnd::start_files_drag(paths, ids, tx);
    }
    pub fn start_text_drag(text: String, id: String, tx: DragResultSender) {
        mac_dnd::start_text_drag(text, id, tx);
    }
    pub fn clipboard_set_files(_w: &WebviewWindow, paths: &[String], is_cut: bool) -> Result<(), String> {
        mac_clipboard::set_clipboard_files(paths, is_cut)
    }
    pub fn clipboard_set_text(_w: &WebviewWindow, text: &str) -> Result<(), String> {
        mac_clipboard::set_clipboard_text(text)
    }
    pub fn clipboard_read(_w: &WebviewWindow) -> Result<ClipboardContent, String> {
        mac_clipboard::read_clipboard()
    }
}

pub use imp::*;

// ---------------------------------------------------------------- Shell helpers

/// Opens a file, app bundle, document or script with the OS default handler.
#[cfg(target_os = "macos")]
pub fn launch_path(path: &std::path::Path) -> Result<(), String> {
    std::process::Command::new("open")
        .arg(path)
        .spawn()
        .map(|_| ())
        .map_err(|e| crate::tr!(format!("Could not launch “{}”: {e}", path.display()), format!("Konnte »{}« nicht starten: {e}", path.display())))
}

/// Reveals a file in Finder, or opens a folder.
#[cfg(target_os = "macos")]
pub fn open_in_file_manager(path: &std::path::Path) -> Result<(), String> {
    let mut cmd = std::process::Command::new("open");
    if path.is_file() {
        cmd.arg("-R");
    } else {
        let _ = std::fs::create_dir_all(path);
    }
    cmd.arg(path)
        .spawn()
        .map(|_| ())
        .map_err(|e| crate::tr!(format!("Could not open Finder: {e}"), format!("Finder konnte nicht geöffnet werden: {e}")))
}

/// Folder of the front Finder window, or the Desktop when no window is open.
/// macOS asks once whether QuickDrop may control Finder.
#[cfg(target_os = "macos")]
pub fn front_file_manager_folder() -> Result<std::path::PathBuf, String> {
    const SCRIPT: &str = r#"tell application "Finder"
        if (count of Finder windows) > 0 then
            return POSIX path of (target of front Finder window as alias)
        else
            return POSIX path of (desktop as alias)
        end if
    end tell"#;
    let out = std::process::Command::new("/usr/bin/osascript")
        .args(["-e", SCRIPT])
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        // -1743: the user has not allowed (or has denied) controlling Finder
        return Err(if err.contains("-1743") {
            crate::tr!(
                "Allow QuickDrop to control Finder: System Settings → Privacy & Security → Automation.",
                "Erlaube QuickDrop, den Finder zu steuern: Systemeinstellungen → Datenschutz & Sicherheit → Automation."
            )
        } else {
            crate::tr!(
                "The front Finder window does not show a folder.",
                "Das vorderste Finder-Fenster zeigt keinen Ordner."
            )
        }
        .to_string());
    }
    let raw = String::from_utf8_lossy(&out.stdout);
    let path = std::path::PathBuf::from(raw.trim_end_matches('\n'));
    if path.is_dir() {
        Ok(path)
    } else {
        Err(crate::tr!(
            "The front Finder window does not show a folder.",
            "Das vorderste Finder-Fenster zeigt keinen Ordner."
        )
        .to_string())
    }
}

/// Explorer pastes cut files as a move, so Windows needs no replacement for it.
#[cfg(target_os = "windows")]
pub fn front_file_manager_folder() -> Result<std::path::PathBuf, String> {
    Err(crate::tr!("Only available on macOS.", "Nur unter macOS verfügbar.").to_string())
}
