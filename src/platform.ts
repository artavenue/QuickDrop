/** Platform detection + path helpers (Windows uses `\`, macOS uses `/`). */
export const isMac = /Mac/i.test(navigator.userAgent);

export const pathSep = isMac ? "/" : "\\";

/** Joins a base directory and a child name with the native separator. */
export function joinPath(base: string, name: string): string {
  return `${base.replace(/[\\/]+$/, "")}${pathSep}${name}`;
}

/** Splits a path into its non-empty segments (accepts `/` and `\`). */
export function splitPath(fullPath: string): string[] {
  return fullPath.split(/[\\/]/).filter(Boolean);
}

/** macOS `.app` bundles are folders on disk but count as apps. */
export function isAppBundle(path: string): boolean {
  return isMac && /\.app[\\/]*$/i.test(path);
}

/** Primary shortcut modifier label: ⌘ on macOS, Strg on Windows. */
export const modKey = isMac ? "⌘" : "Strg";
export const fileManagerName = isMac ? "Finder" : "Explorer";
