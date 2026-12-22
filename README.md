# QuickDrop

A tiny floating shelf for files and text, plus a quick-sorter that files things away with a single drop. For **macOS** and **Windows**.

![QuickDrop demo](docs/demo.gif)

Full-quality video: [QuickDrop-Demo.mp4](https://github.com/artavenue/QuickDrop/releases/download/v1.3.0/QuickDrop-Demo.mp4)

![QuickDrop in dark and light mode](docs/screenshot.png)

## Features

- **Summon it anywhere:** shake the mouse while dragging a file, or press `⌥ Space` / `Alt+Space`. QuickDrop appears right next to the cursor without stealing focus.
- **Shelf:** park files and text snippets without moving anything yet. Drag them back out, one at a time or as a stack, into Finder/Explorer, Mail, Slack or a browser.
- **Quick-sorter tiles:** drop onto a tile and the files go into its folder. Each tile either moves or copies, and after the drop you can still switch with **Copy instead** / **Move instead**. Optional monthly subfolders (`2026-12`); name clashes are renamed automatically.
- **Modes:** separate tile sets (Work, Personal, …), plus a **Temp** mode for folders you only need for a moment. Save Temp as a permanent mode in one click.
- **Text to file:** a text snippet dropped on a tile is saved as `YYYY-MM-DD_HH-MM_first-words.md` (or `.txt`).
- **Move here (macOS):** moves the files on the shelf straight into the folder that is open in the front Finder window. macOS asks once whether QuickDrop may control Finder. On Windows, **Cut** and paste in Explorer does the same.
- **Undo:** `⌘Z` / `Ctrl+Z` fully reverts the last drop, including folders it created. Removed tiles and modes can be brought back too.
- **Apps tab:** launch apps, HTML tools and scripts with one click.
- Lives in the menu bar / system tray, copy & paste with the system clipboard, starts at login if you want.
- **Light and dark mode:** follows the system, or pick one in Settings → General.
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
