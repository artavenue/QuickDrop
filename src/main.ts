import "./styles/tokens.css";
import { isMac, isAppBundle } from "./platform";
import { applyStaticTexts, t } from "./i18n";
import "./styles/layout.css";
import "./styles/settings.css";
import "./styles/animations.css";

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { settingsView } from "./components/settings";
import { copyShelfToClipboard, initShelfComponent } from "./components/shelf";
import {
  addAppFilesToAppsMode,
  addFoldersToActiveMode,
  hideFolderImportPrompt,
  hideNewFolderDropPrompt,
  hideSaveTempPrompt,
  initTileGridComponent,
  isFolderImportPromptOpen,
  isNewFolderDropPromptOpen,
  isSaveTempPromptOpen,
  openNewFolderDropPrompt,
  pulseTileSuccess,
  showSingleFolderImportPrompt,
  switchModeById,
  switchModeByIndex,
} from "./components/tile-grid";
import { toast } from "./components/toast";
import { ICONS } from "./icons";
import { store } from "./state";
import {
  AppConfig,
  BootstrapPayload,
  ClipboardContent,
  DropExecutionResult,
  InspectedFileItem,
  OleDragEventPayload,
  TileAction,
  UndoExecutionResult,
} from "./types";

let activeHoverTileId: string | null = null;
let activeHoverSide: TileAction | null = null;
let activeHoverShelf = false;
let activeHoverImport = false;
let hoverModeId: string | null = null;
let hoverModeTimer: number | null = null;

const MODE_SPRING_LOAD_MS = 240;

async function bootstrap(): Promise<void> {
  const pinBtn = document.getElementById("btn-pin")!;
  const settingsBtn = document.getElementById("btn-settings")!;
  const closeBtn = document.getElementById("btn-close")!;

  pinBtn.innerHTML = ICONS.pin;
  settingsBtn.innerHTML = ICONS.settings;
  closeBtn.innerHTML = ICONS.close;

  applyStaticTexts();
  toast.init();
  initShelfComponent();
  initTileGridComponent(() => {
    if (!store.pinned) {
      void hideWindowSmoothly(false);
    }
  });
  settingsView.init(() => toggleSettingsView(false));

  pinBtn.addEventListener("click", async () => {
    const next = !store.pinned;
    store.pinned = await invoke<boolean>("set_pinned", { pinned: next });
    syncHeaderControls();
  });

  settingsBtn.addEventListener("click", () => {
    toggleSettingsView(store.activeView !== "settings");
  });

  closeBtn.addEventListener("click", () => {
    void hideWindowSmoothly(true);
  });

  bindKeyboardShortcuts();
  await bindBackendEvents();

  // Notify Rust backend that WebView2 DOM & child widgets are mounted (re-revokes child IDropTargets)
  const initial = await invoke<BootstrapPayload>("app_ready");
  store.config = initial.config;
  store.effectiveHotkey = initial.effectiveHotkey;
  store.pinned = initial.pinned;
  syncHeaderControls();
  store.notify();
  playWindowEnterAnimation();
}

function syncHeaderControls(): void {
  const pinBtn = document.getElementById("btn-pin")!;
  const settingsBtn = document.getElementById("btn-settings")!;
  const hotkeyBadge = document.getElementById("hotkey-badge")!;

  pinBtn.classList.toggle("is-active", store.pinned);
  settingsBtn.classList.toggle("is-active", store.activeView === "settings");
  hotkeyBadge.textContent = store.effectiveHotkey.replace(/\+/g, " + ");
}

function toggleSettingsView(showSettings: boolean): void {
  store.activeView = showSettings ? "settings" : "main";
  const mainView = document.getElementById("view-main")!;
  const settingsEl = document.getElementById("view-settings")!;

  mainView.classList.toggle("hidden", showSettings);
  settingsEl.classList.toggle("hidden", !showSettings);
  syncHeaderControls();

  if (showSettings) {
    settingsView.open("tiles");
  }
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
    playWindowEnterAnimation();
  });

  await listen("quickdrop://open-settings", () => {
    toggleSettingsView(true);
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

function clearAllDragHighlights(): void {
  clearModeHoverSpringLoad();
  activeHoverTileId = null;
  activeHoverSide = null;
  activeHoverShelf = false;
  activeHoverImport = false;

  document.getElementById("shelf-well")?.classList.remove("is-drag-over");
  document
    .querySelectorAll<HTMLElement>(
      "[data-drop-zone='import-folders'].is-drag-over, [data-drop-zone='import-apps'].is-drag-over"
    )
    .forEach((el) => el.classList.remove("is-drag-over"));
  document
    .querySelectorAll<HTMLElement>(".sorter-tile.is-drop-target, .sorter-tile.is-split-active")
    .forEach((el) => {
      el.classList.remove("is-drop-target", "is-split-active");
      el.querySelectorAll<HTMLElement>(".tile-split-half.is-side-active").forEach(
        (h) => h.classList.remove("is-side-active")
      );
    });
}

function setTileDragVisualState(
  tileId: string | null,
  splitSide: TileAction | null,
  shelfActive: boolean,
  importActive: boolean
): void {
  if (shelfActive !== activeHoverShelf) {
    activeHoverShelf = shelfActive;
    document
      .getElementById("shelf-well")
      ?.classList.toggle("is-drag-over", shelfActive);
  }

  if (importActive !== activeHoverImport) {
    activeHoverImport = importActive;
    document
      .querySelectorAll<HTMLElement>(
        "[data-drop-zone='import-folders'], [data-drop-zone='import-apps']"
      )
      .forEach((el) => el.classList.toggle("is-drag-over", importActive));
  }

  // If tile changed, cleanly remove highlight from previous tile
  if (activeHoverTileId && activeHoverTileId !== tileId) {
    const prev = document.querySelector<HTMLElement>(
      `.sorter-tile[data-tile-id="${CSS.escape(activeHoverTileId)}"]`
    );
    if (prev) {
      prev.classList.remove("is-drop-target", "is-split-active");
      prev
        .querySelectorAll<HTMLElement>(".tile-split-half.is-side-active")
        .forEach((h) => h.classList.remove("is-side-active"));
    }
  }

  if (!tileId) {
    activeHoverTileId = null;
    activeHoverSide = null;
    return;
  }

  // Skip DOM writes if identical tile & side are already active
  if (tileId === activeHoverTileId && splitSide === activeHoverSide) {
    return;
  }

  activeHoverTileId = tileId;
  activeHoverSide = splitSide;

  const tileEl = document.querySelector<HTMLElement>(
    `.sorter-tile[data-tile-id="${CSS.escape(tileId)}"]`
  );
  if (!tileEl) return;

  tileEl.classList.add("is-drop-target");
  if (splitSide) {
    tileEl.classList.add("is-split-active");
    tileEl
      .querySelectorAll<HTMLElement>(".tile-split-half")
      .forEach((half) => {
        half.classList.toggle("is-side-active", half.dataset.splitSide === splitSide);
      });
  } else {
    tileEl.classList.remove("is-split-active");
    tileEl
      .querySelectorAll<HTMLElement>(".tile-split-half.is-side-active")
      .forEach((h) => h.classList.remove("is-side-active"));
  }
}

function resolveHitTarget(
  x: number,
  y: number
):
  | { kind: "tile"; tileId: string; side: TileAction }
  | { kind: "mode"; modeId: string }
  | { kind: "import" }
  | { kind: "import-apps" }
  | { kind: "shelf" }
  | null {
  if (store.activeView !== "main") return null;
  const hit = document.elementFromPoint(x, y);
  if (!hit) return null;

  const modePillEl = hit.closest<HTMLElement>("[data-mode-id]");
  if (modePillEl?.dataset.modeId) {
    return { kind: "mode", modeId: modePillEl.dataset.modeId };
  }

  const tileEl = hit.closest<HTMLElement>("[data-tile-id]");
  if (tileEl?.dataset.tileId) {
    // App launcher tiles are not file-drop folders -> no Copy/Move split
    if (tileEl.dataset.tileKind === "app") return null;
    const rect = tileEl.getBoundingClientRect();
    const side: TileAction = x < rect.left + rect.width / 2 ? "copy" : "move";
    return { kind: "tile", tileId: tileEl.dataset.tileId, side };
  }

  const importAppsEl = hit.closest<HTMLElement>("[data-drop-zone='import-apps']");
  if (importAppsEl) {
    return { kind: "import-apps" };
  }

  const importEl = hit.closest<HTMLElement>("[data-drop-zone='import-folders']");
  if (importEl) {
    return { kind: "import" };
  }

  const shelfEl = hit.closest<HTMLElement>("[data-drop-zone='shelf']");
  if (shelfEl) {
    return { kind: "shelf" };
  }

  return null;
}

async function handleOleDragEvent(payload: OleDragEventPayload): Promise<void> {
  if (payload.phase === "leave") {
    clearAllDragHighlights();
    return;
  }

  if (payload.phase === "enter" || payload.phase === "over") {
    const target = resolveHitTarget(payload.x, payload.y);
    if (!target) {
      clearModeHoverSpringLoad();
      setTileDragVisualState(null, null, false, false);
      return;
    }

    if (target.kind === "mode") {
      setTileDragVisualState(null, null, false, false);
      scheduleModeHoverSpringLoad(target.modeId);
      return;
    }

    clearModeHoverSpringLoad();

    if (target.kind === "tile") {
      const splitSide = payload.kind === "files" ? target.side : null;
      setTileDragVisualState(target.tileId, splitSide, false, false);
    } else if (target.kind === "import" || target.kind === "import-apps") {
      setTileDragVisualState(null, null, false, payload.kind === "files");
    } else if (target.kind === "shelf") {
      setTileDragVisualState(null, null, payload.fromShelfIds.length === 0, false);
    }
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
          (res, fromShelfIds) => {
            handleSuccessfulTileDrop(res, fromShelfIds);
          }
        );
      }
      return;
    }

    // 1. Dropped onto a Quick-Sorter Tile
    if (target.kind === "tile") {
      try {
        const actionOverride: TileAction | null =
          payload.kind === "files" ? target.side : null;

        const res = await invoke<DropExecutionResult>("drop_onto_tile", {
          tileId: target.tileId,
          files: payload.files,
          text: payload.text,
          actionOverride,
        });

        handleSuccessfulTileDrop(res, payload.fromShelfIds);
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

function handleSuccessfulTileDrop(
  res: DropExecutionResult,
  fromShelfIds: string[]
): void {
  if (fromShelfIds.length > 0) {
    store.removeShelfItemsById(fromShelfIds);
  }

  pulseTileSuccess(res.tileId);

  toast.show({
    message: res.summary,
    canUndo: true,
    durationMs: 3400,
    onUndo: async () => {
      await performUndo();
    },
    onExpire: () => {
      if (!store.pinned) {
        void hideWindowSmoothly(false);
      }
    },
  });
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
      canUndo: false,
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
        void copyShelfToClipboard(true);
      }
      return;
    }

    if (ctrl && ev.key.toLowerCase() === "z") {
      ev.preventDefault();
      void performUndo();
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
      if (isNewFolderDropPromptOpen()) {
        hideNewFolderDropPrompt();
      } else if (isSaveTempPromptOpen()) {
        hideSaveTempPrompt();
      } else if (isFolderImportPromptOpen()) {
        hideFolderImportPrompt();
      } else if (store.activeView === "settings") {
        toggleSettingsView(false);
      } else if (!store.pinned) {
        void hideWindowSmoothly(false);
      }
    }
  });
}

void bootstrap();
