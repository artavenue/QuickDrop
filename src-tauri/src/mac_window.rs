//! macOS window behaviour: vibrancy, floating over all Spaces, show near cursor without
//! stealing focus (so a running Finder drag is never interrupted), hide back to the menu bar.

use objc2::MainThreadMarker;
use objc2_app_kit::{
    NSApplication, NSEvent, NSScreen, NSWindow, NSWindowCollectionBehavior,
};
use objc2_foundation::{NSPoint, NSRect};
use tauri::window::{Effect, EffectState, EffectsBuilder};
use tauri::{Emitter, WebviewWindow};

/// `NSPopUpMenuWindowLevel` – above normal floating windows and fullscreen apps.
const QUICKDROP_WINDOW_LEVEL: isize = 101;

fn on_main<F: FnOnce() + Send + 'static>(window: &WebviewWindow, f: F) {
    if MainThreadMarker::new().is_some() {
        f();
    } else {
        let _ = window.run_on_main_thread(f);
    }
}

fn ns_window(window: &WebviewWindow) -> Option<&NSWindow> {
    let ptr = window.ns_window().ok()? as *const NSWindow;
    if ptr.is_null() {
        None
    } else {
        Some(unsafe { &*ptr })
    }
}

/// Native `NSVisualEffectView` glass behind the transparent webview plus window flags.
pub fn apply_glass_effects(window: &WebviewWindow) {
    let _ = window.set_effects(
        EffectsBuilder::new()
            .effect(Effect::HudWindow)
            .state(EffectState::Active)
            .radius(18.0)
            .build(),
    );
    let w = window.clone();
    on_main(window, move || {
        if let Some(ns) = ns_window(&w) {
            ns.setLevel(QUICKDROP_WINDOW_LEVEL);
            ns.setCollectionBehavior(
                NSWindowCollectionBehavior::CanJoinAllSpaces
                    | NSWindowCollectionBehavior::FullScreenAuxiliary
                    | NSWindowCollectionBehavior::IgnoresCycle,
            );
            ns.setHidesOnDeactivate(false);
        }
    });
}

/// Shows QuickDrop next to the cursor (preferably to the right, top part above the cursor),
/// clamped to the visible frame of the screen under the cursor. With `activate == false`
/// (Mouse-Shake mid-drag) the window is ordered front without activating QuickDrop.
pub fn show_window_near_cursor(window: &WebviewWindow, activate: bool) {
    let w = window.clone();
    on_main(window, move || {
        let Some(mtm) = MainThreadMarker::new() else { return };
        let Some(ns) = ns_window(&w) else { return };

        let cursor = NSEvent::mouseLocation();
        let frame = ns.frame();
        let (win_w, win_h) = (frame.size.width, frame.size.height);
        let gap = 34.0;
        let pad = 14.0;

        let screens = NSScreen::screens(mtm);
        let screen = screens
            .iter()
            .find(|s| point_in_rect(cursor, s.frame()))
            .or_else(|| NSScreen::mainScreen(mtm));

        let (x, y) = if let Some(screen) = screen {
            let vf = screen.visibleFrame();
            let (vx0, vy0) = (vf.origin.x, vf.origin.y);
            let (vx1, vy1) = (vx0 + vf.size.width, vy0 + vf.size.height);
            let min_x = vx0 + pad;
            let max_x = (vx1 - win_w - pad).max(min_x);
            let min_y = vy0 + pad;
            let max_y = (vy1 - win_h - pad).max(min_y);

            let right_x = cursor.x + gap;
            let left_x = cursor.x - gap - win_w;
            let x = if right_x + win_w <= vx1 - pad {
                right_x
            } else if left_x >= min_x {
                left_x
            } else if (vx1 - cursor.x) >= (cursor.x - vx0) {
                max_x
            } else {
                min_x
            };
            // AppKit is bottom-up: window top sits 2/3 of its height above the cursor.
            let y = (cursor.y - win_h / 3.0).clamp(min_y, max_y);
            (x, y)
        } else {
            (cursor.x + gap, cursor.y - win_h / 3.0)
        };

        ns.setFrameOrigin(NSPoint::new(x.round(), y.round()));
        ns.setLevel(QUICKDROP_WINDOW_LEVEL);

        let app = NSApplication::sharedApplication(mtm);
        app.unhideWithoutActivation();
        if activate {
            #[allow(deprecated)]
            app.activateIgnoringOtherApps(true);
            ns.makeKeyAndOrderFront(None);
        } else {
            ns.orderFrontRegardless();
        }
        let _ = w.emit("quickdrop://window-shown", activate);
    });
}

pub fn hide_window(window: &WebviewWindow) {
    let w = window.clone();
    on_main(window, move || {
        if let Some(ns) = ns_window(&w) {
            ns.orderOut(None);
        }
        // Hand focus back to the previously active app (QuickDrop has no Dock icon).
        if let Some(mtm) = MainThreadMarker::new() {
            let app = NSApplication::sharedApplication(mtm);
            if app.isActive() {
                app.hide(None);
            }
        }
        let _ = w.emit("quickdrop://window-hidden", ());
    });
}

fn point_in_rect(p: NSPoint, r: NSRect) -> bool {
    p.x >= r.origin.x
        && p.x <= r.origin.x + r.size.width
        && p.y >= r.origin.y
        && p.y <= r.origin.y + r.size.height
}
