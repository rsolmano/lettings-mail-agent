import type { Subprocess } from "bun";
import { join } from "node:path";

const PORT = 4111;
const KEY = "model_eval_key";

export async function startProxy(): Promise<{ url: string; key: string; stop: () => void }> {
  const url = `http://127.0.0.1:${PORT}`;
  const child: Subprocess = Bun.spawn([process.execPath, "run", join(import.meta.dir, "..", "..", "simulator", "cli.ts"), "serve"], {
    env: { ...process.env, SIM_PORT: String(PORT), SIM_API_KEY: KEY, SIM_AUTOSTART: "0" },
    stdout: "ignore",
    stderr: "inherit",
  });
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (await fetch(`${url}/_sim/state`).then((r) => r.ok).catch(() => false)) return { url, key: KEY, stop: () => child.kill() };
    await Bun.sleep(100);
  }
  child.kill();
  throw new Error("the simulator proxy did not start");
}

export async function pool<T, R>(items: T[], size: number, work: (item: T) => Promise<R>, spacingMs = 0): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  let lastStart = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      const wait = lastStart + spacingMs - Date.now();
      lastStart = Date.now() + Math.max(0, wait);
      if (wait > 0) await Bun.sleep(wait);
      results[index] = await work(items[index]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return results;
}
