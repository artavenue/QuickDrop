/**
 * Tiny UI translation layer: English (default) and German.
 *
 * Dynamic strings are written inline as `t("English", "Deutsch")`.
 * Static markup in index.html uses `data-i18n*` attributes whose keys are
 * resolved against `STATIC` below and re-applied whenever the language changes.
 */
import { isMac } from "./platform";

export type Lang = "en" | "de";

let current: Lang = "en";

export function getLang(): Lang {
  return current;
}

export function setLang(lang: string | undefined | null): boolean {
  const next: Lang = lang === "de" ? "de" : "en";
  const changed = next !== current;
  current = next;
  document.documentElement.lang = next;
  return changed;
}

/** Picks the string for the active language. */
export function t(en: string, de: string): string {
  return current === "de" ? de : en;
}

/** Locale for number formatting. */
export function locale(): string {
  return current === "de" ? "de-DE" : "en-US";
}

/** Primary shortcut modifier label: ⌘ on macOS, Ctrl/Strg on Windows. */
export function modKey(): string {
  return isMac ? "⌘" : t("Ctrl", "Strg");
}

/** "1 item" / "3 items" style pluralisation. */
export function plural(n: number, enOne: string, enMany: string, deOne: string, deMany: string): string {
  const word = n === 1 ? t(enOne, deOne) : t(enMany, deMany);
  return `${n.toLocaleString(locale())} ${word}`;
}

const STATIC: Record<string, () => string> = {
  pinTitle: () => t("Pin window (keep it open)", "Fenster anpinnen (dauerhaft offen halten)"),
  pinAria: () => t("Pin window", "Fenster anpinnen"),
  settings: () => t("Settings", "Einstellungen"),
  closeTitle: () => t("Hide window (Esc)", "Fenster ausblenden (Esc)"),
  closeAria: () => t("Hide window", "Fenster ausblenden"),
  dragAllTitle: () => t("Hold and drag all files at once, onto a tile or into another app", "Halten und alle Dateien zusammen ziehen, auf eine Kachel oder in eine andere App"),
  dragAll: () => t("Drag all", "Alle ziehen"),
  shelfEmpty: () => t("Drop files or text here", "Dateien oder Text hier ablegen"),
  shelfEmptySub: () =>
    t(`or paste with ${modKey()} V. Nothing is moved yet.`, `oder mit ${modKey()} V einfügen. Es wird noch nichts verschoben.`),
  copyTitle: () =>
    isMac
      ? t("Copy to clipboard (⌘C)", "In die Zwischenablage kopieren (⌘C)")
      : t("Copy to Windows clipboard (Ctrl+C)", "In Windows-Zwischenablage kopieren (Strg+C)"),
  copy: () => t("Copy", "Kopieren"),
  // Finder cannot paste files as a move, so macOS gets a button that moves them directly
  cutTitle: () =>
    isMac
      ? t("Move the files into the folder that is open in the front Finder window", "Dateien in den Ordner verschieben, der im vordersten Finder-Fenster offen ist")
      : t("Cut for moving (Ctrl+X)", "Zum Verschieben ausschneiden (Strg+X)"),
  cut: () => (isMac ? t("Move here", "Hierher") : t("Cut", "Ausschneiden")),
  clearTitle: () => t("Remove from the shelf only (deletes no files)", "Nur aus der Ablage entfernen (löscht keine Dateien)"),
  clear: () => t("Clear", "Leeren"),
  saveTempTitle: () => t("Save current temp tiles as a new permanent mode", "Aktuelle Temp-Kacheln als neuen dauerhaften Modus speichern"),
  saveTempAria: () => t("Save as mode", "Als Modus speichern"),
  clearModeTitle: () => t("Remove all tiles in this mode", "Alle Kacheln in diesem Modus entfernen"),
  clearModeAria: () => t("Clear mode", "Modus leeren"),
  appsTitle: () => t("Launch apps, HTML tools & scripts with one click", "Apps, HTML-Tools & Skripte per Klick starten"),
  saveTempSub: () => t("The tiles stay, Temp becomes empty again.", "Die Kacheln bleiben, Temp ist danach wieder leer."),
  saveTempHeading: () => t("Save temp as a new mode", "Temp als neuen Modus speichern"),
  cancel: () => t("Cancel", "Abbrechen"),
  saveTempPlaceholder: () => t("Name (e.g. AI, video project…)", "Name (z. B. AI, Video-Projekt…)"),
  save: () => t("Save", "Speichern"),
  importSub: () => t("Add the folder itself or one tile per subfolder.", "Den Ordner selbst oder eine Kachel je Unterordner."),
  importSingle: () => t("As one tile", "Als eine Kachel"),
  importSubfolders: () => t("All subfolders", "Alle Unterordner"),
  newFolderSub: () => t("The folder is created and the files go straight in.", "Die Dateien landen direkt im neuen Ordner."),
  saveIn: () => t("Save in", "Speichern in"),
  copyFiles: () => t("Copy files", "Kopieren"),
  moveFiles: () => t("Move files", "Verschieben"),
  newFolderPlaceholder: () => t("Folder name…", "Ordnername…"),
  newFolderMoveTitle: () => t("Create folder & move (Enter)", "Ordner erstellen & verschieben (Enter)"),
  newFolderCopyTitle: () => t("Create folder & copy", "Ordner erstellen & kopieren"),
  undo: () => t("Undo", "Rückgängig"),
  settingsDone: () => t("Done", "Fertig"),
  newTile: () => t("New tile", "Neue Kachel"),
  tabTiles: () => t("Tiles", "Kacheln"),
  tabGeneral: () => t("General", "Allgemein"),
};

const ATTRS: [string, (el: HTMLElement, value: string) => void][] = [
  ["data-i18n", (el, v) => (el.textContent = v)],
  ["data-i18n-title", (el, v) => (el.title = v)],
  ["data-i18n-aria", (el, v) => el.setAttribute("aria-label", v)],
  ["data-i18n-placeholder", (el, v) => ((el as HTMLInputElement).placeholder = v)],
];

/** Re-applies all `data-i18n*` texts in the static markup. */
export function applyStaticTexts(root: ParentNode = document): void {
  for (const [attr, apply] of ATTRS) {
    root.querySelectorAll<HTMLElement>(`[${attr}]`).forEach((el) => {
      const key = el.getAttribute(attr)!;
      const fn = STATIC[key];
      if (fn) apply(el, fn());
    });
  }
}
