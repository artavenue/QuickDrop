import { t } from "../i18n";
import { ICONS } from "../icons";
import type { TileAction } from "../types";

interface ToastOptions {
  message: string;
  isError?: boolean;
  /** Neutral icon for "still working" messages. */
  isPending?: boolean;
  durationMs?: number;
  onUndo?: () => Promise<void> | void;
  /** Offers "Copy instead" / "Move instead" for a finished file drop. */
  switchTo?: TileAction;
  onSwitch?: () => Promise<void> | void;
  onExpire?: () => void;
}

/**
 * The bar at the bottom of the window. Results show here for a few seconds; in between
 * it shows a tip, so nothing ever covers the tiles.
 */
class StatusBar {
  private bar!: HTMLElement;
  private iconEl!: HTMLElement;
  private msgEl!: HTMLElement;
  private undoBtn!: HTMLButtonElement;
  private switchBtn!: HTMLButtonElement;
  private progressEl!: HTMLElement;

  private rafId: number | null = null;
  private remainingMs = 0;
  private totalMs = 0;
  private lastTick = 0;
  private paused = false;
  private active: ToastOptions | null = null;
  private tip = "";

  init(): void {
    this.bar = document.getElementById("status-bar")!;
    this.iconEl = document.getElementById("status-icon")!;
    this.msgEl = document.getElementById("status-message")!;
    this.undoBtn = document.getElementById("btn-status-undo") as HTMLButtonElement;
    this.switchBtn = document.getElementById("btn-status-switch") as HTMLButtonElement;
    this.progressEl = document.getElementById("status-progress")!;

    this.bar.addEventListener("pointerenter", () => {
      this.paused = true;
    });
    this.bar.addEventListener("pointerleave", () => {
      this.paused = false;
      this.lastTick = performance.now();
    });
    this.undoBtn.addEventListener("click", () => this.run(this.active?.onUndo));
    this.switchBtn.addEventListener("click", () => this.run(this.active?.onSwitch));
    this.renderTip();
  }

  show(opts: ToastOptions): void {
    this.stopTimer();
    this.active = opts;

    this.bar.classList.remove("is-tip", "is-empty");
    this.bar.classList.toggle("is-error", Boolean(opts.isError));
    this.bar.classList.toggle("is-pending", Boolean(opts.isPending));
    this.iconEl.innerHTML = opts.isError ? ICONS.alert : opts.isPending ? ICONS.sparkles : ICONS.check;
    this.msgEl.textContent = opts.message;
    this.msgEl.title = opts.message;

    this.undoBtn.classList.toggle("hidden", !opts.onUndo);
    this.switchBtn.classList.toggle("hidden", !opts.onSwitch);
    this.switchBtn.textContent =
      opts.switchTo === "move"
        ? t("Move instead", "Doch verschieben")
        : t("Copy instead", "Doch kopieren");

    this.bar.classList.remove("anim-in");
    void this.bar.offsetWidth; // restart the animation for consecutive messages
    this.bar.classList.add("anim-in");

    this.totalMs = opts.durationMs ?? 3300;
    this.remainingMs = this.totalMs;
    this.paused = this.bar.matches(":hover");
    this.progressEl.classList.toggle("hidden", !opts.onUndo);
    this.lastTick = performance.now();
    this.tick();
  }

  hide(): void {
    this.stopTimer();
    this.active = null;
    this.renderTip();
  }

  /** Text for the idle state. An empty tip hides the bar until the next message. */
  setTip(tip: string): void {
    if (tip === this.tip) return;
    this.tip = tip;
    if (!this.active) this.renderTip();
  }

  canUndo(): boolean {
    return Boolean(this.active?.onUndo);
  }

  undo(): void {
    this.run(this.active?.onUndo);
  }

  private run(fn: (() => Promise<void> | void) | undefined): void {
    if (!fn) return;
    this.hide(); // also drops onExpire: the window stays open after a decision
    void fn();
  }

  private renderTip(): void {
    this.bar.classList.remove("is-error", "is-pending", "anim-in");
    this.bar.classList.add("is-tip");
    this.bar.classList.toggle("is-empty", !this.tip);
    this.iconEl.innerHTML = ICONS.sparkles;
    this.msgEl.textContent = this.tip;
    this.msgEl.title = this.tip;
    this.undoBtn.classList.add("hidden");
    this.switchBtn.classList.add("hidden");
    this.progressEl.classList.add("hidden");
  }

  private stopTimer(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.rafId = null;
  }

  private tick = (): void => {
    const now = performance.now();
    if (!this.paused) {
      this.remainingMs = Math.max(0, this.remainingMs - (now - this.lastTick));
      this.progressEl.style.transform = `scaleX(${(this.remainingMs / this.totalMs).toFixed(4)})`;
      if (this.remainingMs <= 0) {
        const onExpire = this.active?.onExpire;
        this.hide();
        onExpire?.();
        return;
      }
    }
    this.lastTick = now;
    this.rafId = requestAnimationFrame(this.tick);
  };
}

export const toast = new StatusBar();
