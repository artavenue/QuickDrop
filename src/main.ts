import "@fontsource-variable/inter/wght.css";
import "./styles/tokens.css";
import { formatHotkey, isAppBundle, isMac } from "./platform";
import { applyStaticTexts, t } from "./i18n";
import "./styles/layout.css";
import "./styles/settings.css";
import "./styles/animations.css";

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { settingsView } from "./components/settings";
import { renderIntro } from "./components/intro";
import { copyShelfToClipboard, cutShelf, initShelfComponent } from "./components/shelf";
import {
  addAppFilesToAppsMode,
  addFoldersToActiveMode,
  closeOpenSheet,
  initTileGridComponent,
  isSheetOpen,
  openNewFolderDropPrompt,
  pulseTileSuccess,
  showSingleFolderImportPrompt,
  switchModeById,
  switchModeByIndex,
} from "./components/tile-grid";
import { toast } from "./components/toast";
import { ICONS } from "./icons";
import { DROP_SMALL } from "./logo";
import { saveConfig } from "./save-config";
import { store } from "./state";
import { nextTip, refreshTip, setDragTip } from "./tips";
import {
  AppConfig,
  BootstrapPayload,
  ClipboardContent,
  DropExecutionResult,
  InspectedFileItem,
  OleDragEventPayload,
  TileConfig,
  UndoExecutionResult,
} from "./types";

/** What the drag is over right now, so repeated "over" events cause no DOM writes. */
let hoverKey = "";
let hoverModeId: string | null = null;
let hoverModeTimer: number | null = null;

const MODE_SPRING_LOAD_MS = 240;

async function bootstrap(): Promise<void> {
  document.documentElement.dataset.platform = isMac ? "mac" : "windows";
  document.getElementById("brand-logo")!.innerHTML = DROP_SMALL;
  document.getElementById("btn-pin")!.innerHTML = ICONS.pin;
  document.getElementById("btn-settings")!.innerHTML = ICONS.settings;
  document.getElementById("btn-close")!.innerHTML = ICONS.close;

  applyStaticTexts();
  toast.init();
  initShelfComponent({
    onPaste: () => void pasteFromClipboardIntoShelf(),
    onFilesMoved: handleSuccessfulDrop,
  });
  initTileGridComponent(() => void hideWindowSmoothly(false));
  settingsView.init({
    onPageChange: syncHeaderControls,
    onShowIntro: () => showView("intro"),
  });

  document.getElementById("btn-pin")!.addEventListener("click", async () => {
    store.pinned = await invoke<boolean>("set_pinned", { pinned: !store.pinned });
    syncHeaderControls();
  });
  document.getElementById("btn-settings")!.addEventListener("click", () => void openSettings());
  document.getElementById("btn-done")!.addEventListener("click", () => showView("main"));
  document.getElementById("btn-close")!.addEventListener("click", () => void hideWindowSmoothly(true));

  store.subscribe(() => {
    syncHeaderControls();
    refreshTip();
  });

  bindKeyboardShortcuts();
  await bindBackendEvents();

  // Notify Rust backend that WebView2 DOM & child widgets are mounted (re-revokes child IDropTargets)
  const initial = await invoke<BootstrapPayload>("app_ready");
  store.config = initial.config;
  store.effectiveHotkey = initial.effectiveHotkey;
  store.pinned = initial.pinned;
  store.notify();
  if (!initial.config.settings.introSeen) showView("intro");
  playWindowEnterAnimation();
}

function syncHeaderControls(): void {
  const inSettings = store.activeView === "settings";
  const pinBtn = document.getElementById("btn-pin")!;
  pinBtn.classList.toggle("is-active", store.pinned);
  pinBtn.setAttribute("aria-pressed", String(store.pinned));
  pinBtn.classList.toggle("hidden", inSettings);
  document.getElementById("btn-settings")!.classList.toggle("hidden", inSettings);
  document
    .getElementById("btn-done")!
    .classList.toggle("hidden", !inSettings || settingsView.isEditingTile());
  document.getElementById("brand-logo")!.classList.toggle("hidden", inSettings);
  document.getElementById("brand-title")!.textContent = inSettings ? t("Settings", "Einstellungen") : "QuickDrop";
  document.getElementById("hotkey-badge")!.textContent = formatHotkey(store.effectiveHotkey);
}

function showView(view: typeof store.activeView): void {
  closeOpenSheet();
  store.activeView = view;
  for (const name of ["main", "settings", "intro"] as const) {
    document.getElementById(`view-${name}`)!.classList.toggle("hidden", name !== view);
  }
  if (view === "settings") settingsView.open();
  if (view === "intro") renderIntroView();
  syncHeaderControls();
  refreshTip();
}

function renderIntroView(): void {
  renderIntro(
    () => void leaveIntro("main"),
    () => void leaveIntro("settings")
  );
}

/** The introduction shows until the user has left it once. */
async function leaveIntro(next: "main" | "settings"): Promise<void> {
  showView(next);
  if (!store.config || store.config.settings.introSeen) return;
  const config = structuredClone(store.config);
  config.settings.introSeen = true;
  await saveConfig(config);
}

async function openSettings(): Promise<void> {
  if (store.activeView === "intro") await leaveIntro("settings");
  else showView("settings");
}

function playWindowEnterAnimation(): void {
  const shell = document.getElementById("app")!;
  shell.classList.remove("anim-exit", "anim-enter");
  void shell.offsetWidth;
  shell.classList.add("anim-enter");
}

async function hideWindowSmoothly(force = false): Promise<void> {
  if (!force && store.pinned) return;
  const shell = document.getElementById("app")!;
  shell.classList.remove("anim-enter");
  shell.classList.add("anim-exit");
  await new Promise((r) => window.setTimeout(r, 135));
  await invoke("hide_main_window", { force });
  shell.classList.remove("anim-exit");
}

async function bindBackendEvents(): Promise<void> {
  await listen("quickdrop://window-shown", () => {
    toast.hide();
    clearAllDragHighlights();
    nextTip();
    playWindowEnterAnimation();
  });

  await listen("quickdrop://open-settings", () => {
    void openSettings();
  });

  await listen<AppConfig>("quickdrop://config-updated", (ev) => {
    store.config = ev.payload;
    store.notify();
  });

  await listen<OleDragEventPayload>("quickdrop://ole-drag", (ev) => {
    void handleOleDragEvent(ev.payload);
  });
}

function clearModeHoverSpringLoad(): void {
  if (hoverModeTimer !== null) {
    window.clearTimeout(hoverModeTimer);
    hoverModeTimer = null;
  }
  hoverModeId = null;
  document
    .querySelectorAll<HTMLElement>(".mode-pill.is-drag-hover")
    .forEach((el) => el.classList.remove("is-drag-hover"));
}

function scheduleModeHoverSpringLoad(modeId: string): void {
  if (store.config?.activeModeId === modeId) {
    clearModeHoverSpringLoad();
    return;
  }
  if (hoverModeId === modeId) return;

  clearModeHoverSpringLoad();
  hoverModeId = modeId;

  const pillEl = document.querySelector<HTMLElement>(
    `.mode-pill[data-mode-id="${CSS.escape(modeId)}"]`
  );
  pillEl?.classList.add("is-drag-hover");

  hoverModeTimer = window.setTimeout(() => {
    const targetModeId = hoverModeId;
    clearModeHoverSpringLoad();
    if (targetModeId && store.activeView === "main") {
      void switchModeById(targetModeId);
    }
  }, MODE_SPRING_LOAD_MS);
}

type HitTarget =
  | { kind: "tile"; tile: TileConfig }
  | { kind: "mode"; modeId: string }
  | { kind: "import" }
  | { kind: "import-apps" }
  | { kind: "shelf" };

function clearAllDragHighlights(): void {
  clearModeHoverSpringLoad();
  setDragHighlight(null, "none");
}

/** Highlights the drop target and says at the bottom what letting go will do. */
function setDragHighlight(target: HitTarget | null, dragKind: OleDragEventPayload["kind"]): void {
  const key = target ? `${target.kind}:${target.kind === "tile" ? target.tile.id : ""}:${dragKind}` : "";
  if (key === hoverKey) return;
  hoverKey = key;

  document
    .querySelectorAll<HTMLElement>(".is-drag-over")
    .forEach((el) => el.classList.remove("is-drag-over"));

  if (!target || target.kind === "mode") {
    setDragTip(null);
    return;
  }

  if (target.kind === "tile") {
    const el = document.querySelector<HTMLElement>(`.sorter-tile[data-tile-id="${CSS.escape(target.tile.id)}"]`);
    if (!el) return;
    el.querySelector(".tile-drop-label")!.textContent =
      dragKind === "text"
        ? t("Save here", "Hier speichern")
        : target.tile.action === "copy"
          ? t("Copy here", "Hierher kopieren")
          : t("Move here", "Hierher verschieben");
    el.classList.add("is-drag-over");
    setDragTip(dragKind === "text" ? "text" : target.tile.action);
    return;
  }

  document
    .querySelector<HTMLElement>(
      target.kind === "shelf" ? "#shelf-zone" : `[data-drop-zone="${target.kind === "import" ? "import-folders" : "import-apps"}"]`
    )
    ?.classList.add("is-drag-over");
  setDragTip(target.kind === "shelf" ? "shelf" : target.kind === "import" ? "new-folder" : null);
}

function resolveHitTarget(x: number, y: number): HitTarget | null {
  if (store.activeView !== "main") return null;
  const hit = document.elementFromPoint(x, y);
  if (!hit) return null;

  const modeId = hit.closest<HTMLElement>("[data-mode-id]")?.dataset.modeId;
  if (modeId) return { kind: "mode", modeId };

  const tileId = hit.closest<HTMLElement>("[data-tile-id]")?.dataset.tileId;
  if (tileId) {
    const mode = store.getActiveMode();
    const tile = mode?.tiles.find((x) => x.id === tileId);
    // App tiles start something, they take no files
    return tile && mode!.kind !== "apps" ? { kind: "tile", tile } : null;
  }

  switch (hit.closest<HTMLElement>("[data-drop-zone]")?.dataset.dropZone) {
    case "import-apps":
      return { kind: "import-apps" };
    case "import-folders":
      return { kind: "import" };
    case "shelf":
      return { kind: "shelf" };
    default:
      return null;
  }
}

async function handleOleDragEvent(payload: OleDragEventPayload): Promise<void> {
  if (payload.phase === "leave") {
    clearAllDragHighlights();
    return;
  }

  // Whoever drags files in already knows what to do: show the tiles
  if (store.activeView === "intro") void leaveIntro("main");

  if (payload.phase === "enter" || payload.phase === "over") {
    let target = resolveHitTarget(payload.x, payload.y);
    if (target?.kind === "mode") {
      scheduleModeHoverSpringLoad(target.modeId);
    } else {
      clearModeHoverSpringLoad();
    }
    const takesFilesOnly = target?.kind === "import" || target?.kind === "import-apps";
    if (takesFilesOnly && payload.kind !== "files") target = null;
    if (target?.kind === "shelf" && payload.fromShelfIds.length > 0) target = null;
    setDragHighlight(target, payload.kind);
    return;
  }

  if (payload.phase === "drop") {
    clearAllDragHighlights();
    const target = resolveHitTarget(payload.x, payload.y);
    if (!target) return;

    // 0a. Dropped files onto Apps Import Zone (empty Apps tab or "+" tile in Apps)
    if (target.kind === "import-apps") {
      if (payload.kind !== "files" || payload.files.length === 0) {
        toast.show({
          message: t("Drop apps, HTML files or scripts here.", "Ziehe Apps, HTML-Dateien oder Skripte hierher."),
          durationMs: 2200,
        });
        return;
      }
      const inspected = await invoke<InspectedFileItem[]>("inspect_file_paths", {
        paths: payload.files,
      });
      const filesOnly = inspected
        .filter((i) => !i.isDir || isAppBundle(i.path))
        .map((i) => i.path);
      if (filesOnly.length === 0) {
        toast.show({
          message: isMac
            ? t("The Apps tab takes apps or files (.app, .html, .sh).", "Im Apps-Tab bitte Apps oder Dateien (.app, .html, .sh) ablegen.")
            : t("The Apps tab takes files (.exe, .html, .bat, .lnk).", "Im Apps-Tab bitte Dateien (.exe, .html, .bat, .lnk) ablegen."),
          isError: true,
          durationMs: 2500,
        });
        return;
      }
      await addAppFilesToAppsMode(filesOnly);
      return;
    }

    // 0. Dropped folders OR files onto Import Zone (empty mode or "+" tile)
    if (target.kind === "import") {
      if (payload.kind !== "files" || payload.files.length === 0) {
        toast.show({
          message: t("Drop files or folders here.", "Ziehe Dateien oder Ordner hierher."),
          durationMs: 2200,
        });
        return;
      }
      const inspected = await invoke<InspectedFileItem[]>("inspect_file_paths", {
        paths: payload.files,
      });
      const dirs = inspected.filter((i) => i.isDir).map((i) => i.path);
      const regularFiles = inspected.filter((i) => !i.isDir).map((i) => i.path);

      if (dirs.length > 0 && regularFiles.length === 0) {
        if (dirs.length === 1) {
          showSingleFolderImportPrompt(dirs[0]);
        } else {
          await addFoldersToActiveMode(dirs);
        }
        return;
      }

      if (regularFiles.length > 0) {
        openNewFolderDropPrompt(
          regularFiles,
          payload.fromShelfIds,
          handleSuccessfulDrop
        );
      }
      return;
    }

    // 1. Dropped onto a Quick-Sorter Tile
    if (target.kind === "tile") {
      try {
        const res = await invoke<DropExecutionResult>("drop_onto_tile", {
          tileId: target.tile.id,
          files: payload.files,
          text: payload.text,
          actionOverride: null,
        });

        handleSuccessfulDrop(res, payload.fromShelfIds);
      } catch (err) {
        toast.show({
          message: String(err),
          isError: true,
          durationMs: 3500,
        });
      }
      return;
    }

    // 2. Dropped into the Transient Shelf
    if (target.kind === "shelf") {
      // Ignore self-drops where the user dragged a Shelf card and released back onto the Shelf
      if (payload.fromShelfIds.length > 0) return;

      if (payload.kind === "files" && payload.files.length > 0) {
        const inspected = await invoke<InspectedFileItem[]>(
          "inspect_file_paths",
          { paths: payload.files }
        );
        store.addFilesToShelf(inspected);
      } else if (payload.kind === "text" && payload.text) {
        store.addTextToShelf(payload.text);
      }
    }
  }
}

function handleSuccessfulDrop(res: DropExecutionResult, fromShelfIds: string[]): void {
  store.removeShelfItemsById(fromShelfIds);
  if (res.tileId) pulseTileSuccess(res.tileId);

  toast.show({
    message: res.summary,
    durationMs: 5000,
    onUndo: performUndo,
    switchTo: res.action === "move" ? "copy" : "move",
    onSwitch: res.canSwitch ? () => switchDropAction(res.transactionId) : undefined,
    onExpire: () => {
      if (store.activeView === "main" && !isSheetOpen()) void hideWindowSmoothly(false);
    },
  });
}

/** "Copy instead" / "Move instead": redoes the last drop with the other action. */
async function switchDropAction(transactionId: string): Promise<void> {
  try {
    const res = await invoke<DropExecutionResult>("switch_last_drop_action", { transactionId });
    handleSuccessfulDrop(res, []);
  } catch (err) {
    toast.show({ message: String(err), isError: true, durationMs: 4000 });
  }
}

async function performUndo(): Promise<void> {
  try {
    const res = await invoke<UndoExecutionResult>("undo_last_drop");
    if (res.restoredText) {
      store.addTextToShelf(res.restoredText);
    }
    if (res.restoredFiles.length > 0) {
      const inspected = await invoke<InspectedFileItem[]>("inspect_file_paths", {
        paths: res.restoredFiles,
      });
      store.addFilesToShelf(inspected);
    }
    toast.show({
      message: res.summary,
      durationMs: 2200,
    });
  } catch (err) {
    toast.show({
      message: String(err),
      isError: true,
      durationMs: 2800,
    });
  }
}

async function pasteFromClipboardIntoShelf(): Promise<void> {
  try {
    const content = await invoke<ClipboardContent>("clipboard_read");
    if (content.kind === "files" && content.data.length > 0) {
      const inspected = await invoke<InspectedFileItem[]>("inspect_file_paths", {
        paths: content.data,
      });
      store.addFilesToShelf(inspected);
    } else if (content.kind === "text" && content.data.trim().length > 0) {
      store.addTextToShelf(content.data);
    }
  } catch (err) {
    toast.show({ message: String(err), isError: true, durationMs: 2500 });
  }
}

function bindKeyboardShortcuts(): void {
  window.addEventListener("keydown", (ev: KeyboardEvent) => {
    const target = ev.target as HTMLElement | null;
    const isInput =
      target?.tagName === "INPUT" ||
      target?.tagName === "TEXTAREA" ||
      target?.isContentEditable;
    if (isInput) return;

    const ctrl = ev.ctrlKey || ev.metaKey;

    if (ctrl && ev.key.toLowerCase() === "v") {
      ev.preventDefault();
      void pasteFromClipboardIntoShelf();
      return;
    }

    if (ctrl && ev.key.toLowerCase() === "c") {
      if (store.shelf.length > 0) {
        ev.preventDefault();
        void copyShelfToClipboard(false);
      }
      return;
    }

    if (ctrl && ev.key.toLowerCase() === "x") {
      if (store.shelf.length > 0) {
        ev.preventDefault();
        cutShelf();
      }
      return;
    }

    if (ctrl && ev.key.toLowerCase() === "z") {
      ev.preventDefault();
      if (toast.canUndo()) toast.undo();
      else void performUndo();
      return;
    }

    // Number keys 1..9 switch modes instantly when in main view
    if (!ctrl && !ev.altKey && store.activeView === "main" && /^[1-9]$/.test(ev.key)) {
      ev.preventDefault();
      switchModeByIndex(Number(ev.key) - 1);
      return;
    }

    if (ev.key === "Escape") {
      if (settingsView.isRecordingHotkey()) return;
      ev.preventDefault();
      if (closeOpenSheet()) return;
      if (store.activeView === "settings") {
        if (!settingsView.closeEditor()) showView("main");
      } else if (!store.pinned) {
        void hideWindowSmoothly(false);
      }
    }
  });
}

void bootstrap();
