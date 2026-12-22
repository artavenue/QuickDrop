import { modKey, t } from "./i18n";
import { fileManagerName, isMac } from "./platform";
import { store } from "./state";
import { toast } from "./components/toast";
import type { TileAction } from "./types";

let rotation = 0;
let dragTip: string | null = null;

/** General tips for the start screen; the next one shows each time the window opens. */
function startTips(): string[] {
  const s = store.config?.settings;
  const tips = [
    t(`Right-click a tile to open its folder in ${fileManagerName}`, `Rechtsklick auf eine Kachel öffnet den Ordner im ${fileManagerName}`),
    t("Pin the window at the top right to keep it open while sorting", "Oben rechts angepinnt bleibt das Fenster beim Sortieren offen"),
    t(`${modKey()} Z undoes the last drop`, `${modKey()} Z macht das letzte Ablegen rückgängig`),
    t("Drop a text on a tile to save it as a file", "Text auf einer Kachel wird als Datei gespeichert"),
  ];
  if (s?.shakeEnabled) {
    tips.unshift(
      t(`Shake files in ${fileManagerName} and QuickDrop opens at the cursor`, `Dateien im ${fileManagerName} schütteln öffnet QuickDrop am Cursor`)
    );
  }
  return tips;
}

function idleTip(): string {
  if (store.activeView === "settings") return "";
  if (store.activeView === "intro") {
    return t("Try it now: grab a file and shake the mouse", "Probier es gleich: Datei greifen und Maus schütteln");
  }
  const mode = store.getActiveMode();
  if (store.shelf.some((e) => e.kind === "file")) {
    return isMac && rotation % 2 === 1
      ? t("Move here puts the files into the folder open in Finder", "„Hierher“ nutzt den Ordner, der im Finder offen ist")
      : t("Drag the files onto a folder, or out into any other app", "Zieh die Dateien auf einen Ordner oder in eine andere App");
  }
  if (store.shelf.length > 0) {
    return t("Click a text to copy it, or drag it onto a folder", "Klick kopiert den Text, auf einem Ordner wird er zur Datei");
  }
  if (mode?.kind === "apps") {
    return t("Click a tile to start an app, an HTML tool or a script", "Klick auf eine Kachel startet App, HTML-Tool oder Skript");
  }
  if (mode && mode.tiles.length === 0) {
    return t("Drop one folder to use its subfolders as tiles", "Ein einzelner Ordner kann seine Unterordner als Kacheln laden");
  }
  const tips = startTips();
  return tips[rotation % tips.length];
}

export function refreshTip(): void {
  toast.setTip(dragTip ?? idleTip());
}

export function nextTip(): void {
  rotation++;
  refreshTip();
}

/** Explains what happens on release while something is dragged over a tile. */
export function setDragTip(target: TileAction | "text" | "new-folder" | "shelf" | null): void {
  dragTip =
    target === "move"
      ? t("Let go to move. You can still switch to copy afterwards.", "Loslassen verschiebt. Danach kannst du noch auf Kopieren wechseln.")
      : target === "copy"
        ? t("Let go to copy. You can still switch to move afterwards.", "Loslassen kopiert. Danach kannst du noch auf Verschieben wechseln.")
        : target === "text"
          ? t("Let go to save the text as a file", "Loslassen speichert den Text als Datei")
          : target === "new-folder"
            ? t("Files get a new folder, folders become tiles", "Dateien bekommen einen neuen Ordner, Ordner werden Kacheln")
            : target === "shelf"
              ? t("Let go to park it here. Nothing is moved yet.", "Loslassen legt es hier ab. Es wird noch nichts verschoben.")
              : null;
  refreshTip();
}
