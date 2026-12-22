import { invoke } from "@tauri-apps/api/core";
import { fileManagerName, isMac, joinPath, splitPath } from "../platform";
import { open } from "@tauri-apps/plugin-dialog";
import {
  createAppTileFromFilePath,
  createTileFromFolderPath,
} from "../folder-suggest";
import { escapeHtml, fillTileIcon } from "../dom";
import { ICONS } from "../icons";
import { applyAccent } from "../palette";
import { saveConfig, saveConfigWithUndo } from "../save-config";
import { store } from "../state";
import { t } from "../i18n";
import { BootstrapPayload, DropExecutionResult, TileAction, TileConfig, TileMode } from "../types";
import { toast } from "./toast";

interface PendingNewFolderDrop {
  files: string[];
  fromShelfIds: string[];
  baseDir: string;
  candidateBaseDirs: string[];
  onDropped?: (res: DropExecutionResult, fromShelfIds: string[]) => void;
}

let pendingSingleFolderPath: string | null = null;
let saveTempPromptOpen = false;
let pendingNewFolderDrop: PendingNewFolderDrop | null = null;
let isReorderingTile = false;
let onAppLaunchedCb: (() => void) | undefined;

export function initTileGridComponent(onAppLaunched?: () => void): void {
  onAppLaunchedCb = onAppLaunched;

  const clearBtn = document.getElementById("btn-mode-clear")!;
  clearBtn.innerHTML = ICONS.clear;
  clearBtn.addEventListener("click", () => {
    void clearActiveModeTiles();
  });

  const saveTempBtn = document.getElementById("btn-mode-save-temp")!;
  saveTempBtn.innerHTML = ICONS.save;
  saveTempBtn.addEventListener("click", openSaveTempPrompt);

  const appsBtn = document.getElementById("btn-mode-apps")!;
  appsBtn.innerHTML = `${ICONS.rocket}<span>Apps</span>`;
  appsBtn.addEventListener("click", () => {
    const appsMode = store.config?.modes.find((m) => m.kind === "apps");
    if (appsMode) {
      void switchModeById(appsMode.id);
    }
  });

  document.getElementById("save-temp-close")!.addEventListener("click", hideSaveTempPrompt);

  const saveTempInput = document.getElementById("save-temp-input") as HTMLInputElement;
  document
    .getElementById("btn-save-temp-confirm")!
    .addEventListener("click", () => void commitSaveTempAsMode());
  saveTempInput.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      void commitSaveTempAsMode();
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      hideSaveTempPrompt();
    }
  });

  // New-Folder-From-File-Drop prompt controls
  document.getElementById("new-folder-prompt-close")!.addEventListener("click", hideNewFolderDropPrompt);

  const nfInput = document.getElementById("new-folder-name-input") as HTMLInputElement;
  document
    .getElementById("btn-new-folder-move")!
    .addEventListener("click", () => void commitNewFolderDrop("move"));
  document
    .getElementById("btn-new-folder-copy")!
    .addEventListener("click", () => void commitNewFolderDrop("copy"));
  nfInput.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      void commitNewFolderDrop("move");
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      hideNewFolderDropPrompt();
    }
  });

  document.getElementById("import-prompt-close")!.addEventListener("click", hideFolderImportPrompt);

  // A click next to a sheet closes it
  document.querySelectorAll<HTMLElement>(".sheet-layer").forEach((layer) => {
    layer.addEventListener("pointerdown", (ev) => {
      if (ev.target === layer) closeOpenSheet();
    });
  });
  for (const [id, icon] of [
    ["new-folder-icon", ICONS.folder],
    ["import-icon", ICONS.folder],
    ["save-temp-icon", ICONS.save],
  ]) {
    const el = document.getElementById(id)!;
    el.innerHTML = icon;
    applyAccent(el, "#60a5fa");
  }

  document.getElementById("btn-import-single")!.addEventListener("click", () => {
    const dir = pendingSingleFolderPath;
    hideFolderImportPrompt();
    if (dir) {
      void addFoldersToActiveMode([dir]);
    }
  });

  document
    .getElementById("btn-import-subfolders")!
    .addEventListener("click", async () => {
      const dir = pendingSingleFolderPath;
      hideFolderImportPrompt();
      if (!dir) return;
      try {
        const subdirs = await invoke<string[]>("list_subdirectories", {
          dirPath: dir,
        });
        if (subdirs.length === 0) {
          toast.show({
            message: t("No subfolders found – added the folder itself.", "Keine Unterordner gefunden – Ordner selbst hinzugefügt."),
            durationMs: 2400,
          });
          await addFoldersToActiveMode([dir]);
          return;
        }
        await addFoldersToActiveMode(subdirs);
      } catch (err) {
        toast.show({ message: String(err), isError: true, durationMs: 2800 });
      }
    });

  store.subscribe(() => {
    renderModeBar();
    renderTileGrid();
  });
  renderModeBar();
  renderTileGrid();
}

export async function switchModeById(modeId: string): Promise<void> {
  if (!store.config) return;
  if (store.config.activeModeId === modeId) return;
  if (!store.config.modes.some((m) => m.id === modeId)) return;

  hideFolderImportPrompt();
  hideSaveTempPrompt();
  hideNewFolderDropPrompt();
  const next = structuredClone(store.config);
  next.activeModeId = modeId;
  store.config = next;
  store.notify();

  try {
    const payload = await invoke<BootstrapPayload>("save_app_config", {
      newConfig: next,
    });
    store.config = payload.config;
  } catch (err) {
    toast.show({ message: String(err), isError: true, durationMs: 2500 });
  }
}

export function switchModeByIndex(index: number): void {
  const folderModes = store.config?.modes.filter((m) => m.kind !== "apps");
  if (!folderModes || index < 0 || index >= folderModes.length) return;
  void switchModeById(folderModes[index].id);
}

export async function addAppFilesToAppsMode(
  filePaths: string[]
): Promise<void> {
  if (!store.config || filePaths.length === 0) return;

  const next = structuredClone(store.config);
  const appsMode =
    next.modes.find((m) => m.id === next.activeModeId && m.kind === "apps") ??
    next.modes.find((m) => m.kind === "apps");
  if (!appsMode) return;

  const existing = new Set(
    appsMode.tiles.map((t) =>
      t.targetPath.replace(/[\\/]+$/, "").toLowerCase()
    )
  );

  let added = 0;
  for (const rawPath of filePaths) {
    const clean = rawPath.replace(/[\\/]+$/, "");
    const key = clean.toLowerCase();
    if (!clean || existing.has(key)) continue;
    existing.add(key);
    appsMode.tiles.push(createAppTileFromFilePath(clean, appsMode.tiles.length));
    added++;
  }

  if (added === 0) {
    toast.show({
      message: t("This file is already in Apps.", "Diese Datei ist bereits unter Apps angelegt."),
      durationMs: 2000,
    });
    return;
  }

  if (!(await saveConfig(next))) return;
  toast.show({
    message:
      added === 1
        ? t("Added 1 app launcher", "1 App-Starter hinzugefügt")
        : t(`Added ${added} app launchers`, `${added} App-Starter hinzugefügt`),
    durationMs: 1900,
  });
}

export function showSingleFolderImportPrompt(folderPath: string): void {
  pendingSingleFolderPath = folderPath;
  const leaf = folderPath.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || folderPath;
  const titleEl = document.getElementById("import-prompt-title")!;
  titleEl.textContent = t(`Add “${leaf}”`, `»${leaf}« hinzufügen`);
  const promptEl = document.getElementById("folder-import-prompt")!;
  promptEl.classList.remove("hidden");
}

function hideFolderImportPrompt(): void {
  pendingSingleFolderPath = null;
  document.getElementById("folder-import-prompt")?.classList.add("hidden");
}

/** Closes whichever sheet is open. Returns false when there was none. */
export function closeOpenSheet(): boolean {
  if (!isSheetOpen()) return false;
  hideNewFolderDropPrompt();
  hideSaveTempPrompt();
  hideFolderImportPrompt();
  return true;
}

export function isSheetOpen(): boolean {
  return pendingNewFolderDrop !== null || saveTempPromptOpen || pendingSingleFolderPath !== null;
}

function openSaveTempPrompt(): void {
  hideFolderImportPrompt();
  saveTempPromptOpen = true;
  const el = document.getElementById("save-temp-prompt")!;
  const inp = document.getElementById("save-temp-input") as HTMLInputElement;
  inp.value = "";
  el.classList.remove("hidden");
  window.setTimeout(() => inp.focus(), 15);
}

function hideSaveTempPrompt(): void {
  saveTempPromptOpen = false;
  document.getElementById("save-temp-prompt")?.classList.add("hidden");
}

function hideNewFolderDropPrompt(): void {
  pendingNewFolderDrop = null;
  document.getElementById("new-folder-drop-prompt")?.classList.add("hidden");
}

export function openNewFolderDropPrompt(
  files: string[],
  fromShelfIds: string[],
  onDropped: (res: DropExecutionResult, fromShelfIds: string[]) => void
): void {
  hideFolderImportPrompt();
  hideSaveTempPrompt();

  const candidateBaseDirs = detectModeParentDirs(files[0]);
  const baseDir = candidateBaseDirs[0] || "";

  pendingNewFolderDrop = {
    files,
    fromShelfIds,
    baseDir,
    candidateBaseDirs,
    onDropped,
  };

  const titleEl = document.getElementById("new-folder-prompt-title")!;
  if (files.length === 1) {
    const fname = files[0].replace(/[\\/]+$/, "").split(/[\\/]/).pop() || t("file", "Datei");
    titleEl.textContent = t(`New folder for “${fname}”`, `Neuen Ordner für »${fname}«`);
  } else {
    titleEl.textContent = t(`New folder for ${files.length} files`, `Neuen Ordner für ${files.length} Dateien`);
  }

  const inp = document.getElementById("new-folder-name-input") as HTMLInputElement;
  inp.value = "";
  renderNewFolderBaseSelector();

  document.getElementById("new-folder-drop-prompt")!.classList.remove("hidden");
  window.setTimeout(() => inp.focus(), 15);
}

function detectModeParentDirs(fallbackFilePath?: string): string[] {
  const mode = store.getActiveMode();
  const counts = new Map<string, { display: string; count: number }>();

  if (mode) {
    for (const t of mode.tiles) {
      const parent = getParentDir(t.targetPath);
      if (!parent) continue;
      const key = parent.toLowerCase();
      const entry = counts.get(key);
      if (entry) {
        entry.count++;
      } else {
        counts.set(key, { display: parent, count: 1 });
      }
    }
  }

  const sorted = Array.from(counts.values())
    .sort((a, b) => b.count - a.count)
    .map((e) => e.display);

  if (sorted.length === 0 && fallbackFilePath) {
    const fileParent = getParentDir(fallbackFilePath);
    if (fileParent) sorted.push(fileParent);
  }

  return sorted;
}

function getParentDir(fullPath: string): string {
  if (isMac) {
    const cleanMac = fullPath.replace(/\/+$/, "");
    const i = cleanMac.lastIndexOf("/");
    if (i < 0) return "";
    return i === 0 ? "/" : cleanMac.slice(0, i);
  }
  const clean = fullPath.replace(/\//g, "\\").replace(/\\+$/, "");
  const idx = clean.lastIndexOf("\\");
  if (idx <= 0) return "";
  // Preserve drive root like "C:\"
  if (idx === 2 && clean[1] === ":") return `${clean.slice(0, 2)}\\`;
  return clean.slice(0, idx);
}

function renderNewFolderBaseSelector(): void {
  const pending = pendingNewFolderDrop;
  if (!pending) return;
  const chips = document.getElementById("new-folder-base-chips")!;
  const input = document.getElementById("new-folder-name-input")!;

  // A folder picked via "Other…" is not among the candidates, so it goes first
  const isCandidate = pending.candidateBaseDirs.some((d) => d.toLowerCase() === pending.baseDir.toLowerCase());
  const dirs = [...(isCandidate || !pending.baseDir ? [] : [pending.baseDir]), ...pending.candidateBaseDirs].slice(0, 4);

  chips.replaceChildren(
    ...dirs.map((dir) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "place-chip";
      chip.classList.toggle("is-active", dir.toLowerCase() === pending.baseDir.toLowerCase());
      chip.textContent = splitPath(dir).pop() || dir;
      chip.title = dir;
      chip.addEventListener("click", () => {
        pending.baseDir = dir;
        renderNewFolderBaseSelector();
        input.focus();
      });
      return chip;
    })
  );

  const other = document.createElement("button");
  other.type = "button";
  other.className = "place-chip";
  other.textContent = t("Other…", "Andere…");
  other.addEventListener("click", async () => {
    const picked = await open({
      directory: true,
      multiple: false,
      title: t("Choose where to create the new folder", "Ort für den neuen Ordner wählen"),
      defaultPath: pending.baseDir || undefined,
    });
    if (typeof picked === "string" && picked.trim()) {
      pending.baseDir = picked.replace(/[\\/]+$/, "") || picked;
      renderNewFolderBaseSelector();
      input.focus();
    }
  });
  chips.appendChild(other);
}

async function commitNewFolderDrop(action: TileAction): Promise<void> {
  const state = pendingNewFolderDrop;
  if (!state || !store.config) return;

  const inp = document.getElementById("new-folder-name-input") as HTMLInputElement;
  const rawName = inp.value.trim();
  const safeName = rawName.replace(/[<>:"/\\|?*]+/g, "").trim();

  if (!safeName) {
    toast.show({
      message: t("Please enter a valid folder name.", "Bitte einen gültigen Ordnernamen eingeben."),
      isError: true,
      durationMs: 2200,
    });
    inp.focus();
    return;
  }

  if (!state.baseDir) {
    toast.show({
      message: t("Please choose where to save it first.", "Bitte zuerst einen Speicherort wählen."),
      isError: true,
      durationMs: 2400,
    });
    return;
  }

  const newFolderPath = joinPath(state.baseDir, safeName);

  const next = structuredClone(store.config);
  const mode =
    next.modes.find((m) => m.id === next.activeModeId) ?? next.modes[0];
  if (!mode) return;

  // Reuse existing tile if that exact folder already exists in the current mode, else create new
  let targetTile = mode.tiles.find(
    (t) =>
      t.targetPath.replace(/[\\/]+$/, "").toLowerCase() ===
      newFolderPath.toLowerCase()
  );

  if (!targetTile) {
    targetTile = createTileFromFolderPath(newFolderPath, mode.tiles.length);
    targetTile.name = safeName;
    mode.tiles.push(targetTile);
  }

  hideNewFolderDropPrompt();

  if (!(await saveConfig(next))) return;
  try {
    const dropRes = await invoke<DropExecutionResult>("drop_onto_tile", {
      tileId: targetTile.id,
      files: state.files,
      text: null,
      actionOverride: action,
    });

    state.onDropped?.(dropRes, state.fromShelfIds);
  } catch (err) {
    toast.show({ message: String(err), isError: true, durationMs: 3200 });
  }
}

async function commitSaveTempAsMode(): Promise<void> {
  const inp = document.getElementById("save-temp-input") as HTMLInputElement;
  const name = inp.value.trim();
  if (!name) {
    toast.show({
      message: t("Please enter a name for the mode.", "Bitte einen Namen für den Modus eingeben."),
      isError: true,
      durationMs: 2000,
    });
    inp.focus();
    return;
  }

  if (!store.config) return;
  const next = structuredClone(store.config);
  const tempMode =
    next.modes.find((m) => m.id === next.activeModeId) ?? next.modes[0];
  if (!tempMode || tempMode.tiles.length === 0) {
    hideSaveTempPrompt();
    return;
  }

  const newModeId = `mode-${crypto.randomUUID().slice(0, 8)}`;
  const savedTiles = tempMode.tiles.map((t) => ({ ...t }));
  tempMode.tiles = [];

  // Insert the new permanent mode right before Temp (so Temp stays neatly at the end)
  const tempIdx = next.modes.findIndex((m) => m.id === tempMode.id);
  const insertAt = tempIdx >= 0 ? tempIdx : next.modes.length;
  next.modes.splice(insertAt, 0, {
    id: newModeId,
    name,
    kind: "folders",
    tiles: savedTiles,
  });
  next.activeModeId = newModeId;

  hideSaveTempPrompt();

  if (!(await saveConfig(next))) return;
  toast.show({
    message: t(`Saved mode “${name}”`, `Modus »${name}« gespeichert`),
    durationMs: 2200,
  });
}

export async function addFoldersToActiveMode(
  folderPaths: string[]
): Promise<void> {
  if (!store.config || folderPaths.length === 0) return;

  const next = structuredClone(store.config);
  const mode =
    next.modes.find((m) => m.id === next.activeModeId) ?? next.modes[0];
  if (!mode) return;

  const existing = new Set(
    mode.tiles.map((t) =>
      t.targetPath.replace(/[\\/]+$/, "").toLowerCase()
    )
  );

  let added = 0;
  for (const rawPath of folderPaths) {
    const clean = rawPath.replace(/[\\/]+$/, "");
    const key = clean.toLowerCase();
    if (!clean || existing.has(key)) continue;
    existing.add(key);
    mode.tiles.push(createTileFromFolderPath(clean, mode.tiles.length));
    added++;
  }

  if (added === 0) {
    toast.show({
      message: t("This folder is already in this mode.", "Ordner ist in diesem Modus bereits vorhanden."),
      durationMs: 2000,
    });
    return;
  }

  if (!(await saveConfig(next))) return;
  toast.show({
    message:
      added === 1
        ? t(`Added 1 tile to “${mode.name}”`, `1 Kachel in »${mode.name}« angelegt`)
        : t(`Loaded ${added} tiles into “${mode.name}”`, `${added} Kacheln in »${mode.name}« geladen`),
    durationMs: 2000,
  });
}

async function clearActiveModeTiles(): Promise<void> {
  if (!store.config) return;
  const next = structuredClone(store.config);
  const mode =
    next.modes.find((m) => m.id === next.activeModeId) ?? next.modes[0];
  if (!mode || mode.tiles.length === 0) return;

  mode.tiles = [];
  hideFolderImportPrompt();
  await saveConfigWithUndo(
    next,
    t(`Removed all tiles from “${mode.name}”`, `Alle Kacheln aus »${mode.name}« entfernt`)
  );
}

function isTempMode(mode: TileMode): boolean {
  return mode.kind !== "apps" && (mode.id === "mode-temp" || mode.name.toLowerCase() === "temp");
}

function renderModeBar(): void {
  const cfg = store.config;
  const pillsEl = document.getElementById("mode-pills")!;
  const saveTempBtn = document.getElementById("btn-mode-save-temp")!;
  const clearBtn = document.getElementById("btn-mode-clear")!;
  const appsBtn = document.getElementById("btn-mode-apps")!;

  if (!cfg || cfg.modes.length === 0) {
    pillsEl.innerHTML = "";
    saveTempBtn.classList.add("hidden");
    clearBtn.classList.add("hidden");
    appsBtn.classList.add("hidden");
    return;
  }

  const activeMode = store.getActiveMode();
  const folderModes = cfg.modes.filter((m) => m.kind !== "apps");
  const appsMode = cfg.modes.find((m) => m.kind === "apps");

  pillsEl.innerHTML = "";

  folderModes.forEach((mode, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `segment mode-pill${mode.id === activeMode?.id ? " is-active" : ""}`;
    btn.dataset.modeId = mode.id;
    btn.title = t(`Mode “${mode.name}” (key ${idx + 1})`, `Modus »${mode.name}« (Taste ${idx + 1})`);
    btn.innerHTML = `<span>${escapeHtml(mode.name)}</span><span class="mode-pill-num">${idx + 1}</span>`;
    btn.addEventListener("click", () => void switchModeById(mode.id));
    pillsEl.appendChild(btn);
  });

  if (appsMode) {
    appsBtn.classList.remove("hidden");
    appsBtn.classList.toggle("is-active", activeMode?.id === appsMode.id);
    appsBtn.dataset.modeId = appsMode.id;
  } else {
    appsBtn.classList.add("hidden");
    delete appsBtn.dataset.modeId;
  }

  const isTemp = activeMode !== null && isTempMode(activeMode);

  saveTempBtn.classList.toggle(
    "hidden",
    !(isTemp && activeMode!.tiles.length > 0)
  );

  const showClear =
    Boolean(activeMode) &&
    activeMode!.kind !== "apps" &&
    activeMode!.tiles.length > 0 &&
    (isTemp || activeMode!.tiles.length > 8);
  clearBtn.classList.toggle("hidden", !showClear);
}

function renderTileGrid(): void {
  const grid = document.getElementById("tile-grid")!;
  const cfg = store.config;
  const activeMode = store.getActiveMode();

  if (!cfg || !activeMode) {
    grid.innerHTML = "";
    return;
  }

  const tiles = activeMode.tiles;
  const isAppsMode = activeMode.kind === "apps";
  const isCompact = tiles.length > 8;

  const baseCols = Math.min(4, Math.max(2, cfg.settings.gridColumns || 3));
  // Tiles per row from the settings; compact rows need at least three
  const effectiveCols = isCompact ? Math.max(3, baseCols) : baseCols;

  grid.classList.toggle("is-compact", isCompact);
  grid.classList.toggle("is-empty", tiles.length === 0);
  grid.classList.toggle("cols-2", !isCompact && effectiveCols === 2);
  grid.classList.toggle("cols-3", effectiveCols === 3);
  grid.classList.toggle("cols-4", effectiveCols === 4);

  grid.innerHTML = "";

  // Empty Mode State
  if (tiles.length === 0) {
    const empty = document.createElement("button");
    empty.type = "button";
    empty.className = "import-empty-zone";
    empty.dataset.dropZone = isAppsMode ? "import-apps" : "import-folders";
    empty.innerHTML = isAppsMode
      ? `<span class="glossy-icon glossy-icon--lg">${ICONS.rocket}</span>
        <span class="import-empty-title">${t("Drop apps, HTML files or scripts here", "Apps, HTML-Dateien oder Skripte hier ablegen")}</span>
        <span class="import-empty-sub">${t("One click starts them later. Or click here to choose.", "Später startet sie ein Klick. Oder hier klicken und auswählen.")}</span>`
      : `<span class="glossy-icon glossy-icon--lg">${ICONS.folder}</span>
        <span class="import-empty-title">${t("Drop folders here", "Ordner hier ablegen")}</span>
        <span class="import-empty-sub">${
          isTempMode(activeMode)
            ? t("Temp is for quick jobs. Files you drop here get a new folder.", "Temp ist für schnelle Aufgaben. Dateien bekommen hier einen neuen Ordner.")
            : t("They become tiles. Files you drop here get a new folder.", "Sie werden zu Kacheln. Dateien bekommen hier einen neuen Ordner.")
        }</span>`;
    applyAccent(empty.querySelector<HTMLElement>(".glossy-icon")!, isAppsMode ? "#a78bfa" : "#60a5fa");
    empty.addEventListener("click", () =>
      void (isAppsMode ? openFilePickerToImportApps() : openFolderPickerToImport())
    );
    grid.appendChild(empty);
    return;
  }

  for (const tile of tiles) {
    grid.appendChild(createTileNode(tile, isAppsMode));
  }

  const addDropTile = document.createElement("button");
  addDropTile.type = "button";
  addDropTile.className = "sorter-tile-add";
  addDropTile.dataset.dropZone = isAppsMode ? "import-apps" : "import-folders";
  addDropTile.title = isAppsMode
    ? t("Drag an app, HTML file or script here, or click", "App, HTML oder Skript hierher ziehen oder klicken")
    : t("Drop folders to add tiles, drop files to create a folder for them, or click", "Ordner ablegen für neue Kacheln, Dateien ablegen für einen neuen Ordner, oder klicken");
  addDropTile.innerHTML = `${ICONS.plus}<span>${isAppsMode ? t("Add app", "App hinzufügen") : t("Add folder", "Ordner hinzufügen")}</span>`;
  addDropTile.addEventListener("click", () =>
    void (isAppsMode ? openFilePickerToImportApps() : openFolderPickerToImport())
  );
  grid.appendChild(addDropTile);
}

async function openFilePickerToImportApps(): Promise<void> {
  const picked = await open({
    directory: false,
    multiple: true,
    title: t("Choose apps, HTML tools or scripts", "Apps, HTML-Tools oder Skripte auswählen"),
  });
  if (!picked) return;
  const list = Array.isArray(picked) ? picked : [picked];
  await addAppFilesToAppsMode(list);
}

async function openFolderPickerToImport(): Promise<void> {
  const picked = await open({
    directory: true,
    multiple: true,
    title: t("Add folders as tiles", "Ordner als Kachel(n) hinzufügen"),
  });
  if (!picked) return;
  const list = Array.isArray(picked) ? picked : [picked];
  if (list.length === 1) {
    showSingleFolderImportPrompt(list[0]);
  } else if (list.length > 1) {
    await addFoldersToActiveMode(list);
  }
}

function createTileNode(
  tile: TileConfig,
  isAppsMode: boolean
): HTMLElement {
  const card = document.createElement("div");
  card.className = isAppsMode ? "sorter-tile sorter-tile--app" : "sorter-tile";
  card.dataset.tileId = tile.id;
  card.dataset.tileKind = isAppsMode ? "app" : "folder";
  applyAccent(card, tile.accent || "#60a5fa");

  if (isAppsMode) {
    card.title = `${tile.name}\n${tile.targetPath}\n${t(`Click launches · right-click shows the file in ${fileManagerName}`, `Klick startet · Rechtsklick zeigt Datei im ${fileManagerName}`)}`;
  } else {
    const metaHints = [
      tile.action === "copy" ? t("Copy", "Kopieren") : t("Move", "Verschieben"),
      tile.dateSubfolder ? "YYYY-MM" : null,
      `Text: .${tile.textFormat}`,
    ]
      .filter(Boolean)
      .join(" · ");
    card.title = `${tile.name}\n${tile.targetPath}\n${metaHints}\n${t("(right-click opens folder)", "(Rechtsklick öffnet Ordner)")}`;
  }

  const iconEl = document.createElement("div");
  fillTileIcon(iconEl, tile, isAppsMode ? ICONS.rocket : ICONS.folder);

  const chip = document.createElement("span");
  chip.className = "tile-chip";
  if (isAppsMode) {
    chip.textContent = t("Open", "Öffnen");
  } else {
    const isCopy = tile.action === "copy";
    chip.innerHTML = `${isCopy ? ICONS.copy : ICONS.moveRight}<span>${isCopy ? t("Copy", "Kopieren") : t("Move", "Verschieben")}</span>`;
  }

  const nameEl = document.createElement("div");
  nameEl.className = "tile-name";
  nameEl.textContent = tile.name;

  const pathParts = splitPath(tile.targetPath);
  const folderEl = document.createElement("div");
  folderEl.className = "tile-folder";
  folderEl.textContent =
    (isAppsMode ? pathParts.pop() : pathParts[pathParts.length - 2]) ?? tile.targetPath;

  const text = document.createElement("div");
  text.className = "tile-text";
  text.append(nameEl, folderEl);

  if (!isAppsMode) {
    // Replaces the folder name while files hover over the tile
    const dropLabel = document.createElement("div");
    dropLabel.className = "tile-drop-label";
    text.appendChild(dropLabel);
  }
  card.append(iconEl, text, chip);

  const openTargetFolder = async (e: Event): Promise<void> => {
    e.preventDefault();
    try {
      await invoke("open_tile_folder", { tileId: tile.id });
    } catch (err) {
      toast.show({ message: String(err), isError: true, durationMs: 2600 });
    }
  };

  card.addEventListener("contextmenu", (e) => void openTargetFolder(e));
  if (!isAppsMode) {
    card.addEventListener("dblclick", (e) => void openTargetFolder(e));
  }

  bindIosTileReorder(card, isAppsMode ? async () => {
    try {
      await invoke("launch_app_tile", { tileId: tile.id });
      pulseTileSuccess(tile.id);
      onAppLaunchedCb?.();
    } catch (err) {
      toast.show({ message: String(err), isError: true, durationMs: 2800 });
    }
  } : undefined);

  return card;
}

/**
 * iPhone-style animated grid reordering using FLIP (First, Last, Invert, Play).
 * Holding & moving a tile >= 7px lifts a smooth floating ghost while neighboring tiles
 * glide sideways/diagonally into their new grid slots with spring physics.
 */
function bindIosTileReorder(
  tileEl: HTMLElement,
  onSimpleClick?: () => Promise<void> | void
): void {
  tileEl.addEventListener("pointerdown", (downEv: PointerEvent) => {
    if (downEv.button !== 0 || isReorderingTile) return;
    const grid = document.getElementById("tile-grid");
    if (!grid) return;

    const startX = downEv.clientX;
    const startY = downEv.clientY;
    let dragging = false;
    let movedAny = false;
    let ghost: HTMLElement | null = null;
    let originRect: DOMRect | null = null;
    let lastSwapTime = 0;

    const startDrag = (): void => {
      dragging = true;
      isReorderingTile = true;
      originRect = tileEl.getBoundingClientRect();

      ghost = tileEl.cloneNode(true) as HTMLElement;
      ghost.classList.add("tile-drag-ghost");
      ghost.style.left = `${originRect.left}px`;
      ghost.style.top = `${originRect.top}px`;
      ghost.style.width = `${originRect.width}px`;
      ghost.style.height = `${originRect.height}px`;
      ghost.style.transform = "translate3d(0, 0, 0) scale(1.06)";
      document.body.appendChild(ghost);

      tileEl.classList.add("is-reorder-placeholder");
    };

    const onMove = (moveEv: PointerEvent): void => {
      const dx = moveEv.clientX - startX;
      const dy = moveEv.clientY - startY;

      if (!dragging) {
        if (Math.hypot(dx, dy) < 7) return;
        startDrag();
      }

      if (ghost) {
        ghost.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(1.06)`;
      }

      // Throttle rapid micro-swaps during FLIP transitions
      const now = performance.now();
      if (now - lastSwapTime < 75) return;

      const siblings = Array.from(
        grid.querySelectorAll<HTMLElement>(".sorter-tile")
      );
      const draggedIdx = siblings.indexOf(tileEl);
      if (draggedIdx < 0) return;

      // Hit-test cursor against all sibling tiles
      let targetIdx = -1;
      for (let i = 0; i < siblings.length; i++) {
        if (i === draggedIdx) continue;
        const r = siblings[i].getBoundingClientRect();
        if (
          moveEv.clientX >= r.left &&
          moveEv.clientX <= r.right &&
          moveEv.clientY >= r.top &&
          moveEv.clientY <= r.bottom
        ) {
          targetIdx = i;
          break;
        }
      }

      if (targetIdx < 0 || targetIdx === draggedIdx) return;

      lastSwapTime = now;
      movedAny = true;

      // FLIP Step 1 (First): snapshot current screen rects of all tiles
      const firstRects = new Map<HTMLElement, DOMRect>();
      for (const el of siblings) {
        if (el !== tileEl) {
          firstRects.set(el, el.getBoundingClientRect());
        }
      }

      // Move placeholder in DOM
      const targetEl = siblings[targetIdx];
      if (targetIdx < draggedIdx) {
        grid.insertBefore(tileEl, targetEl);
      } else {
        grid.insertBefore(tileEl, targetEl.nextSibling);
      }

      // FLIP Step 2 & 3 (Last + Invert): offset each moved sibling back to its previous position
      const movedEls: HTMLElement[] = [];
      for (const [el, first] of firstRects.entries()) {
        const last = el.getBoundingClientRect();
        const invX = first.left - last.left;
        const invY = first.top - last.top;
        if (Math.abs(invX) > 0.5 || Math.abs(invY) > 0.5) {
          el.style.transition = "none";
          el.style.transform = `translate3d(${invX}px, ${invY}px, 0)`;
          movedEls.push(el);
        }
      }

      // FLIP Step 4 (Play): animate smoothly into new slots with spring easing
      if (movedEls.length > 0) {
        void grid.offsetWidth;
        for (const el of movedEls) {
          el.style.transition = "transform 240ms cubic-bezier(0.22, 1, 0.36, 1)";
          el.style.transform = "translate3d(0, 0, 0)";
        }
        window.setTimeout(() => {
          for (const el of movedEls) {
            el.style.transition = "";
            el.style.transform = "";
          }
        }, 260);
      }
    };

    const finish = async (): Promise<void> => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);

      if (!dragging) {
        if (onSimpleClick) {
          void onSimpleClick();
        }
        return;
      }

      // Smoothly land ghost into final placeholder rect
      if (ghost && originRect) {
        const finalRect = tileEl.getBoundingClientRect();
        const landX = finalRect.left - originRect.left;
        const landY = finalRect.top - originRect.top;
        ghost.style.transition =
          "transform 180ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease";
        ghost.style.transform = `translate3d(${landX}px, ${landY}px, 0) scale(1)`;
        await new Promise((r) => window.setTimeout(r, 175));
        ghost.remove();
      }

      tileEl.classList.remove("is-reorder-placeholder");
      isReorderingTile = false;

      if (movedAny && store.config) {
        const orderedIds = Array.from(
          grid.querySelectorAll<HTMLElement>(".sorter-tile")
        )
          .map((el) => el.dataset.tileId)
          .filter((id): id is string => Boolean(id));

        const next = structuredClone(store.config);
        const mode =
          next.modes.find((m) => m.id === next.activeModeId) ?? next.modes[0];
        if (mode) {
          const byId = new Map(mode.tiles.map((t) => [t.id, t]));
          const reordered = orderedIds
            .map((id) => byId.get(id))
            .filter((t): t is TileConfig => Boolean(t));
          if (reordered.length === mode.tiles.length) {
            mode.tiles = reordered;
            store.config = next;
            try {
              const payload = await invoke<BootstrapPayload>("save_app_config", {
                newConfig: next,
              });
              store.config = payload.config;
            } catch (err) {
              toast.show({
                message: String(err),
                isError: true,
                durationMs: 2500,
              });
            }
          }
        }
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  });
}

export function pulseTileSuccess(tileId: string): void {
  const el = document.querySelector<HTMLElement>(
    `.sorter-tile[data-tile-id="${CSS.escape(tileId)}"]`
  );
  if (!el) return;
  el.classList.remove("is-drop-success");
  void el.offsetWidth;
  el.classList.add("is-drop-success");
  window.setTimeout(() => {
    el.classList.remove("is-drop-success");
  }, 460);
}
