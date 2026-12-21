//! macOS clipboard via `NSPasteboard` (file URLs + plain text).

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, ProtocolObject};
use objc2::ClassType;
use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString, NSPasteboardWriting};
use objc2_foundation::{NSArray, NSString, NSURL};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", content = "data", rename_all = "lowercase")]
pub enum ClipboardContent {
    Files(Vec<String>),
    Text(String),
    Empty,
}

/// Puts file URLs on the general pasteboard. macOS has no "cut" flag for files:
/// Finder decides between ⌘V (copy) and ⌥⌘V (move) itself, so `is_cut` is ignored.
pub fn set_clipboard_files(paths: &[String], _is_cut: bool) -> Result<(), String> {
    let urls: Vec<Retained<ProtocolObject<dyn NSPasteboardWriting>>> = paths
        .iter()
        .filter(|p| std::path::Path::new(p).exists())
        .map(|p| {
            let url = NSURL::fileURLWithPath(&NSString::from_str(p));
            ProtocolObject::from_retained(url)
        })
        .collect();
    if urls.is_empty() {
        return Err(crate::tr!("No valid files to copy.", "Keine gültigen Dateien zum Kopieren.").to_string());
    }
    let array = NSArray::from_retained_slice(&urls);
    let pb = NSPasteboard::generalPasteboard();
    pb.clearContents();
    if pb.writeObjects(&array) {
        Ok(())
    } else {
        Err(crate::tr!("Could not write to the clipboard.", "Zwischenablage konnte nicht beschrieben werden.").to_string())
    }
}

pub fn set_clipboard_text(text: &str) -> Result<(), String> {
    unsafe {
        let pb = NSPasteboard::generalPasteboard();
        pb.clearContents();
        if pb.setString_forType(&NSString::from_str(text), NSPasteboardTypeString) {
            Ok(())
        } else {
            Err(crate::tr!("Could not copy text to the clipboard.", "Text konnte nicht in die Zwischenablage kopiert werden.").to_string())
        }
    }
}

/// Reads file paths (`public.file-url`) from a pasteboard, resolving file reference URLs.
pub fn file_paths_from_pasteboard(pb: &NSPasteboard) -> Vec<String> {
    let mut out = Vec::new();
    unsafe {
        let classes = NSArray::from_slice(&[NSURL::class()]);
        if let Some(items) = pb.readObjectsForClasses_options(&classes, None) {
            for item in items.iter() {
                let obj: &AnyObject = &item;
                if let Some(url) = obj.downcast_ref::<NSURL>() {
                    if !url.isFileURL() {
                        continue;
                    }
                    if let Some(path) = url.filePathURL().and_then(|u| u.path()) {
                        out.push(path.to_string());
                    }
                }
            }
        }
    }
    out
}

pub fn text_from_pasteboard(pb: &NSPasteboard) -> Option<String> {
    unsafe { pb.stringForType(NSPasteboardTypeString) }.map(|s| s.to_string())
}

pub fn read_clipboard() -> Result<ClipboardContent, String> {
    let pb = NSPasteboard::generalPasteboard();
    let files = file_paths_from_pasteboard(&pb);
    if !files.is_empty() {
        return Ok(ClipboardContent::Files(files));
    }
    match text_from_pasteboard(&pb) {
        Some(t) if !t.is_empty() => Ok(ClipboardContent::Text(t)),
        _ => Ok(ClipboardContent::Empty),
    }
}
