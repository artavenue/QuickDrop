import { convertFileSrc } from "@tauri-apps/api/core";
import { getBuiltInTileIcon, ICONS } from "./icons";
import { applyAccent } from "./palette";
import type { TileConfig } from "./types";

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Draws a tile's icon (built-in glyph on its colour, or the custom image) into `el`. */
export function fillTileIcon(
  el: HTMLElement,
  tile: Pick<TileConfig, "icon" | "accent" | "name">,
  fallback: string = ICONS.folder
): void {
  el.classList.add("glossy-icon");
  el.classList.remove("glossy-icon--image");
  applyAccent(el, tile.accent || "#60a5fa");

  const builtIn = getBuiltInTileIcon(tile.icon);
  if (builtIn || !/[\\/]/.test(tile.icon ?? "")) {
    el.innerHTML = builtIn ?? fallback;
    return;
  }

  const img = document.createElement("img");
  img.src = convertFileSrc(tile.icon);
  img.alt = "";
  img.onerror = () => {
    el.classList.remove("glossy-icon--image");
    el.innerHTML = fallback;
  };
  el.classList.add("glossy-icon--image");
  el.replaceChildren(img);
}
