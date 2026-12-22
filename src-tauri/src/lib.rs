#[macro_use]
mod i18n;
mod config;
mod platform;
mod sorter;

#[cfg(target_os = "windows")]
mod mouse_shake;
#[cfg(target_os = "windows")]
mod win_clipboard;
#[cfg(target_os = "windows")]
mod win_ole;
#[cfg(target_os = "windows")]
mod win_window;

#[cfg(target_os = "macos")]
mod mac_clipboard;
#[cfg(target_os = "macos")]
mod mac_dnd;
#[cfg(target_os = "macos")]
#[path = "mac_shake.rs"]
mod mouse_shake;
#[cfg(target_os = "macos")]
mod mac_window;

use config::{import_custom_tile_image, load_or_init_config, save_config, AppConfig, TileAction};
use mouse_shake::{spawn_mouse_shake_detector, ShakeDetectorParams, SharedShakeParams};
use serde::Serialize;
use platform::ClipboardContent;
use sorter::{DropExecutionResult, InspectedFileItem, UndoExecutionResult, UndoManager};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc, Arc, Mutex,
};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, State, WindowEvent,
};
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

pub struct AppState {
    pub config: Mutex<AppConfig>,
    pub effective_hotkey: Mutex<String>,
    pub pinned: AtomicBool,
    pub shake_params: SharedShakeParams,
    pub undo_manager: UndoManager,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapPayload {
    pub config: AppConfig,
    pub effective_hotkey: String,
    pub pinned: bool,
}

#[tauri::command]
fn app_ready(app: AppHandle, state: State<'_, AppState>) -> Result<BootstrapPayload, String> {
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(window) = app_clone.get_webview_window("main") {
            platform::ensure_drop_target(&app_clone, &window);
        }
    });

    let cfg = state.config.lock().map_err(|e| e.to_string())?.clone();
    let hotkey = state
        .effective_hotkey
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    let pinned = state.pinned.load(Ordering::Relaxed);

    Ok(BootstrapPayload {
        config: cfg,
        effective_hotkey: hotkey,
        pinned,
    })
}

#[tauri::command]
fn get_config(state: State<'_, AppState>) -> Result<AppConfig, String> {
    state
        .config
        .lock()
        .map(|c| c.clone())
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn save_app_config(
    app: AppHandle,
    state: State<'_, AppState>,
    mut new_config: AppConfig,
) -> Result<BootstrapPayload, String> {
    new_config.normalize_and_migrate();

    let language_changed = new_config.settings.language
        != state.config.lock().map(|c| c.settings.language.clone()).unwrap_or_default();
    i18n::set_language(&new_config.settings.language);
    if language_changed {
        refresh_tray_language(&app);
    }

    save_config(&app, &new_config)?;

    if let Some(window) = app.get_webview_window("main") {
        apply_appearance(&window, &new_config.settings.appearance);
    }

    // Update live mouse-shake parameters immediately
    if let Ok(mut sp) = state.shake_params.lock() {
        sp.enabled = new_config.settings.shake_enabled;
        sp.sensitivity = new_config.settings.shake_sensitivity;
        sp.explorer_only = new_config.settings.explorer_only_shake;
    }

    // Re-bind global hotkey if changed
    let effective = register_hotkey_with_fallback(&app, &new_config.settings.hotkey);
    if let Ok(mut eh) = state.effective_hotkey.lock() {
        *eh = effective.clone();
    }

    // Sync Windows autostart
    {
        use tauri_plugin_autostart::ManagerExt;
        let autostart = app.autolaunch();
        if new_config.settings.autostart {
            let _ = autostart.enable();
        } else {
            let _ = autostart.disable();
        }
    }

    if let Ok(mut guard) = state.config.lock() {
        *guard = new_config.clone();
    }

    Ok(BootstrapPayload {
        config: new_config,
        effective_hotkey: effective,
        pinned: state.pinned.load(Ordering::Relaxed),
    })
}

/// Applies "light", "dark" or "auto" (follow the system) to the native window. The web UI
/// resolves "auto" itself through `prefers-color-scheme`, which follows the window theme.
fn apply_appearance(window: &tauri::WebviewWindow, appearance: &str) {
    let theme = match appearance {
        "light" => Some(tauri::Theme::Light),
        "dark" => Some(tauri::Theme::Dark),
        _ => None,
    };
    let _ = window.set_theme(theme);
    let resolved = theme.or_else(|| window.theme().ok()).unwrap_or(tauri::Theme::Dark);
    platform::apply_window_theme(window, resolved == tauri::Theme::Dark);
}

#[tauri::command]
fn set_pinned(state: State<'_, AppState>, pinned: bool) -> bool {
    state.pinned.store(pinned, Ordering::Relaxed);
    pinned
}

#[tauri::command]
fn hide_main_window(app: AppHandle, state: State<'_, AppState>, force: bool) {
    if !force && state.pinned.load(Ordering::Relaxed) {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        platform::hide_window(&window);
    }
}

#[tauri::command]
fn inspect_file_paths(paths: Vec<String>) -> Vec<InspectedFileItem> {
    sorter::inspect_paths(&paths)
}

#[tauri::command]
async fn start_shelf_files_drag(
    app: AppHandle,
    paths: Vec<String>,
    shelf_item_ids: Vec<String>,
) -> Result<String, String> {
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        platform::start_files_drag(paths, shelf_item_ids, tx);
    })
    .map_err(|e| crate::tr!(format!("Dispatch to UI thread failed: {e}"), format!("STA-Dispatch fehlgeschlagen: {e}")))?;

    tauri::async_runtime::spawn_blocking(move || {
        rx.recv()
            .unwrap_or_else(|_| Err(crate::tr!("Drag ended unexpectedly.", "Drag-Operation unerwartet beendet.").to_string()))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn start_shelf_text_drag(
    app: AppHandle,
    text: String,
    shelf_item_id: String,
) -> Result<String, String> {
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        platform::start_text_drag(text, shelf_item_id, tx);
    })
    .map_err(|e| crate::tr!(format!("Dispatch to UI thread failed: {e}"), format!("STA-Dispatch fehlgeschlagen: {e}")))?;

    tauri::async_runtime::spawn_blocking(move || {
        rx.recv()
            .unwrap_or_else(|_| Err(crate::tr!("Text drag ended unexpectedly.", "Text-Drag unerwartet beendet.").to_string()))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn clipboard_copy_or_cut_files(
    app: AppHandle,
    paths: Vec<String>,
    is_cut: bool,
) -> Result<(), String> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| crate::tr!("Main window not found.", "Hauptfenster nicht gefunden.").to_string())?;
    platform::clipboard_set_files(&win, &paths, is_cut)
}

#[tauri::command]
fn clipboard_copy_text(app: AppHandle, text: String) -> Result<(), String> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| crate::tr!("Main window not found.", "Hauptfenster nicht gefunden.").to_string())?;
    platform::clipboard_set_text(&win, &text)
}

#[tauri::command]
fn clipboard_read(app: AppHandle) -> Result<ClipboardContent, String> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| crate::tr!("Main window not found.", "Hauptfenster nicht gefunden.").to_string())?;
    platform::clipboard_read(&win)
}

#[tauri::command]
fn drop_onto_tile(
    state: State<'_, AppState>,
    tile_id: String,
    files: Vec<String>,
    text: Option<String>,
    action_override: Option<TileAction>,
) -> Result<DropExecutionResult, String> {
    let tile = {
        let cfg = state.config.lock().map_err(|e| e.to_string())?;
        cfg.find_tile(&tile_id)
            .cloned()
            .ok_or_else(|| crate::tr!("Tile not found.", "Kachel nicht gefunden.").to_string())?
    };

    sorter::execute_tile_drop(
        &tile,
        &files,
        text.as_deref(),
        action_override,
        &state.undo_manager,
    )
}

#[tauri::command]
fn undo_last_drop(state: State<'_, AppState>) -> Result<UndoExecutionResult, String> {
    state.undo_manager.undo_latest()
}

/// Moves shelf files into the folder shown in the front Finder window (macOS). Finder has no
/// "cut" for files, so this replaces it, with the same undo as a drop onto a tile.
#[tauri::command]
async fn move_files_to_front_folder(
    app: AppHandle,
    paths: Vec<String>,
) -> Result<DropExecutionResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = platform::front_file_manager_folder()?;
        let target = config::TileConfig::for_folder(&folder);
        let state = app.state::<AppState>();
        sorter::execute_tile_drop(&target, &paths, None, None, &state.undo_manager)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Turns the latest move into a copy, or the latest copy into a move.
#[tauri::command]
fn switch_last_drop_action(
    state: State<'_, AppState>,
    transaction_id: String,
) -> Result<DropExecutionResult, String> {
    state.undo_manager.switch_latest(&transaction_id)
}

#[tauri::command]
fn import_tile_image(app: AppHandle, source_path: String) -> Result<String, String> {
    import_custom_tile_image(&app, &source_path)
}

/// Lists all direct non-hidden subdirectories of a given folder (sorted alphabetically)
/// for one-click subfolder import into a QuickDrop mode.
#[tauri::command]
fn list_subdirectories(dir_path: String) -> Result<Vec<String>, String> {
    let root = std::path::PathBuf::from(dir_path.trim());
    if !root.is_dir() {
        return Err(crate::tr!("The given path is not a valid folder.", "Der angegebene Pfad ist kein gültiger Ordner.").to_string());
    }

    let mut subdirs: Vec<(String, String)> = Vec::new();
    let entries = std::fs::read_dir(&root)
        .map_err(|e| crate::tr!(format!("Could not read folder: {e}"), format!("Ordner konnte nicht gelesen werden: {e}")))?;

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.')
            || name.eq_ignore_ascii_case("$RECYCLE.BIN")
            || name.eq_ignore_ascii_case("System Volume Information")
        {
            continue;
        }
        subdirs.push((name.to_lowercase(), config::normalize_display_path(&path)));
    }

    subdirs.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(subdirs.into_iter().map(|(_, p)| p).collect())
}

#[tauri::command]
fn launch_app_tile(state: State<'_, AppState>, tile_id: String) -> Result<(), String> {
    let target_path = {
        let cfg = state.config.lock().map_err(|e| e.to_string())?;
        cfg.find_tile(&tile_id)
            .map(|t| t.target_path.clone())
            .ok_or_else(|| crate::tr!("App tile not found.", "App-Kachel nicht gefunden.").to_string())?
    };

    let path = std::path::PathBuf::from(target_path.trim());
    if !path.exists() {
        return Err(crate::tr!(
            format!("File not found: {}", path.display()),
            format!("Datei nicht gefunden: {}", path.display())
        ));
    }

    #[cfg(target_os = "macos")]
    {
        platform::launch_path(&path)
    }

    #[cfg(target_os = "windows")]
    {
    let work_dir = path
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();

    use windows::core::{w, HSTRING, PCWSTR};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let file_h = HSTRING::from(path.to_string_lossy().as_ref());
    let dir_h = HSTRING::from(work_dir.as_str());
    let dir_pcwstr = if work_dir.is_empty() {
        PCWSTR::null()
    } else {
        PCWSTR(dir_h.as_ptr())
    };

    let res = unsafe {
        ShellExecuteW(
            HWND(std::ptr::null_mut()),
            w!("open"),
            PCWSTR(file_h.as_ptr()),
            PCWSTR::null(),
            dir_pcwstr,
            SW_SHOWNORMAL,
        )
    };

    // ShellExecuteW returns an HINSTANCE > 32 on success
    if (res.0 as isize) <= 32 {
        let code = res.0 as isize;
        return Err(crate::tr!(
            format!("Could not launch “{}” (error code {}).", path.display(), code),
            format!("Konnte »{}« nicht starten (Fehlercode {}).", path.display(), code)
        ));
    }

    Ok(())
    }
}

#[tauri::command]
fn open_tile_folder(state: State<'_, AppState>, tile_id: String) -> Result<(), String> {
    let target_path = {
        let cfg = state.config.lock().map_err(|e| e.to_string())?;
        cfg.find_tile(&tile_id)
            .map(|t| t.target_path.clone())
            .ok_or_else(|| crate::tr!("Tile not found.", "Kachel nicht gefunden.").to_string())?
    };
    let path = std::path::PathBuf::from(&target_path);

    #[cfg(target_os = "macos")]
    {
        platform::open_in_file_manager(&path)
    }

    #[cfg(target_os = "windows")]
    {
    use std::process::Command;
    if path.is_file() {
        Command::new("explorer.exe")
            .arg(format!("/select,{}", path.display()))
            .spawn()
            .map_err(|e| crate::tr!(format!("Could not open Explorer: {e}"), format!("Explorer konnte nicht geöffnet werden: {e}")))?;
        return Ok(());
    }
    let _ = std::fs::create_dir_all(&path);
    Command::new("explorer.exe")
        .arg(&path)
        .spawn()
        .map_err(|e| crate::tr!(format!("Could not open Explorer: {e}"), format!("Explorer konnte nicht geöffnet werden: {e}")))?;
    Ok(())
    }
}

/// Registers the requested global shortcut; if `Alt+Space` is already taken (e.g. PowerToys Run),
/// gracefully falls back to `Alt+Q` so QuickDrop always responds out of the box.
fn register_hotkey_with_fallback(app: &AppHandle, desired: &str) -> String {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();

    let candidates = if desired.eq_ignore_ascii_case("Alt+Space") {
        vec![desired.to_string(), "Alt+Q".to_string()]
    } else {
        vec![
            desired.to_string(),
            "Alt+Space".to_string(),
            "Alt+Q".to_string(),
        ]
    };

    for candidate in candidates {
        let trimmed = candidate.trim();
        if trimmed.is_empty() {
            continue;
        }
        if gs
            .on_shortcut(trimmed, move |app_handle, _shortcut, event| {
                if event.state == ShortcutState::Pressed {
                    if let Some(window) = app_handle.get_webview_window("main") {
                        platform::toggle_window_near_cursor(&window);
                    }
                }
            })
            .is_ok()
        {
            return trimmed.to_string();
        }
    }

    desired.to_string()
}

struct TrayItems {
    open: MenuItem<tauri::Wry>,
    settings: MenuItem<tauri::Wry>,
    shake: CheckMenuItem<tauri::Wry>,
    quit: MenuItem<tauri::Wry>,
}

fn tray_label(id: &str) -> &'static str {
    match id {
        "open" => tr!("Open QuickDrop", "QuickDrop öffnen"),
        "settings" => tr!("Settings…", "Einstellungen…"),
        "toggle_shake" => tr!("Mouse shake enabled", "Mouse-Shake aktiv"),
        _ => tr!("Quit", "Beenden"),
    }
}

/// Re-applies tray menu labels and tooltip after the UI language changed.
fn refresh_tray_language(app: &AppHandle) {
    if let Some(items) = app.try_state::<TrayItems>() {
        let _ = items.open.set_text(tray_label("open"));
        let _ = items.settings.set_text(tray_label("settings"));
        let _ = items.shake.set_text(tray_label("toggle_shake"));
        let _ = items.quit.set_text(tray_label("quit"));
    }
    if let Some(tray) = app.tray_by_id("quickdrop-tray") {
        let _ = tray.set_tooltip(Some(tr!(
            "QuickDrop – Shelf & Quick Sorter",
            "QuickDrop – Ablage & Quick-Sorter"
        )));
    }
}

fn setup_system_tray(app: &AppHandle, initial_shake_enabled: bool) -> tauri::Result<()> {
    let open_item = MenuItem::with_id(app, "open", tray_label("open"), true, None::<&str>)?;
    let settings_item =
        MenuItem::with_id(app, "settings", tray_label("settings"), true, None::<&str>)?;
    let shake_toggle = CheckMenuItem::with_id(
        app,
        "toggle_shake",
        tray_label("toggle_shake"),
        true,
        initial_shake_enabled,
        None::<&str>,
    )?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit", tray_label("quit"), true, None::<&str>)?;
    app.manage(TrayItems {
        open: open_item.clone(),
        settings: settings_item.clone(),
        shake: shake_toggle.clone(),
        quit: quit_item.clone(),
    });

    let menu = Menu::with_items(
        app,
        &[&open_item, &settings_item, &shake_toggle, &sep, &quit_item],
    )?;

    let shake_toggle_clone = shake_toggle.clone();

    let mut builder = TrayIconBuilder::with_id("quickdrop-tray")
        .tooltip(crate::tr!("QuickDrop – Shelf & Quick Sorter", "QuickDrop – Ablage & Quick-Sorter"))
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app_handle, event| match event.id.as_ref() {
            "open" => {
                if let Some(win) = app_handle.get_webview_window("main") {
                    platform::show_window_near_cursor(&win, true);
                }
            }
            "settings" => {
                if let Some(win) = app_handle.get_webview_window("main") {
                    platform::show_window_near_cursor(&win, true);
                    let _ = win.emit("quickdrop://open-settings", ());
                }
            }
            "toggle_shake" => {
                let is_checked = shake_toggle_clone.is_checked().unwrap_or(true);
                let state = app_handle.state::<AppState>();
                if let Ok(mut sp) = state.shake_params.lock() {
                    sp.enabled = is_checked;
                }
                let updated_cfg = if let Ok(mut cfg) = state.config.lock() {
                    cfg.settings.shake_enabled = is_checked;
                    let c = cfg.clone();
                    let _ = save_config(app_handle, &c);
                    Some(c)
                } else {
                    None
                };
                if let Some(c) = updated_cfg {
                    let _ = app_handle.emit("quickdrop://config-updated", c);
                }
            }
            "quit" => {
                app_handle.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app_handle = tray.app_handle();
                if let Some(win) = app_handle.get_webview_window("main") {
                    platform::toggle_window_near_cursor(&win);
                }
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    let _ = builder.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            None,
        ))
        .setup(|app| {
            // macOS: menu-bar-only app, no Dock icon
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            let handle = app.handle().clone();
            let initial_cfg = load_or_init_config(&handle);
            i18n::set_language(&initial_cfg.settings.language);

            let shake_params: SharedShakeParams = Arc::new(Mutex::new(ShakeDetectorParams {
                enabled: initial_cfg.settings.shake_enabled,
                sensitivity: initial_cfg.settings.shake_sensitivity,
                explorer_only: initial_cfg.settings.explorer_only_shake,
            }));

            let appearance = initial_cfg.settings.appearance.clone();

            let effective_hotkey =
                register_hotkey_with_fallback(&handle, &initial_cfg.settings.hotkey);

            setup_system_tray(&handle, initial_cfg.settings.shake_enabled)?;

            app.manage(AppState {
                config: Mutex::new(initial_cfg),
                effective_hotkey: Mutex::new(effective_hotkey),
                pinned: AtomicBool::new(false),
                shake_params: shake_params.clone(),
                undo_manager: UndoManager::default(),
            });

            if let Some(window) = app.get_webview_window("main") {
                platform::apply_glass_effects(&window);
                apply_appearance(&window, &appearance);
                if let Err(err) = platform::install_drop_target(&handle, &window) {
                    eprintln!("Warning: drop target error: {err}");
                }

                // Intercept window close (Alt+F4) so QuickDrop hides back into the system tray instead of exiting
                let win_clone = window.clone();
                window.on_window_event(move |event| match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        platform::hide_window(&win_clone);
                    }
                    WindowEvent::ThemeChanged(theme) => {
                        platform::apply_window_theme(&win_clone, *theme == tauri::Theme::Dark);
                    }
                    _ => {}
                });
            }

            spawn_mouse_shake_detector(handle, shake_params);

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_ready,
            get_config,
            save_app_config,
            set_pinned,
            hide_main_window,
            inspect_file_paths,
            start_shelf_files_drag,
            start_shelf_text_drag,
            clipboard_copy_or_cut_files,
            clipboard_copy_text,
            clipboard_read,
            drop_onto_tile,
            undo_last_drop,
            switch_last_drop_action,
            move_files_to_front_folder,
            launch_app_tile,
            open_tile_folder,
            import_tile_image,
            list_subdirectories,
        ])
        .run(tauri::generate_context!())
        .expect("Error while starting QuickDrop");
}
