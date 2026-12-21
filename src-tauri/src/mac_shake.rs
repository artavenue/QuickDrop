//! macOS Mouse-Shake detector (same algorithm as the Windows version).
//! Polls `NSEvent.pressedMouseButtons` / `NSEvent.mouseLocation` only while the left button is
//! held. Needs no Accessibility permission (no event taps).

use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use objc2_app_kit::{NSEvent, NSWorkspace};
use objc2_foundation::NSPoint;
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Copy)]
pub struct ShakeDetectorParams {
    pub enabled: bool,
    pub sensitivity: u8,
    /// On macOS: only react to drags that start in Finder / on the Desktop.
    pub explorer_only: bool,
}

impl Default for ShakeDetectorParams {
    fn default() -> Self {
        Self { enabled: true, sensitivity: 3, explorer_only: false }
    }
}

pub type SharedShakeParams = Arc<Mutex<ShakeDetectorParams>>;

fn lmb_down() -> bool {
    NSEvent::pressedMouseButtons() & 1 != 0
}

fn cursor() -> NSPoint {
    NSEvent::mouseLocation()
}

fn distance(a: NSPoint, b: NSPoint) -> f64 {
    ((b.x - a.x).powi(2) + (b.y - a.y).powi(2)).sqrt()
}

/// Drag must not start in QuickDrop itself, and (optionally) must start in Finder.
fn is_allowed_drag_origin(explorer_only: bool) -> bool {
    let ws = NSWorkspace::sharedWorkspace();
    let Some(front) = ws.frontmostApplication() else { return !explorer_only };
    if front.processIdentifier() == std::process::id() as i32 {
        return false;
    }
    if explorer_only {
        return front
            .bundleIdentifier()
            .map(|b| b.to_string() == "com.apple.finder")
            .unwrap_or(false);
    }
    true
}

pub fn spawn_mouse_shake_detector(app: AppHandle, params: SharedShakeParams) {
    thread::Builder::new()
        .name("quickdrop-shake-detector".to_string())
        .spawn(move || {
            let mut was_down = false;
            let mut safe = false;
            let mut unlocked = false;
            let mut origin = NSPoint::new(0.0, 0.0);
            let mut anchor = origin;
            let mut last_dir: Option<(f64, f64)> = None;
            let mut reversals: Vec<Instant> = Vec::with_capacity(8);
            let mut last_trigger = Instant::now() - Duration::from_secs(5);

            loop {
                let cfg = *params.lock().unwrap();
                if !cfg.enabled {
                    was_down = false;
                    reversals.clear();
                    thread::sleep(Duration::from_millis(120));
                    continue;
                }

                if !lmb_down() {
                    was_down = false;
                    safe = false;
                    unlocked = false;
                    last_dir = None;
                    reversals.clear();
                    thread::sleep(Duration::from_millis(38));
                    continue;
                }

                if !was_down {
                    was_down = true;
                    unlocked = false;
                    last_dir = None;
                    reversals.clear();
                    origin = cursor();
                    anchor = origin;
                    safe = is_allowed_drag_origin(cfg.explorer_only);
                    thread::sleep(Duration::from_millis(16));
                    continue;
                }

                if !safe {
                    thread::sleep(Duration::from_millis(45));
                    continue;
                }

                let curr = cursor();
                if !unlocked {
                    if distance(origin, curr) >= 26.0 {
                        unlocked = true;
                        anchor = curr;
                    } else {
                        thread::sleep(Duration::from_millis(14));
                        continue;
                    }
                }

                // Points are already DPI-independent on macOS.
                let (min_swing, required, window_ms): (f64, usize, u64) =
                    match cfg.sensitivity.clamp(1, 5) {
                        1 => (68.0, 4, 460),
                        2 => (54.0, 3, 480),
                        3 => (42.0, 3, 500),
                        4 => (33.0, 3, 540),
                        _ => (26.0, 2, 540),
                    };

                let dx = curr.x - anchor.x;
                let dy = curr.y - anchor.y;
                let seg = (dx * dx + dy * dy).sqrt();

                if seg >= min_swing {
                    let dir = (dx / seg, dy / seg);
                    let now = Instant::now();
                    if let Some(prev) = last_dir {
                        if prev.0 * dir.0 + prev.1 * dir.1 < -0.35 {
                            reversals.push(now);
                        }
                    }
                    last_dir = Some(dir);
                    anchor = curr;
                    reversals.retain(|t| now.duration_since(*t) <= Duration::from_millis(window_ms));

                    if reversals.len() >= required
                        && now.duration_since(last_trigger) >= Duration::from_millis(900)
                    {
                        last_trigger = now;
                        reversals.clear();
                        last_dir = None;
                        if let Some(win) = app.get_webview_window("main") {
                            if !crate::platform::is_window_visible(&win) {
                                crate::platform::show_window_near_cursor(&win, false);
                            }
                        }
                    }
                }

                thread::sleep(Duration::from_millis(13));
            }
        })
        .expect("Mouse-Shake-Thread konnte nicht gestartet werden");
}
