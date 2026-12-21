use serde::Serialize;
use std::cell::Cell;
use std::collections::HashSet;
use std::mem::size_of;
use std::ptr::{copy_nonoverlapping, null_mut};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter, WebviewWindow};
use windows::core::{implement, HSTRING, PCWSTR};
use windows::Win32::Foundation::{
    GlobalFree, BOOL, DRAGDROP_E_INVALIDHWND, DRAGDROP_S_CANCEL, DRAGDROP_S_DROP,
    DRAGDROP_S_USEDEFAULTCURSORS, DV_E_FORMATETC, E_NOTIMPL, E_UNEXPECTED, HWND, LPARAM, POINT,
    POINTL, S_FALSE, S_OK,
};
use windows::Win32::Graphics::Gdi::ScreenToClient;
use windows::Win32::System::Com::{
    CoTaskMemFree, IAdviseSink, IDataObject, IDataObject_Impl, IEnumFORMATETC, DATADIR_GET,
    DVASPECT_CONTENT, FORMATETC, STGMEDIUM, STGMEDIUM_0, TYMED_HGLOBAL,
};
use windows::Win32::System::Memory::{
    GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE, GMEM_ZEROINIT,
};
use windows::Win32::System::Ole::{
    DoDragDrop, OleInitialize, RegisterDragDrop, ReleaseStgMedium, RevokeDragDrop, CF_HDROP,
    CF_TEXT, CF_UNICODETEXT, DROPEFFECT, DROPEFFECT_COPY, DROPEFFECT_LINK, DROPEFFECT_MOVE,
    DROPEFFECT_NONE, IDropSource, IDropSource_Impl, IDropTarget, IDropTarget_Impl,
};
use windows::Win32::System::SystemServices::{MK_LBUTTON, MODIFIERKEYS_FLAGS};
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::Shell::Common::ITEMIDLIST;
use windows::Win32::UI::Shell::{
    DragQueryFileW, IShellItemArray, SHCreateDataObject, SHCreateShellItemArrayFromDataObject,
    SHCreateStdEnumFmtEtc, SHParseDisplayName, HDROP, SIGDN_FILESYSPATH,
};
use windows::Win32::UI::WindowsAndMessaging::EnumChildWindows;

/// Tracks HWNDs (top-level + WebView2 children) that already have our `QuickDropTarget` installed.
static REGISTERED_DROP_HWNDS: OnceLock<Mutex<HashSet<isize>>> = OnceLock::new();

fn registered_hwnds() -> &'static Mutex<HashSet<isize>> {
    REGISTERED_DROP_HWNDS.get_or_init(|| Mutex::new(HashSet::new()))
}

/// Tracks shelf item IDs currently being dragged out from QuickDrop itself,
/// so dropping them onto a QuickDrop tile automatically removes them from the Shelf.
static INTERNAL_DRAG_IDS: OnceLock<Mutex<Vec<String>>> = OnceLock::new();

fn internal_drag_store() -> &'static Mutex<Vec<String>> {
    INTERNAL_DRAG_IDS.get_or_init(|| Mutex::new(Vec::new()))
}

fn set_internal_drag_ids(ids: Vec<String>) {
    if let Ok(mut guard) = internal_drag_store().lock() {
        *guard = ids;
    }
}

fn current_internal_drag_ids() -> Vec<String> {
    internal_drag_store()
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OleDragEventPayload {
    pub phase: &'static str, // "enter" | "over" | "leave" | "drop"
    pub x: f64,
    pub y: f64,
    pub kind: &'static str, // "files" | "text" | "none"
    pub files: Vec<String>,
    pub text: Option<String>,
    pub from_shelf_ids: Vec<String>,
}

/// Revokes WebView2's own `IDropTarget` on every descendant child HWND (`Chrome_WidgetWin_0`,
/// `Chrome_WidgetWin_1`, etc.) and registers OUR unified `QuickDropTarget` directly on each valid
/// child HWND (matching how `wry` hooks WebView2), while mapping coordinates against `top_hwnd`.
pub fn ensure_drop_targets_attached(app: &AppHandle, top_hwnd: HWND) {
    unsafe {
        let _ = OleInitialize(None);
    }

    // Collect top_hwnd + all descendant WebView2 child HWNDs
    let mut all_hwnds: Vec<HWND> = vec![top_hwnd];
    unsafe extern "system" fn collect_child_proc(child: HWND, lparam: LPARAM) -> BOOL {
        let list = &mut *(lparam.0 as *mut Vec<HWND>);
        list.push(child);
        BOOL(1)
    }
    unsafe {
        let ptr = (&mut all_hwnds as *mut Vec<HWND>) as isize;
        let _ = EnumChildWindows(top_hwnd, Some(collect_child_proc), LPARAM(ptr));
    }

    let Ok(mut reg_set) = registered_hwnds().lock() else {
        return;
    };

    for hwnd in all_hwnds {
        let key = hwnd.0 as isize;
        if reg_set.contains(&key) {
            continue;
        }
        unsafe {
            let revoke_res = RevokeDragDrop(hwnd);
            if revoke_res == Err(DRAGDROP_E_INVALIDHWND.into()) {
                continue;
            }
            let target: IDropTarget = QuickDropTarget {
                app: app.clone(),
                top_hwnd,
                active_kind: Cell::new("none"),
                last_x: Cell::new(-9999),
                last_y: Cell::new(-9999),
            }
            .into();
            if RegisterDragDrop(hwnd, &target).is_ok() {
                reg_set.insert(key);
            }
        }
    }
}

/// Initializes OLE on the main STA thread and attaches our `IDropTarget` to the top-level window
/// and all current WebView2 child HWNDs.
pub fn install_window_drop_target(app: &AppHandle, window: &WebviewWindow) -> Result<(), String> {
    let hwnd = crate::win_window::extract_hwnd(window)?;
    ensure_drop_targets_attached(app, hwnd);
    Ok(())
}

#[implement(IDropTarget)]
struct QuickDropTarget {
    app: AppHandle,
    top_hwnd: HWND,
    active_kind: Cell<&'static str>,
    last_x: Cell<i32>,
    last_y: Cell<i32>,
}

impl QuickDropTarget {
    fn screen_to_logical(&self, pt: &POINTL) -> (f64, f64) {
        unsafe {
            let mut client = POINT { x: pt.x, y: pt.y };
            let _ = ScreenToClient(self.top_hwnd, &mut client);
            let dpi = GetDpiForWindow(self.top_hwnd);
            let scale = if dpi > 0 {
                dpi as f64 / 96.0
            } else {
                1.0
            };
            (client.x as f64 / scale, client.y as f64 / scale)
        }
    }

    /// Always prefer DROPEFFECT_COPY in the OLE handshake so Windows Explorer never
    /// auto-deletes source files behind our back when parking items into the Shelf.
    fn pick_safe_effect(allowed: DROPEFFECT) -> DROPEFFECT {
        if (allowed & DROPEFFECT_COPY) != DROPEFFECT_NONE {
            DROPEFFECT_COPY
        } else if (allowed & DROPEFFECT_MOVE) != DROPEFFECT_NONE {
            DROPEFFECT_MOVE
        } else if (allowed & DROPEFFECT_LINK) != DROPEFFECT_NONE {
            DROPEFFECT_LINK
        } else {
            DROPEFFECT_NONE
        }
    }
}

impl IDropTarget_Impl for QuickDropTarget_Impl {
    fn DragEnter(
        &self,
        pdataobj: Option<&IDataObject>,
        _grfkeystate: MODIFIERKEYS_FLAGS,
        pt: &POINTL,
        pdweffect: *mut DROPEFFECT,
    ) -> windows_core::Result<()> {
        let mut kind = "none";
        if let Some(obj) = pdataobj {
            if has_format(obj, CF_HDROP.0) || has_shell_items(obj) {
                kind = "files";
            } else if has_format(obj, CF_UNICODETEXT.0) || has_format(obj, CF_TEXT.0) {
                kind = "text";
            }
        }

        self.active_kind.set(kind);
        self.last_x.set(pt.x);
        self.last_y.set(pt.y);

        unsafe {
            if !pdweffect.is_null() {
                if kind == "none" {
                    *pdweffect = DROPEFFECT_NONE;
                } else {
                    *pdweffect = QuickDropTarget::pick_safe_effect(*pdweffect);
                }
            }
        }

        if kind != "none" {
            let (x, y) = self.screen_to_logical(pt);
            let _ = self.app.emit(
                "quickdrop://ole-drag",
                OleDragEventPayload {
                    phase: "enter",
                    x,
                    y,
                    kind,
                    files: Vec::new(),
                    text: None,
                    from_shelf_ids: current_internal_drag_ids(),
                },
            );
        }

        Ok(())
    }

    fn DragOver(
        &self,
        _grfkeystate: MODIFIERKEYS_FLAGS,
        pt: &POINTL,
        pdweffect: *mut DROPEFFECT,
    ) -> windows_core::Result<()> {
        let kind = self.active_kind.get();
        unsafe {
            if !pdweffect.is_null() {
                if kind == "none" {
                    *pdweffect = DROPEFFECT_NONE;
                } else {
                    *pdweffect = QuickDropTarget::pick_safe_effect(*pdweffect);
                }
            }
        }

        if kind != "none" {
            let moved = (pt.x - self.last_x.get()).abs() + (pt.y - self.last_y.get()).abs();
            if moved >= 2 {
                self.last_x.set(pt.x);
                self.last_y.set(pt.y);
                let (x, y) = self.screen_to_logical(pt);
                let _ = self.app.emit(
                    "quickdrop://ole-drag",
                    OleDragEventPayload {
                        phase: "over",
                        x,
                        y,
                        kind,
                        files: Vec::new(),
                        text: None,
                        from_shelf_ids: current_internal_drag_ids(),
                    },
                );
            }
        }

        Ok(())
    }

    fn DragLeave(&self) -> windows_core::Result<()> {
        self.active_kind.set("none");
        let _ = self.app.emit(
            "quickdrop://ole-drag",
            OleDragEventPayload {
                phase: "leave",
                x: 0.0,
                y: 0.0,
                kind: "none",
                files: Vec::new(),
                text: None,
                from_shelf_ids: Vec::new(),
            },
        );
        Ok(())
    }

    fn Drop(
        &self,
        pdataobj: Option<&IDataObject>,
        _grfkeystate: MODIFIERKEYS_FLAGS,
        pt: &POINTL,
        pdweffect: *mut DROPEFFECT,
    ) -> windows_core::Result<()> {
        let (x, y) = self.screen_to_logical(pt);
        self.active_kind.set("none");

        let mut files = Vec::new();
        let mut text = None;

        if let Some(obj) = pdataobj {
            files = extract_hdrop_files(obj);
            if files.is_empty() {
                text = extract_unicode_or_ansi_text(obj);
            }
        }

        let kind = if !files.is_empty() {
            "files"
        } else if text.is_some() {
            "text"
        } else {
            "none"
        };

        unsafe {
            if !pdweffect.is_null() {
                if kind == "none" {
                    *pdweffect = DROPEFFECT_NONE;
                } else {
                    *pdweffect = QuickDropTarget::pick_safe_effect(*pdweffect);
                }
            }
        }

        if kind != "none" {
            let _ = self.app.emit(
                "quickdrop://ole-drag",
                OleDragEventPayload {
                    phase: "drop",
                    x,
                    y,
                    kind,
                    files,
                    text,
                    from_shelf_ids: current_internal_drag_ids(),
                },
            );
        } else {
            let _ = self.app.emit(
                "quickdrop://ole-drag",
                OleDragEventPayload {
                    phase: "leave",
                    x: 0.0,
                    y: 0.0,
                    kind: "none",
                    files: Vec::new(),
                    text: None,
                    from_shelf_ids: Vec::new(),
                },
            );
        }

        Ok(())
    }
}

fn make_formatetc(cf: u16) -> FORMATETC {
    FORMATETC {
        cfFormat: cf,
        ptd: null_mut(),
        dwAspect: DVASPECT_CONTENT.0,
        lindex: -1,
        tymed: TYMED_HGLOBAL.0 as u32,
    }
}

fn has_format(obj: &IDataObject, cf: u16) -> bool {
    let fmt = make_formatetc(cf);
    unsafe { obj.QueryGetData(&fmt) == S_OK }
}

fn has_shell_items(obj: &IDataObject) -> bool {
    unsafe {
        SHCreateShellItemArrayFromDataObject::<_, IShellItemArray>(obj)
            .and_then(|arr| arr.GetCount())
            .map(|c| c > 0)
            .unwrap_or(false)
    }
}

fn extract_hdrop_files(obj: &IDataObject) -> Vec<String> {
    let fmt = make_formatetc(CF_HDROP.0);
    let mut out = Vec::new();
    unsafe {
        if let Ok(mut medium) = obj.GetData(&fmt) {
            let hdrop = HDROP(medium.u.hGlobal.0);
            if !hdrop.0.is_null() {
                let count = DragQueryFileW(hdrop, 0xFFFF_FFFF, None);
                for i in 0..count {
                    let len = DragQueryFileW(hdrop, i, None);
                    if len > 0 {
                        let mut buf = vec![0u16; (len + 1) as usize];
                        let copied = DragQueryFileW(hdrop, i, Some(&mut buf));
                        if copied > 0 {
                            let s = String::from_utf16_lossy(&buf[..copied as usize]);
                            let clean = s.strip_prefix(r"\\?\").unwrap_or(&s).to_string();
                            out.push(clean);
                        }
                    }
                }
            }
            ReleaseStgMedium(&mut medium);
        }

        // Fallback for long paths (>260 chars) or Shell-Item-only drags
        if out.is_empty() {
            if let Ok(items) = SHCreateShellItemArrayFromDataObject::<_, IShellItemArray>(obj) {
                let count = items.GetCount().unwrap_or(0);
                for i in 0..count {
                    if let Ok(item) = items.GetItemAt(i) {
                        if let Ok(pwstr) = item.GetDisplayName(SIGDN_FILESYSPATH) {
                            if let Ok(s) = pwstr.to_string() {
                                let clean = s.strip_prefix(r"\\?\").unwrap_or(&s).to_string();
                                out.push(clean);
                            }
                            CoTaskMemFree(Some(pwstr.0.cast()));
                        }
                    }
                }
            }
        }
    }
    out
}

fn extract_unicode_or_ansi_text(obj: &IDataObject) -> Option<String> {
    let fmt_w = make_formatetc(CF_UNICODETEXT.0);
    unsafe {
        if let Ok(mut medium) = obj.GetData(&fmt_w) {
            let hglobal = medium.u.hGlobal;
            let ptr = GlobalLock(hglobal);
            let mut result = None;
            if !ptr.is_null() {
                let bytes = GlobalSize(hglobal);
                let max_u16 = bytes / size_of::<u16>();
                let slice = std::slice::from_raw_parts(ptr.cast::<u16>(), max_u16);
                let end = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
                let text = String::from_utf16_lossy(&slice[..end]);
                let _ = GlobalUnlock(hglobal);
                if !text.trim().is_empty() {
                    result = Some(text);
                }
            }
            ReleaseStgMedium(&mut medium);
            if result.is_some() {
                return result;
            }
        }
    }

    let fmt_a = make_formatetc(CF_TEXT.0);
    unsafe {
        if let Ok(mut medium) = obj.GetData(&fmt_a) {
            let hglobal = medium.u.hGlobal;
            let ptr = GlobalLock(hglobal);
            let mut result = None;
            if !ptr.is_null() {
                let bytes = GlobalSize(hglobal);
                let slice = std::slice::from_raw_parts(ptr.cast::<u8>(), bytes);
                let end = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
                let text = String::from_utf8_lossy(&slice[..end]).to_string();
                let _ = GlobalUnlock(hglobal);
                if !text.trim().is_empty() {
                    result = Some(text);
                }
            }
            ReleaseStgMedium(&mut medium);
            return result;
        }
    }

    None
}

// ============================================================================
// Native Win32 OLE Drag-Out (Files via SHCreateDataObject & Text via IDataObject)
// ============================================================================

#[implement(IDropSource)]
struct QuickDropSource;

impl IDropSource_Impl for QuickDropSource_Impl {
    fn QueryContinueDrag(
        &self,
        fescapepressed: BOOL,
        grfkeystate: MODIFIERKEYS_FLAGS,
    ) -> windows_core::HRESULT {
        if fescapepressed.as_bool() {
            DRAGDROP_S_CANCEL
        } else if (grfkeystate & MK_LBUTTON) == MODIFIERKEYS_FLAGS(0) {
            DRAGDROP_S_DROP
        } else {
            S_OK
        }
    }

    fn GiveFeedback(&self, _dweffect: DROPEFFECT) -> windows_core::HRESULT {
        DRAGDROP_S_USEDEFAULTCURSORS
    }
}

/// Starts a native Windows Shell `DoDragDrop` for one or multiple file paths on the STA main thread.
/// Works seamlessly across external apps (Discord, Browser, Explorer) AND QuickDrop's own tiles!
pub fn start_native_files_drag_on_sta(
    paths: Vec<String>,
    shelf_item_ids: Vec<String>,
) -> Result<String, String> {
    let valid_paths: Vec<String> = paths
        .into_iter()
        .map(|p| p.strip_prefix(r"\\?\").unwrap_or(&p).to_string())
        .filter(|p| std::path::Path::new(p).exists())
        .collect();

    if valid_paths.is_empty() {
        return Err(crate::tr!("No valid file paths to drag.", "Keine gültigen Dateipfade zum Ziehen vorhanden.").to_string());
    }

    unsafe {
        let _ = OleInitialize(None);

        let mut pidls: Vec<*mut ITEMIDLIST> = Vec::with_capacity(valid_paths.len());
        for p in &valid_paths {
            let hpath = HSTRING::from(p.as_str());
            let mut pidl: *mut ITEMIDLIST = null_mut();
            if SHParseDisplayName(PCWSTR(hpath.as_ptr()), None, &mut pidl, 0, None).is_ok()
                && !pidl.is_null()
            {
                pidls.push(pidl);
            }
        }

        if pidls.is_empty() {
            return Err(crate::tr!("Could not prepare shell items for dragging.", "Shell-Elemente konnten nicht für Drag-Out vorbereitet werden.").to_string());
        }

        let pidl_const: Vec<*const ITEMIDLIST> =
            pidls.iter().map(|&p| p as *const ITEMIDLIST).collect();

        let data_obj_res: windows_core::Result<IDataObject> =
            SHCreateDataObject(None, Some(&pidl_const), None);

        for pidl in pidls {
            CoTaskMemFree(Some(pidl.cast()));
        }

        let data_obj =
            data_obj_res.map_err(|e| format!("SHCreateDataObject failed: {e}"))?;
        let drop_source: IDropSource = QuickDropSource.into();
        let mut effect = DROPEFFECT_NONE;

        set_internal_drag_ids(shelf_item_ids);
        let hr = DoDragDrop(
            &data_obj,
            &drop_source,
            DROPEFFECT_COPY | DROPEFFECT_MOVE | DROPEFFECT_LINK,
            &mut effect,
        );
        set_internal_drag_ids(Vec::new());

        if hr == DRAGDROP_S_DROP {
            if (effect & DROPEFFECT_MOVE) != DROPEFFECT_NONE {
                Ok("moved".to_string())
            } else {
                Ok("copied".to_string())
            }
        } else {
            Ok("cancelled".to_string())
        }
    }
}

#[implement(IDataObject)]
struct UnicodeTextDataObject {
    text: String,
}

impl IDataObject_Impl for UnicodeTextDataObject_Impl {
    fn GetData(&self, pformatetc: *const FORMATETC) -> windows_core::Result<STGMEDIUM> {
        if pformatetc.is_null() {
            return Err(E_UNEXPECTED.into());
        }
        let fmt = unsafe { &*pformatetc };
        if (fmt.tymed & (TYMED_HGLOBAL.0 as u32)) == 0 {
            return Err(DV_E_FORMATETC.into());
        }

        if fmt.cfFormat == CF_UNICODETEXT.0 {
            let mut wide: Vec<u16> = self.text.encode_utf16().collect();
            wide.push(0);
            let byte_len = wide.len() * size_of::<u16>();
            unsafe {
                let hglobal = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, byte_len)?;
                let ptr = GlobalLock(hglobal);
                if ptr.is_null() {
                    let _ = GlobalFree(hglobal);
                    return Err(E_UNEXPECTED.into());
                }
                copy_nonoverlapping(wide.as_ptr().cast::<u8>(), ptr.cast::<u8>(), byte_len);
                let _ = GlobalUnlock(hglobal);
                return Ok(STGMEDIUM {
                    tymed: TYMED_HGLOBAL.0 as u32,
                    u: STGMEDIUM_0 { hGlobal: hglobal },
                    pUnkForRelease: std::mem::ManuallyDrop::new(None),
                });
            }
        }

        if fmt.cfFormat == CF_TEXT.0 {
            let mut bytes = self.text.as_bytes().to_vec();
            bytes.push(0);
            unsafe {
                let hglobal = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, bytes.len())?;
                let ptr = GlobalLock(hglobal);
                if ptr.is_null() {
                    let _ = GlobalFree(hglobal);
                    return Err(E_UNEXPECTED.into());
                }
                copy_nonoverlapping(bytes.as_ptr(), ptr.cast::<u8>(), bytes.len());
                let _ = GlobalUnlock(hglobal);
                return Ok(STGMEDIUM {
                    tymed: TYMED_HGLOBAL.0 as u32,
                    u: STGMEDIUM_0 { hGlobal: hglobal },
                    pUnkForRelease: std::mem::ManuallyDrop::new(None),
                });
            }
        }

        Err(DV_E_FORMATETC.into())
    }

    fn GetDataHere(
        &self,
        _pformatetc: *const FORMATETC,
        _pmedium: *mut STGMEDIUM,
    ) -> windows_core::Result<()> {
        Err(E_NOTIMPL.into())
    }

    fn QueryGetData(&self, pformatetc: *const FORMATETC) -> windows_core::HRESULT {
        if pformatetc.is_null() {
            return DV_E_FORMATETC;
        }
        let fmt = unsafe { &*pformatetc };
        if (fmt.tymed & (TYMED_HGLOBAL.0 as u32)) != 0
            && (fmt.cfFormat == CF_UNICODETEXT.0 || fmt.cfFormat == CF_TEXT.0)
        {
            S_OK
        } else {
            DV_E_FORMATETC
        }
    }

    fn GetCanonicalFormatEtc(
        &self,
        _pformatectin: *const FORMATETC,
        pformatetcout: *mut FORMATETC,
    ) -> windows_core::HRESULT {
        if !pformatetcout.is_null() {
            unsafe {
                (*pformatetcout).ptd = null_mut();
            }
        }
        E_NOTIMPL
    }

    fn SetData(
        &self,
        _pformatetc: *const FORMATETC,
        _pmedium: *const STGMEDIUM,
        _frelease: BOOL,
    ) -> windows_core::Result<()> {
        Err(E_NOTIMPL.into())
    }

    fn EnumFormatEtc(&self, dwdirection: u32) -> windows_core::Result<IEnumFORMATETC> {
        if dwdirection == DATADIR_GET.0 as u32 {
            let formats = [
                make_formatetc(CF_UNICODETEXT.0),
                make_formatetc(CF_TEXT.0),
            ];
            unsafe { SHCreateStdEnumFmtEtc(&formats) }
        } else {
            Err(E_NOTIMPL.into())
        }
    }

    fn DAdvise(
        &self,
        _pformatetc: *const FORMATETC,
        _advf: u32,
        _padvsink: Option<&IAdviseSink>,
    ) -> windows_core::Result<u32> {
        Err(E_NOTIMPL.into())
    }

    fn DUnadvise(&self, _dwconnection: u32) -> windows_core::Result<()> {
        Err(E_NOTIMPL.into())
    }

    fn EnumDAdvise(&self) -> windows_core::Result<windows::Win32::System::Com::IEnumSTATDATA> {
        Err(E_NOTIMPL.into())
    }
}

/// Starts a native OLE text drag (`CF_UNICODETEXT`) so a Shelf text snippet card can be dragged
/// directly onto a QuickDrop tile (saving as `.md`/`.txt`) OR into any external editor/browser!
pub fn start_native_text_drag_on_sta(
    text: String,
    shelf_item_id: String,
) -> Result<String, String> {
    if text.trim().is_empty() {
        return Err(crate::tr!("Cannot drag empty text.", "Leerer Text kann nicht gezogen werden.").to_string());
    }

    unsafe {
        let _ = OleInitialize(None);
        let data_obj: IDataObject = UnicodeTextDataObject { text }.into();
        let drop_source: IDropSource = QuickDropSource.into();
        let mut effect = DROPEFFECT_NONE;

        set_internal_drag_ids(vec![shelf_item_id]);
        let hr = DoDragDrop(
            &data_obj,
            &drop_source,
            DROPEFFECT_COPY | DROPEFFECT_MOVE,
            &mut effect,
        );
        set_internal_drag_ids(Vec::new());

        if hr == DRAGDROP_S_DROP && effect != DROPEFFECT_NONE {
            Ok("dropped".to_string())
        } else if hr == S_FALSE {
            Ok("cancelled".to_string())
        } else {
            Ok("cancelled".to_string())
        }
    }
}
