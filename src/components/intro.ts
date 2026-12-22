import { t } from "../i18n";
import { ICONS } from "../icons";
import { DROP_LARGE } from "../logo";
import { applyAccent } from "../palette";
import { fileManagerName } from "../platform";

/** First start: three steps that explain the app. */
export function renderIntro(onSkip: () => void, onSetup: () => void): void {
  const root = document.getElementById("view-intro")!;
  const steps = [
    {
      accent: "#60a5fa",
      icon: ICONS.fileGeneric,
      title: t("1. Shake", "1. Schütteln"),
      text: t(
        `Grab files in ${fileManagerName} and shake the mouse. The window opens at the cursor.`,
        `Dateien im ${fileManagerName} greifen und die Maus schütteln. Das Fenster öffnet sich am Cursor.`
      ),
    },
    {
      accent: "#a78bfa",
      icon: ICONS.trayDrop,
      title: t("2. Drop", "2. Ablegen"),
      text: t(
        "Let go on a folder tile, or park files on the shelf for later.",
        "Auf einer Ordner-Kachel loslassen oder oben für später parken."
      ),
    },
    {
      accent: "#34d399",
      icon: ICONS.undo,
      title: t("3. Undo", "3. Rückgängig"),
      text: t(
        "Changed your mind? Undo or switch to copy in the bar at the bottom.",
        "Doch anders? Unten rückgängig machen oder auf Kopieren wechseln."
      ),
    },
  ];

  root.innerHTML = `
    <div class="intro-logo">${DROP_LARGE}</div>
    <h1 class="intro-title">${t("Sort files in one move", "Dateien mit einem Griff sortieren")}</h1>
    <p class="intro-sub">${t("Three steps, then you know QuickDrop.", "Drei Schritte, dann kennst du QuickDrop.")}</p>
    <div class="intro-steps">
      ${steps
        .map(
          (s) => `<div class="intro-step">
            <div class="intro-art">${s.icon}</div>
            <div class="intro-step-title">${s.title}</div>
            <div class="intro-step-text">${s.text}</div>
          </div>`
        )
        .join("")}
    </div>
    <div class="intro-buttons">
      <button id="intro-skip" type="button" class="btn">${t("Skip", "Überspringen")}</button>
      <button id="intro-setup" type="button" class="btn btn--primary">${t("Set up my folders", "Meine Ordner einrichten")}</button>
    </div>
  `;

  root.querySelectorAll<HTMLElement>(".intro-art").forEach((el, i) => applyAccent(el, steps[i].accent));
  root.querySelector("#intro-skip")!.addEventListener("click", onSkip);
  root.querySelector("#intro-setup")!.addEventListener("click", onSetup);
}
