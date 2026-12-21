import type { Subprocess } from "bun";
import { join } from "node:path";
import { buildCabinet, CABINET_DIST } from "../cabinet/build.ts";

type Env = Record<string, string | undefined>;

const ROOT = join(import.meta.dir, "..");
const SIMULATOR_READY_TIMEOUT_MS = 15_000;
const children: Subprocess[] = [];

function launch(script: string, args: string[] = [], env: Env = process.env): Subprocess {
  const child = Bun.spawn([process.execPath, "run", join(ROOT, script), ...args], { cwd: ROOT, env, stdio: ["inherit", "inherit", "inherit"] });
  children.push(child);
  return child;
}

function stopAll(signal: NodeJS.Signals = "SIGTERM"): void {
  for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill(signal);
}

async function answers(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
    const state = await response.json();
    return response.ok && typeof state?.clock?.running === "boolean";
  } catch {
    return false;
  }
}

async function untilAnswers(url: string, child: Subprocess): Promise<boolean> {
  const deadline = Date.now() + SIMULATOR_READY_TIMEOUT_MS;
  while (Date.now() < deadline && child.exitCode === null && child.signalCode === null) {
    if (await answers(url)) return true;
    await Bun.sleep(100);
  }
  return false;
}

async function startSimulator(): Promise<Env> {
  const url = `http://${process.env.SIM_HOST || "127.0.0.1"}:${process.env.SIM_PORT || "4010"}`;
  const simulator = launch("simulator/cli.ts", ["serve"]);
  if (!(await untilAnswers(`${url}/_sim/state`, simulator))) {
    console.error(`start: the simulator did not answer at ${url}`);
    stopAll();
    process.exit((await simulator.exited) || 1);
  }
  console.log(`start: simulator ready at ${url}/_sim/`);
  return {
    ...process.env,
    BASE_URL: url,
    API_KEY: process.env.SIM_API_KEY ?? "sim_local_key",
    AGENT_DB: process.env.SIM_AGENT_DB?.trim() || ":memory:",
    AGENT_PUBLIC_URL: `http://127.0.0.1:${process.env.AGENT_PORT || "4020"}`,
  };
}

async function buildTheCabinet(): Promise<void> {
  try {
    console.log(`start: cabinet built (${(await buildCabinet()).join(", ")})`);
  } catch (error) {
    console.error("start: the cabinet did not build", error);
    process.exit(1);
  }
}

await buildTheCabinet();
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => stopAll(signal));
const agentEnv = Bun.argv.includes("--sim") ? await startSimulator() : process.env;
launch("agent/main.ts", [], { ...agentEnv, CABINET_DIST });

const firstExitCode = await Promise.race(children.map((child) => child.exited));
stopAll();
await Promise.all(children.map((child) => child.exited));
process.exit(firstExitCode);
