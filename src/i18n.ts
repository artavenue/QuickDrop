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
  dragAllTitle: () => t("Drag out the whole stack", "Kompletten Dateistapel herausziehen"),
  dragAll: () => t("Drag stack", "Stapel ziehen"),
  shelfEmpty: () => `${t("Drop here or", "Ablegen oder")} <kbd>${modKey()}</kbd>+<kbd>V</kbd>`,
  copyTitle: () =>
    isMac
      ? t("Copy to clipboard (⌘C)", "In die Zwischenablage kopieren (⌘C)")
      : t("Copy to Windows clipboard (Ctrl+C)", "In Windows-Zwischenablage kopieren (Strg+C)"),
  copy: () => t("Copy", "Kopieren"),
  cutTitle: () => {
    const keys = isMac ? "⌘X" : t("Ctrl+X", "Strg+X");
    return t(`Cut for moving (${keys})`, `Zum Verschieben ausschneiden (${keys})`);
  },
  cut: () => t("Cut", "Ausschneiden"),
  clearTitle: () => t("Remove from the shelf only (deletes no files)", "Nur aus der Ablage entfernen (löscht keine Dateien)"),
  clear: () => t("Clear", "Leeren"),
  saveTempTitle: () => t("Save current temp tiles as a new permanent mode", "Aktuelle Temp-Kacheln als neuen dauerhaften Modus speichern"),
  saveTempAria: () => t("Save as mode", "Als Modus speichern"),
  clearModeTitle: () => t("Remove all tiles in this mode", "Alle Kacheln in diesem Modus entfernen"),
  clearModeAria: () => t("Clear mode", "Modus leeren"),
  appsTitle: () => t("Launch apps, HTML tools & scripts with one click", "Apps, HTML-Tools & Skripte per Klick starten"),
  saveTempHeading: () => t("Save temp as a new mode", "Temp als neuen Modus speichern"),
  cancel: () => t("Cancel", "Abbrechen"),
  saveTempPlaceholder: () => t("Name (e.g. AI, video project…)", "Name (z. B. AI, Video-Projekt…)"),
  save: () => t("Save", "Speichern"),
  importSingle: () => t("As one tile", "Als Kachel"),
  importSubfolders: () => t("Load all subfolders", "Alle Unterordner laden"),
  newFolderHeading: () => t("Create new folder", "Neuen Ordner erstellen"),
  newFolderPlaceholder: () => t("Folder name…", "Ordnername…"),
  newFolderMoveTitle: () => t("Create folder & move (Enter)", "Ordner erstellen & verschieben (Enter)"),
  move: () => t("Move", "Verschieben"),
  newFolderCopyTitle: () => t("Create folder & copy", "Ordner erstellen & kopieren"),
  change: () => t("Change…", "Ändern…"),
  undo: () => t("Undo", "Rückgängig"),
  settingsDone: () => t("Done", "Fertig"),
  tabTiles: () => t("Tiles", "Kacheln"),
  tabGeneral: () => t("General", "Allgemein"),
  tabTips: () => t("Tips", "Tipps"),
};

const ATTRS: [string, (el: HTMLElement, value: string) => void][] = [
  ["data-i18n", (el, v) => (el.textContent = v)],
  ["data-i18n-html", (el, v) => (el.innerHTML = v)],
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
