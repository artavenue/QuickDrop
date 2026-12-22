/** Tile colours: each accent stored in the config maps to a glossy icon gradient. */
interface AccentTone {
  /** Icon gradient, light to deep. Also tints the tile. */
  from: string;
  to: string;
  /** Darker pair for the drag-over tile, so white text stays readable. */
  overFrom: string;
  overTo: string;
}

const TONES: Record<string, AccentTone> = {
  "#60a5fa": { from: "#6ab8ff", to: "#2f7df6", overFrom: "#1f66d6", overTo: "#174fae" },
  "#a78bfa": { from: "#b79bff", to: "#7c5cf0", overFrom: "#6a49dd", overTo: "#5133b8" },
  "#34d399": { from: "#5fe0a8", to: "#1fae74", overFrom: "#14805a", overTo: "#0d6646" },
  "#fbbf24": { from: "#ffd166", to: "#f59e0b", overFrom: "#a66300", overTo: "#8a5200" },
  "#f472b6": { from: "#ff9ccb", to: "#e64a97", overFrom: "#c92f7c", overTo: "#a32063" },
  "#38bdf8": { from: "#6fd6ff", to: "#1796dc", overFrom: "#0e74ae", overTo: "#0a5f91" },
  "#fb7185": { from: "#ff9a8f", to: "#e8445f", overFrom: "#c62f4b", overTo: "#a02039" },
  "#94a3b8": { from: "#b4c0d0", to: "#6d7d93", overFrom: "#5a697e", overTo: "#465365" },
};

export const ACCENTS = Object.keys(TONES);

/** Sets the colour variables that `.tile`, `.glossy-icon` and the swatches use. */
export function applyAccent(el: HTMLElement, accent: string): void {
  const key = accent.toLowerCase();
  const tone = TONES[key] ?? {
    from: `color-mix(in srgb, ${key} 78%, white)`,
    to: key,
    overFrom: `color-mix(in srgb, ${key} 62%, black)`,
    overTo: `color-mix(in srgb, ${key} 48%, black)`,
  };
  el.style.setProperty("--tone-from", tone.from);
  el.style.setProperty("--tone-to", tone.to);
  el.style.setProperty("--tone-over-from", tone.overFrom);
  el.style.setProperty("--tone-over-to", tone.overTo);
}
