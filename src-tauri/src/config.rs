use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TileAction {
    Move,
    Copy,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConflictMode {
    AutoRename,
    Overwrite,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TextFormat {
    Md,
    Txt,
}

impl TextFormat {
    pub fn extension(self) -> &'static str {
        match self {
            TextFormat::Md => "md",
            TextFormat::Txt => "txt",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TileConfig {
    pub id: String,
    pub name: String,
    pub target_path: String,
    /// Built-in icon key (e.g. "image", "code", "sparkles", "receipt", "folder") or custom image path
    pub icon: String,
    pub accent: String,
    pub action: TileAction,
    pub conflict_mode: ConflictMode,
    pub date_subfolder: bool,
    pub text_format: TextFormat,
}

impl TileConfig {
    /// A move target for a folder that has no tile of its own.
    pub fn for_folder(folder: &Path) -> Self {
        let target_path = normalize_display_path(folder);
        Self {
            id: String::new(),
            name: folder
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| target_path.clone()),
            target_path,
            icon: "folder".to_string(),
            accent: "#60a5fa".to_string(),
            action: TileAction::Move,
            conflict_mode: ConflictMode::AutoRename,
            date_subfolder: false,
            text_format: TextFormat::Md,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalSettings {
    pub hotkey: String,
    /// UI language: "en" (default) or "de"
    #[serde(default = "default_language")]
    pub language: String,
    /// "auto" (follow the system, default), "light" or "dark"
    #[serde(default = "default_appearance")]
    pub appearance: String,
    /// First-start introduction already shown. Configs from before the introduction existed
    /// belong to people who know QuickDrop, so a missing value counts as seen.
    #[serde(default = "default_intro_seen")]
    pub intro_seen: bool,
    pub shake_enabled: bool,
    /// 1 (low) to 5 (high), default 3
    pub shake_sensitivity: u8,
    /// Restrict mouse-shake exclusively to Windows Explorer & Desktop origins
    pub explorer_only_shake: bool,
    pub autostart: bool,
    pub grid_columns: u8,
}

fn default_language() -> String {
    "en".to_string()
}

fn default_appearance() -> String {
    "auto".to_string()
}

fn default_intro_seen() -> bool {
    true
}

impl Default for GlobalSettings {
    fn default() -> Self {
        Self {
            hotkey: "Alt+Space".to_string(),
            language: default_language(),
            appearance: default_appearance(),
            intro_seen: false,
            shake_enabled: true,
            shake_sensitivity: 3,
            explorer_only_shake: false,
            autostart: false,
            grid_columns: 3,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ModeKind {
    #[default]
    Folders,
    Apps,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TileMode {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub kind: ModeKind,
    pub tiles: Vec<TileConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    pub settings: GlobalSettings,
    #[serde(default)]
    pub active_mode_id: String,
    #[serde(default)]
    pub modes: Vec<TileMode>,
    /// Legacy flat tiles list from v0.1 – read for automatic migration into "Standard", never written again.
    #[serde(default, skip_serializing)]
    pub tiles: Vec<TileConfig>,
}

impl AppConfig {
    pub fn default_with_user_dirs() -> Self {
        let docs = dirs::document_dir()
            .or_else(dirs::home_dir)
            .unwrap_or_else(|| PathBuf::from("C:\\QuickDrop"));
        let pics = dirs::picture_dir().unwrap_or_else(|| docs.join("Pictures"));
        let downloads = dirs::download_dir().unwrap_or_else(|| docs.join("Downloads"));

        let default_tiles = vec![
            TileConfig {
                id: "tile-images".to_string(),
                name: "Random Images".to_string(),
                target_path: normalize_display_path(&pics.join("QuickDrop")),
                icon: "image".to_string(),
                accent: "#60a5fa".to_string(),
                action: TileAction::Move,
                conflict_mode: ConflictMode::AutoRename,
                date_subfolder: false,
                text_format: TextFormat::Md,
            },
            TileConfig {
                id: "tile-projects".to_string(),
                name: "Projects".to_string(),
                target_path: normalize_display_path(&docs.join("Projects")),
                icon: "code".to_string(),
                accent: "#a78bfa".to_string(),
                action: TileAction::Move,
                conflict_mode: ConflictMode::AutoRename,
                date_subfolder: false,
                text_format: TextFormat::Md,
            },
            TileConfig {
                id: "tile-prompts".to_string(),
                name: "Prompts & Notes".to_string(),
                target_path: normalize_display_path(&docs.join("Prompts")),
                icon: "sparkles".to_string(),
                accent: "#34d399".to_string(),
                action: TileAction::Move,
                conflict_mode: ConflictMode::AutoRename,
                date_subfolder: false,
                text_format: TextFormat::Md,
            },
            TileConfig {
                id: "tile-invoices".to_string(),
                name: "Invoices".to_string(),
                target_path: normalize_display_path(&docs.join("Invoices")),
                icon: "receipt".to_string(),
                accent: "#fbbf24".to_string(),
                action: TileAction::Move,
                conflict_mode: ConflictMode::AutoRename,
                date_subfolder: true,
                text_format: TextFormat::Txt,
            },
            TileConfig {
                id: "tile-inbox".to_string(),
                name: "Review later".to_string(),
                target_path: normalize_display_path(&downloads.join("Sorted")),
                icon: "inbox".to_string(),
                accent: "#38bdf8".to_string(),
                action: TileAction::Move,
                conflict_mode: ConflictMode::AutoRename,
                date_subfolder: false,
                text_format: TextFormat::Md,
            },
            TileConfig {
                id: "tile-archive".to_string(),
                name: "Archive".to_string(),
                target_path: normalize_display_path(&docs.join("Archive")),
                icon: "archive".to_string(),
                accent: "#f472b6".to_string(),
                action: TileAction::Copy,
                conflict_mode: ConflictMode::AutoRename,
                date_subfolder: true,
                text_format: TextFormat::Md,
            },
        ];

        Self {
            settings: GlobalSettings::default(),
            active_mode_id: "mode-default".to_string(),
            modes: vec![
                TileMode {
                    id: "mode-default".to_string(),
                    name: "General".to_string(),
                    kind: ModeKind::Folders,
                    tiles: default_tiles,
                },
                TileMode {
                    id: "mode-temp".to_string(),
                    name: "Temp".to_string(),
                    kind: ModeKind::Folders,
                    tiles: Vec::new(),
                },
                TileMode {
                    id: "mode-apps".to_string(),
                    name: "Apps".to_string(),
                    kind: ModeKind::Apps,
                    tiles: Vec::new(),
                },
            ],
            tiles: Vec::new(),
        }
    }

    pub fn normalize_and_migrate(&mut self) -> bool {
        let mut migrated = false;
        self.settings.shake_sensitivity = self.settings.shake_sensitivity.clamp(1, 5);
        self.settings.grid_columns = self.settings.grid_columns.clamp(2, 4);
        if self.settings.language != "de" {
            self.settings.language = "en".to_string();
        }

        if !matches!(self.settings.appearance.as_str(), "light" | "dark") {
            self.settings.appearance = default_appearance();
        }

        if self.modes.is_empty() {
            let legacy_tiles = std::mem::take(&mut self.tiles);
            let initial_tiles = if legacy_tiles.is_empty() {
                Self::default_with_user_dirs()
                    .modes
                    .into_iter()
                    .next()
                    .map(|m| m.tiles)
                    .unwrap_or_default()
            } else {
                legacy_tiles
            };
            self.modes = vec![
                TileMode {
                    id: "mode-default".to_string(),
                    name: "Standard".to_string(),
                    kind: ModeKind::Folders,
                    tiles: initial_tiles,
                },
                TileMode {
                    id: "mode-temp".to_string(),
                    name: "Temp".to_string(),
                    kind: ModeKind::Folders,
                    tiles: Vec::new(),
                },
                TileMode {
                    id: "mode-apps".to_string(),
                    name: "Apps".to_string(),
                    kind: ModeKind::Apps,
                    tiles: Vec::new(),
                },
            ];
            self.active_mode_id = "mode-default".to_string();
            migrated = true;
        }

        // Ensure an Apps launcher mode exists for existing configs upgrading seamlessly
        if !self.modes.iter().any(|m| m.kind == ModeKind::Apps) {
            self.modes.push(TileMode {
                id: "mode-apps".to_string(),
                name: "Apps".to_string(),
                kind: ModeKind::Apps,
                tiles: Vec::new(),
            });
            migrated = true;
        }

        if !self.modes.iter().any(|m| m.id == self.active_mode_id) {
            self.active_mode_id = self.modes[0].id.clone();
            migrated = true;
        }

        migrated
    }

    pub fn find_tile(&self, tile_id: &str) -> Option<&TileConfig> {
        self.modes
            .iter()
            .flat_map(|m| m.tiles.iter())
            .find(|t| t.id == tile_id)
    }
}

pub fn normalize_display_path(p: &Path) -> String {
    let s = p.to_string_lossy().to_string();
    s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
}

pub fn config_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| tr!(format!("App config folder not found: {e}"), format!("App-Config-Ordner nicht gefunden: {e}")))?;
    fs::create_dir_all(&dir).map_err(|e| tr!(format!("Could not create config folder: {e}"), format!("Config-Ordner konnte nicht erstellt werden: {e}")))?;
    Ok(dir.join("config.json"))
}

pub fn load_or_init_config(app: &AppHandle) -> AppConfig {
    match config_file_path(app) {
        Ok(path) => {
            if path.exists() {
                if let Ok(raw) = fs::read_to_string(&path) {
                    if let Ok(mut cfg) = serde_json::from_str::<AppConfig>(&raw) {
                        if cfg.normalize_and_migrate() {
                            let _ = save_config_atomic(&path, &cfg);
                        }
                        return cfg;
                    }
                }
            }
            let default_cfg = AppConfig::default_with_user_dirs();
            let _ = save_config_atomic(&path, &default_cfg);
            default_cfg
        }
        Err(_) => AppConfig::default_with_user_dirs(),
    }
}

pub fn save_config(app: &AppHandle, cfg: &AppConfig) -> Result<(), String> {
    let path = config_file_path(app)?;
    save_config_atomic(&path, cfg)
}

/// Copies a user-selected custom tile image into `%APPDATA%\com.quickdrop.app\icons\`
/// so the tile keeps its thumbnail even if the original image is later moved or deleted.
pub fn import_custom_tile_image(app: &AppHandle, source_path: &str) -> Result<String, String> {
    let src = PathBuf::from(source_path.trim());
    if !src.exists() || !src.is_file() {
        return Err(crate::tr!("Selected image file not found.", "Ausgewählte Bilddatei wurde nicht gefunden.").to_string());
    }
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| tr!(format!("App config folder not found: {e}"), format!("App-Config-Ordner nicht gefunden: {e}")))?
        .join("icons");
    fs::create_dir_all(&dir).map_err(|e| tr!(format!("Could not create icon folder: {e}"), format!("Icon-Ordner konnte nicht erstellt werden: {e}")))?;

    let ext = src
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .filter(|e| !e.is_empty())
        .unwrap_or_else(|| "png".to_string());
    let dest = dir.join(format!("{}.{ext}", uuid::Uuid::new_v4()));
    fs::copy(&src, &dest).map_err(|e| tr!(format!("Could not import image: {e}"), format!("Bild konnte nicht importiert werden: {e}")))?;
    Ok(normalize_display_path(&dest))
}

fn save_config_atomic(path: &Path, cfg: &AppConfig) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    let json = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    fs::write(&tmp, json).map_err(|e| tr!(format!("Error writing config.json.tmp: {e}"), format!("Fehler beim Schreiben von config.json.tmp: {e}")))?;
    fs::rename(&tmp, path).map_err(|e| tr!(format!("Error saving config.json: {e}"), format!("Fehler beim Speichern von config.json: {e}")))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_from_older_versions_load_with_defaults() {
        let raw = r#"{"hotkey":"Alt+Space","shakeEnabled":true,"shakeSensitivity":3,
            "explorerOnlyShake":false,"autostart":false,"gridColumns":3}"#;
        let settings: GlobalSettings = serde_json::from_str(raw).unwrap();
        assert_eq!(settings.appearance, "auto");
        assert!(settings.intro_seen, "existing users must not get the introduction");
        assert!(!GlobalSettings::default().intro_seen, "new installs start with it");
    }
}
