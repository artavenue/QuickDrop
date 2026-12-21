import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { getFileIconForExt, ICONS } from "../icons";
import { formatBytes, store } from "../state";
import { ShelfEntry } from "../types";
import { toast } from "./toast";
import { plural, t } from "../i18n";

let isNativeDragRunning = false;

export function initShelfComponent(): void {
  document.getElementById("shelf-empty-icon")!.innerHTML = ICONS.trayDrop;
  document.querySelector(".stack-drag-icon")!.innerHTML = ICONS.stack;
  document.getElementById("icon-copy")!.innerHTML = ICONS.copy;
  document.getElementById("icon-cut")!.innerHTML = ICONS.cut;
  document.getElementById("icon-clear")!.innerHTML = ICONS.clear;

  const stackPill = document.getElementById("shelf-drag-all")!;
  bindNativeDragGesture(stackPill, {
    thresholdPx: 4,
    onDragStart: async () => {
      const fileEntries = store.shelf.filter(
        (e): e is Extract<ShelfEntry, { kind: "file" }> => e.kind === "file"
      );
      if (fileEntries.length === 0) return;
      await triggerFilesDragOut(
        fileEntries.map((f) => f.path),
        fileEntries.map((f) => f.id)
      );
    },
  });

  document.getElementById("btn-shelf-copy")!.addEventListener("click", () => {
    void copyShelfToClipboard(false);
  });
  document.getElementById("btn-shelf-cut")!.addEventListener("click", () => {
    void copyShelfToClipboard(true);
  });
  document.getElementById("btn-shelf-clear")!.addEventListener("click", () => {
    store.clearShelf();
  });

  store.subscribe(renderShelf);
  renderShelf();
}

export async function copyShelfToClipboard(isCut: boolean): Promise<void> {
  if (store.shelf.length === 0) return;

  const fileEntries = store.shelf.filter(
    (e): e is Extract<ShelfEntry, { kind: "file" }> => e.kind === "file"
  );
  const textEntries = store.shelf.filter(
    (e): e is Extract<ShelfEntry, { kind: "text" }> => e.kind === "text"
  );

  try {
    if (fileEntries.length > 0) {
      await invoke("clipboard_copy_or_cut_files", {
        paths: fileEntries.map((f) => f.path),
        isCut,
      });
      store.markFilesCutState(isCut);
      flashActionButton(
        isCut ? "btn-shelf-cut" : "btn-shelf-copy",
        isCut ? "label-cut" : "label-copy",
        isCut ? t("Cut ✓", "Ausgeschnitten ✓") : t("Copied ✓", "Kopiert ✓"),
        isCut ? t("Cut", "Ausschneiden") : t("Copy", "Kopieren")
      );
    } else if (textEntries.length > 0) {
      const combined = textEntries.map((t) => t.text).join("\n\n");
      await invoke("clipboard_copy_text", { text: combined });
      if (isCut) {
        store.removeShelfItemsById(textEntries.map((t) => t.id));
      } else {
        flashActionButton(
          "btn-shelf-copy",
          "label-copy",
          t("Copied ✓", "Kopiert ✓"),
          t("Copy", "Kopieren")
        );
      }
    }
  } catch (err) {
    toast.show({
      message: String(err),
      isError: true,
      durationMs: 2800,
    });
  }
}

function flashActionButton(
  btnId: string,
  labelId: string,
  activeText: string,
  defaultText: string
): void {
  const btn = document.getElementById(btnId);
  const label = document.getElementById(labelId);
  if (!btn || !label) return;
  btn.classList.add("is-done");
  label.textContent = activeText;
  window.setTimeout(() => {
    btn.classList.remove("is-done");
    label.textContent = defaultText;
  }, 1400);
}

export function renderShelf(): void {
  const emptyEl = document.getElementById("shelf-empty")!;
  const listEl = document.getElementById("shelf-list")!;
  const actionsEl = document.getElementById("shelf-actions")!;
  const metaBar = document.getElementById("shelf-meta-bar")!;
  const countBadge = document.getElementById("shelf-count")!;
  const dragAllPill = document.getElementById("shelf-drag-all")!;
  const dragAllLabel = document.getElementById("shelf-drag-all-label")!;

  const total = store.shelf.length;
  const fileCount = store.shelf.filter((e) => e.kind === "file").length;

  if (total === 0) {
    emptyEl.classList.remove("hidden");
    listEl.classList.add("hidden");
    actionsEl.classList.add("hidden");
    metaBar.classList.add("hidden");
    dragAllPill.classList.add("hidden");
    listEl.innerHTML = "";
    return;
  }

  emptyEl.classList.add("hidden");
  listEl.classList.remove("hidden");
  actionsEl.classList.remove("hidden");
  metaBar.classList.remove("hidden");

  countBadge.textContent =
    plural(total, "item", "items", "Element", "Elemente");

  if (fileCount >= 2) {
    dragAllLabel.textContent = t(`Drag all ${fileCount}`, `Alle ${fileCount} ziehen`);
    dragAllPill.classList.remove("hidden");
  } else {
    dragAllPill.classList.add("hidden");
  }

  listEl.innerHTML = "";
  for (const item of store.shelf) {
    listEl.appendChild(createShelfItemNode(item));
  }
}

function createShelfItemNode(item: ShelfEntry): HTMLElement {
  const row = document.createElement("div");
  row.className =
    item.kind === "text"
      ? "shelf-item shelf-item--text"
      : `shelf-item${item.isCut ? " is-cut" : ""}`;
  row.dataset.shelfId = item.id;

  const iconWrap = document.createElement("div");
  iconWrap.className = "shelf-item-icon";
  const imageExts = new Set(["PNG", "JPG", "JPEG", "WEBP", "GIF", "BMP", "ICO", "AVIF"]);
  if (item.kind === "file" && !item.isDir && imageExts.has(item.ext.toUpperCase())) {
    const thumb = document.createElement("img");
    thumb.src = convertFileSrc(item.path);
    thumb.alt = item.name;
    thumb.loading = "lazy";
    thumb.onerror = () => {
      iconWrap.innerHTML = ICONS.image;
    };
    iconWrap.appendChild(thumb);
  } else {
    iconWrap.innerHTML =
      item.kind === "text"
        ? ICONS.textSnippet
        : getFileIconForExt(item.ext, item.isDir);
  }

  const content = document.createElement("div");
  content.className = "shelf-item-content";

  const title = document.createElement("div");
  title.className = "shelf-item-title";
  title.textContent = item.kind === "text" ? item.preview : item.name;
  title.title = item.kind === "text" ? item.text.slice(0, 400) : item.path;

  const meta = document.createElement("div");
  meta.className = "shelf-item-meta";

  if (item.kind === "text") {
    const tag = document.createElement("span");
    tag.className = "meta-tag";
    tag.textContent = "TEXT";
    meta.appendChild(tag);

    const lenSpan = document.createElement("span");
    lenSpan.textContent = plural(item.charCount, "character", "characters", "Zeichen", "Zeichen");
    meta.appendChild(lenSpan);

    const hintSpan = document.createElement("span");
    if (item.copiedJustNow) {
      hintSpan.className = "copy-feedback-tag";
      hintSpan.textContent = t("· Copied ✓", "· Kopiert ✓");
    } else {
      hintSpan.textContent = t("· Click to copy", "· Klick kopiert");
    }
    meta.appendChild(hintSpan);
  } else {
    const tag = document.createElement("span");
    tag.className = "meta-tag";
    tag.textContent = item.isDir ? t("FOLDER", "ORDNER") : item.ext.slice(0, 6);
    meta.appendChild(tag);

    const sizeLabel = formatBytes(item.sizeBytes);
    if (sizeLabel) {
      const sizeSpan = document.createElement("span");
      sizeSpan.textContent = sizeLabel;
      meta.appendChild(sizeSpan);
    }
    if (item.isCut) {
      const cutSpan = document.createElement("span");
      cutSpan.textContent = t("· Cut", "· Ausgeschnitten");
      meta.appendChild(cutSpan);
    }
  }

  content.append(title, meta);

  const removeBtn = document.createElement("button");
  removeBtn.type = "button";
  removeBtn.className = "shelf-item-remove";
  removeBtn.title = t("Remove from shelf", "Aus Ablage entfernen");
  removeBtn.innerHTML = ICONS.close;
  removeBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
  removeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    store.removeShelfItemsById([item.id]);
  });

  row.append(iconWrap, content, removeBtn);

  bindNativeDragGesture(row, {
    thresholdPx: 6,
    onClick: async () => {
      if (item.kind === "text") {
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
    },
    onDragStart: async () => {
      if (item.kind === "file") {
        await triggerFilesDragOut([item.path], [item.id]);
      } else {
        await triggerTextDragOut(item.text, item.id);
      }
    },
  });

  return row;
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
