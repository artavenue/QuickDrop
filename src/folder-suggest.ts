import { TileConfig } from "./types";

const FALLBACK_ACCENTS = [
  "#60a5fa",
  "#a78bfa",
  "#34d399",
  "#fbbf24",
  "#f472b6",
  "#38bdf8",
  "#fb7185",
  "#94a3b8",
];

export function suggestTileMetadataFromPath(fullPath: string): {
  title: string;
  icon?: string;
  accent?: string;
} {
  const leaf = fullPath.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "";
  const title = leaf
    .replace(/([a-zäöüß])([A-ZÄÖÜ])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");

  const lower = leaf.toLowerCase();

  const rules: Array<{ re: RegExp; icon: string; accent: string }> = [
    {
      re: /bild|foto|photo|pic|image|img|screen|shot|wallpaper|meme|design|grafik|art|asset|gallery|galerie|icon|logo|thumb/,
      icon: "image",
      accent: "#60a5fa",
    },
    {
      re: /rechnung|steuer|beleg|invoice|receipt|bill|tax|account|finanz|finance|bank|konto|quittung|vertrag|contract|buchhalt/,
      icon: "receipt",
      accent: "#fbbf24",
    },
    {
      re: /code|projekt|project|dev|src|repo|git|app|web|script|programm|work|workspace|arbeit|build|tool/,
      icon: "code",
      accent: "#a78bfa",
    },
    {
      re: /prompt|notiz|note|idee|idea|ai|ki|gpt|claude|gemini|wiki|text|doc|doku|draft|snippet|writing|markdown|journal/,
      icon: "sparkles",
      accent: "#34d399",
    },
    {
      re: /video|clip|film|movie|footage|render|stream|record|aufnahme|media|youtube|short|reel|cut|edit|audio|music|musik/,
      icon: "film",
      accent: "#fb7185",
    },
    {
      re: /archiv|archive|backup|vault|sicherung|alt|old|zip|export|legacy/,
      icon: "archive",
      accent: "#f472b6",
    },
    {
      re: /download|inbox|eingang|temp|tmp|unsort|triage|staging|spaeter|später|later|drop|misc|stuff|random|sonstig/,
      icon: "inbox",
      accent: "#38bdf8",
    },
  ];

  const matched = rules.find((r) => r.re.test(lower));
  return {
    title,
    icon: matched?.icon,
    accent: matched?.accent,
  };
}

export function createTileFromFolderPath(
  folderPath: string,
  indexHint: number
): TileConfig {
  const suggestion = suggestTileMetadataFromPath(folderPath);
  const leaf = folderPath.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "Ordner";
  return {
    id: `tile-${crypto.randomUUID().slice(0, 8)}`,
    name: suggestion.title || leaf,
    targetPath: folderPath,
    icon: suggestion.icon || "folder",
    accent:
      suggestion.accent ||
      FALLBACK_ACCENTS[indexHint % FALLBACK_ACCENTS.length],
    action: "move",
    conflictMode: "auto_rename",
    dateSubfolder: false,
    textFormat: "md",
  };
}

export function createAppTileFromFilePath(
  filePath: string,
  indexHint: number
): TileConfig {
  const leaf = filePath.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "App";
  const dotIdx = leaf.lastIndexOf(".");
  const rawStem = dotIdx > 0 ? leaf.slice(0, dotIdx) : leaf;
  const ext = dotIdx > 0 ? leaf.slice(dotIdx + 1).toLowerCase() : "";

  const cleanTitle = rawStem
    .replace(/([a-zäöüß])([A-ZÄÖÜ])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");

  let icon = "rocket";
  let accent = FALLBACK_ACCENTS[indexHint % FALLBACK_ACCENTS.length];

  if (["html", "htm", "url", "svg"].includes(ext)) {
    icon = "globe";
    accent = "#38bdf8";
  } else if (["bat", "cmd", "ps1", "py", "sh", "command", "vbs", "js", "ts"].includes(ext)) {
    icon = "terminal";
    accent = "#34d399";
  } else if (["exe", "lnk", "msi", "appref-ms", "app"].includes(ext)) {
    icon = "rocket";
    accent = "#a78bfa";
  } else {
    icon = "file";
    accent = "#60a5fa";
  }

  return {
    id: `app-${crypto.randomUUID().slice(0, 8)}`,
    name: cleanTitle || rawStem || leaf,
    targetPath: filePath,
    icon,
    accent,
    action: "move",
    conflictMode: "auto_rename",
    dateSubfolder: false,
    textFormat: "md",
  };
}
