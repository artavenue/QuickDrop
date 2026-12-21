//! macOS drag & drop.
//!
//! Drag-In: the `NSDraggingDestination` methods of wry's `WKWebView` subclass are replaced at
//! runtime, so files AND text dropped onto the window are forwarded to the frontend through the
//! same `quickdrop://ole-drag` channel the Windows OLE target uses.
//!
//! Drag-Out: shelf items start a native `NSDraggingSession` (file URLs or plain text) from the
//! webview; the outcome ("moved" / "copied" / "none") is reported when the session ends.

use std::cell::RefCell;
use std::ffi::{c_char, c_void};
use std::sync::atomic::{AtomicPtr, Ordering};
use std::sync::{Mutex, OnceLock};

use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Bool, ProtocolObject, Sel};
use objc2::{define_class, msg_send, sel, AllocAnyThread, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSApplication, NSDragOperation, NSDraggingContext, NSDraggingInfo, NSDraggingItem,
    NSDraggingSession, NSDraggingSource, NSEvent, NSEventModifierFlags, NSEventType, NSImage,
    NSPasteboardWriting, NSView, NSWorkspace,
};
use objc2_foundation::{
    NSArray, NSObject, NSObjectProtocol, NSPoint, NSProcessInfo, NSRect, NSSize, NSString, NSURL,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, WebviewWindow};

use crate::mac_clipboard::{file_paths_from_pasteboard, text_from_pasteboard};
use crate::platform::DragResultSender;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OleDragEventPayload {
    pub phase: &'static str,
    pub x: f64,
    pub y: f64,
    pub kind: &'static str,
    pub files: Vec<String>,
    pub text: Option<String>,
    pub from_shelf_ids: Vec<String>,
}

static APP: OnceLock<AppHandle> = OnceLock::new();
static WEBVIEW: AtomicPtr<AnyObject> = AtomicPtr::new(std::ptr::null_mut());
/// Shelf item ids of the drag session QuickDrop itself is currently running.
static OUTGOING_IDS: Mutex<Vec<String>> = Mutex::new(Vec::new());
static PENDING_RESULT: Mutex<Option<DragResultSender>> = Mutex::new(None);
/// Last payload seen during the current inbound drag (`draggingUpdated` does not re-read the pasteboard).
static CURRENT_IN: Mutex<Option<(&'static str, Vec<String>, Option<String>)>> = Mutex::new(None);

thread_local! {
    static ACTIVE_SOURCE: RefCell<Option<Retained<DragSource>>> = const { RefCell::new(None) };
}

extern "C" {
    fn class_replaceMethod(
        cls: *const AnyClass,
        name: Sel,
        imp: *const c_void,
        types: *const c_char,
    ) -> *const c_void;
}

// ------------------------------------------------------------------ Drag-In

pub fn install(app: &AppHandle, window: &WebviewWindow) -> Result<(), String> {
    let _ = APP.set(app.clone());
    window
        .with_webview(|wv| unsafe {
            let view = wv.inner() as *mut AnyObject;
            if view.is_null() {
                return;
            }
            WEBVIEW.store(view, Ordering::SeqCst);
            let cls: &AnyClass = (*view).class();
            let cls = cls as *const AnyClass;
            // NSDragOperation = NSUInteger ("Q"), BOOL on arm64/x86_64 macOS = "B"/"c"
            #[cfg(target_arch = "aarch64")]
            let bool_types = c"B@:@";
            #[cfg(not(target_arch = "aarch64"))]
            let bool_types = c"c@:@";
            class_replaceMethod(cls, sel!(draggingEntered:), dragging_entered as *const c_void, c"Q@:@".as_ptr());
            class_replaceMethod(cls, sel!(draggingUpdated:), dragging_updated as *const c_void, c"Q@:@".as_ptr());
            class_replaceMethod(cls, sel!(draggingExited:), dragging_exited as *const c_void, c"v@:@".as_ptr());
            class_replaceMethod(cls, sel!(prepareForDragOperation:), prepare_for_drag as *const c_void, bool_types.as_ptr());
            class_replaceMethod(cls, sel!(performDragOperation:), perform_drag as *const c_void, bool_types.as_ptr());
        })
        .map_err(|e| crate::tr!(format!("Webview not reachable: {e}"), format!("Webview nicht erreichbar: {e}")))
}

unsafe fn info_ref<'a>(info: *mut AnyObject) -> &'a ProtocolObject<dyn NSDraggingInfo> {
    &*(info as *const ProtocolObject<dyn NSDraggingInfo>)
}

/// Converts the drag location (window coords, bottom-left origin) to CSS viewport pixels.
unsafe fn css_point(this: *mut AnyObject, info: &ProtocolObject<dyn NSDraggingInfo>) -> (f64, f64) {
    let view = &*(this as *const NSView);
    let loc = info.draggingLocation();
    let p = view.convertPoint_fromView(loc, None);
    let h = view.bounds().size.height;
    let y = if view.isFlipped() { p.y } else { h - p.y };
    (p.x, y)
}

fn read_payload(info: &ProtocolObject<dyn NSDraggingInfo>) -> (&'static str, Vec<String>, Option<String>) {
    let pb = info.draggingPasteboard();
    let files = file_paths_from_pasteboard(&pb);
    if !files.is_empty() {
        return ("files", files, None);
    }
    match text_from_pasteboard(&pb) {
        Some(t) if !t.is_empty() => ("text", Vec::new(), Some(t)),
        _ => ("none", Vec::new(), None),
    }
}

fn emit(phase: &'static str, x: f64, y: f64) {
    let Some(app) = APP.get() else { return };
    let (kind, files, text) = CURRENT_IN
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .unwrap_or(("none", Vec::new(), None));
    let from_shelf_ids = OUTGOING_IDS.lock().map(|g| g.clone()).unwrap_or_default();
    let _ = app.emit(
        "quickdrop://ole-drag",
        OleDragEventPayload { phase, x, y, kind, files, text, from_shelf_ids },
    );
}

extern "C" fn dragging_entered(this: *mut AnyObject, _sel: Sel, info: *mut AnyObject) -> NSDragOperation {
    unsafe {
        let info = info_ref(info);
        if let Ok(mut g) = CURRENT_IN.lock() {
            *g = Some(read_payload(info));
        }
        let (x, y) = css_point(this, info);
        emit("enter", x, y);
    }
    NSDragOperation::Copy
}

extern "C" fn dragging_updated(this: *mut AnyObject, _sel: Sel, info: *mut AnyObject) -> NSDragOperation {
    unsafe {
        let info = info_ref(info);
        let (x, y) = css_point(this, info);
        emit("over", x, y);
    }
    NSDragOperation::Copy
}

extern "C" fn dragging_exited(_this: *mut AnyObject, _sel: Sel, _info: *mut AnyObject) {
    emit("leave", 0.0, 0.0);
    if let Ok(mut g) = CURRENT_IN.lock() {
        *g = None;
    }
}

extern "C" fn prepare_for_drag(_this: *mut AnyObject, _sel: Sel, _info: *mut AnyObject) -> Bool {
    Bool::YES
}

extern "C" fn perform_drag(this: *mut AnyObject, _sel: Sel, info: *mut AnyObject) -> Bool {
    unsafe {
        let info = info_ref(info);
        if let Ok(mut g) = CURRENT_IN.lock() {
            *g = Some(read_payload(info));
        }
        let (x, y) = css_point(this, info);
        emit("drop", x, y);
    }
    if let Ok(mut g) = CURRENT_IN.lock() {
        *g = None;
    }
    Bool::YES
}

// ------------------------------------------------------------------ Drag-Out

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "QuickDropDragSource"]
    struct DragSource;

    unsafe impl NSObjectProtocol for DragSource {}

    unsafe impl NSDraggingSource for DragSource {
        #[unsafe(method(draggingSession:sourceOperationMaskForDraggingContext:))]
        fn operation_mask(
            &self,
            _session: &NSDraggingSession,
            context: NSDraggingContext,
        ) -> NSDragOperation {
            if context == NSDraggingContext::WithinApplication {
                NSDragOperation::Copy
            } else {
                NSDragOperation::Copy | NSDragOperation::Move | NSDragOperation::Generic
            }
        }

        #[unsafe(method(draggingSession:endedAtPoint:operation:))]
        fn ended(&self, _session: &NSDraggingSession, _point: NSPoint, operation: NSDragOperation) {
            let outcome = if operation.contains(NSDragOperation::Move) {
                "moved"
            } else if operation.is_empty() {
                "none"
            } else {
                "copied"
            };
            finish_session(Ok(outcome.to_string()));
        }
    }
);

impl DragSource {
    fn new(mtm: MainThreadMarker) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(());
        unsafe { msg_send![super(this), init] }
    }
}

fn finish_session(result: Result<String, String>) {
    if let Ok(mut ids) = OUTGOING_IDS.lock() {
        ids.clear();
    }
    if let Some(tx) = PENDING_RESULT.lock().ok().and_then(|mut g| g.take()) {
        let _ = tx.send(result);
    }
    ACTIVE_SOURCE.with(|s| s.borrow_mut().take());
}

fn webview() -> Option<&'static NSView> {
    let p = WEBVIEW.load(Ordering::SeqCst);
    if p.is_null() {
        None
    } else {
        Some(unsafe { &*(p as *const NSView) })
    }
}

/// The current mouse event if it is one, otherwise a synthesized left-mouse-dragged event.
fn drag_event(mtm: MainThreadMarker, view: &NSView) -> Option<Retained<NSEvent>> {
    let app = NSApplication::sharedApplication(mtm);
    if let Some(ev) = app.currentEvent() {
        let t = ev.r#type();
        if t == NSEventType::LeftMouseDown || t == NSEventType::LeftMouseDragged {
            return Some(ev);
        }
    }
    let window = view.window()?;
    let loc = window.mouseLocationOutsideOfEventStream();
    NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
        NSEventType::LeftMouseDragged,
        loc,
        NSEventModifierFlags::empty(),
        NSProcessInfo::processInfo().systemUptime(),
        window.windowNumber(),
        None,
        0,
        1,
        1.0,
    )
}

fn begin_session(
    items: Vec<Retained<NSDraggingItem>>,
    ids: Vec<String>,
    tx: DragResultSender,
) {
    let Some(mtm) = MainThreadMarker::new() else {
        let _ = tx.send(Err("Drag muss im Main-Thread starten.".to_string()));
        return;
    };
    let Some(view) = webview() else {
        let _ = tx.send(Err(crate::tr!("Webview not ready.", "Webview nicht bereit.").to_string()));
        return;
    };
    let Some(event) = drag_event(mtm, view) else {
        let _ = tx.send(Err(crate::tr!("No mouse event found for the drag.", "Kein Maus-Event für den Drag gefunden.").to_string()));
        return;
    };

    // Resolve a still-pending previous session as "none".
    finish_session(Ok("none".to_string()));
    if let Ok(mut g) = OUTGOING_IDS.lock() {
        *g = ids;
    }
    if let Ok(mut g) = PENDING_RESULT.lock() {
        *g = Some(tx);
    }

    let source = DragSource::new(mtm);
    let array = NSArray::from_retained_slice(&items);
    let _session = view.beginDraggingSessionWithItems_event_source(
        &array,
        &event,
        ProtocolObject::from_ref(&*source),
    );
    ACTIVE_SOURCE.with(|s| *s.borrow_mut() = Some(source));
}

fn drag_frame(view: &NSView, index: usize) -> NSRect {
    let mtm = MainThreadMarker::new().expect("main thread");
    let loc = view
        .window()
        .map(|w| w.mouseLocationOutsideOfEventStream())
        .unwrap_or(NSPoint::new(0.0, 0.0));
    let p = view.convertPoint_fromView(loc, None);
    let _ = mtm;
    let size = 48.0;
    let offset = (index.min(4) as f64) * 6.0;
    NSRect::new(
        NSPoint::new(p.x - size / 2.0 + offset, p.y - size / 2.0 - offset),
        NSSize::new(size, size),
    )
}

pub fn start_files_drag(paths: Vec<String>, ids: Vec<String>, tx: DragResultSender) {
    let Some(view) = webview() else {
        let _ = tx.send(Err(crate::tr!("Webview not ready.", "Webview nicht bereit.").to_string()));
        return;
    };
    let workspace = NSWorkspace::sharedWorkspace();
    let items: Vec<Retained<NSDraggingItem>> = paths
        .iter()
        .filter(|p| std::path::Path::new(p).exists())
        .enumerate()
        .map(|(i, p)| {
            let ns_path = NSString::from_str(p);
            let url = NSURL::fileURLWithPath(&ns_path);
            let writer: Retained<ProtocolObject<dyn NSPasteboardWriting>> =
                ProtocolObject::from_retained(url);
            let item = NSDraggingItem::initWithPasteboardWriter(NSDraggingItem::alloc(), &writer);
            let icon: Retained<NSImage> = workspace.iconForFile(&ns_path);
            unsafe { item.setDraggingFrame_contents(drag_frame(view, i), Some(&icon)) };
            item
        })
        .collect();
    if items.is_empty() {
        let _ = tx.send(Err(crate::tr!("None of the files exist anymore.", "Keine der Dateien existiert mehr.").to_string()));
        return;
    }
    begin_session(items, ids, tx);
}

pub fn start_text_drag(text: String, id: String, tx: DragResultSender) {
    if text.trim().is_empty() {
        let _ = tx.send(Err(crate::tr!("Cannot drag empty text.", "Leerer Text kann nicht gezogen werden.").to_string()));
        return;
    }
    let Some(view) = webview() else {
        let _ = tx.send(Err(crate::tr!("Webview not ready.", "Webview nicht bereit.").to_string()));
        return;
    };
    let ns_text = NSString::from_str(&text);
    let writer: Retained<ProtocolObject<dyn NSPasteboardWriting>> =
        ProtocolObject::from_retained(ns_text);
    let item = NSDraggingItem::initWithPasteboardWriter(NSDraggingItem::alloc(), &writer);
    #[allow(deprecated)]
    let icon = NSWorkspace::sharedWorkspace().iconForFileType(&NSString::from_str("txt"));
    unsafe { item.setDraggingFrame_contents(drag_frame(view, 0), Some(&icon)) };
    begin_session(vec![item], vec![id], tx);
}
