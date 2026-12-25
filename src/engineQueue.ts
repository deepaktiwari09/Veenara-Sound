// Veenara editor integration. Source: Veenara Studio/scripts.
import { invoke, isTauri } from "@tauri-apps/api/core";

export async function exclusive<T>(
  engine: string,
  work: (progress: (percent: number) => void) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!isTauri()) return work(() => {});
  const key = crypto.randomUUID();
  const send = (action: string, percent?: number) =>
    invoke<boolean>("engine_job", { key, action, engine, percent });
  let result = "failed";
  let last = -1;
  try {
    let ready = await send("join");
    while (!ready) {
      signal?.throwIfAborted();
      await new Promise((r) => setTimeout(r, 400));
      ready = await send("poll");
    }
    signal?.throwIfAborted();
    const value = await work((percent) => {
      const next = Math.floor(percent);
      if (next !== last) void send("progress", next).catch(() => {});
      last = next;
    });
    result = "completed";
    return value;
  } finally {
    await send(signal?.aborted ? "cancelled" : result).catch(() => {});
  }
}
