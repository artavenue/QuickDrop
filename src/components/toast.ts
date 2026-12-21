import { ICONS } from "../icons";

interface ToastOptions {
  message: string;
  canUndo?: boolean;
  isError?: boolean;
  durationMs?: number;
  onUndo?: () => Promise<void> | void;
  onExpire?: () => void;
}

class ToastController {
  private container!: HTMLElement;
  private card!: HTMLElement;
  private iconEl!: HTMLElement;
  private msgEl!: HTMLElement;
  private undoBtn!: HTMLButtonElement;
  private progressEl!: HTMLElement;

  private rafId: number | null = null;
  private remainingMs = 0;
  private totalMs = 3200;
  private lastTick = 0;
  private paused = false;
  private currentUndo?: () => Promise<void> | void;
  private currentExpire?: () => void;

  init(): void {
    this.container = document.getElementById("toast-container")!;
    this.card = this.container.querySelector(".toast-card")!;
    this.iconEl = document.getElementById("toast-icon")!;
    this.msgEl = document.getElementById("toast-message")!;
    this.undoBtn = document.getElementById("btn-toast-undo") as HTMLButtonElement;
    this.progressEl = document.getElementById("toast-progress-bar")!;

    this.container.addEventListener("pointerenter", () => {
      this.paused = true;
    });
    this.container.addEventListener("pointerleave", () => {
      this.paused = false;
      this.lastTick = performance.now();
    });

    this.undoBtn.addEventListener("click", async () => {
      const fn = this.currentUndo;
      this.cancelTimer();
      this.currentExpire = undefined;
      if (fn) {
        await fn();
      }
    });
  }

  show(opts: ToastOptions): void {
    this.cancelTimer();

    this.msgEl.textContent = opts.message;
    this.card.classList.toggle("is-error", Boolean(opts.isError));
    this.iconEl.innerHTML = opts.isError ? ICONS.alert : ICONS.check;

    this.currentUndo = opts.onUndo;
    this.currentExpire = opts.onExpire;

    if (opts.canUndo && opts.onUndo) {
      this.undoBtn.classList.remove("hidden");
    } else {
      this.undoBtn.classList.add("hidden");
    }

    this.totalMs = opts.durationMs ?? 3300;
    this.remainingMs = this.totalMs;
    this.paused = false;
    this.progressEl.style.transform = "scaleX(1)";

    this.container.classList.remove("hidden", "anim-in");
    // Force reflow so consecutive toasts re-animate cleanly
    void this.container.offsetWidth;
    this.container.classList.add("anim-in");

    this.lastTick = performance.now();
    this.tick();
  }

  hide(): void {
    this.cancelTimer();
    this.currentUndo = undefined;
    this.currentExpire = undefined;
    this.container.classList.add("hidden");
  }

  private cancelTimer(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private tick = (): void => {
    const now = performance.now();
    if (!this.paused) {
      const dt = now - this.lastTick;
      this.remainingMs = Math.max(0, this.remainingMs - dt);
      const ratio = this.totalMs > 0 ? this.remainingMs / this.totalMs : 0;
      this.progressEl.style.transform = `scaleX(${ratio.toFixed(4)})`;

      if (this.remainingMs <= 0) {
        const expireCb = this.currentExpire;
        this.hide();
        if (expireCb) {
          expireCb();
        }
        return;
      }
    }
    this.lastTick = now;
    this.rafId = requestAnimationFrame(this.tick);
  };
}

export const toast = new ToastController();
