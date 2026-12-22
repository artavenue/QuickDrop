import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { modKey, plural, t } from "../i18n";
import { getFileIconForExt, ICONS } from "../icons";
import { applyAccent } from "../palette";
import { fileManagerName, isMac } from "../platform";
import { formatBytes, store } from "../state";
import { DropExecutionResult, ShelfEntry } from "../types";
import { toast } from "./toast";

let isNativeDragRunning = false;

type FileEntry = Extract<ShelfEntry, { kind: "file" }>;
type TextEntry = Extract<ShelfEntry, { kind: "text" }>;

interface ShelfCallbacks {
  onPaste: () => void;
  onFilesMoved: (res: DropExecutionResult, shelfIds: string[]) => void;
}

let callbacks: ShelfCallbacks;
let renderedIds = new Set<string>();

function shelfFiles(): FileEntry[] {
  return store.shelf.filter((e): e is FileEntry => e.kind === "file");
}

export function initShelfComponent(cb: ShelfCallbacks): void {
  callbacks = cb;

  const emptyIcon = document.getElementById("shelf-empty-icon")!;
  emptyIcon.innerHTML = ICONS.trayDrop;
  applyAccent(emptyIcon, "#60a5fa");
  document.getElementById("icon-drag-all")!.innerHTML = ICONS.stack;
  document.getElementById("icon-copy")!.innerHTML = ICONS.copy;
  document.getElementById("icon-cut")!.innerHTML = isMac ? ICONS.moveRight : ICONS.cut;
  document.getElementById("icon-clear")!.innerHTML = ICONS.clear;

  bindNativeDragGesture(document.getElementById("shelf-drag-all")!, {
    thresholdPx: 4,
    onClick: () => {
      toast.show({
        message: t("Hold the button and drag. All files come along.", "Knopf gedrückt halten und ziehen. Alle Dateien kommen mit."),
        isPending: true,
      });
    },
    onDragStart: async () => {
      const files = shelfFiles();
      await triggerFilesDragOut(
        files.map((f) => f.path),
        files.map((f) => f.id)
      );
    },
  });

  document.getElementById("btn-shelf-copy")!.addEventListener("click", () => {
    void copyShelfToClipboard(false);
  });
  document.getElementById("btn-shelf-cut")!.addEventListener("click", () => {
    void (isMac ? moveShelfToFrontFolder() : copyShelfToClipboard(true));
  });
  document.getElementById("btn-shelf-clear")!.addEventListener("click", clearShelfWithUndo);

  const list = document.getElementById("shelf-list")!;
  list.addEventListener(
    "wheel",
    (ev) => {
      if (Math.abs(ev.deltaY) <= Math.abs(ev.deltaX)) return;
      ev.preventDefault();
      list.scrollLeft += ev.deltaY;
    },
    { passive: false }
  );

  store.subscribe(renderShelf);
  renderShelf();
}

function clearShelfWithUndo(): void {
  const removed = store.shelf;
  store.clearShelf();
  toast.show({
    message: t("Shelf cleared. Your files are untouched.", "Ablage geleert. Deine Dateien sind unverändert."),
    durationMs: 4000,
    onUndo: () => {
      store.shelf = [...store.shelf, ...removed];
      store.notify();
    },
  });
}

/** ⌘X / Ctrl+X. Finder cannot paste files as a move, so macOS explains the button instead. */
export function cutShelf(): void {
  if (isMac && shelfFiles().length > 0) {
    toast.show({
      message: t("Open the target folder in Finder, then click Move here.", "Zielordner im Finder öffnen, dann „Hierher“ klicken."),
      isPending: true,
      durationMs: 4500,
    });
    return;
  }
  void copyShelfToClipboard(true);
}

/** macOS: moves the shelf files into the folder that the front Finder window shows. */
async function moveShelfToFrontFolder(): Promise<void> {
  const files = shelfFiles();
  if (files.length === 0) return;
  const button = document.getElementById("btn-shelf-cut") as HTMLButtonElement;
  button.disabled = true;
  toast.show({
    message: t("Asking Finder for the open folder. macOS may ask you once.", "Frage den Finder nach dem offenen Ordner. macOS fragt evtl. einmal nach."),
    isPending: true,
    durationMs: 120_000,
  });
  try {
    const res = await invoke<DropExecutionResult>("move_files_to_front_folder", {
      paths: files.map((f) => f.path),
    });
    callbacks.onFilesMoved(
      res,
      files.map((f) => f.id)
    );
  } catch (err) {
    toast.show({ message: String(err), isError: true, durationMs: 6000 });
  } finally {
    button.disabled = false;
  }
}

export async function copyShelfToClipboard(isCut: boolean): Promise<void> {
  const files = shelfFiles();
  const texts = store.shelf.filter((e): e is TextEntry => e.kind === "text");

  try {
    if (files.length > 0) {
      await invoke("clipboard_copy_or_cut_files", {
        paths: files.map((f) => f.path),
        isCut,
      });
      store.markFilesCutState(isCut);
      toast.show({
        message: isCut
          ? t(`Cut. Paste the files in ${fileManagerName}.`, `Ausgeschnitten. Jetzt im ${fileManagerName} einfügen.`)
          : t("Copied to the clipboard", "In die Zwischenablage kopiert"),
        durationMs: 2400,
      });
    } else if (texts.length > 0) {
      await invoke("clipboard_copy_text", { text: texts.map((e) => e.text).join("\n\n") });
      if (isCut) store.removeShelfItemsById(texts.map((e) => e.id));
      toast.show({ message: t("Text copied", "Text kopiert"), durationMs: 2000 });
    }
  } catch (err) {
    toast.show({ message: String(err), isError: true, durationMs: 2800 });
  }
}

function renderShelf(): void {
  const total = store.shelf.length;
  const fileCount = shelfFiles().length;
  const list = document.getElementById("shelf-list")!;

  document.getElementById("shelf-zone")!.classList.toggle("is-filled", total > 0);
  document.getElementById("shelf-empty")!.classList.toggle("hidden", total > 0);
  document.getElementById("shelf-filled")!.classList.toggle("hidden", total === 0);
  document.getElementById("shelf-count")!.textContent = plural(total, "item", "items", "Element", "Elemente");
  // One file is dragged by its card, text cannot be moved into a Finder folder
  document.getElementById("shelf-drag-all")!.classList.toggle("hidden", fileCount < 2);
  document.getElementById("btn-shelf-cut")!.classList.toggle("hidden", isMac && fileCount === 0);

  const hasNew = store.shelf.some((e) => !renderedIds.has(e.id));
  const scrollLeft = hasNew ? 0 : list.scrollLeft;
  list.replaceChildren(...store.shelf.map(createShelfCard));
  if (total > 0) list.appendChild(createPasteSlot());
  list.scrollLeft = scrollLeft;
  renderedIds = new Set(store.shelf.map((e) => e.id));
}

function createPasteSlot(): HTMLElement {
  const slot = document.createElement("button");
  slot.type = "button";
  slot.className = "shelf-slot";
  slot.innerHTML = `${ICONS.plus}<span>${t("Drop or paste", "Ablegen/Einfügen")}</span>`;
  slot.title = t(`Click to paste from the clipboard (${modKey()} V)`, `Klick fügt aus der Zwischenablage ein (${modKey()} V)`);
  slot.addEventListener("click", callbacks.onPaste);
  return slot;
}

const IMAGE_EXTS = new Set(["PNG", "JPG", "JPEG", "WEBP", "GIF", "BMP", "ICO", "AVIF"]);

function accentForItem(item: ShelfEntry): string {
  if (item.kind === "text") return "#34d399";
  if (item.isDir) return "#60a5fa";
  const icon = getFileIconForExt(item.ext, false);
  if (icon === ICONS.image) return "#fbbf24";
  if (icon === ICONS.code) return "#a78bfa";
  if (icon === ICONS.archive) return "#94a3b8";
  return item.ext.toUpperCase() === "PDF" ? "#fb7185" : "#38bdf8";
}

function createShelfCard(item: ShelfEntry): HTMLElement {
  const card = document.createElement("div");
  card.className = "shelf-card";
  card.classList.toggle("is-cut", item.kind === "file" && Boolean(item.isCut));
  card.classList.toggle("is-new", !renderedIds.has(item.id));

  const icon = document.createElement("div");
  icon.className = "glossy-icon glossy-icon--sm";
  applyAccent(icon, accentForItem(item));
  if (item.kind === "text") {
    icon.innerHTML = ICONS.textSnippet;
  } else {
    const glyph = getFileIconForExt(item.ext, item.isDir);
    icon.innerHTML = glyph;
    if (!item.isDir && IMAGE_EXTS.has(item.ext.toUpperCase())) {
      const thumb = document.createElement("img");
      thumb.src = convertFileSrc(item.path);
      thumb.alt = "";
      thumb.draggable = false;
      thumb.onload = () => {
        icon.classList.add("glossy-icon--image");
        icon.replaceChildren(thumb);
      };
    }
  }

  const title = document.createElement("div");
  title.className = "shelf-card-title";
  title.textContent = item.kind === "text" ? item.preview : item.name;

  const meta = document.createElement("div");
  meta.className = "shelf-card-meta";
  if (item.kind === "text") {
    meta.textContent = item.copiedJustNow ? t("Copied ✓", "Kopiert ✓") : t("Click to copy", "Klick kopiert");
    card.title = item.text.slice(0, 400);
  } else {
    const type = item.isDir ? t("Folder", "Ordner") : item.ext.toUpperCase().slice(0, 6) || t("File", "Datei");
    meta.textContent = item.isCut ? t("Cut", "Ausgeschnitten") : [type, formatBytes(item.sizeBytes)].filter(Boolean).join(", ");
    card.title = item.path;
  }

  const removeBtn = document.createElement("button");
  removeBtn.type = "button";
  removeBtn.className = "shelf-card-remove";
  removeBtn.title = t("Remove from shelf (keeps the file)", "Aus der Ablage entfernen (Datei bleibt)");
  removeBtn.setAttribute("aria-label", removeBtn.title);
  removeBtn.innerHTML = ICONS.close;
  removeBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
  removeBtn.addEventListener("click", () => store.removeShelfItemsById([item.id]));

  card.append(icon, title, meta, removeBtn);

  bindNativeDragGesture(card, {
    thresholdPx: 6,
    onClick: item.kind === "text" ? () => copyTextCard(item) : undefined,
    onDragStart: () =>
      item.kind === "file"
        ? triggerFilesDragOut([item.path], [item.id])
        : triggerTextDragOut(item.text, item.id),
  });

  return card;
}

async function copyTextCard(item: TextEntry): Promise<void> {
  try {
    await invoke("clipboard_copy_text", { text: item.text });
    item.copiedJustNow = true;
    renderShelf();
    window.setTimeout(() => {
      item.copiedJustNow = false;
      renderShelf();
    }, 1400);
  } catch (err) {
    toast.show({ message: String(err), isError: true, durationMs: 2500 });
  }
}

interface DragGestureHandlers {
  thresholdPx: number;
  onClick?: () => Promise<void> | void;
  onDragStart: () => Promise<void>;
}

function bindNativeDragGesture(
  el: HTMLElement,
  handlers: DragGestureHandlers
): void {
  let startX = 0;
  let startY = 0;
  let tracking = false;

  const onMove = (ev: PointerEvent): void => {
    if (!tracking || isNativeDragRunning) return;
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    if (Math.hypot(dx, dy) >= handlers.thresholdPx) {
      cleanupListeners();
      void handlers.onDragStart();
    }
  };

  const onUp = (): void => {
    if (!tracking) return;
    cleanupListeners();
    if (handlers.onClick) {
      void handlers.onClick();
    }
  };

  const cleanupListeners = (): void => {
    tracking = false;
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", cleanupListeners);
  };

  el.addEventListener("pointerdown", (ev: PointerEvent) => {
    if (ev.button !== 0 || isNativeDragRunning) return;
    tracking = true;
    startX = ev.clientX;
    startY = ev.clientY;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", cleanupListeners);
  });
}

async function triggerFilesDragOut(
  paths: string[],
  shelfItemIds: string[]
): Promise<void> {
  if (isNativeDragRunning || paths.length === 0) return;
  isNativeDragRunning = true;
  try {
    const outcome = await invoke<string>("start_shelf_files_drag", {
      paths,
      shelfItemIds,
    });
    // If an external target (e.g. Windows Explorer on same drive) consumed a Move, remove from Shelf
    if (outcome === "moved") {
      store.removeShelfItemsById(shelfItemIds);
    }
  } catch (err) {
    toast.show({ message: String(err), isError: true, durationMs: 2600 });
  } finally {
    isNativeDragRunning = false;
  }
}

async function triggerTextDragOut(
  text: string,
  shelfItemId: string
): Promise<void> {
  if (isNativeDragRunning) return;
  isNativeDragRunning = true;
  try {
    await invoke<string>("start_shelf_text_drag", {
      text,
      shelfItemId,
    });
  } catch (err) {
    toast.show({ message: String(err), isError: true, durationMs: 2600 });
  } finally {
    isNativeDragRunning = false;
  }
}
