import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";

export interface Recipe {
  prompt: string;
  negative_prompt: string;
  seconds: number;
  steps: number;
  cfg_scale: number;
  seed: number;
  category: string;
}
export interface Take {
  id: number;
  settings: Recipe;
  tags: string;
  created: number;
  favorite: boolean;
}
export interface Edits {
  fade_in: number;
  fade_out: number;
  crossfade: number;
}
export const preview = (id: number, fx: Edits) =>
  invoke<ArrayBuffer>("preview", { id, fx });
export const saveAudio = (id: number, fx: Edits, mp3: boolean) =>
  invoke<string | null>("export_audio", { id, fx, mp3 });
export const annotate = (
  id: number,
  patch: Partial<Pick<Take, "favorite" | "tags">>,
) => invoke<void>("annotate", { id, ...patch });
export const library = () => invoke<Take[]>("library");

interface Job {
  key: string;
  settings: Recipe;
  tags: string;
}
interface Queue {
  jobs: Job[];
  last: number | null;
  failed: { job: Job; message: string }[];
  canceling: boolean;
  enqueue: (settings: Recipe[], tags: string) => void;
  cancel: (key: string) => Promise<void>;
}
export const useQueue = create<Queue>((set, get) => ({
  jobs: [],
  last: null,
  failed: [],
  canceling: false,
  enqueue(recipes, tags) {
    const start = !get().jobs.length;
    const batch = recipes.map((settings) => ({
      settings,
      tags,
      key: crypto.randomUUID(),
    }));
    set((s) => ({ jobs: [...s.jobs, ...batch] }));
    if (start) void drain();
  },
  async cancel(key) {
    if (get().jobs[0]?.key !== key) {
      set((s) => ({ jobs: s.jobs.filter((j) => j.key !== key) }));
      return;
    }
    set({ canceling: true });
    try {
      await invoke("cancel_generation");
    } catch (e) {
      set({ canceling: false });
      throw e;
    }
  },
}));
// Run outside the page component so changing routes cannot start a second worker.
async function drain() {
  const { getState, setState } = useQueue;
  while (getState().jobs.length) {
    const job = getState().jobs[0];
    try {
      const last = await invoke<number>("generate", {
        settings: job.settings,
        tags: job.tags,
      });
      setState({ last });
    } catch (e) {
      if (!getState().canceling)
        setState((s) => ({
          failed: [...s.failed, { job, message: String(e) }],
        }));
    } finally {
      setState((s) => ({ jobs: s.jobs.slice(1), canceling: false }));
    }
  }
}
