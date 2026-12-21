import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { fileManagerName, isMac, modKey } from "../platform";
import { suggestTileMetadataFromPath } from "../folder-suggest";
import { getBuiltInTileIcon, ICONS } from "../icons";
import { store } from "../state";
import {
  AppConfig,
  BootstrapPayload,
  ConflictMode,
  TextFormat,
  TileAction,
  TileConfig,
  TileMode,
} from "../types";
import { toast } from "./toast";

type SettingsTab = "tiles" | "general" | "tips";

const BUILTIN_ICON_KEYS = [
  "image",
  "code",
  "sparkles",
  "receipt",
  "film",
  "rocket",
  "globe",
  "terminal",
  "inbox",
  "archive",
  "folder",
  "file",
] as const;

const ACCENT_SWATCHES = [
  "#60a5fa",
  "#a78bfa",
  "#34d399",
  "#fbbf24",
  "#f472b6",
  "#38bdf8",
  "#fb7185",
  "#94a3b8",
];

const SENSITIVITY_LABELS: Record<number, string> = {
  1: "Kräftig",
  2: "Mittel-fest",
  3: "Standard",
  4: "Leicht",
  5: "Sehr leicht",
};

class SettingsController {
  private activeTab: SettingsTab = "tiles";
  private selectedModeId: string | null = null;
  private modeActionBar: "none" | "new" | "rename" = "none";
  private editingTile: TileConfig | null = null;
  private isNewTile = false;
  private recordingHotkey = false;
  private onCloseCb?: () => void;

  private root!: HTMLElement;
  private bodyEl!: HTMLElement;

  init(onClose: () => void): void {
    this.onCloseCb = onClose;
    this.root = document.getElementById("view-settings")!;
    this.renderShell();
  }

  open(tab: SettingsTab = "tiles"): void {
    this.activeTab = tab;
    this.selectedModeId = store.config?.activeModeId ?? null;
    this.modeActionBar = "none";
    this.editingTile = null;
    this.isNewTile = false;
    this.recordingHotkey = false;
    this.render();
  }

  private getSelectedMode(cfg: AppConfig): TileMode {
    return (
      cfg.modes.find((m) => m.id === this.selectedModeId) ??
      cfg.modes.find((m) => m.id === cfg.activeModeId) ??
      cfg.modes[0]
    );
  }

  isRecordingHotkey(): boolean {
    return this.recordingHotkey;
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <div class="settings-nav">
        <button id="settings-back" type="button" class="settings-back-btn">
          ${ICONS.arrowLeft}
          <span>Fertig</span>
        </button>
        <div class="segmented-tabs" role="tablist">
          <button type="button" class="segmented-tab" data-tab="tiles">Kacheln</button>
          <button type="button" class="segmented-tab" data-tab="general">Allgemein</button>
          <button type="button" class="segmented-tab" data-tab="tips">Tipps</button>
        </div>
      </div>
      <div id="settings-body" class="settings-body"></div>
    `;

    this.bodyEl = this.root.querySelector("#settings-body")!;

    this.root.querySelector("#settings-back")!.addEventListener("click", () => {
      this.recordingHotkey = false;
      this.editingTile = null;
      this.onCloseCb?.();
    });

    this.root
      .querySelectorAll<HTMLButtonElement>(".segmented-tab")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const tab = btn.dataset.tab as SettingsTab;
          if (!tab) return;
          this.activeTab = tab;
          this.editingTile = null;
          this.recordingHotkey = false;
          this.render();
        });
      });
  }

  render(): void {
    this.root
      .querySelectorAll<HTMLButtonElement>(".segmented-tab")
      .forEach((btn) => {
        btn.classList.toggle("is-active", btn.dataset.tab === this.activeTab);
      });

    if (this.activeTab === "tiles") {
      if (this.editingTile) {
        this.renderTileEditor();
      } else {
        this.renderTilesList();
      }
    } else if (this.activeTab === "general") {
      this.renderGeneralSettings();
    } else {
      this.renderTipsTab();
    }
  }

  private async persistConfig(updated: AppConfig, silent = false): Promise<void> {
    try {
      const payload = await invoke<BootstrapPayload>("save_app_config", {
        newConfig: updated,
      });
      store.config = payload.config;
      store.effectiveHotkey = payload.effectiveHotkey;
      store.notify();
      const hotkeyBadge = document.getElementById("hotkey-badge");
      if (hotkeyBadge) {
        hotkeyBadge.textContent = store.effectiveHotkey.replace(/\+/g, " + ");
      }
      if (!silent) {
        toast.show({ message: "Gespeichert", durationMs: 1400 });
      }
    } catch (err) {
      toast.show({ message: String(err), isError: true, durationMs: 3000 });
    }
  }

  private cloneConfig(): AppConfig | null {
    return store.config ? structuredClone(store.config) : null;
  }

  // =========================================================================
  // Tab 1: Modes & Tiles List (with Pointer-Event Drag & Drop Reordering)
  // =========================================================================
  private renderTilesList(): void {
    const cfg = store.config;
    if (!cfg || cfg.modes.length === 0) return;

    const mode = this.getSelectedMode(cfg);
    this.selectedModeId = mode.id;
    this.bodyEl.innerHTML = "";

    // Mode Selector & Manager Strip
    const modeCard = document.createElement("div");
    modeCard.className = "mode-manager-card";

    const modeRow = document.createElement("div");
    modeRow.className = "mode-manager-row";

    const pillsWrap = document.createElement("div");
    pillsWrap.className = "mode-manager-pills";
    cfg.modes.forEach((m, idx) => {
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = `mode-mgr-pill${m.id === mode.id ? " is-active" : ""}`;
      pill.textContent = `${idx + 1} · ${m.name}`;
      pill.addEventListener("click", () => {
        this.selectedModeId = m.id;
        this.modeActionBar = "none";
        this.render();
      });
      pillsWrap.appendChild(pill);
    });

    const modeBtns = document.createElement("div");
    modeBtns.className = "mode-manager-actions";

    const addModeBtn = document.createElement("button");
    addModeBtn.type = "button";
    addModeBtn.className = "mini-icon-btn";
    addModeBtn.title = "Neuen Modus anlegen (z. B. AI)";
    addModeBtn.innerHTML = ICONS.plus;
    addModeBtn.addEventListener("click", () => {
      this.modeActionBar = this.modeActionBar === "new" ? "none" : "new";
      this.render();
    });

    const renameModeBtn = document.createElement("button");
    renameModeBtn.type = "button";
    renameModeBtn.className = "mini-icon-btn";
    renameModeBtn.title = "Modus umbenennen";
    renameModeBtn.innerHTML = ICONS.edit;
    renameModeBtn.addEventListener("click", () => {
      this.modeActionBar = this.modeActionBar === "rename" ? "none" : "rename";
      this.render();
    });

    modeBtns.append(addModeBtn, renameModeBtn);

    if (cfg.modes.length > 1) {
      const delModeBtn = document.createElement("button");
      delModeBtn.type = "button";
      delModeBtn.className = "mini-icon-btn mini-icon-btn--danger";
      delModeBtn.title = "Modus löschen";
      delModeBtn.innerHTML = ICONS.clear;
      delModeBtn.addEventListener("click", async () => {
        const next = this.cloneConfig();
        if (!next || next.modes.length <= 1) return;
        next.modes = next.modes.filter((m) => m.id !== mode.id);
        if (next.activeModeId === mode.id) {
          next.activeModeId = next.modes[0].id;
        }
        this.selectedModeId = next.modes[0].id;
        this.modeActionBar = "none";
        await this.persistConfig(next, true);
        this.render();
      });
      modeBtns.appendChild(delModeBtn);
    }

    modeRow.append(pillsWrap, modeBtns);
    modeCard.appendChild(modeRow);

    // Inline Create / Rename Mode input row
    if (this.modeActionBar !== "none") {
      const inlineForm = document.createElement("div");
      inlineForm.className = "field-row";
      inlineForm.style.marginTop = "8px";

      const inp = document.createElement("input");
      inp.type = "text";
      inp.className = "text-input";
      inp.placeholder =
        this.modeActionBar === "new"
          ? "Modus-Name (z. B. AI, Arbeit…)"
          : "Neuer Name…";
      inp.value = this.modeActionBar === "rename" ? mode.name : "";

      const okBtn = document.createElement("button");
      okBtn.type = "button";
      okBtn.className = "btn-primary-glass";
      okBtn.textContent = this.modeActionBar === "new" ? "Anlegen" : "OK";

      const commit = async (): Promise<void> => {
        const val = inp.value.trim();
        if (!val) return;
        const next = this.cloneConfig();
        if (!next) return;
        if (this.modeActionBar === "new") {
          const newId = `mode-${crypto.randomUUID().slice(0, 8)}`;
          const appsIdx = next.modes.findIndex((m) => m.kind === "apps");
          const newMode: TileMode = { id: newId, name: val, kind: "folders", tiles: [] };
          if (appsIdx >= 0) {
            next.modes.splice(appsIdx, 0, newMode);
          } else {
            next.modes.push(newMode);
          }
          this.selectedModeId = newId;
        } else {
          const target = next.modes.find((m) => m.id === mode.id);
          if (target) target.name = val;
        }
        this.modeActionBar = "none";
        await this.persistConfig(next, true);
        this.render();
      };

      okBtn.addEventListener("click", () => void commit());
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter") void commit();
        if (e.key === "Escape") {
          this.modeActionBar = "none";
          this.render();
        }
      });

      inlineForm.append(inp, okBtn);
      modeCard.appendChild(inlineForm);
      window.setTimeout(() => inp.focus(), 10);
    }

    this.bodyEl.appendChild(modeCard);

    const header = document.createElement("div");
    header.className = "settings-tiles-header";
    header.innerHTML = `<span class="settings-subtle-hint">${mode.tiles.length} Kacheln in »${escapeHtml(mode.name)}«</span>`;

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "btn-primary-glass";
    addBtn.innerHTML = `${ICONS.plus}<span>Neue Kachel</span>`;
    addBtn.addEventListener("click", () => {
      this.isNewTile = true;
      this.editingTile = {
        id: `tile-${crypto.randomUUID().slice(0, 8)}`,
        name: "",
        targetPath: "",
        icon: "folder",
        accent: ACCENT_SWATCHES[mode.tiles.length % ACCENT_SWATCHES.length],
        action: "move",
        conflictMode: "auto_rename",
        dateSubfolder: false,
        textFormat: "md",
      };
      this.render();
    });

    header.appendChild(addBtn);
    this.bodyEl.appendChild(header);

    const list = document.createElement("div");
    list.className = "settings-tile-list";

    mode.tiles.forEach((tile, idx) => {
      const row = document.createElement("div");
      row.className = "settings-tile-row";
      row.dataset.index = String(idx);
      row.dataset.tileId = tile.id;
      row.style.setProperty("--row-accent", tile.accent || "#60a5fa");

      const grip = document.createElement("span");
      grip.className = "drag-grip";
      grip.title = "Ziehen zum Umsortieren";
      grip.innerHTML = ICONS.grip;
      this.bindRowReorder(grip, row, list, mode.id);

      const thumb = document.createElement("div");
      thumb.className = "settings-tile-thumb";
      const svg = getBuiltInTileIcon(tile.icon);
      if (svg) {
        thumb.innerHTML = svg;
      } else if (tile.icon && (tile.icon.includes("\\") || tile.icon.includes("/"))) {
        const img = document.createElement("img");
        img.src = convertFileSrc(tile.icon);
        img.alt = tile.name;
        img.onerror = () => {
          thumb.innerHTML = ICONS.folder;
        };
        thumb.appendChild(img);
      } else {
        thumb.innerHTML = ICONS.folder;
      }

      const info = document.createElement("div");
      info.className = "settings-tile-info";
      info.innerHTML = `
        <div class="settings-tile-name">${escapeHtml(tile.name)}</div>
        <div class="settings-tile-path">${escapeHtml(tile.targetPath)}</div>
      `;
      info.addEventListener("click", () => {
        this.isNewTile = false;
        this.editingTile = structuredClone(tile);
        this.render();
      });

      const actions = document.createElement("div");
      actions.className = "row-icon-actions";

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "mini-icon-btn";
      editBtn.title = "Kachel bearbeiten";
      editBtn.innerHTML = ICONS.edit;
      editBtn.addEventListener("click", () => {
        this.isNewTile = false;
        this.editingTile = structuredClone(tile);
        this.render();
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "mini-icon-btn mini-icon-btn--danger";
      delBtn.title = "Kachel löschen";
      delBtn.innerHTML = ICONS.clear;
      delBtn.addEventListener("click", async () => {
        const next = this.cloneConfig();
        if (!next) return;
        const m = next.modes.find((x) => x.id === mode.id);
        if (!m) return;
        m.tiles = m.tiles.filter((t) => t.id !== tile.id);
        await this.persistConfig(next, true);
        this.render();
      });

      actions.append(editBtn, delBtn);
      row.append(grip, thumb, info, actions);
      list.appendChild(row);
    });

    this.bodyEl.appendChild(list);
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
          await this.persistConfig(next, true);
        }
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onFinish);
    });
  }

  // =========================================================================
  // Tile Editor Sub-View
  // =========================================================================
  private renderTileEditor(): void {
    const tile = this.editingTile;
    const cfg = store.config;
    if (!tile || !cfg) return;
    const isAppTile = this.getSelectedMode(cfg).kind === "apps";

    this.bodyEl.innerHTML = "";

    const card = document.createElement("div");
    card.className = "editor-card";

    card.innerHTML = `
      <div class="editor-header">
        <span class="editor-title">${
          this.isNewTile
            ? isAppTile
              ? "Neue App / Datei anlegen"
              : "Neue Kachel anlegen"
            : isAppTile
              ? "App-Starter bearbeiten"
              : "Kachel bearbeiten"
        }</span>
      </div>

      <div class="field-group">
        <label class="field-label" for="ed-name">Name</label>
        <input id="ed-name" class="text-input" type="text" placeholder="${isAppTile ? "z. B. Artillerie-Rechner, Tool…" : "z. B. Rechnungen, Projekte…"}" value="${escapeHtml(tile.name)}" />
      </div>

      <div class="field-group">
        <label class="field-label" for="ed-path">${isAppTile ? "Datei / App / HTML-Pfad" : "Zielordner"}</label>
        <div class="field-row">
          <input id="ed-path" class="text-input" type="text" placeholder="${isMac ? "/Users/…" : "C:\\Users\\…"}" value="${escapeHtml(tile.targetPath)}" />
          <button id="ed-browse-dir" type="button" class="btn-secondary-glass">${isAppTile ? "Datei…" : "Ordner…"}</button>
        </div>
      </div>

      <div class="field-group">
        <span class="field-label">Icon oder eigenes Bild</span>
        <div id="ed-icon-picker" class="icon-picker-grid"></div>
        <div id="ed-color-picker" class="color-swatch-row"></div>
      </div>

      <div class="field-group${isAppTile ? " hidden" : ""}">
        <span class="field-label">Standard-Aktion bei Dateien</span>
        <div id="ed-action" class="seg-control">
          <button type="button" class="seg-opt" data-val="move">Verschieben</button>
          <button type="button" class="seg-opt" data-val="copy">Kopieren</button>
        </div>
      </div>

      <div class="field-group${isAppTile ? " hidden" : ""}">
        <span class="field-label">Bei Namenskonflikt</span>
        <div id="ed-conflict" class="seg-control">
          <button type="button" class="seg-opt" data-val="auto_rename">Auto-Rename</button>
          <button type="button" class="seg-opt" data-val="overwrite">Überschreiben</button>
        </div>
      </div>

      <div class="field-group${isAppTile ? " hidden" : ""}">
        <span class="field-label">Text-Snippets speichern als</span>
        <div id="ed-textfmt" class="seg-control">
          <button type="button" class="seg-opt" data-val="md">.md (Markdown)</button>
          <button type="button" class="seg-opt" data-val="txt">.txt (Text)</button>
        </div>
      </div>

      <div class="setting-row${isAppTile ? " hidden" : ""}" style="padding: 4px 0;">
        <div class="setting-row-text">
          <span class="setting-row-title">Datums-Unterordner (YYYY-MM)</span>
          <span class="setting-row-desc">Sortiert automatisch in Monatsordner</span>
        </div>
        <button id="ed-date-sub" type="button" class="ios-switch${tile.dateSubfolder ? " is-on" : ""}" aria-label="Datums-Unterordner"></button>
      </div>

      <div class="editor-footer">
        <button id="ed-cancel" type="button" class="btn-secondary-glass">Abbrechen</button>
        <button id="ed-save" type="button" class="btn-primary-glass">Speichern</button>
      </div>
    `;

    this.bodyEl.appendChild(card);

    const nameInput = card.querySelector<HTMLInputElement>("#ed-name")!;
    const pathInput = card.querySelector<HTMLInputElement>("#ed-path")!;

    card.querySelector("#ed-browse-dir")!.addEventListener("click", async () => {
      const selected = await open({
        directory: !isAppTile,
        multiple: false,
        title: isAppTile
          ? "App, HTML-Datei oder Skript wählen"
          : "Zielordner für Kachel wählen",
        defaultPath: pathInput.value || undefined,
      });
      if (typeof selected === "string" && selected.trim()) {
        pathInput.value = selected;
        tile.targetPath = selected;

        const suggestion = suggestTileMetadataFromPath(selected);
        if (!nameInput.value.trim() && suggestion.title) {
          nameInput.value = suggestion.title;
          tile.name = suggestion.title;
        }
        if (this.isNewTile) {
          if (suggestion.icon) {
            tile.icon = suggestion.icon;
            refreshIconPicker();
          }
          if (suggestion.accent) {
            tile.accent = suggestion.accent;
            refreshColors();
          }
        }
      }
    });

    // Icon picker + custom image button
    const iconPicker = card.querySelector("#ed-icon-picker")!;
    const refreshIconPicker = (): void => {
      iconPicker.innerHTML = "";
      for (const key of BUILTIN_ICON_KEYS) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `icon-choice${tile.icon === key ? " is-selected" : ""}`;
        btn.innerHTML = getBuiltInTileIcon(key) ?? ICONS.folder;
        btn.addEventListener("click", () => {
          tile.icon = key;
          refreshIconPicker();
        });
        iconPicker.appendChild(btn);
      }

      const customImgBtn = document.createElement("button");
      customImgBtn.type = "button";
      const isCustom = !BUILTIN_ICON_KEYS.includes(
        tile.icon as (typeof BUILTIN_ICON_KEYS)[number]
      );
      customImgBtn.className = `btn-secondary-glass${isCustom ? " is-selected" : ""}`;
      customImgBtn.style.height = "30px";
      customImgBtn.textContent = isCustom ? "Bild ändern…" : "Eigenes Bild…";
      customImgBtn.addEventListener("click", async () => {
        const picked = await open({
          multiple: false,
          title: "Bild für Kachel auswählen",
          filters: [
            {
              name: "Bilder",
              extensions: ["png", "jpg", "jpeg", "webp", "ico", "svg", "gif"],
            },
          ],
        });
        if (typeof picked === "string" && picked.trim()) {
          try {
            const imported = await invoke<string>("import_tile_image", {
              sourcePath: picked,
            });
            tile.icon = imported;
            refreshIconPicker();
          } catch (err) {
            toast.show({ message: String(err), isError: true, durationMs: 2800 });
          }
        }
      });
      iconPicker.appendChild(customImgBtn);
    };
    refreshIconPicker();

    // Accent color picker
    const colorPicker = card.querySelector("#ed-color-picker")!;
    const refreshColors = (): void => {
      colorPicker.innerHTML = "";
      for (const hex of ACCENT_SWATCHES) {
        const sw = document.createElement("button");
        sw.type = "button";
        sw.className = `color-swatch${tile.accent === hex ? " is-selected" : ""}`;
        sw.style.backgroundColor = hex;
        sw.addEventListener("click", () => {
          tile.accent = hex;
          refreshColors();
        });
        colorPicker.appendChild(sw);
      }
    };
    refreshColors();

    // Segmented controls
    bindSegmentedControl<TileAction>(
      card.querySelector("#ed-action")!,
      tile.action,
      (v) => {
        tile.action = v;
      }
    );
    bindSegmentedControl<ConflictMode>(
      card.querySelector("#ed-conflict")!,
      tile.conflictMode,
      (v) => {
        tile.conflictMode = v;
      }
    );
    bindSegmentedControl<TextFormat>(
      card.querySelector("#ed-textfmt")!,
      tile.textFormat,
      (v) => {
        tile.textFormat = v;
      }
    );

    const dateSwitch = card.querySelector<HTMLButtonElement>("#ed-date-sub")!;
    dateSwitch.addEventListener("click", () => {
      tile.dateSubfolder = !tile.dateSubfolder;
      dateSwitch.classList.toggle("is-on", tile.dateSubfolder);
    });

    card.querySelector("#ed-cancel")!.addEventListener("click", () => {
      this.editingTile = null;
      this.render();
    });

    card.querySelector("#ed-save")!.addEventListener("click", async () => {
      tile.name = nameInput.value.trim();
      tile.targetPath = pathInput.value.trim();
      if (!tile.name) {
        toast.show({ message: "Bitte gib einen Namen ein.", isError: true, durationMs: 2200 });
        nameInput.focus();
        return;
      }
      if (!tile.targetPath) {
        toast.show({ message: "Bitte wähle einen Zielordner.", isError: true, durationMs: 2200 });
        pathInput.focus();
        return;
      }

      const next = this.cloneConfig();
      if (!next) return;
      const targetMode = this.getSelectedMode(next);

      if (this.isNewTile) {
        targetMode.tiles.push(tile);
      } else {
        const idx = targetMode.tiles.findIndex((t) => t.id === tile.id);
        if (idx >= 0) targetMode.tiles[idx] = tile;
      }

      await this.persistConfig(next);
      this.editingTile = null;
      this.render();
    });
  }

  // =========================================================================
  // Tab 2: General Settings (Columns, Hotkey Recorder, Shake, Autostart)
  // =========================================================================
  private renderGeneralSettings(): void {
    const cfg = store.config;
    if (!cfg) return;

    const s = cfg.settings;
    this.bodyEl.innerHTML = "";

    const group1 = document.createElement("div");
    group1.className = "settings-group";
    group1.innerHTML = `
      <div class="setting-row">
        <div class="setting-row-text">
          <span class="setting-row-title">Kacheln pro Zeile</span>
          <span class="setting-row-desc">Kompakt oder mehr Platz pro Zeile</span>
        </div>
        <div id="set-cols" class="seg-control" style="min-width: 112px;">
          <button type="button" class="seg-opt" data-val="2">2</button>
          <button type="button" class="seg-opt" data-val="3">3</button>
          <button type="button" class="seg-opt" data-val="4">4</button>
        </div>
      </div>

      <div class="setting-row">
        <div class="setting-row-text">
          <span class="setting-row-title">Global-Hotkey</span>
          <span class="setting-row-desc">Klicken &amp; neue Kombination drücken</span>
        </div>
        <button id="set-hotkey" type="button" class="hotkey-recorder">${escapeHtml(store.effectiveHotkey.replace(/\+/g, " + "))}</button>
      </div>

      <div class="setting-row">
        <div class="setting-row-text">
          <span class="setting-row-title">${isMac ? "Bei Anmeldung starten" : "Mit Windows starten"}</span>
          <span class="setting-row-desc">${isMac ? "Läuft leise in der Menüleiste" : "Läuft leise im System-Tray"}</span>
        </div>
        <button id="set-autostart" type="button" class="ios-switch${s.autostart ? " is-on" : ""}" aria-label="Autostart"></button>
      </div>
    `;

    const group2 = document.createElement("div");
    group2.className = "settings-group";
    group2.innerHTML = `
      <div class="setting-row">
        <div class="setting-row-text">
          <span class="setting-row-title">Mouse-Shake-Trigger</span>
          <span class="setting-row-desc">Öffnet beim Schütteln gezogener Dateien</span>
        </div>
        <button id="set-shake-enabled" type="button" class="ios-switch${s.shakeEnabled ? " is-on" : ""}" aria-label="Mouse-Shake"></button>
      </div>

      <div class="setting-row">
        <div class="setting-row-text">
          <span class="setting-row-title">Shake-Empfindlichkeit</span>
          <span class="setting-row-desc">Wie leicht das Schütteln auslöst</span>
        </div>
        <div class="range-wrap">
          <input id="set-shake-sens" class="range-slider" type="range" min="1" max="5" step="1" value="${s.shakeSensitivity}" />
          <span id="set-shake-sens-val" class="range-val">${SENSITIVITY_LABELS[s.shakeSensitivity] ?? "Standard"}</span>
        </div>
      </div>

      <div class="setting-row">
        <div class="setting-row-text">
          <span class="setting-row-title">${isMac ? "Nur Finder &amp; Schreibtisch" : "Nur Explorer &amp; Desktop"}</span>
          <span class="setting-row-desc">Zusätzlicher Filter (Spiele sind immer geschützt)</span>
        </div>
        <button id="set-explorer-only" type="button" class="ios-switch${s.explorerOnlyShake ? " is-on" : ""}" aria-label="Nur Explorer"></button>
      </div>
    `;

    this.bodyEl.append(group1, group2);

    // Columns selector
    bindSegmentedControl<string>(
      group1.querySelector("#set-cols")!,
      String(s.gridColumns || 3),
      async (val) => {
        const next = this.cloneConfig();
        if (!next) return;
        next.settings.gridColumns = Number(val);
        await this.persistConfig(next, true);
      }
    );

    // Hotkey recorder
    const hotkeyBtn = group1.querySelector<HTMLButtonElement>("#set-hotkey")!;
    hotkeyBtn.addEventListener("click", () => {
      if (this.recordingHotkey) return;
      this.recordingHotkey = true;
      hotkeyBtn.classList.add("is-recording");
      hotkeyBtn.textContent = "Drücke Taste…";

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
            message: isMac ? "Bitte mindestens ⌘, ⌥, ⌃ oder ⇧ kombinieren." : "Bitte mindestens Alt, Strg oder Shift kombinieren.",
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
        await this.persistConfig(next);
        hotkeyBtn.textContent = store.effectiveHotkey.replace(/\+/g, " + ");
      };

      const cleanup = (): void => {
        this.recordingHotkey = false;
        hotkeyBtn.classList.remove("is-recording");
        hotkeyBtn.textContent = store.effectiveHotkey.replace(/\+/g, " + ");
        window.removeEventListener("keydown", onKey, true);
      };

      window.addEventListener("keydown", onKey, true);
    });

    // Switches
    bindSwitch(group1.querySelector("#set-autostart")!, async (on) => {
      const next = this.cloneConfig();
      if (!next) return;
      next.settings.autostart = on;
      await this.persistConfig(next, true);
    });

    bindSwitch(group2.querySelector("#set-shake-enabled")!, async (on) => {
      const next = this.cloneConfig();
      if (!next) return;
      next.settings.shakeEnabled = on;
      await this.persistConfig(next, true);
    });

    bindSwitch(group2.querySelector("#set-explorer-only")!, async (on) => {
      const next = this.cloneConfig();
      if (!next) return;
      next.settings.explorerOnlyShake = on;
      await this.persistConfig(next, true);
    });

    // Sensitivity slider
    const sensSlider = group2.querySelector<HTMLInputElement>("#set-shake-sens")!;
    const sensLabel = group2.querySelector<HTMLElement>("#set-shake-sens-val")!;
    sensSlider.addEventListener("input", () => {
      const v = Number(sensSlider.value);
      sensLabel.textContent = SENSITIVITY_LABELS[v] ?? "Standard";
    });
    sensSlider.addEventListener("change", async () => {
      const next = this.cloneConfig();
      if (!next) return;
      next.settings.shakeSensitivity = Number(sensSlider.value);
      await this.persistConfig(next, true);
    });
  }

  // =========================================================================
  // Tab 3: Tipps & Kurzanleitung (Tutorial)
  // =========================================================================
  private renderTipsTab(): void {
    const hotkey = escapeHtml(store.effectiveHotkey.replace(/\+/g, " + "));
    this.bodyEl.innerHTML = `
      <div class="tips-list">
        <div class="tip-card">
          <div class="tip-icon">${ICONS.keyboard}</div>
          <div class="tip-content">
            <div class="tip-title">Öffnen &amp; Mouse-Shake</div>
            <div class="tip-text">
              Drücke <kbd>${hotkey}</kbd> oder greife Dateien im ${fileManagerName} und schüttle die Maus kurz – QuickDrop erscheint direkt am Cursor. Vollbild-Spiele &amp; versteckte Cursor blockieren den Shake automatisch.
            </div>
          </div>
        </div>

        <div class="tip-card">
          <div class="tip-icon">${ICONS.pin}</div>
          <div class="tip-content">
            <div class="tip-title">Pin-Button (oben rechts)</div>
            <div class="tip-text">
              Normalerweise blendet sich QuickDrop nach einem Drop (sobald der Undo-Toast abläuft) automatisch wieder aus. Ist der <strong>Pin</strong> aktiv, bleibt das Fenster dauerhaft offen – ideal zum Durchsortieren vieler Dateien.
            </div>
          </div>
        </div>

        <div class="tip-card">
          <div class="tip-icon">${ICONS.stack}</div>
          <div class="tip-content">
            <div class="tip-title">Temporäre Ablage (Shelf)</div>
            <div class="tip-text">
              Dateien oben reinziehen oder mit <kbd>${modKey}</kbd>+<kbd>V</kbd> einfügen (es wird noch nichts verschoben). Du kannst sie einzeln oder über <strong>Alle ziehen</strong> als Stapel in beliebige Apps (Browser, Discord, ${fileManagerName}) oder nach unten auf eine Kachel ziehen. <kbd>${modKey}</kbd>+<kbd>C</kbd> / <kbd>${modKey}</kbd>+<kbd>X</kbd> funktionieren direkt mit dem ${fileManagerName}.
            </div>
          </div>
        </div>

        <div class="tip-card">
          <div class="tip-icon">${ICONS.textSnippet}</div>
          <div class="tip-content">
            <div class="tip-title">Text-Snippets &amp; automatische Dateinamen</div>
            <div class="tip-text">
              Markierten Text reinziehen oder <kbd>${modKey}</kbd>+<kbd>V</kbd> drücken. Ein <strong>Klick</strong> auf die Karte kopiert den Text sofort zurück in die Zwischenablage. Auf eine Kachel gezogen wird er automatisch als <code>YYYY-MM-DD_HH-MM_erste-woerter.md</code> (oder <code>.txt</code>) gespeichert.
            </div>
          </div>
        </div>

        <div class="tip-card">
          <div class="tip-icon">${ICONS.undo}</div>
          <div class="tip-content">
            <div class="tip-title">Rückgängig &amp; Ordner öffnen</div>
            <div class="tip-text">
              <kbd>${modKey}</kbd>+<kbd>Z</kbd> oder <strong>Rückgängig</strong> im Toast macht den letzten Drop komplett rückgängig (inkl. neu angelegtem <code>YYYY-MM</code>-Ordner). <strong>Rechtsklick</strong> oder <strong>Doppelklick</strong> auf eine Kachel öffnet deren Zielordner im ${fileManagerName}.
            </div>
          </div>
        </div>
      </div>
    `;
  }
}

function bindSegmentedControl<T extends string>(
  container: HTMLElement,
  initial: T,
  onChange: (val: T) => void | Promise<void>
): void {
  const buttons = Array.from(
    container.querySelectorAll<HTMLButtonElement>(".seg-opt")
  );
  const update = (activeVal: T): void => {
    buttons.forEach((b) =>
      b.classList.toggle("is-active", b.dataset.val === activeVal)
    );
  };
  update(initial);
  buttons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const val = btn.dataset.val as T;
      update(val);
      void onChange(val);
    });
  });
}

function bindSwitch(
  btn: HTMLElement,
  onToggle: (isOn: boolean) => void | Promise<void>
): void {
  btn.addEventListener("click", () => {
    const next = !btn.classList.contains("is-on");
    btn.classList.toggle("is-on", next);
    void onToggle(next);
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

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export const settingsView = new SettingsController();
