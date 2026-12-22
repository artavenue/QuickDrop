import { applyStaticTexts, setLang } from "./i18n";
import { setAppearance } from "./theme";
import { AppConfig, InspectedFileItem, ShelfEntry, TileMode } from "./types";

type Listener = () => void;

class QuickDropStore {
  config: AppConfig | null = null;
  effectiveHotkey = "Alt+Space";
  pinned = false;
  activeView: "main" | "settings" | "intro" = "main";
  shelf: ShelfEntry[] = [];

  private listeners = new Set<Listener>();

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  notify(): void {
    // Keep the UI language in sync with the config before any component re-renders
    if (setLang(this.config?.settings.language)) {
      applyStaticTexts();
    }
    setAppearance(this.config?.settings.appearance);
    for (const fn of this.listeners) {
      fn();
    }
  }

  getActiveMode(): TileMode | null {
    if (!this.config || this.config.modes.length === 0) return null;
    return (
      this.config.modes.find((m) => m.id === this.config!.activeModeId) ??
      this.config.modes[0]
    );
  }

  addFilesToShelf(items: InspectedFileItem[]): number {
    let added = 0;
    const existingPaths = new Set(
      this.shelf
        .filter((e): e is Extract<ShelfEntry, { kind: "file" }> => e.kind === "file")
        .map((e) => e.path.toLowerCase())
    );

    for (const item of items) {
      const key = item.path.toLowerCase();
      if (existingPaths.has(key)) continue;
      existingPaths.add(key);
      this.shelf.unshift({
        id: crypto.randomUUID(),
        kind: "file",
        path: item.path,
        name: item.name,
        ext: item.ext,
        isDir: item.isDir,
        sizeBytes: item.sizeBytes,
      });
      added++;
    }

    if (added > 0) {
      this.notify();
    }
    return added;
  }

  addTextToShelf(rawText: string): boolean {
    const trimmed = rawText.trim();
    if (!trimmed) return false;

    // Avoid duplicating identical consecutive snippet
    const top = this.shelf[0];
    if (top && top.kind === "text" && top.text === rawText) {
      return false;
    }

    const compactWords = trimmed.replace(/\s+/g, " ");
    const preview =
      compactWords.length > 78 ? `${compactWords.slice(0, 78)}…` : compactWords;

    this.shelf.unshift({
      id: crypto.randomUUID(),
      kind: "text",
      text: rawText,
      preview,
      charCount: [...rawText].length,
    });
    this.notify();
    return true;
  }

  removeShelfItemsById(ids: string[]): void {
    if (!ids.length) return;
    const idSet = new Set(ids);
    const next = this.shelf.filter((item) => !idSet.has(item.id));
    if (next.length !== this.shelf.length) {
      this.shelf = next;
      this.notify();
    }
  }

  markFilesCutState(isCut: boolean): void {
    for (const entry of this.shelf) {
      if (entry.kind === "file") {
        entry.isCut = isCut;
      }
    }
    this.notify();
  }

  clearShelf(): void {
    if (this.shelf.length === 0) return;
    this.shelf = [];
    this.notify();
  }
}

export const store = new QuickDropStore();

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb < 10 ? 1 : 0)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}
