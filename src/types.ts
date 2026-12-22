export type TileAction = "move" | "copy";
export type ConflictMode = "auto_rename" | "overwrite";
export type TextFormat = "md" | "txt";

export type Appearance = "auto" | "light" | "dark";

export interface TileConfig {
  id: string;
  name: string;
  targetPath: string;
  icon: string;
  accent: string;
  action: TileAction;
  conflictMode: ConflictMode;
  dateSubfolder: boolean;
  textFormat: TextFormat;
}

export interface GlobalSettings {
  hotkey: string;
  shakeEnabled: boolean;
  shakeSensitivity: number;
  explorerOnlyShake: boolean;
  autostart: boolean;
  gridColumns: number;
  /** UI language: "en" (default) or "de". */
  language: "en" | "de";
  appearance: Appearance;
  introSeen: boolean;
}

export type ModeKind = "folders" | "apps";

export interface TileMode {
  id: string;
  name: string;
  kind: ModeKind;
  tiles: TileConfig[];
}

export interface AppConfig {
  settings: GlobalSettings;
  activeModeId: string;
  modes: TileMode[];
}

export interface BootstrapPayload {
  config: AppConfig;
  effectiveHotkey: string;
  pinned: boolean;
}

export interface InspectedFileItem {
  path: string;
  name: string;
  ext: string;
  isDir: boolean;
  sizeBytes: number;
}

export type ShelfEntry =
  | {
      id: string;
      kind: "file";
      path: string;
      name: string;
      ext: string;
      isDir: boolean;
      sizeBytes: number;
      isCut?: boolean;
    }
  | {
      id: string;
      kind: "text";
      text: string;
      preview: string;
      charCount: number;
      copiedJustNow?: boolean;
    };

export interface OleDragEventPayload {
  phase: "enter" | "over" | "leave" | "drop";
  x: number;
  y: number;
  kind: "files" | "text" | "none";
  files: string[];
  text: string | null;
  fromShelfIds: string[];
}

export interface DropExecutionResult {
  transactionId: string;
  tileId: string;
  tileName: string;
  summary: string;
  processedCount: number;
  destinationDir: string;
  /** null for text snippets */
  action: TileAction | null;
  canSwitch: boolean;
}

export interface UndoExecutionResult {
  summary: string;
  restoredText: string | null;
  restoredFiles: string[];
}

export type ClipboardContent =
  | { kind: "files"; data: string[] }
  | { kind: "text"; data: string }
  | { kind: "empty" };
