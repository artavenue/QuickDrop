import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { escapeHtml, fillTileIcon } from "../dom";
import { suggestTileMetadataFromPath } from "../folder-suggest";
import { applyStaticTexts, t } from "../i18n";
import { getBuiltInTileIcon, ICONS } from "../icons";
import { ACCENTS, applyAccent } from "../palette";
import { displayPath, fileManagerName, formatHotkey, isMac } from "../platform";
import { saveConfig, saveConfigWithUndo } from "../save-config";
import { store } from "../state";
import {
  AppConfig,
  Appearance,
  ConflictMode,
  GlobalSettings,
  TextFormat,
  TileAction,
  TileConfig,
  TileMode,
} from "../types";
import { toast } from "./toast";

type SettingsTab = "tiles" | "general";

const BUILTIN_ICON_KEYS = [
  "folder",
  "file",
  "image",
  "code",
  "sparkles",
  "receipt",
  "inbox",
  "archive",
  "film",
  "rocket",
  "globe",
  "terminal",
];

function sensitivityLabel(level: number): string {
  const labels: Record<number, [string, string]> = {
    1: ["Strong", "Kräftig"],
    2: ["Firm", "Mittel-fest"],
    3: ["Default", "Standard"],
    4: ["Light", "Leicht"],
    5: ["Very light", "Sehr leicht"],
  };
  const [en, de] = labels[level] ?? labels[3];
  return t(en, de);
}

const FLAG_UK = `<svg class="lang-flag" viewBox="0 0 60 30" aria-hidden="true"><clipPath id="qd-flag-uk-s"><path d="M0,0 v30 h60 v-30 z"/></clipPath><clipPath id="qd-flag-uk-t"><path d="M30,15 h30 v15 z v15 h-30 z h-30 v-15 z v-15 h30 z"/></clipPath><g clip-path="url(#qd-flag-uk-s)"><path d="M0,0 v30 h60 v-30 z" fill="#012169"/><path d="M0,0 L60,30 M60,0 L0,30" stroke="#fff" stroke-width="6"/><path d="M0,0 L60,30 M60,0 L0,30" clip-path="url(#qd-flag-uk-t)" stroke="#C8102E" stroke-width="4"/><path d="M30,0 v30 M0,15 h60" stroke="#fff" stroke-width="10"/><path d="M30,0 v30 M0,15 h60" stroke="#C8102E" stroke-width="6"/></g></svg>`;
const FLAG_DE = `<svg class="lang-flag" viewBox="0 0 5 3" aria-hidden="true"><rect width="5" height="3" y="0" fill="#000"/><rect width="5" height="2" y="1" fill="#DD0000"/><rect width="5" height="1" y="2" fill="#FFCE00"/></svg>`;

interface SettingsCallbacks {
  /** Called when the tile editor opens or closes, so the header can hide "Done". */
  onPageChange: () => void;
  onShowIntro: () => void;
}

class SettingsController {
  private activeTab: SettingsTab = "tiles";
  private selectedModeId: string | null = null;
  private modeForm: "none" | "new" | "rename" = "none";
  private editingTile: TileConfig | null = null;
  private isNewTile = false;
  private stopRecording: (() => void) | null = null;
  private callbacks!: SettingsCallbacks;

  private root!: HTMLElement;
  private bodyEl!: HTMLElement;

  init(callbacks: SettingsCallbacks): void {
    this.callbacks = callbacks;
    this.root = document.getElementById("view-settings")!;
    this.renderShell();
    // Keeps the list right when something else changes the config, such as Undo
    store.subscribe(() => {
      if (store.activeView === "settings" && this.activeTab === "tiles" && !this.editingTile && this.modeForm === "none") {
        this.render();
      }
    });
  }

  open(): void {
    this.activeTab = "tiles";
    this.selectedModeId = store.config?.activeModeId ?? null;
    this.modeForm = "none";
    this.editingTile = null;
    this.stopRecording?.();
    this.render();
  }

  isRecordingHotkey(): boolean {
    return this.stopRecording !== null;
  }

  isEditingTile(): boolean {
    return this.editingTile !== null;
  }

  /** Leaves the tile editor without saving. Returns false when it was not open. */
  closeEditor(): boolean {
    if (!this.editingTile) return false;
    this.editingTile = null;
    this.render();
    return true;
  }

  private getSelectedMode(cfg: AppConfig): TileMode {
    return (
      cfg.modes.find((m) => m.id === this.selectedModeId) ??
      cfg.modes.find((m) => m.id === cfg.activeModeId) ??
      cfg.modes[0]
    );
  }

  private cloneConfig(): AppConfig | null {
    return store.config ? structuredClone(store.config) : null;
  }

  private async saveSettings(change: Partial<GlobalSettings>): Promise<void> {
    const next = this.cloneConfig();
    if (!next) return;
    Object.assign(next.settings, change);
    await saveConfig(next);
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <div class="settings-nav">
        <div class="segmented" role="tablist">
          <button type="button" class="segment" data-tab="tiles" data-i18n="tabTiles"></button>
          <button type="button" class="segment" data-tab="general" data-i18n="tabGeneral"></button>
        </div>
        <button id="settings-new-tile" type="button" class="btn btn--primary" data-i18n="newTile"></button>
      </div>
      <div id="settings-body" class="settings-body"></div>
    `;
    this.bodyEl = this.root.querySelector("#settings-body")!;
    applyStaticTexts(this.root);

    this.root.querySelector("#settings-new-tile")!.addEventListener("click", () => {
      const cfg = store.config;
      if (!cfg) return;
      const mode = this.getSelectedMode(cfg);
      this.openEditor(
        {
          id: `tile-${crypto.randomUUID().slice(0, 8)}`,
          name: "",
          targetPath: "",
          icon: mode.kind === "apps" ? "rocket" : "folder",
          accent: ACCENTS[mode.tiles.length % ACCENTS.length],
          action: "move",
          conflictMode: "auto_rename",
          dateSubfolder: false,
          textFormat: "md",
        },
        true
      );
    });

    this.root.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.activeTab = btn.dataset.tab as SettingsTab;
        this.stopRecording?.();
        this.render();
      });
    });
  }

  private openEditor(tile: TileConfig, isNew: boolean): void {
    this.modeForm = "none";
    this.isNewTile = isNew;
    this.editingTile = structuredClone(tile);
    this.render();
  }

  private render(): void {
    const editing = this.editingTile !== null;
    this.root.querySelector(".settings-nav")!.classList.toggle("hidden", editing);
    this.root.querySelector("#settings-new-tile")!.classList.toggle("hidden", this.activeTab !== "tiles");
    this.root.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.tab === this.activeTab);
    });
    this.root.querySelector(".editor-footer")?.remove();

    const scrollTop = this.bodyEl.scrollTop;
    this.bodyEl.innerHTML = "";
    if (this.editingTile) {
      this.renderTileEditor(this.editingTile);
      this.bodyEl.scrollTop = 0;
    } else if (this.activeTab === "tiles") {
      this.renderTilesList();
      this.bodyEl.scrollTop = scrollTop;
    } else {
      this.renderGeneralSettings();
      this.bodyEl.scrollTop = scrollTop;
    }
    this.callbacks.onPageChange();
  }

  // =========================================================================
  // Tiles: mode selector and tile list
  // =========================================================================
  private renderTilesList(): void {
    const cfg = store.config;
    if (!cfg || cfg.modes.length === 0) return;

    const mode = this.getSelectedMode(cfg);
    this.selectedModeId = mode.id;
    this.bodyEl.appendChild(this.createModeRow(cfg, mode));
    if (this.modeForm !== "none") this.bodyEl.appendChild(this.createModeForm(mode, this.modeForm));

    if (mode.tiles.length === 0) {
      const empty = document.createElement("p");
      empty.className = "settings-hint";
      empty.textContent = t("No tiles here yet. Add one with New tile.", "Hier gibt es noch keine Kacheln. Lege eine mit „Neue Kachel“ an.");
      this.bodyEl.appendChild(empty);
      return;
    }

    const list = document.createElement("div");
    list.className = "group";
    mode.tiles.forEach((tile, idx) => list.appendChild(this.createTileRow(tile, idx, list, mode)));

    const hint = document.createElement("p");
    hint.className = "settings-hint";
    hint.textContent =
      mode.kind === "apps"
        ? t("Drag a row to change the order. Removing a tile never deletes the app.", "Zeile ziehen ändert die Reihenfolge. Entfernen löscht nie die App selbst.")
        : t("Drag a row to change the order. Removing a tile never deletes the folder.", "Zeile ziehen ändert die Reihenfolge. Entfernen löscht nie den Ordner selbst.");

    this.bodyEl.append(list, hint);
  }

  private createModeRow(cfg: AppConfig, mode: TileMode): HTMLElement {
    const row = document.createElement("div");
    row.className = "mode-manager";

    const label = document.createElement("span");
    label.className = "mode-manager-label";
    label.textContent = t("Tiles in", "Kacheln in");

    const segments = document.createElement("div");
    segments.className = "segmented segmented--small";
    for (const m of cfg.modes) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `segment${m.id === mode.id ? " is-active" : ""}`;
      btn.textContent = m.name;
      btn.addEventListener("click", () => {
        this.selectedModeId = m.id;
        this.modeForm = "none";
        this.render();
      });
      segments.appendChild(btn);
    }

    const toggleForm = (form: "new" | "rename"): void => {
      this.modeForm = this.modeForm === form ? "none" : form;
      this.render();
    };
    row.append(
      label,
      segments,
      iconButton(ICONS.plus, t("New mode", "Neuer Modus"), () => toggleForm("new")),
      iconButton(ICONS.edit, t(`Rename “${mode.name}”`, `»${mode.name}« umbenennen`), () => toggleForm("rename"))
    );
    if (cfg.modes.length > 1) {
      const title = t(`Delete mode “${mode.name}”`, `Modus »${mode.name}« löschen`);
      row.appendChild(iconButton(ICONS.clear, title, () => void this.deleteMode(mode), true));
    }
    return row;
  }

  private async deleteMode(mode: TileMode): Promise<void> {
    const next = this.cloneConfig();
    if (!next || next.modes.length <= 1) return;
    next.modes = next.modes.filter((m) => m.id !== mode.id);
    if (next.activeModeId === mode.id) next.activeModeId = next.modes[0].id;
    this.selectedModeId = next.activeModeId;
    this.modeForm = "none";
    await saveConfigWithUndo(next, t(`Deleted the mode ${mode.name}`, `Modus ${mode.name} gelöscht`));
  }

  private createModeForm(mode: TileMode, form: "new" | "rename"): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "mode-form";

    const input = document.createElement("input");
    input.type = "text";
    input.className = "text-input";
    input.placeholder = t("Mode name, such as Work", "Name des Modus, z. B. Arbeit");
    input.setAttribute("aria-label", input.placeholder);
    input.value = form === "rename" ? mode.name : "";

    const ok = document.createElement("button");
    ok.type = "button";
    ok.className = "btn btn--primary";
    ok.textContent = form === "new" ? t("Create", "Anlegen") : t("Rename", "Umbenennen");

    const commit = async (): Promise<void> => {
      const name = input.value.trim();
      const next = this.cloneConfig();
      if (!name || !next) return;
      if (form === "new") {
        const newMode: TileMode = { id: `mode-${crypto.randomUUID().slice(0, 8)}`, name, kind: "folders", tiles: [] };
        const appsIdx = next.modes.findIndex((m) => m.kind === "apps");
        next.modes.splice(appsIdx >= 0 ? appsIdx : next.modes.length, 0, newMode);
        this.selectedModeId = newMode.id;
      } else {
        const target = next.modes.find((m) => m.id === mode.id);
        if (target) target.name = name;
      }
      this.modeForm = "none";
      await saveConfig(next);
    };

    ok.addEventListener("click", () => void commit());
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") void commit();
      if (e.key === "Escape") {
        this.modeForm = "none";
        this.render();
      }
    });

    wrap.append(input, ok);
    window.setTimeout(() => input.focus(), 10);
    return wrap;
  }

  private createTileRow(tile: TileConfig, idx: number, list: HTMLElement, mode: TileMode): HTMLElement {
    const row = document.createElement("div");
    row.className = "group-row settings-tile-row";
    row.dataset.index = String(idx);
    row.dataset.tileId = tile.id;

    const grip = document.createElement("span");
    grip.className = "drag-grip";
    grip.title = t("Drag to reorder", "Ziehen zum Umsortieren");
    grip.innerHTML = ICONS.grip;

    const icon = document.createElement("div");
    icon.className = "glossy-icon--row";
    fillTileIcon(icon, tile);

    const info = document.createElement("div");
    info.className = "row-text settings-tile-info";
    info.innerHTML = `
      <span class="row-title">${escapeHtml(tile.name)}</span>
      <span class="row-desc">${escapeHtml(displayPath(tile.targetPath))}</span>
    `;
    info.title = tile.targetPath;

    row.append(grip, icon, info);
    if (mode.kind !== "apps") {
      const action = document.createElement("span");
      action.className = "row-value";
      action.textContent = tile.action === "copy" ? t("Copy", "Kopieren") : t("Move", "Verschieben");
      row.appendChild(action);
    }
    row.append(
      iconButton(ICONS.edit, t(`Edit ${tile.name}`, `${tile.name} bearbeiten`), () => this.openEditor(tile, false)),
      iconButton(ICONS.clear, t(`Remove the tile ${tile.name}`, `Kachel ${tile.name} entfernen`), () => void this.removeTile(tile, mode.id), true)
    );

    info.addEventListener("click", () => this.openEditor(tile, false));
    this.bindRowReorder(grip, row, list, mode.id);
    return row;
  }

  private async removeTile(tile: TileConfig, modeId: string): Promise<void> {
    const next = this.cloneConfig();
    const mode = next?.modes.find((m) => m.id === modeId);
    if (!next || !mode) return;
    mode.tiles = mode.tiles.filter((x) => x.id !== tile.id);
    this.editingTile = null;
    await saveConfigWithUndo(next, t(`Removed the tile ${tile.name}`, `Kachel ${tile.name} entfernt`));
    this.render();
  }

  private bindRowReorder(
    grip: HTMLElement,
    row: HTMLElement,
    list: HTMLElement,
    modeId: string
  ): void {
    grip.addEventListener("pointerdown", (ev: PointerEvent) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      row.classList.add("is-reordering");

      let currentIdx = Number(row.dataset.index);

      const onMove = (moveEv: PointerEvent): void => {
        const rows = Array.from(
          list.querySelectorAll<HTMLElement>(".settings-tile-row")
        );
        for (let i = 0; i < rows.length; i++) {
          if (i === currentIdx) continue;
          const rect = rows[i].getBoundingClientRect();
          const midY = rect.top + rect.height / 2;
          if (
            (i < currentIdx && moveEv.clientY < midY) ||
            (i > currentIdx && moveEv.clientY > midY)
          ) {
            if (i < currentIdx) {
              list.insertBefore(row, rows[i]);
            } else {
              list.insertBefore(row, rows[i].nextSibling);
            }
            const updatedRows = Array.from(
              list.querySelectorAll<HTMLElement>(".settings-tile-row")
            );
            updatedRows.forEach((r, idx) => (r.dataset.index = String(idx)));
            currentIdx = i;
            break;
          }
        }
      };

      const onFinish = async (): Promise<void> => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onFinish);
        row.classList.remove("is-reordering");

        const next = this.cloneConfig();
        if (!next) return;
        const targetMode = next.modes.find((m) => m.id === modeId);
        if (!targetMode) return;

        const orderedIds = Array.from(
          list.querySelectorAll<HTMLElement>(".settings-tile-row")
        )
          .map((r) => r.dataset.tileId)
          .filter((id): id is string => Boolean(id));

        const tileMap = new Map(targetMode.tiles.map((t) => [t.id, t]));
        const reordered = orderedIds
          .map((id) => tileMap.get(id))
          .filter((t): t is TileConfig => Boolean(t));

        if (reordered.length === targetMode.tiles.length) {
          targetMode.tiles = reordered;
          await saveConfig(next);
        }
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onFinish);
    });
  }

  // =========================================================================
  // Tile editor
  // =========================================================================
  private renderTileEditor(tile: TileConfig): void {
    const cfg = store.config;
    if (!cfg) return;
    const mode = this.getSelectedMode(cfg);
    const isApp = mode.kind === "apps";

    const heading = this.isNewTile
      ? isApp ? t("New app tile", "Neue App-Kachel") : t("New tile", "Neue Kachel")
      : isApp ? t("Edit app tile", "App-Kachel bearbeiten") : t("Edit tile", "Kachel bearbeiten");

    const editor = document.createElement("div");
    editor.className = "editor";
    editor.innerHTML = `
      <div class="editor-heading">
        <div id="ed-preview" class="glossy-icon glossy-icon--xl"></div>
        <div class="editor-heading-text">
          <span class="editor-title">${heading}</span>
          <span id="ed-subtitle" class="editor-sub"></span>
        </div>
      </div>

      <div class="group">
        <div class="group-row">
          <label class="row-title" for="ed-name">${t("Name", "Name")}</label>
          <input id="ed-name" class="text-input" type="text" placeholder="${isApp ? t("e.g. Calculator", "z. B. Rechner") : t("e.g. Invoices", "z. B. Rechnungen")}" value="${escapeHtml(tile.name)}" />
        </div>
        <div class="group-row">
          <label class="row-title" for="ed-path">${isApp ? t("App or file", "App oder Datei") : t("Folder", "Ordner")}</label>
          <input id="ed-path" class="text-input" type="text" placeholder="${isMac ? "/Users/…" : "C:\\Users\\…"}" value="${escapeHtml(tile.targetPath)}" />
          <button id="ed-browse" type="button" class="btn">${t("Choose…", "Wählen…")}</button>
        </div>
        ${
          isApp
            ? ""
            : `<div class="group-row">
          <span class="row-title">${t("When I drop files", "Beim Ablegen")}</span>
          <div id="ed-action" class="segmented segmented--small">
            <button type="button" class="segment" data-val="move">${t("Move", "Verschieben")}</button>
            <button type="button" class="segment" data-val="copy">${t("Copy", "Kopieren")}</button>
          </div>
        </div>`
        }
      </div>

      <div class="group">
        <div class="group-row group-row--stack">
          <div class="row-line">
            <span class="row-title">Icon</span>
            <button id="ed-custom-image" type="button" class="link-btn">${t("Custom image…", "Eigenes Bild…")}</button>
          </div>
          <div id="ed-icons" class="icon-choices"></div>
        </div>
        <div class="group-row">
          <span class="row-title">${t("Color", "Farbe")}</span>
          <div id="ed-colors" class="color-swatches"></div>
        </div>
      </div>

      ${
        isApp
          ? ""
          : `<details class="group more-options">
        <summary class="group-row">
          <span class="row-text">
            <span class="row-title">${t("More options", "Weitere Optionen")}</span>
            <span class="row-desc">${t("Same file name, text format, monthly folders", "Gleicher Dateiname, Textformat, Monatsordner")}</span>
          </span>
          ${ICONS.chevronRight}
        </summary>
        <div class="group-row">
          <span class="row-title">${t("If the name exists", "Wenn der Name schon existiert")}</span>
          <div id="ed-conflict" class="segmented segmented--small">
            <button type="button" class="segment" data-val="auto_rename">${t("Keep both", "Beide behalten")}</button>
            <button type="button" class="segment" data-val="overwrite">${t("Replace", "Ersetzen")}</button>
          </div>
        </div>
        <div class="group-row">
          <span class="row-title">${t("Save text as", "Text speichern als")}</span>
          <div id="ed-textfmt" class="segmented segmented--small">
            <button type="button" class="segment" data-val="md">Markdown</button>
            <button type="button" class="segment" data-val="txt">${t("Plain text", "Nur Text")}</button>
          </div>
        </div>
        <div class="group-row">
          <span class="row-text">
            <span class="row-title">${t("Monthly folders", "Monatsordner")}</span>
            <span class="row-desc">${t("Sorts into subfolders such as 2027-01", "Sortiert in Unterordner wie 2027-01")}</span>
          </span>
          ${switchHtml("ed-date-sub", tile.dateSubfolder, t("Monthly folders", "Monatsordner"))}
        </div>
      </details>`
      }
    `;
    this.bodyEl.appendChild(editor);

    // The footer sits outside the scroll area, so Save is always visible
    const footer = document.createElement("div");
    footer.className = "editor-footer";
    footer.innerHTML = `
      ${this.isNewTile ? "" : `<button id="ed-remove" type="button" class="btn btn--plain">${t("Remove tile", "Kachel entfernen")}</button>`}
      <span class="sheet-spacer"></span>
      <button id="ed-cancel" type="button" class="btn">${t("Cancel", "Abbrechen")}</button>
      <button id="ed-save" type="button" class="btn btn--primary">${t("Save", "Speichern")}</button>
    `;
    this.root.appendChild(footer);

    const nameInput = editor.querySelector<HTMLInputElement>("#ed-name")!;
    const pathInput = editor.querySelector<HTMLInputElement>("#ed-path")!;
    const icons = editor.querySelector<HTMLElement>("#ed-icons")!;
    const colors = editor.querySelector<HTMLElement>("#ed-colors")!;

    const refresh = (): void => {
      fillTileIcon(editor.querySelector<HTMLElement>("#ed-preview")!, tile);
      editor.querySelector("#ed-subtitle")!.textContent = tile.name
        ? t(`${tile.name} in ${mode.name}`, `${tile.name} in ${mode.name}`)
        : t(`in ${mode.name}`, `in ${mode.name}`);
      for (const el of icons.children) el.classList.toggle("is-selected", (el as HTMLElement).dataset.val === tile.icon);
      for (const el of colors.children) el.classList.toggle("is-selected", (el as HTMLElement).dataset.val === tile.accent);
    };

    for (const key of BUILTIN_ICON_KEYS) {
      icons.appendChild(
        choiceButton("icon-choice", key, getBuiltInTileIcon(key)!, () => {
          tile.icon = key;
          refresh();
        })
      );
    }
    ACCENTS.forEach((accent, i) => {
      const swatch = choiceButton("color-swatch", accent, "", () => {
        tile.accent = accent;
        refresh();
      });
      swatch.setAttribute("aria-label", t(`Color ${i + 1}`, `Farbe ${i + 1}`));
      applyAccent(swatch, accent);
      colors.appendChild(swatch);
    });
    refresh();

    nameInput.addEventListener("input", () => {
      tile.name = nameInput.value.trim();
      refresh();
    });

    editor.querySelector("#ed-browse")!.addEventListener("click", async () => {
      const selected = await open({
        directory: !isApp,
        multiple: false,
        title: isApp
          ? t("Choose app, HTML file or script", "App, HTML-Datei oder Skript wählen")
          : t("Choose the folder for this tile", "Ordner für diese Kachel wählen"),
        defaultPath: pathInput.value || undefined,
      });
      if (typeof selected !== "string" || !selected.trim()) return;
      pathInput.value = selected;
      const suggestion = suggestTileMetadataFromPath(selected);
      if (!nameInput.value.trim()) {
        nameInput.value = suggestion.title;
        tile.name = suggestion.title;
      }
      if (this.isNewTile && !isApp) {
        tile.icon = suggestion.icon ?? tile.icon;
        tile.accent = suggestion.accent ?? tile.accent;
      }
      refresh();
    });

    editor.querySelector("#ed-custom-image")!.addEventListener("click", async () => {
      const picked = await open({
        multiple: false,
        title: t("Choose image for tile", "Bild für Kachel auswählen"),
        filters: [{ name: t("Images", "Bilder"), extensions: ["png", "jpg", "jpeg", "webp", "ico", "svg", "gif"] }],
      });
      if (typeof picked !== "string" || !picked.trim()) return;
      try {
        tile.icon = await invoke<string>("import_tile_image", { sourcePath: picked });
        refresh();
      } catch (err) {
        toast.show({ message: String(err), isError: true, durationMs: 2800 });
      }
    });

    if (!isApp) {
      const more = editor.querySelector<HTMLDetailsElement>(".more-options")!;
      more.addEventListener("toggle", () => {
        if (more.open) more.scrollIntoView({ block: "end", behavior: "smooth" });
      });
      bindSegments<TileAction>(editor.querySelector("#ed-action")!, tile.action, (v) => (tile.action = v));
      bindSegments<ConflictMode>(editor.querySelector("#ed-conflict")!, tile.conflictMode, (v) => (tile.conflictMode = v));
      bindSegments<TextFormat>(editor.querySelector("#ed-textfmt")!, tile.textFormat, (v) => (tile.textFormat = v));
      bindSwitch(editor.querySelector("#ed-date-sub")!, (on) => (tile.dateSubfolder = on));
    }

    const save = async (): Promise<void> => {
      tile.name = nameInput.value.trim();
      tile.targetPath = pathInput.value.trim();
      const missing = !tile.name ? nameInput : !tile.targetPath ? pathInput : null;
      if (missing) {
        toast.show({
          message:
            missing === nameInput
              ? t("Please enter a name.", "Bitte gib einen Namen ein.")
              : isApp
                ? t("Please choose an app or file.", "Bitte wähle eine App oder Datei.")
                : t("Please choose a folder.", "Bitte wähle einen Ordner."),
          isError: true,
          durationMs: 2200,
        });
        missing.focus();
        return;
      }

      const next = this.cloneConfig();
      if (!next) return;
      const tiles = this.getSelectedMode(next).tiles;
      const idx = tiles.findIndex((x) => x.id === tile.id);
      if (idx >= 0) tiles[idx] = tile;
      else tiles.push(tile);

      if (!(await saveConfig(next))) return;
      this.closeEditor();
      toast.show({ message: t(`Saved ${tile.name}`, `${tile.name} gespeichert`), durationMs: 1600 });
    };

    for (const input of [nameInput, pathInput]) {
      input.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") void save();
        if (ev.key === "Escape") this.closeEditor();
      });
    }
    footer.querySelector("#ed-save")!.addEventListener("click", () => void save());
    footer.querySelector("#ed-cancel")!.addEventListener("click", () => this.closeEditor());
    footer.querySelector("#ed-remove")?.addEventListener("click", () => {
      const saved = mode.tiles.find((x) => x.id === tile.id);
      if (saved) void this.removeTile(saved, mode.id);
    });
  }

  // =========================================================================
  // General settings
  // =========================================================================
  private renderGeneralSettings(): void {
    const cfg = store.config;
    if (!cfg) return;
    const s = cfg.settings;
    const body = this.bodyEl;

    body.innerHTML = `
      <div class="group">
        <div class="group-row">
          <span class="row-title">${t("Appearance", "Erscheinungsbild")}</span>
          <div id="set-appearance" class="segmented segmented--small">
            <button type="button" class="segment" data-val="auto">${t("Auto", "Auto")}</button>
            <button type="button" class="segment" data-val="light">${t("Light", "Hell")}</button>
            <button type="button" class="segment" data-val="dark">${t("Dark", "Dunkel")}</button>
          </div>
        </div>
        <div class="group-row">
          <span class="row-title">${t("Tiles per row", "Kacheln pro Zeile")}</span>
          <div id="set-cols" class="segmented segmented--small">
            <button type="button" class="segment" data-val="2">2</button>
            <button type="button" class="segment" data-val="3">3</button>
            <button type="button" class="segment" data-val="4">4</button>
          </div>
        </div>
        <div class="group-row">
          <span class="row-title">${t("Language", "Sprache")}</span>
          <div id="set-language" class="segmented segmented--small">
            <button type="button" class="segment" data-val="en">${FLAG_UK}<span>English</span></button>
            <button type="button" class="segment" data-val="de">${FLAG_DE}<span>Deutsch</span></button>
          </div>
        </div>
      </div>

      <div class="group">
        <div class="group-row">
          ${rowText(t("Open when I shake files", "Beim Schütteln öffnen"), t("Grab files and shake the mouse", "Dateien greifen und die Maus schütteln"))}
          ${switchHtml("set-shake-enabled", s.shakeEnabled, t("Open when I shake files", "Beim Schütteln öffnen"))}
        </div>
        <div class="group-row">
          <label class="row-title" for="set-shake-sens">${t("Shake sensitivity", "Empfindlichkeit")}</label>
          <span id="set-shake-sens-val" class="row-value">${sensitivityLabel(s.shakeSensitivity)}</span>
          <input id="set-shake-sens" class="range-slider" type="range" min="1" max="5" step="1" value="${s.shakeSensitivity}" />
        </div>
        <div class="group-row">
          ${rowText(
            t(`Only in ${fileManagerName} and on the desktop`, `Nur im ${fileManagerName} und auf dem ${isMac ? "Schreibtisch" : "Desktop"}`),
            t("Games are always protected", "Spiele sind immer geschützt")
          )}
          ${switchHtml("set-explorer-only", s.explorerOnlyShake, t(`Only in ${fileManagerName} and on the desktop`, `Nur im ${fileManagerName}`))}
        </div>
      </div>

      <div class="group">
        <div class="group-row">
          ${rowText(t("Keyboard shortcut", "Tastenkürzel"), t("Click to record a new one", "Klicken und neue Tasten drücken"))}
          <button id="set-hotkey" type="button" class="btn">${escapeHtml(formatHotkey(store.effectiveHotkey))}</button>
        </div>
        <div class="group-row">
          <span class="row-title">${isMac ? t("Launch at login", "Bei der Anmeldung starten") : t("Start with Windows", "Mit Windows starten")}</span>
          ${switchHtml("set-autostart", s.autostart, isMac ? t("Launch at login", "Bei der Anmeldung starten") : t("Start with Windows", "Mit Windows starten"))}
        </div>
        <div class="group-row">
          ${rowText(t("Introduction", "Einführung"), t("The three steps from the first start", "Die drei Schritte vom ersten Start"))}
          <button id="set-intro" type="button" class="btn">${t("Show again", "Erneut zeigen")}</button>
        </div>
      </div>
    `;

    bindSegments<Appearance>(body.querySelector("#set-appearance")!, s.appearance, (appearance) => this.saveSettings({ appearance }));
    bindSegments<string>(body.querySelector("#set-cols")!, String(s.gridColumns || 3), (v) => this.saveSettings({ gridColumns: Number(v) }));
    bindSegments<"en" | "de">(body.querySelector("#set-language")!, s.language, async (language) => {
      await this.saveSettings({ language });
      this.render();
    });
    bindSwitch(body.querySelector("#set-shake-enabled")!, (shakeEnabled) => this.saveSettings({ shakeEnabled }));
    bindSwitch(body.querySelector("#set-explorer-only")!, (explorerOnlyShake) => this.saveSettings({ explorerOnlyShake }));
    bindSwitch(body.querySelector("#set-autostart")!, (autostart) => this.saveSettings({ autostart }));
    body.querySelector("#set-intro")!.addEventListener("click", this.callbacks.onShowIntro);
    this.bindHotkeyRecorder(body.querySelector<HTMLButtonElement>("#set-hotkey")!);

    const slider = body.querySelector<HTMLInputElement>("#set-shake-sens")!;
    const showLevel = (): void => {
      slider.style.setProperty("--fill", `${((Number(slider.value) - 1) / 4) * 100}%`);
      body.querySelector("#set-shake-sens-val")!.textContent = sensitivityLabel(Number(slider.value));
    };
    showLevel();
    slider.addEventListener("input", showLevel);
    slider.addEventListener("change", () => void this.saveSettings({ shakeSensitivity: Number(slider.value) }));
  }

  private bindHotkeyRecorder(hotkeyBtn: HTMLButtonElement): void {
    hotkeyBtn.addEventListener("click", () => {
      if (this.stopRecording) return;
      hotkeyBtn.classList.add("is-recording");
      hotkeyBtn.textContent = t("Press keys…", "Tasten drücken…");

      const onKey = async (ev: KeyboardEvent): Promise<void> => {
        ev.preventDefault();
        ev.stopPropagation();

        if (ev.key === "Escape") {
          cleanup();
          return;
        }
        // Ignore pure modifier press
        if (["Control", "Alt", "Shift", "Meta"].includes(ev.key)) return;

        const parts: string[] = [];
        if (ev.metaKey) parts.push("Cmd");
        if (ev.ctrlKey) parts.push("Ctrl");
        if (ev.altKey) parts.push("Alt");
        if (ev.shiftKey) parts.push("Shift");
        if (parts.length === 0) {
          toast.show({
            message: isMac
              ? t("Please combine with at least ⌘, ⌥, ⌃ or ⇧.", "Bitte mindestens ⌘, ⌥, ⌃ oder ⇧ kombinieren.")
              : t("Please combine with at least Alt, Ctrl or Shift.", "Bitte mindestens Alt, Strg oder Shift kombinieren."),
            isError: true,
            durationMs: 2200,
          });
          return;
        }

        const keyName = normalizeShortcutKey(ev);
        if (!keyName) return;
        parts.push(keyName);
        const combo = parts.join("+");

        cleanup();
        const next = this.cloneConfig();
        if (!next) return;
        next.settings.hotkey = combo;
        await saveConfig(next);
        hotkeyBtn.textContent = formatHotkey(store.effectiveHotkey);
      };

      const cleanup = (): void => {
        this.stopRecording = null;
        hotkeyBtn.classList.remove("is-recording");
        hotkeyBtn.textContent = formatHotkey(store.effectiveHotkey);
        window.removeEventListener("keydown", onKey, true);
      };

      this.stopRecording = cleanup;
      window.addEventListener("keydown", onKey, true);
    });
  }
}

function iconButton(icon: string, title: string, onClick: () => void, danger = false): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `icon-btn icon-btn--filled${danger ? " icon-btn--danger" : ""}`;
  btn.title = title;
  btn.setAttribute("aria-label", title);
  btn.innerHTML = icon;
  btn.addEventListener("click", onClick);
  return btn;
}

function choiceButton(className: string, value: string, content: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = className;
  btn.dataset.val = value;
  btn.setAttribute("aria-label", value);
  btn.innerHTML = content;
  btn.addEventListener("click", onClick);
  return btn;
}

function rowText(title: string, desc: string): string {
  return `<span class="row-text"><span class="row-title">${title}</span><span class="row-desc">${desc}</span></span>`;
}

function switchHtml(id: string, on: boolean, label: string): string {
  return `<button id="${id}" type="button" role="switch" aria-checked="${on}" aria-label="${label}" class="switch"></button>`;
}

function bindSwitch(btn: HTMLElement, onToggle: (isOn: boolean) => unknown): void {
  btn.addEventListener("click", () => {
    const next = btn.getAttribute("aria-checked") !== "true";
    btn.setAttribute("aria-checked", String(next));
    void onToggle(next);
  });
}

function bindSegments<T extends string>(container: HTMLElement, initial: T, onChange: (val: T) => unknown): void {
  const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>(".segment"));
  const update = (active: string | undefined): void =>
    buttons.forEach((b) => b.classList.toggle("is-active", b.dataset.val === active));
  update(initial);
  buttons.forEach((btn) => {
    btn.addEventListener("click", () => {
      update(btn.dataset.val);
      void onChange(btn.dataset.val as T);
    });
  });
}

function normalizeShortcutKey(ev: KeyboardEvent): string | null {
  if (ev.code === "Space") return "Space";
  if (ev.code.startsWith("Key") && ev.code.length === 4) {
    return ev.code.slice(3).toUpperCase();
  }
  if (ev.code.startsWith("Digit") && ev.code.length === 6) {
    return ev.code.slice(5);
  }
  if (/^F([1-9]|1[0-2])$/.test(ev.key)) {
    return ev.key.toUpperCase();
  }
  if (ev.key.length === 1 && /[a-zA-Z0-9]/.test(ev.key)) {
    return ev.key.toUpperCase();
  }
  return null;
}

export const settingsView = new SettingsController();
