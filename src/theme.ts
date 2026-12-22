import type { Appearance } from "./types";

const systemLight = window.matchMedia("(prefers-color-scheme: light)");
let current: Appearance = "auto";

function apply(): void {
  const light = current === "light" || (current === "auto" && systemLight.matches);
  document.documentElement.dataset.theme = light ? "light" : "dark";
}

systemLight.addEventListener("change", apply);

/** Sets the UI to light or dark; "auto" follows the system, also while running. */
export function setAppearance(appearance: Appearance | undefined): void {
  current = appearance ?? "auto";
  apply();
}
