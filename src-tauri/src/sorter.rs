use crate::config::{ConflictMode, TextFormat, TileAction, TileConfig};
use chrono::Local;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use uuid::Uuid;
#[cfg(target_os = "windows")]
use windows::core::{HSTRING, PCWSTR};
#[cfg(target_os = "windows")]
use windows::Win32::Storage::FileSystem::{
    MoveFileExW, MOVEFILE_COPY_ALLOWED, MOVEFILE_REPLACE_EXISTING,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectedFileItem {
    pub path: String,
    pub name: String,
    pub ext: String,
    pub is_dir: bool,
    pub size_bytes: u64,
}

pub fn inspect_paths(paths: &[String]) -> Vec<InspectedFileItem> {
    let mut out = Vec::with_capacity(paths.len());
    for raw in paths {
        let cleaned = raw.strip_prefix(r"\\?\").unwrap_or(raw).trim();
        if cleaned.is_empty() {
            continue;
        }
        let p = Path::new(cleaned);
        let Ok(meta) = fs::metadata(p) else {
            continue;
        };
        let name = p
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| cleaned.to_string());
        let is_dir = meta.is_dir();
        let ext = if is_dir {
            "DIR".to_string()
        } else {
            p.extension()
                .map(|e| e.to_string_lossy().to_uppercase())
                .unwrap_or_else(|| "FILE".to_string())
        };
        let size_bytes = if is_dir { 0 } else { meta.len() };
        out.push(InspectedFileItem {
            path: cleaned.to_string(),
            name,
            ext,
            is_dir,
            size_bytes,
        });
    }
    out
}

#[derive(Debug)]
enum UndoAction {
    MovedItem {
        original_path: PathBuf,
        final_path: PathBuf,
        overwritten_backup: Option<PathBuf>,
    },
    CopiedItem {
        source_path: PathBuf,
        created_path: PathBuf,
        overwritten_backup: Option<PathBuf>,
    },
    CreatedSnippetFile {
        created_path: PathBuf,
        snippet_text: String,
    },
}

impl UndoAction {
    fn source_path(&self) -> Option<&PathBuf> {
        match self {
            UndoAction::MovedItem { original_path, .. } => Some(original_path),
            UndoAction::CopiedItem { source_path, .. } => Some(source_path),
            UndoAction::CreatedSnippetFile { .. } => None,
        }
    }

    /// The files are still where the drop left them, so it can be reverted and redone.
    fn can_switch(&self) -> bool {
        match self {
            UndoAction::MovedItem {
                original_path,
                final_path,
                ..
            } => final_path.exists() && !original_path.exists(),
            UndoAction::CopiedItem {
                source_path,
                created_path,
                ..
            } => source_path.exists() && created_path.exists(),
            UndoAction::CreatedSnippetFile { .. } => false,
        }
    }
}

#[derive(Debug)]
pub struct DropTransaction {
    pub id: String,
    pub summary: String,
    actions: Vec<UndoAction>,
    created_dirs: Vec<PathBuf>,
    /// Tile and action of a file drop, so it can be redone as copy or move afterwards.
    file_drop: Option<(TileConfig, TileAction)>,
}

#[derive(Default)]
pub struct UndoManager {
    history: Mutex<Vec<DropTransaction>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DropExecutionResult {
    pub transaction_id: String,
    pub tile_id: String,
    pub tile_name: String,
    pub summary: String,
    pub processed_count: usize,
    pub destination_dir: String,
    /// What happened to the files (`None` for text snippets).
    pub action: Option<TileAction>,
    /// Whether the drop can still be switched between copy and move.
    pub can_switch: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoExecutionResult {
    pub summary: String,
    pub restored_text: Option<String>,
    pub restored_files: Vec<String>,
}

impl UndoManager {
    pub fn push(&self, tx: DropTransaction) {
        if let Ok(mut guard) = self.history.lock() {
            guard.push(tx);
            if guard.len() > 12 {
                if let Some(evicted) = guard.first() {
                    cleanup_tx_backups(evicted);
                }
                guard.remove(0);
            }
        }
    }

    pub fn undo_latest(&self) -> Result<UndoExecutionResult, String> {
        let tx_opt = self.history.lock().ok().and_then(|mut g| g.pop());
        let Some(tx) = tx_opt else {
            return Err(crate::tr!("Nothing to undo.", "Keine Aktion zum Rückgängigmachen vorhanden.").to_string());
        };
        Self::revert(tx)
    }

    /// Redoes the latest file drop with the other action: a move becomes a copy and vice versa.
    /// Everything is checked before the first file is touched, so a failure loses nothing.
    pub fn switch_latest(&self, transaction_id: &str) -> Result<DropExecutionResult, String> {
        let unavailable = || {
            crate::tr!(
                "This drop can no longer be changed.",
                "Dieser Vorgang lässt sich nicht mehr ändern."
            )
            .to_string()
        };

        let (tx, tile, action) = {
            let mut history = self.history.lock().map_err(|e| e.to_string())?;
            let Some(last) = history.last().filter(|tx| tx.id == transaction_id) else {
                return Err(unavailable());
            };
            let Some((tile, action)) = last.file_drop.clone() else {
                return Err(unavailable());
            };
            if last.actions.is_empty() || !last.actions.iter().all(UndoAction::can_switch) {
                return Err(unavailable());
            }
            let Some(tx) = history.pop() else {
                return Err(unavailable());
            };
            (tx, tile, action)
        };

        let sources: Vec<String> = tx
            .actions
            .iter()
            .filter_map(UndoAction::source_path)
            .map(|p| p.to_string_lossy().to_string())
            .collect();

        Self::revert(tx)?;

        let other = match action {
            TileAction::Move => TileAction::Copy,
            TileAction::Copy => TileAction::Move,
        };
        execute_tile_drop(&tile, &sources, None, Some(other), self)
    }

    fn revert(tx: DropTransaction) -> Result<UndoExecutionResult, String> {
        let mut restored_text: Option<String> = None;
        let mut restored_files: Vec<String> = Vec::new();
        let mut errors: Vec<String> = Vec::new();

        for action in tx.actions.into_iter().rev() {
            match action {
                UndoAction::MovedItem {
                    original_path,
                    final_path,
                    overwritten_backup,
                } => {
                    if final_path.exists() {
                        if let Some(parent) = original_path.parent() {
                            let _ = fs::create_dir_all(parent);
                        }
                        if let Err(e) = move_path_cross_volume(&final_path, &original_path, false) {
                            errors.push(e);
                        } else {
                            restored_files.push(original_path.to_string_lossy().to_string());
                        }
                    }
                    if let Some(backup) = overwritten_backup {
                        if backup.exists() {
                            let _ = move_path_cross_volume(&backup, &final_path, true);
                        }
                    }
                }
                UndoAction::CopiedItem {
                    created_path,
                    overwritten_backup,
                    ..
                } => {
                    if created_path.exists() {
                        let _ = remove_path_any(&created_path);
                    }
                    if let Some(backup) = overwritten_backup {
                        if backup.exists() {
                            let _ = move_path_cross_volume(&backup, &created_path, true);
                        }
                    }
                }
                UndoAction::CreatedSnippetFile {
                    created_path,
                    snippet_text,
                } => {
                    if created_path.exists() {
                        let _ = fs::remove_file(&created_path);
                    }
                    restored_text = Some(snippet_text);
                }
            }
        }

        // Remove newly created directories (e.g. YYYY-MM subfolder) in reverse order if now empty
        for dir in tx.created_dirs.into_iter().rev() {
            let _ = fs::remove_dir(&dir); // fs::remove_dir only removes if empty!
        }

        if !errors.is_empty() {
            return Err(crate::tr!(
                format!("Partially undone ({})", errors.join("; ")),
                format!("Teilweise rückgängig gemacht ({})", errors.join("; "))
            ));
        }

        Ok(UndoExecutionResult {
            summary: crate::tr!(format!("Undone: {}", tx.summary), format!("Rückgängig: {}", tx.summary)),
            restored_text,
            restored_files,
        })
    }
}

fn cleanup_tx_backups(tx: &DropTransaction) {
    for action in &tx.actions {
        match action {
            UndoAction::MovedItem {
                overwritten_backup: Some(b),
                ..
            }
            | UndoAction::CopiedItem {
                overwritten_backup: Some(b),
                ..
            } => {
                let _ = remove_path_any(b);
            }
            _ => {}
        }
    }
}

/// Executes a drop of either file paths or a text snippet onto a configured tile.
/// Files follow the tile's own action unless `action_override` is set (new-folder prompt,
/// or switching between copy and move after the drop).
pub fn execute_tile_drop(
    tile: &TileConfig,
    files: &[String],
    text: Option<&str>,
    action_override: Option<TileAction>,
    undo_mgr: &UndoManager,
) -> Result<DropExecutionResult, String> {
    let base_target = PathBuf::from(tile.target_path.trim());
    if tile.target_path.trim().is_empty() {
        return Err(crate::tr!(
            format!("Tile “{}” has no target folder set.", tile.name),
            format!("Für Kachel »{}« ist kein Zielordner hinterlegt.", tile.name)
        ));
    }

    let dest_dir = if tile.date_subfolder {
        let ym = Local::now().format("%Y-%m").to_string();
        base_target.join(ym)
    } else {
        base_target
    };

    let created_dirs = ensure_dir_tracking_created(&dest_dir)?;
    let tx_id = Uuid::new_v4().to_string();
    let mut actions: Vec<UndoAction> = Vec::new();

    // Case 1: File / Folder drop
    if !files.is_empty() {
        let effective_action = action_override.unwrap_or(tile.action);
        let mut count = 0usize;

        for raw in files {
            let cleaned = raw.strip_prefix(r"\\?\").unwrap_or(raw);
            let src = PathBuf::from(cleaned);
            if !src.exists() {
                continue;
            }
            let Some(file_name) = src.file_name() else {
                continue;
            };
            let desired_dest = dest_dir.join(file_name);

            // Guard against moving a file onto its own identical path
            if same_filesystem_path(&src, &desired_dest) && effective_action == TileAction::Move {
                count += 1;
                continue;
            }

            let (final_dest, backup_opt) =
                prepare_destination(&desired_dest, tile.conflict_mode, &tx_id)?;

            match effective_action {
                TileAction::Move => {
                    move_path_cross_volume(&src, &final_dest, false)?;
                    actions.push(UndoAction::MovedItem {
                        original_path: src,
                        final_path: final_dest,
                        overwritten_backup: backup_opt,
                    });
                }
                TileAction::Copy => {
                    copy_path_any(&src, &final_dest)?;
                    actions.push(UndoAction::CopiedItem {
                        source_path: src,
                        created_path: final_dest,
                        overwritten_backup: backup_opt,
                    });
                }
            }
            count += 1;
        }

        if count == 0 {
            return Err(crate::tr!("No valid files to sort.", "Keine gültigen Dateien zum Sortieren gefunden.").to_string());
        }

        // One file is named in the message, several are counted.
        let single_name = match actions.as_slice() {
            [only] if count == 1 => only
                .source_path()
                .and_then(|p| p.file_name())
                .map(|n| shorten_middle(&n.to_string_lossy(), 26)),
            _ => None,
        };
        let can_switch = !actions.is_empty();

        let summary = if crate::i18n::is_german() {
            let verb = match effective_action {
                TileAction::Move => "verschoben",
                TileAction::Copy => "kopiert",
            };
            let label = single_name.unwrap_or_else(|| if count == 1 { "1 Datei".to_string() } else { format!("{count} Dateien") });
            format!("{label} nach {} {verb}", tile.name)
        } else {
            let verb = match effective_action {
                TileAction::Move => "Moved",
                TileAction::Copy => "Copied",
            };
            let label = single_name.unwrap_or_else(|| if count == 1 { "1 file".to_string() } else { format!("{count} files") });
            format!("{verb} {label} to {}", tile.name)
        };

        undo_mgr.push(DropTransaction {
            id: tx_id.clone(),
            summary: summary.clone(),
            actions,
            created_dirs,
            file_drop: Some((tile.clone(), effective_action)),
        });

        return Ok(DropExecutionResult {
            transaction_id: tx_id,
            tile_id: tile.id.clone(),
            tile_name: tile.name.clone(),
            summary,
            processed_count: count,
            destination_dir: dest_dir.to_string_lossy().to_string(),
            action: Some(effective_action),
            can_switch,
        });
    }

    // Case 2: Text-Snippet drop -> YYYY-MM-DD_HH-MM_erste-woerter.{md|txt}
    if let Some(raw_text) = text {
        if raw_text.trim().is_empty() {
            return Err(crate::tr!("Cannot save an empty text snippet.", "Leeres Text-Snippet kann nicht gespeichert werden.").to_string());
        }

        let file_name = build_snippet_filename(raw_text, tile.text_format);
        let desired_dest = dest_dir.join(&file_name);
        // Always auto-rename text snippets on timestamp collision so snippets never overwrite each other
        let (final_dest, _) =
            prepare_destination(&desired_dest, ConflictMode::AutoRename, &tx_id)?;

        fs::write(&final_dest, raw_text.as_bytes())
            .map_err(|e| crate::tr!(format!("Could not save text file: {e}"), format!("Textdatei konnte nicht gespeichert werden: {e}")))?;

        let saved_name = final_dest
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or(file_name);
        let summary = crate::tr!(
            format!("Saved “{saved_name}” to “{}”", tile.name),
            format!("»{saved_name}« in »{}« gespeichert", tile.name)
        );

        actions.push(UndoAction::CreatedSnippetFile {
            created_path: final_dest,
            snippet_text: raw_text.to_string(),
        });

        undo_mgr.push(DropTransaction {
            id: tx_id.clone(),
            summary: summary.clone(),
            actions,
            created_dirs,
            file_drop: None,
        });

        return Ok(DropExecutionResult {
            transaction_id: tx_id,
            tile_id: tile.id.clone(),
            tile_name: tile.name.clone(),
            summary,
            processed_count: 1,
            destination_dir: dest_dir.to_string_lossy().to_string(),
            action: None,
            can_switch: false,
        });
    }

    Err(crate::tr!("The drop contained neither files nor text.", "Weder Dateien noch Text im Drop enthalten.").to_string())
}

/// Shortens long file names in the middle so the start and the extension stay readable.
fn shorten_middle(name: &str, max_chars: usize) -> String {
    let chars: Vec<char> = name.chars().collect();
    if chars.len() <= max_chars {
        return name.to_string();
    }
    let tail = 9.min(max_chars / 2);
    let head = max_chars - tail - 1;
    let start: String = chars[..head].iter().collect();
    let end: String = chars[chars.len() - tail..].iter().collect();
    format!("{start}…{end}")
}

/// Builds `YYYY-MM-DD_HH-MM_erste-drei-vier-woerter.{md|txt}` from the text snippet.
pub fn build_snippet_filename(text: &str, format: TextFormat) -> String {
    let timestamp = Local::now().format("%Y-%m-%d_%H-%M").to_string();
    let slug = extract_clean_words_slug(text, 4, 38);
    format!("{timestamp}_{slug}.{}", format.extension())
}

fn extract_clean_words_slug(text: &str, max_words: usize, max_chars: usize) -> String {
    // Strip URL scheme noise at very start if snippet is a link
    let trimmed = text
        .trim()
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .trim_start_matches("www.");

    let mut normalized = String::with_capacity(trimmed.len().min(200));
    for ch in trimmed.chars().take(180) {
        match ch {
            'ä' | 'Ä' => normalized.push_str("ae"),
            'ö' | 'Ö' => normalized.push_str("oe"),
            'ü' | 'Ü' => normalized.push_str("ue"),
            'ß' | 'ẞ' => normalized.push_str("ss"),
            c if c.is_ascii_alphanumeric() => normalized.push(c.to_ascii_lowercase()),
            _ => normalized.push(' '),
        }
    }

    let mut words: Vec<&str> = Vec::new();
    let mut total_len = 0usize;

    for token in normalized.split_whitespace() {
        if token.is_empty() {
            continue;
        }
        let added = if words.is_empty() {
            token.len()
        } else {
            token.len() + 1
        };
        if !words.is_empty() && total_len + added > max_chars {
            break;
        }
        let clipped = if token.len() > max_chars {
            &token[..max_chars]
        } else {
            token
        };
        words.push(clipped);
        total_len += added;
        if words.len() >= max_words {
            break;
        }
    }

    if words.is_empty() {
        "snippet".to_string()
    } else {
        words.join("-")
    }
}

fn ensure_dir_tracking_created(target: &Path) -> Result<Vec<PathBuf>, String> {
    let mut missing = Vec::new();
    let mut cursor = Some(target);
    while let Some(p) = cursor {
        if p.exists() {
            break;
        }
        missing.push(p.to_path_buf());
        cursor = p.parent();
    }
    missing.reverse();
    for dir in &missing {
        fs::create_dir(dir).map_err(|e| {
            crate::tr!(
                format!("Could not create target folder “{}”: {e}", dir.display()),
                format!("Zielordner »{}« konnte nicht erstellt werden: {e}", dir.display())
            )
        })?;
    }
    Ok(missing)
}

fn same_filesystem_path(a: &Path, b: &Path) -> bool {
    if !a.exists() || !b.exists() {
        return a.to_string_lossy().eq_ignore_ascii_case(&b.to_string_lossy());
    }
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(ca), Ok(cb)) => ca == cb,
        _ => a.to_string_lossy().eq_ignore_ascii_case(&b.to_string_lossy()),
    }
}

fn prepare_destination(
    desired: &Path,
    conflict: ConflictMode,
    tx_id: &str,
) -> Result<(PathBuf, Option<PathBuf>), String> {
    if !desired.exists() {
        return Ok((desired.to_path_buf(), None));
    }

    match conflict {
        ConflictMode::AutoRename => {
            let parent = desired.parent().unwrap_or_else(|| Path::new("."));
            let is_dir = desired.is_dir();
            let (stem, ext_opt) = if is_dir {
                (
                    desired
                        .file_name()
                        .map(|s| s.to_string_lossy().to_string())
                        .unwrap_or_else(|| crate::tr!("Folder", "Ordner").to_string()),
                    None,
                )
            } else {
                (
                    desired
                        .file_stem()
                        .map(|s| s.to_string_lossy().to_string())
                        .unwrap_or_else(|| crate::tr!("File", "Datei").to_string()),
                    desired
                        .extension()
                        .map(|e| e.to_string_lossy().to_string()),
                )
            };

            for idx in 1..10_000 {
                let candidate_name = match &ext_opt {
                    Some(ext) if !ext.is_empty() => format!("{stem} ({idx}).{ext}"),
                    _ => format!("{stem} ({idx})"),
                };
                let candidate = parent.join(candidate_name);
                if !candidate.exists() {
                    return Ok((candidate, None));
                }
            }
            Err(crate::tr!("Too many files with the same name in the target folder.", "Zu viele gleichnamige Dateien im Zielordner.").to_string())
        }
        ConflictMode::Overwrite => {
            // Back up existing destination safely into temp undo folder so Undo restores everything losslessly
            let backup_dir = std::env::temp_dir().join("quickdrop_undo");
            let _ = fs::create_dir_all(&backup_dir);
            let fname = desired
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| "backup".to_string());
            let backup_path = backup_dir.join(format!("{tx_id}_{fname}"));
            move_path_cross_volume(desired, &backup_path, true)?;
            Ok((desired.to_path_buf(), Some(backup_path)))
        }
    }
}

/// macOS / Unix: atomic `rename` on the same volume; on a cross-device error (`EXDEV`)
/// fall back to a recursive copy followed by removing the source.
#[cfg(not(target_os = "windows"))]
fn move_path_cross_volume(src: &Path, dst: &Path, replace_existing: bool) -> Result<(), String> {
    if !replace_existing && dst.exists() {
        return Err(crate::tr!(
            format!("Target “{}” already exists.", dst.display()),
            format!("Ziel »{}« existiert bereits.", dst.display())
        ));
    }
    if replace_existing && dst.exists() {
        remove_path_any(dst).map_err(|e| {
            crate::tr!(
                format!("Could not replace target “{}”: {e}", dst.display()),
                format!("Ziel »{}« konnte nicht ersetzt werden: {e}", dst.display())
            )
        })?;
    }
    match fs::rename(src, dst) {
        Ok(()) => Ok(()),
        Err(e) if e.raw_os_error() == Some(18) => {
            copy_path_any(src, dst)?;
            remove_path_any(src).map_err(|e| {
                crate::tr!(
                    format!("Could not remove source “{}” after copying: {e}", src.display()),
                    format!("Quelle »{}« konnte nach Kopie nicht entfernt werden: {e}", src.display())
                )
            })
        }
        Err(e) => Err(crate::tr!(
            format!("Could not move “{}”: {e}", src.display()),
            format!("Datei »{}« konnte nicht verschoben werden: {e}", src.display())
        )),
    }
}

#[cfg(target_os = "windows")]
fn move_path_cross_volume(src: &Path, dst: &Path, replace_existing: bool) -> Result<(), String> {
    let src_clean = src
        .to_string_lossy()
        .strip_prefix(r"\\?\")
        .unwrap_or(&src.to_string_lossy())
        .to_string();
    let dst_clean = dst
        .to_string_lossy()
        .strip_prefix(r"\\?\")
        .unwrap_or(&dst.to_string_lossy())
        .to_string();

    if src.is_dir() {
        // Same-volume atomic directory move via MoveFileExW
        let src_h = HSTRING::from(src_clean.as_str());
        let dst_h = HSTRING::from(dst_clean.as_str());
        let flags = if replace_existing {
            MOVEFILE_REPLACE_EXISTING
        } else {
            windows::Win32::Storage::FileSystem::MOVE_FILE_FLAGS(0)
        };
        if unsafe { MoveFileExW(PCWSTR(src_h.as_ptr()), PCWSTR(dst_h.as_ptr()), flags).is_ok() } {
            return Ok(());
        }
        // Cross-volume directory fallback: recursive copy + remove source
        copy_dir_recursive(src, dst)?;
        fs::remove_dir_all(src)
            .map_err(|e| crate::tr!(format!("Could not remove source folder after copying: {e}"), format!("Quellordner konnte nach Kopie nicht entfernt werden: {e}")))?;
        return Ok(());
    }

    let src_h = HSTRING::from(src_clean.as_str());
    let dst_h = HSTRING::from(dst_clean.as_str());
    let mut flags = MOVEFILE_COPY_ALLOWED;
    if replace_existing {
        flags |= MOVEFILE_REPLACE_EXISTING;
    }

    unsafe {
        MoveFileExW(PCWSTR(src_h.as_ptr()), PCWSTR(dst_h.as_ptr()), flags).map_err(|e| {
            crate::tr!(
                format!("Could not move “{}”: {e}", src.display()),
                format!("Datei »{}« konnte nicht verschoben werden: {e}", src.display())
            )
        })
    }
}

fn copy_path_any(src: &Path, dst: &Path) -> Result<(), String> {
    if src.is_dir() {
        copy_dir_recursive(src, dst)
    } else {
        fs::copy(src, dst)
            .map(|_| ())
            .map_err(|e| crate::tr!(format!("Could not copy “{}”: {e}", src.display()), format!("Datei »{}« konnte nicht kopiert werden: {e}", src.display())))
    }
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    for entry in fs::read_dir(src).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let file_type = entry.file_type().map_err(|e| e.to_string())?;
        let dest_child = dst.join(entry.file_name());
        if file_type.is_dir() {
            copy_dir_recursive(&entry.path(), &dest_child)?;
        } else {
            fs::copy(entry.path(), dest_child).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn remove_path_any(target: &Path) -> Result<(), String> {
    if target.is_dir() {
        fs::remove_dir_all(target).map_err(|e| e.to_string())
    } else {
        fs::remove_file(target).map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dummy_tile(target_dir: &Path, action: TileAction, date_subfolder: bool) -> TileConfig {
        TileConfig {
            id: "test-tile".to_string(),
            name: "Test Kachel".to_string(),
            target_path: target_dir.to_string_lossy().to_string(),
            icon: "sparkles".to_string(),
            accent: "#34d399".to_string(),
            action,
            conflict_mode: ConflictMode::AutoRename,
            date_subfolder,
            text_format: TextFormat::Md,
        }
    }

    #[test]
    fn slug_handles_umlauts_markdown_and_urls() {
        assert_eq!(
            extract_clean_words_slug("## System-Prompt für schöne Übersichten!", 4, 38),
            "system-prompt-fuer-schoene"
        );
        assert_eq!(
            extract_clean_words_slug("https://www.github.com/tauri-apps/tauri/releases", 4, 38),
            "github-com-tauri-apps"
        );
        assert_eq!(extract_clean_words_slug("🚀✨🔥", 4, 38), "snippet");
    }

    #[test]
    fn move_auto_rename_and_undo_cleans_date_subfolder() {
        let base = std::env::temp_dir().join(format!("qd_test_{}", Uuid::new_v4()));
        let src_dir = base.join("src");
        let dst_dir = base.join("dst");
        fs::create_dir_all(&src_dir).unwrap();

        let f1 = src_dir.join("rechnung.pdf");
        fs::write(&f1, b"pdf-1").unwrap();

        let tile = dummy_tile(&dst_dir, TileAction::Move, true);
        let undo_mgr = UndoManager::default();

        let res = execute_tile_drop(
            &tile,
            &[f1.to_string_lossy().to_string()],
            None,
            None,
            &undo_mgr,
        )
        .unwrap();

        assert_eq!(res.processed_count, 1);
        assert!(!f1.exists(), "Originaldatei muss verschoben sein");
        let ym_dir = PathBuf::from(&res.destination_dir);
        assert!(ym_dir.join("rechnung.pdf").exists());

        // Undo must move file back AND remove newly created YYYY-MM & dst folders
        let undo_res = undo_mgr.undo_latest().unwrap();
        assert_eq!(undo_res.restored_files.len(), 1);
        assert!(f1.exists(), "Originaldatei muss nach Undo wieder existieren");
        assert!(!ym_dir.exists(), "Neu erstellter YYYY-MM-Ordner muss sauber entfernt werden");

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn text_snippet_saves_slugged_md_and_undoes_cleanly() {
        let base = std::env::temp_dir().join(format!("qd_snip_{}", Uuid::new_v4()));
        let tile = dummy_tile(&base, TileAction::Move, false);
        let undo_mgr = UndoManager::default();

        let snippet = "Bitte fasse diese Besprechung kurz und präzise zusammen.";
        let res = execute_tile_drop(&tile, &[], Some(snippet), None, &undo_mgr).unwrap();
        assert_eq!(res.processed_count, 1);

        let entries: Vec<PathBuf> = fs::read_dir(&base)
            .unwrap()
            .map(|e| e.unwrap().path())
            .collect();
        assert_eq!(entries.len(), 1);
        let created_name = entries[0].file_name().unwrap().to_string_lossy().to_string();
        assert!(
            created_name.ends_with("_bitte-fasse-diese-besprechung.md"),
            "Unerwarteter Dateiname: {created_name}"
        );
        assert_eq!(fs::read_to_string(&entries[0]).unwrap(), snippet);

        let undo_res = undo_mgr.undo_latest().unwrap();
        assert_eq!(undo_res.restored_text.as_deref(), Some(snippet));
        assert!(!entries[0].exists());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn action_override_copies_on_move_tile_and_undoes_copy() {
        let base = std::env::temp_dir().join(format!("qd_ovr_{}", Uuid::new_v4()));
        let src_dir = base.join("src");
        let dst_dir = base.join("dst");
        fs::create_dir_all(&src_dir).unwrap();

        let src_file = src_dir.join("foto.png");
        fs::write(&src_file, b"png-data").unwrap();

        // Tile default is Move, but the new-folder prompt asks for a copy
        let tile = dummy_tile(&dst_dir, TileAction::Move, false);
        let undo_mgr = UndoManager::default();

        let res = execute_tile_drop(
            &tile,
            &[src_file.to_string_lossy().to_string()],
            None,
            Some(TileAction::Copy),
            &undo_mgr,
        )
        .unwrap();

        assert_eq!(res.action, Some(TileAction::Copy));
        assert!(src_file.exists(), "Original muss bei Copy-Override erhalten bleiben");
        let copied_file = dst_dir.join("foto.png");
        assert!(copied_file.exists(), "Kopie muss im Zielordner liegen");

        // Undo removes the copy while keeping original untouched
        undo_mgr.undo_latest().unwrap();
        assert!(src_file.exists());
        assert!(!copied_file.exists());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn switching_a_move_to_copy_and_back_keeps_every_file() {
        let base = std::env::temp_dir().join(format!("qd_switch_{}", Uuid::new_v4()));
        let (src_dir, dst_dir) = (base.join("src"), base.join("dst"));
        fs::create_dir_all(&src_dir).unwrap();
        let src = src_dir.join("wireframes.fig");
        fs::write(&src, b"fig").unwrap();
        let dest = dst_dir.join("wireframes.fig");

        let tile = dummy_tile(&dst_dir, TileAction::Move, false);
        let mgr = UndoManager::default();
        let moved =
            execute_tile_drop(&tile, &[src.to_string_lossy().to_string()], None, None, &mgr).unwrap();
        assert!(moved.can_switch && moved.action == Some(TileAction::Move));
        assert!(!src.exists() && dest.exists());

        let copied = mgr.switch_latest(&moved.transaction_id).unwrap();
        assert_eq!(copied.action, Some(TileAction::Copy));
        assert!(src.exists() && dest.exists());

        let moved_again = mgr.switch_latest(&copied.transaction_id).unwrap();
        assert!(!src.exists() && dest.exists());
        assert!(mgr.switch_latest(&copied.transaction_id).is_err(), "only the latest drop");

        // Undo still reverts everything, including the folder the drop created
        assert_eq!(moved_again.action, Some(TileAction::Move));
        mgr.undo_latest().unwrap();
        assert!(src.exists() && !dst_dir.exists());
        assert!(mgr.undo_latest().is_err(), "switching must not leave extra history");

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn switching_restores_an_overwritten_file_on_undo() {
        let base = std::env::temp_dir().join(format!("qd_switch_ow_{}", Uuid::new_v4()));
        let (src_dir, dst_dir) = (base.join("src"), base.join("dst"));
        fs::create_dir_all(&src_dir).unwrap();
        fs::create_dir_all(&dst_dir).unwrap();
        let src = src_dir.join("a.txt");
        let dest = dst_dir.join("a.txt");
        fs::write(&src, b"new").unwrap();
        fs::write(&dest, b"old").unwrap();

        let mut tile = dummy_tile(&dst_dir, TileAction::Move, false);
        tile.conflict_mode = ConflictMode::Overwrite;
        let mgr = UndoManager::default();
        let res =
            execute_tile_drop(&tile, &[src.to_string_lossy().to_string()], None, None, &mgr).unwrap();
        mgr.switch_latest(&res.transaction_id).unwrap();
        assert_eq!(fs::read(&src).unwrap(), b"new");
        assert_eq!(fs::read(&dest).unwrap(), b"new");

        mgr.undo_latest().unwrap();
        assert_eq!(fs::read(&src).unwrap(), b"new");
        assert_eq!(fs::read(&dest).unwrap(), b"old");
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn switching_refuses_when_the_original_is_gone() {
        let base = std::env::temp_dir().join(format!("qd_switch_gone_{}", Uuid::new_v4()));
        let (src_dir, dst_dir) = (base.join("src"), base.join("dst"));
        fs::create_dir_all(&src_dir).unwrap();
        let src = src_dir.join("only.txt");
        fs::write(&src, b"x").unwrap();

        let tile = dummy_tile(&dst_dir, TileAction::Copy, false);
        let mgr = UndoManager::default();
        let res =
            execute_tile_drop(&tile, &[src.to_string_lossy().to_string()], None, None, &mgr).unwrap();
        fs::remove_file(&src).unwrap();

        assert!(mgr.switch_latest(&res.transaction_id).is_err());
        assert!(dst_dir.join("only.txt").exists(), "the last remaining copy must survive");
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn long_names_are_shortened_in_the_middle() {
        assert_eq!(shorten_middle("brief.pdf", 26), "brief.pdf");
        let short = shorten_middle("a-very-long-file-name-for-the-client.pdf", 26);
        assert_eq!(short.chars().count(), 26);
        assert!(short.starts_with("a-very-long") && short.ends_with("lient.pdf"));
    }
}
