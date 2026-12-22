/** Platform detection + path helpers (Windows uses `\`, macOS uses `/`). */
export const isMac = /Mac/i.test(navigator.userAgent);

export const pathSep = isMac ? "/" : "\\";

/** "Alt+Space" as people read it: "⌥ Space" on macOS, "Alt + Space" on Windows. */
export function formatHotkey(combo: string): string {
  if (!isMac) return combo.replace(/\+/g, " + ");
  const symbols: Record<string, string> = {
    Cmd: "⌘", Super: "⌘", CmdOrCtrl: "⌘", Ctrl: "⌃", Control: "⌃", Alt: "⌥", Option: "⌥", Shift: "⇧",
  };
  return combo
    .split("+")
    .map((key) => symbols[key] ?? key)
    .join(" ");
}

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

export const fileManagerName = isMac ? "Finder" : "Explorer";

/** Shortens the macOS home folder to `~`, as Finder does. */
export function displayPath(path: string): string {
  return isMac ? path.replace(/^\/Users\/[^/]+(?=\/|$)/, "~") : path;
}
