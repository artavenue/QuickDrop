# QuickDrop

A tiny floating shelf for files and text, plus a quick-sorter that files things away with a single drop. For **macOS** and **Windows**.

![QuickDrop demo](docs/demo.gif)

Full-quality video: [QuickDrop-Demo.mp4](https://github.com/artavenue/QuickDrop/releases/download/v1.1.0-macos/QuickDrop-Demo.mp4)

## Features

- **Summon it anywhere:** shake the mouse while dragging a file, or press `⌥ Space` / `Alt+Space`. QuickDrop appears right next to the cursor without stealing focus.
- **Shelf:** park files and text snippets without moving anything yet. Drag them back out, one at a time or as a stack, into Finder/Explorer, Mail, Slack or a browser.
- **Quick-sorter tiles:** drop onto a tile to move or copy files into its folder, optionally into a monthly subfolder (`2026-12`). Name clashes are renamed automatically.
- **Modes:** separate tile sets (Work, Personal, …), plus a **Temp** mode for folders you only need for a moment. Save Temp as a permanent mode in one click.
- **Text to file:** a text snippet dropped on a tile is saved as `YYYY-MM-DD_HH-MM_first-words.md` (or `.txt`).
- **Undo:** `⌘Z` / `Ctrl+Z` fully reverts the last drop, including folders it created.
- **Apps tab:** launch apps, HTML tools and scripts with one click.
- Lives in the menu bar / system tray, copy & paste with the system clipboard, starts at login if you want.
- **English or German UI:** switch the language in Settings → General (English is the default).

## Download

See [Releases](https://github.com/artavenue/QuickDrop/releases).

**Windows:** run the `-setup.exe` (or the `.msi`). SmartScreen may warn because the installer isn't code-signed: click "More info" → "Run anyway".

**macOS (Apple Silicon and Intel):** open the `_universal.dmg` and drag QuickDrop into Applications. The build is not notarized, so on first launch allow it under **System Settings → Privacy & Security → Open Anyway**. If macOS still says the app is "damaged", remove the download quarantine flag once in Terminal:

```bash
xattr -cr /Applications/QuickDrop.app
```

## Build from source

Requirements: [Node.js](https://nodejs.org) (LTS), [Rust](https://rustup.rs), and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS.

```bash
npm install
npm run tauri dev      # run in development
npm run tauri build    # build installers (.app/.dmg on macOS, .msi/.exe on Windows)
```

Releases are built by GitHub Actions: pushing a tag like `v1.2.0` builds Windows and macOS installers and publishes them as a release (`.github/workflows/release.yml`).

## Tech stack

[Tauri v2](https://tauri.app) with a Rust backend and a vanilla TypeScript + Vite frontend (no framework). Native drag & drop, clipboard, window and mouse-shake handling live behind a small platform layer (`src-tauri/src/platform.rs`): Win32 via the `windows` crate, AppKit via `objc2`.

## License

[MIT](LICENSE)
