# CLAUDE.md – QuickDrop macOS Portierung (Cross-Platform Guide)

## 1. Projekt-Überblick & Ziel

**QuickDrop** ist eine ultraleichte Floating-Ablage (Shelf) + Quick-Sorter-App (ähnlich Yoink + Dropzone) gebaut mit **Tauri v2**, **Vanilla TypeScript + Vite** (kein React/Vue) und **Rust**.

- **Aktueller Stand:** Vollständig funktionsfähig auf **Windows 11** (`v1.1.0`).
- **Ziel auf diesem Mac:** QuickDrop für **macOS** portieren – als **gemeinsame Cross-Platform-Codebase** im selben Projekt.
- **Wichtigste Regel:** Der bestehende Windows-Code darf **nicht kaputtgehen**. Alle plattformspezifischen Implementierungen sauber über `#[cfg(target_os = "windows")]` und `#[cfg(target_os = "macos")]` trennen (am besten über eine gemeinsame interne Fassade, z. B. `platform::window`, `platform::dnd`, `platform::clipboard`, `platform::shake`).

---

## 2. Tech-Stack & Verzeichnisstruktur

```text
Quickdrop/
├── package.json              # Tauri v2, Vite 6, TypeScript 5.7
├── src/                      # Vanilla TS + CSS Frontend (weitgehend plattformneutral)
│   ├── main.ts               # App-Bootstrap, Tauri-Event-Listener, Shortcuts, Drop-Routing
│   ├── state.ts              # Zentraler Frontend-State
│   ├── types.ts              # Alle IPC- & Event-Typen (Vertrag mit Rust!)
│   ├── folder-suggest.ts     # Ordner-/App-Namensvorschläge
│   ├── icons.ts              # Built-in SVG-Icons
│   ├── components/
│   │   ├── shelf.ts          # Obere Ablage (Dateien & Text-Snippets, Drag-Out, Copy/Cut)
│   │   ├── tile-grid.ts      # Kachel-Grid (Ordner- & Apps-Modi, Drop-Ziel, Ordner anlegen)
│   │   ├── settings.ts       # Einstellungs-Drawer & Hilfe
│   │   ├── toast.ts          # Leiste unten: Tipps, Meldungen, Undo, „Copy instead“
│   │   └── intro.ts          # Einführung beim ersten Start
│   └── styles/               # tokens.css, layout.css, settings.css, animations.css
└── src-tauri/
    ├── Cargo.toml            # Win32-Deps stehen schon unter [target.'cfg(windows)'.dependencies]
    ├── tauri.conf.json       # Fenster: 520x652, transparent, decorations: false, alwaysOnTop, dragDropEnabled: false
    └── src/
        ├── lib.rs            # Tauri Setup, System-Tray, Global Hotkey, alle #[tauri::command]s
        ├── config.rs         # AppConfig, Modi, Kacheln, Persistenz (plattformneutral!)
        ├── sorter.rs         # Datei-Inspektion, Verschieben/Kopieren, UndoManager (1 Win32-Call: MoveFileExW)
        ├── win_window.rs     # Win32: DWM Acrylic/Glass, Show/Hide ohne Fokusklau, Cursor-Positionierung
        ├── win_ole.rs        # Win32: OLE IDropTarget (Drag-In) + DoDragDrop (Drag-Out)
        ├── win_clipboard.rs  # Win32: CF_HDROP + Preferred DropEffect (Copy/Cut) + CF_UNICODETEXT
        └── mouse_shake.rs    # Win32: Polling-basierter Mouse-Shake-Detektor mit Gaming-Protection
```

---

## 3. Fester Vertrag zwischen Rust & Frontend (nicht brechen!)

### Tauri Commands (`src-tauri/src/lib.rs`)
Diese Commands ruft das Frontend auf – Signaturen & Rückgabetypen (`camelCase`) stabil halten:
- `app_ready() -> BootstrapPayload`
- `get_config() -> AppConfig`
- `save_app_config(new_config: AppConfig) -> BootstrapPayload`
- `set_pinned(pinned: bool) -> bool`
- `hide_main_window(force: bool)`
- `inspect_file_paths(paths: Vec<String>) -> Vec<InspectedFileItem>`
- `start_shelf_files_drag(paths: Vec<String>, shelf_item_ids: Vec<String>) -> Result<String, String>`
  - Rückgabewerte bei Erfolg: `"moved"`, `"copied"`, `"none"` (bei `"moved"` entfernt das Frontend die Items aus der Shelf!).
- `start_shelf_text_drag(text: String, shelf_item_id: String) -> Result<String, String>`
- `clipboard_copy_or_cut_files(paths: Vec<String>, is_cut: bool) -> Result<(), String>`
- `clipboard_copy_text(text: String) -> Result<(), String>`
- `clipboard_read() -> Result<ClipboardContent, String>` (`{ kind: "files", data: string[] } | { kind: "text", data: string } | { kind: "empty" }`)
- `drop_onto_tile(tile_id, files, text, action_override) -> Result<DropExecutionResult, String>`
- `switch_last_drop_action(transaction_id) -> Result<DropExecutionResult, String>` („Copy instead“ / „Move instead“ nach einem Drop)
- `move_files_to_front_folder(paths) -> Result<DropExecutionResult, String>` (nur macOS, „Move here“: Ordner des vordersten Finder-Fensters)
- `undo_last_drop() -> Result<UndoExecutionResult, String>`
- `launch_app_tile(tile_id: String) -> Result<(), String>`
- `open_tile_folder(tile_id: String) -> Result<(), String>`
- `import_tile_image(source_path: String) -> Result<String, String>`
- `list_subdirectories(dir_path: String) -> Result<Vec<String>, String>`

### Tauri Events (Rust → Frontend)
- `quickdrop://window-shown` (Payload: `bool` = `activate`)
- `quickdrop://window-hidden` (Payload: `()`)
- `quickdrop://open-settings` (Payload: `()`)
- `quickdrop://config-updated` (Payload: `AppConfig`)
- `quickdrop://ole-drag` (Payload: `OleDragEventPayload` – **zentraler Drag-In-Kanal**, Name der Einfachheit halber beibehalten!):
  ```ts
  export interface OleDragEventPayload {
    phase: "enter" | "over" | "leave" | "drop";
    x: number;           // CSS-Pixel relativ zum Viewport (clientX)
    y: number;           // CSS-Pixel relativ zum Viewport (clientY)
    kind: "files" | "text" | "none";
    files: string[];     // absolute Dateipfade
    text: string | null;
    fromShelfIds: string[]; // gefüllt, wenn der Drag aus QuickDrops eigener Shelf gestartet wurde
  }
  ```
  *Hinweis zu `x`/`y`:* Das Frontend nutzt `document.elementFromPoint(ev.x, ev.y)`, um live Hover-Highlights auf der Shelf oder einzelnen Kacheln anzuzeigen und beim `drop` das Ziel zu bestimmen. Auf macOS unbedingt beachten, dass AppKit-Koordinaten unten-links (`y = 0` unten) starten und ggf. mit `backingScaleFactor` / logischen Punkten abgeglichen werden müssen (`y_css = window_height - y_nsview`).

---

## 4. Rust-Backend: Win32 → macOS Portierungsplan

### 4.1 `Cargo.toml` & `tauri.conf.json`
- In `src-tauri/Cargo.toml`: macOS-Dependencies unter `[target.'cfg(target_os = "macos")'.dependencies]` hinzufügen (z. B. `objc2`, `objc2-foundation`, `objc2-app-kit`, `block2`, ggf. `window-vibrancy` oder `core-graphics`).
- In `src-tauri/tauri.conf.json`:
  - Unter `"app"`: `"macOSPrivateApi": true` ergänzen (nötig für transparente Fenster & Vibrancy auf macOS).
  - `"icons/icon.icns"` zur `bundle.icon`-Liste hinzufügen und mit `npx tauri icon src-tauri/icons/128x128@2x.png` (oder einer 1024x1024-Vorlage) generieren.
  - `dragDropEnabled: false` im Window-Config beachten: Unter Windows ist das absichtlich `false`, weil `win_ole.rs` das native `IDropTarget` selbst installiert. Auf macOS entweder ebenfalls über eigenes `NSDraggingDestination` (konsistent für Dateien + Text + `fromShelfIds`) oder prüfen, was für Text-Drops am saubersten funktioniert.

### 4.2 Fenster & Glass-Effekt (`win_window.rs` → `mac_window.rs`)
- **Kein Dock-Icon:** Beim App-Start `app.set_activation_policy(tauri::ActivationPolicy::Accessory)` setzen, damit QuickDrop nur als Menüleisten-App läuft.
- **Vibrancy / Glass:** `NSVisualEffectView` (Material: `HUDWindow` oder `Popover`, BlendingMode: `BehindWindow`, State: `Active`, abgerundete Ecken `cornerRadius`).
- **Floating über Fullscreen-Spaces:** `NSWindowCollectionBehavior` (`CanJoinAllSpaces | FullScreenAuxiliary | Transient`) und passendes Window-Level (`NSFloatingWindowLevel` oder `NSPopUpMenuWindowLevel`). Idealerweise `NSPanel` / `NonactivatingPanel`, damit das Einblenden per Mouse-Shake während eines aktiven Finder-Drags **nicht** den Fokus klaut und den laufenden Drag nicht abbricht!
- **Positionierung am Cursor:** Mausposition via `NSEvent::mouseLocation`, aktiven Monitor (`NSScreen`) ermitteln, Fenster bevorzugt rechts/oben neben dem Cursor (mit Abstand, damit Cursor & gezogenes Item nicht verdeckt werden) innerhalb der `visibleFrame` klemmen.
- **Close-Interception:** Wie auf Windows bei `CloseRequested` nur `hide_window` statt Exit.

### 4.3 Drag & Drop (`win_ole.rs` → `mac_dnd.rs`) – *komplexestes Modul*
- **Drag-In (Dateien & Text ins QuickDrop-Fenster):**
  - Registrieren auf dem ContentView / WebView (`registerForDraggedTypes`: `NSPasteboardTypeFileURL`, `NSPasteboardTypeString`, plus optional ein Custom-Type für `fromShelfIds` bei internem Shelf→Tile-Drag).
  - `draggingEntered`, `draggingUpdated`, `draggingExited`, `performDragOperation` emittieren `quickdrop://ole-drag` mit `phase`, CSS-Koordinaten `(x, y)`, `kind`, `files`/`text` und `fromShelfIds`.
- **Drag-Out (Dateien & Text aus der Shelf in Finder, Browser, Mail, Slack etc.):**
  - `start_shelf_files_drag`: `NSDraggingItem`s mit `NSURL::fileURLWithPath` auf dem Main-Thread erzeugen und `beginDraggingSessionWithItems:event:source:` starten.
  - `start_shelf_text_drag`: `NSDraggingItem` mit `NSString` (`NSPasteboardTypeString`).
  - `NSDraggingSource` implementiert `draggingSession:sourceOperationMaskForDraggingContext:` (`Copy | Move` für externe Ziele, `Copy` für lokale) und `draggingSession:endedAtPoint:operation:`, um das Ergebnis (`"moved"` / `"copied"` / `"none"`) über den `mpsc::channel` an das Tauri-Command zurückzugeben.

### 4.4 Clipboard (`win_clipboard.rs` → `mac_clipboard.rs`)
- `set_clipboard_files(paths, is_cut)`: `NSPasteboard::generalPasteboard()`, `clearContents()`, `writeObjects` mit `NSURL`s. (Hinweis: macOS Finder unterscheidet beim Einfügen `⌘V` vs. `⌥⌘V` selbst, kennt kein Windows-`Preferred DropEffect` – `is_cut` kann auf macOS daher normal als File-URLs kopiert werden).
- `set_clipboard_text(text)`: `NSPasteboardTypeString`.
- `read_clipboard() -> ClipboardContent`: Zuerst prüfen, ob File-URLs im Pasteboard liegen (`NSURL` / `NSFilenamesPboardType`), sonst `NSPasteboardTypeString`, sonst `Empty`.

### 4.5 Mouse-Shake (`mouse_shake.rs`)
- Polling-Thread (analog zur Windows-Logik: Richtungswechsel-Zähler mit Sensitivität 1–5 und Cooldown):
  - Maustaste gedrückt? `NSEvent::pressedMouseButtons() & 1 != 0` (oder `CGEventSourceButtonState`).
  - Cursor-Position: `NSEvent::mouseLocation()` (in Punkten – bereits DPI-skaliert!).
  - `explorer_only_shake` (= auf macOS "Nur Finder & Schreibtisch"): Frontmost App via `NSWorkspace::sharedWorkspace().frontmostApplication().bundleIdentifier()` prüfen (`com.apple.finder`).
  - **Permissions beachten:** `NSEvent::mouseLocation` + `pressedMouseButtons` funktionieren auf macOS oft ohne Accessibility-Rechte; falls globale Event-Taps oder Fenster-Abfragen genutzt werden, ggf. sauber prüfen und bei fehlender Berechtigung nicht crashen.

### 4.6 `sorter.rs` & `lib.rs`
- **`sorter.rs`:** `MoveFileExW` in `#[cfg(target_os = "windows")]` kapseln; für `#[cfg(not(target_os = "windows"))]` `std::fs::rename` nutzen, und bei Cross-Device-Fehler (`EXDEV`, `ErrorKind::CrossesDevices` bzw. raw os error `18`) rekursiv kopieren + Quelle löschen.
- **`lib.rs`:**
  - `launch_app_tile`: Unter macOS `Command::new("open").arg(&path).spawn()` statt `ShellExecuteW`. Funktioniert für `.app`-Bundles, Dokumente, HTML, Scripts gleichermaßen!
  - `open_tile_folder`: Unter macOS `Command::new("open").args(["-R", ...])` für Dateien (im Finder markieren) und `Command::new("open").arg(&path)` für Ordner statt `explorer.exe`.
  - Default-Hotkey: Prüfen, ob `Alt+Space` (`Option+Space`) auf macOS sauber über `tauri-plugin-global-shortcut` registrierbar ist (und ggf. Fallback wie `Alt+Q` / `CommandOrControl+Shift+Space`).

---

## 5. Bekannte Windows-Hardcodings im Frontend (`src/`)

Diese Stellen im Frontend müssen für macOS angepasst werden (Plattform-Check z. B. `const isMac = navigator.userAgent.includes("Mac")`):

1. **Hardcodierte Backslashes `\` in `src/components/tile-grid.ts`:**
   - Zeilen ~343–347 (`parentDir` / Pfad-Zerlegung)
   - Zeile ~371 (`dir.split("\\").pop()`)
   - Zeile ~417 (`const newFolderPath = `${baseClean}\\${safeName}``) – **kritisch!** Auf macOS muss `/` verwendet werden.
   - Zeilen ~1061–1064 (Pfad-Verkürzung `…\\...`).
   - *Fix:* Kleinen Helper `pathSep` / `joinPath` / `splitPath` einführen.
2. **`.app`-Bundles im Apps-Tab (`src/main.ts` Zeile ~383, `src/components/tile-grid.ts`):**
   - Auf macOS sind `.app`-Programme technisch **Ordner** (`isDir === true`).
   - Im Apps-Tab müssen abgelegte/ausgewählte `.app`-Pfade als gültige Apps akzeptiert werden (nicht als Ordner abgewiesen!).
3. **Keyboard-Shortcuts (`src/main.ts`, `src/components/shelf.ts`):**
   - Überall, wo `e.ctrlKey` für Copy/Cut/Paste/Undo geprüft wird, auf macOS `e.metaKey || e.ctrlKey` unterstützen.
4. **UI-Texte (`src/components/settings.ts`, `src/components/tile-grid.ts`, `src/main.ts`):**
   - "Mit Windows starten" → "Bei Anmeldung starten" (oder OS-abhängig)
   - "Nur Explorer & Desktop" → auf macOS "Nur Finder & Schreibtisch"
   - `Strg+C` / `Strg+V` / `Strg+Z` → auf macOS `⌘C` / `⌘V` / `⌘Z`
   - Placeholder `C:\Users\…` → auf macOS `/Users/…`
   - Apps-Tab Hinweis `.exe, .html, .bat, .lnk` → auf macOS `.app, .html, .sh, …`

---

## 6. Empfohlene Reihenfolge auf dem Mac

1. **Kompilierbar machen (Grundgerüst):** Plattform-Module per `#[cfg(target_os = "...")]` trennen, für macOS zuerst mit funktionierendem `mac_window.rs`, `sorter.rs`, `lib.rs` (`open`) und Stubs für `mac_dnd.rs` / `mac_clipboard.rs` / `mouse_shake.rs`. Prüfen, dass `npm run tauri dev` startet und das Floating-Fenster am Cursor ohne Dock-Icon erscheint.
2. **Frontend-Pfad-Fixes & macOS-UX:** Backslashes in `tile-grid.ts` fixen, `.app`-Bundles im Apps-Tab erlauben, `⌘`-Shortcuts & Finder-Texte ergänzen.
3. **Clipboard (`mac_clipboard.rs`):** `NSPasteboard` für Dateien + Text implementieren und `⌘C`/`⌘V` testen.
4. **Drag-In & Drag-Out (`mac_dnd.rs`):** Erst Drag-In (`NSDraggingDestination` → `quickdrop://ole-drag` inkl. korrekter CSS-Koordinaten), dann Drag-Out (`NSDraggingSession` aus der Shelf in Finder/Browser).
5. **Mouse-Shake (`mouse_shake.rs`):** Polling mit `NSEvent::mouseLocation` + `pressedMouseButtons` + Finder-Only-Filter + Non-Activating Show.
6. **Feinschliff & Bundle:** `icon.icns` generieren, Vibrancy/Corner-Radius polieren, `npm run tauri build` für `.app` / `.dmg` testen.
