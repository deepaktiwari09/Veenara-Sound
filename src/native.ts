import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { create } from "zustand";

export interface Project {
  name: string;
  notes: string;
  updated: number;
}
interface Snapshot {
  workspace: string;
  projects: Project[];
  theme: "light" | "dark";
  compact: boolean;
  moss: string | null;
  managed: boolean;
  storage: {
    root: string;
    owned: boolean;
    complete: boolean;
    bytes: number;
    free: number | null;
  };
  drama: string | null;
  drama_runtime: string | null;
  seed_model: string | null;
  tools_runtime: string | null;
  asr_root: string | null;
  asr_runtime: string | null;
  translation_root: string | null;
}
export interface Hardware {
  cpu: string;
  gpu: string;
  drivers: string[];
  capabilities: string[];
  ram: number;
  free: number;
  disk: number | null;
  ffmpeg: boolean;
}
export const pickFolder = () => open({ directory: true, multiple: false });
export const pickModel = () =>
  open({
    filters: [{ name: "GGUF weights", extensions: ["gguf"] }],
    multiple: false,
  });
export const hardware = () => invoke<Hardware>("hardware");
export const preference = (
  key: "theme" | "workspace" | "compact",
  value: string,
) => invoke<void>("preference", { key, value });
export const saveProject = (
  workspace: string,
  name: string,
  notes: string | null,
) => invoke<void>("save_project", { workspace, name, notes });
export const setupMoss = (path: string | null) =>
  invoke<void>("setup_moss", { path });
export const connectDrama = (model: string, runtime: string) =>
  invoke<void>("connect_drama", { model, runtime });
export const pause = () => invoke<void>("pause");
export type Candidate = { model: "moss" | "drama"; path: string };
export const discover = (folder: string) =>
  invoke<Candidate[]>("discover", { folder });
export const setStorage = (folder: string) =>
  invoke<void>("set_storage", { folder });
export const manage = (action: "verify" | "test" | "remove" | "updates") =>
  invoke<string>("manage", { action });
export const disconnect = (model: "moss" | "drama") =>
  invoke<void>("disconnect", { model });

type Store = {
  data?: Snapshot;
  error: string;
  busy: string;
  progress: number;
  run: (job?: () => Promise<unknown>, busy?: string) => Promise<boolean>;
};
export const useStudio = create<Store>((set, get) => ({
  error: "",
  busy: "",
  progress: 0,
  async run(job, busy = "") {
    if (busy && get().busy) return false;
    set({ error: "", ...(busy ? { busy, progress: 0 } : {}) });
    try {
      await job?.();
      set({ data: await invoke<Snapshot>("snapshot") });
      return true;
    } catch (e) {
      if (busy) {
        const data = await invoke<Snapshot>("snapshot").catch(() => undefined);
        if (data) set({ data });
      }
      set({ error: String(e) });
      return false;
    } finally {
      if (busy) set({ busy: "" });
    }
  },
}));
