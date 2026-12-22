import { invoke } from "@tauri-apps/api/core";
import { toast } from "./components/toast";
import { t } from "./i18n";
import { store } from "./state";
import type { AppConfig, BootstrapPayload } from "./types";

/** Saves the config through Rust and re-renders. Shows the error and returns false on failure. */
export async function saveConfig(next: AppConfig): Promise<boolean> {
  try {
    const payload = await invoke<BootstrapPayload>("save_app_config", { newConfig: next });
    store.config = payload.config;
    store.effectiveHotkey = payload.effectiveHotkey;
    store.notify();
    return true;
  } catch (err) {
    toast.show({ message: String(err), isError: true, durationMs: 3000 });
    return false;
  }
}

/** Saves a change that removes tiles or modes, and offers to bring them back. */
export async function saveConfigWithUndo(next: AppConfig, message: string): Promise<void> {
  if (!store.config) return;
  const { modes, activeModeId } = structuredClone(store.config);
  if (!(await saveConfig(next))) return;
  toast.show({
    message,
    durationMs: 6000,
    onUndo: async () => {
      if (!store.config) return;
      const restored = structuredClone(store.config);
      restored.modes = modes;
      restored.activeModeId = activeModeId;
      if (await saveConfig(restored)) {
        toast.show({ message: t("Restored", "Wiederhergestellt"), durationMs: 1600 });
      }
    },
  });
}
