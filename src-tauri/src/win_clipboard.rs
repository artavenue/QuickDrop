use serde::Serialize;
use std::mem::size_of;
use std::path::PathBuf;
use std::ptr::copy_nonoverlapping;
use std::thread;
use std::time::Duration;
use windows::core::w;
use windows::Win32::Foundation::{GlobalFree, BOOL, HANDLE, HGLOBAL, HWND, POINT};
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard,
    RegisterClipboardFormatW, SetClipboardData,
};
use windows::Win32::System::Memory::{
    GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE, GMEM_ZEROINIT,
};
use windows::Win32::System::Ole::{CF_HDROP, CF_UNICODETEXT};
use windows::Win32::UI::Shell::{DragQueryFileW, DROPFILES, HDROP};

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", content = "data", rename_all = "lowercase")]
pub enum ClipboardContent {
    Files(Vec<String>),
    Text(String),
    Empty,
}

fn open_clipboard_with_retry(hwnd: HWND) -> Result<(), String> {
    for _ in 0..5 {
        if unsafe { OpenClipboard(hwnd).is_ok() } {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(12));
    }
    Err("Windows-Zwischenablage ist momentan durch ein anderes Programm gesperrt.".to_string())
}

/// Places file paths on the Windows Clipboard with `CF_HDROP` + `"Preferred DropEffect"`
/// (`DROPEFFECT_COPY = 1` for Copy, `DROPEFFECT_MOVE = 2` for real Windows Explorer Cut / Strg+X).
pub fn set_clipboard_files(hwnd: HWND, paths: &[String], is_cut: bool) -> Result<(), String> {
    if paths.is_empty() {
        return Err(crate::tr!("No files selected to copy.", "Keine Dateien zum Kopieren ausgewählt.").to_string());
    }

    let mut wide_list: Vec<u16> = Vec::new();
    for raw in paths {
        let cleaned = raw.strip_prefix(r"\\?\").unwrap_or(raw);
        let p = PathBuf::from(cleaned);
        if !p.exists() {
            continue;
        }
        wide_list.extend(cleaned.encode_utf16());
        wide_list.push(0);
    }
    if wide_list.is_empty() {
        return Err(crate::tr!("The selected files no longer exist.", "Die gewählten Dateien existieren nicht mehr.").to_string());
    }
    // Double null terminator for DROPFILES list
    wide_list.push(0);

    let header_bytes = size_of::<DROPFILES>();
    let payload_bytes = wide_list.len() * size_of::<u16>();
    let total_bytes = header_bytes + payload_bytes;

    unsafe {
        let hglobal_files = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, total_bytes)
            .map_err(|e| format!("GlobalAlloc error: {e}"))?;

        let ptr = GlobalLock(hglobal_files);
        if ptr.is_null() {
            let _ = GlobalFree(hglobal_files);
            return Err("GlobalLock failed.".to_string());
        }

        let dropfiles = DROPFILES {
            pFiles: header_bytes as u32,
            pt: POINT { x: 0, y: 0 },
            fNC: BOOL(0),
            fWide: BOOL(1),
        };
        copy_nonoverlapping(
            (&dropfiles as *const DROPFILES).cast::<u8>(),
            ptr.cast::<u8>(),
            header_bytes,
        );
        copy_nonoverlapping(
            wide_list.as_ptr().cast::<u8>(),
            ptr.cast::<u8>().add(header_bytes),
            payload_bytes,
        );
        let _ = GlobalUnlock(hglobal_files);

        // Allocate Preferred DropEffect DWORD (1 = DROPEFFECT_COPY, 2 = DROPEFFECT_MOVE)
        let hglobal_effect = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, size_of::<u32>())
            .map_err(|e| {
                let _ = GlobalFree(hglobal_files);
                format!("GlobalAlloc DropEffect error: {e}")
            })?;

        let effect_ptr = GlobalLock(hglobal_effect);
        if effect_ptr.is_null() {
            let _ = GlobalFree(hglobal_files);
            let _ = GlobalFree(hglobal_effect);
            return Err("GlobalLock DropEffect failed.".to_string());
        }
        let effect_val: u32 = if is_cut { 2 } else { 1 };
        *(effect_ptr.cast::<u32>()) = effect_val;
        let _ = GlobalUnlock(hglobal_effect);

        if let Err(e) = open_clipboard_with_retry(hwnd) {
            let _ = GlobalFree(hglobal_files);
            let _ = GlobalFree(hglobal_effect);
            return Err(e);
        }

        let _ = EmptyClipboard();

        if SetClipboardData(CF_HDROP.0 as u32, HANDLE(hglobal_files.0)).is_err() {
            let _ = GlobalFree(hglobal_files);
            let _ = GlobalFree(hglobal_effect);
            let _ = CloseClipboard();
            return Err("SetClipboardData(CF_HDROP) failed.".to_string());
        }

        let effect_format = RegisterClipboardFormatW(w!("Preferred DropEffect"));
        if effect_format != 0 {
            if SetClipboardData(effect_format, HANDLE(hglobal_effect.0)).is_err() {
                let _ = GlobalFree(hglobal_effect);
            }
        } else {
            let _ = GlobalFree(hglobal_effect);
        }

        let _ = CloseClipboard();
    }

    Ok(())
}

pub fn set_clipboard_text(hwnd: HWND, text: &str) -> Result<(), String> {
    let mut wide: Vec<u16> = text.encode_utf16().collect();
    wide.push(0);
    let byte_len = wide.len() * size_of::<u16>();

    unsafe {
        let hglobal = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, byte_len)
            .map_err(|e| format!("GlobalAlloc error: {e}"))?;
        let ptr = GlobalLock(hglobal);
        if ptr.is_null() {
            let _ = GlobalFree(hglobal);
            return Err("GlobalLock failed.".to_string());
        }
        copy_nonoverlapping(wide.as_ptr().cast::<u8>(), ptr.cast::<u8>(), byte_len);
        let _ = GlobalUnlock(hglobal);

        if let Err(e) = open_clipboard_with_retry(hwnd) {
            let _ = GlobalFree(hglobal);
            return Err(e);
        }
        let _ = EmptyClipboard();
        if SetClipboardData(CF_UNICODETEXT.0 as u32, HANDLE(hglobal.0)).is_err() {
            let _ = GlobalFree(hglobal);
            let _ = CloseClipboard();
            return Err("SetClipboardData(CF_UNICODETEXT) failed.".to_string());
        }
        let _ = CloseClipboard();
    }

    Ok(())
}

/// Reads either copied file paths (`CF_HDROP`) or plain text (`CF_UNICODETEXT`) from the Windows Clipboard.
pub fn read_clipboard(hwnd: HWND) -> Result<ClipboardContent, String> {
    unsafe {
        let has_files = IsClipboardFormatAvailable(CF_HDROP.0 as u32).is_ok();
        let has_text = IsClipboardFormatAvailable(CF_UNICODETEXT.0 as u32).is_ok();

        if !has_files && !has_text {
            return Ok(ClipboardContent::Empty);
        }

        open_clipboard_with_retry(hwnd)?;

        if has_files {
            if let Ok(handle) = GetClipboardData(CF_HDROP.0 as u32) {
                let hdrop = HDROP(handle.0);
                let count = DragQueryFileW(hdrop, 0xFFFF_FFFF, None);
                let mut files = Vec::with_capacity(count as usize);
                for i in 0..count {
                    let len = DragQueryFileW(hdrop, i, None);
                    if len > 0 {
                        let mut buf = vec![0u16; (len + 1) as usize];
                        let copied = DragQueryFileW(hdrop, i, Some(&mut buf));
                        if copied > 0 {
                            let s = String::from_utf16_lossy(&buf[..copied as usize]);
                            files.push(s);
                        }
                    }
                }
                let _ = CloseClipboard();
                if !files.is_empty() {
                    return Ok(ClipboardContent::Files(files));
                }
                return Ok(ClipboardContent::Empty);
            }
        }

        if has_text {
            if let Ok(handle) = GetClipboardData(CF_UNICODETEXT.0 as u32) {
                let hglobal = HGLOBAL(handle.0);
                let ptr = GlobalLock(hglobal);
                if !ptr.is_null() {
                    let byte_size = GlobalSize(hglobal);
                    let max_u16 = byte_size / size_of::<u16>();
                    let slice = std::slice::from_raw_parts(ptr.cast::<u16>(), max_u16);
                    let nul_pos = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
                    let text = String::from_utf16_lossy(&slice[..nul_pos]);
                    let _ = GlobalUnlock(hglobal);
                    let _ = CloseClipboard();
                    if !text.trim().is_empty() {
                        return Ok(ClipboardContent::Text(text));
                    }
                    return Ok(ClipboardContent::Empty);
                }
            }
        }

        let _ = CloseClipboard();
        Ok(ClipboardContent::Empty)
    }
}
