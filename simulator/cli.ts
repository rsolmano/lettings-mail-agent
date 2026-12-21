#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { LlmRouter } from "./llm.ts";
import { DEFAULT_READER_MODEL, KeywordReader, ModelReader } from "./reading.ts";
import { scenarios } from "./scenarios/index.ts";
import { createHandler } from "./server.ts";
import { Simulator } from "./simulator.ts";

const USAGE = `Lettings Mail Simulator

  bun run sim                         start the simulator (see README for env vars)
  bun run sim:ctl <command>           control a running simulator (SIM_URL, default http://127.0.0.1:4010)

Commands:
  status                              clock, subscription, correspondents, LLM totals
  start [speed]                       run the clock (speed: 60 = one real second per simulated minute)
  pause | speed <n>                   pause the clock / change speed
  advance <minutes>                   move simulated time forward now (delivering webhooks minute by minute)
  reset [scenario]                    new run: empty mailbox, clock back at the scenario start, paused
  checks                              outcome checks; exits 1 if any failed
  mail                                the mailbox as a timeline
  fault drop|duplicate|reorder        apply a fault to the next incoming-mail webhook
  fault rates drop=0.2 duplicate=0.1 reorder=0.1    standing fault rates (seeded)
  fault clear | fault flush           clear faults / deliver held (reordered) webhooks now
  redeliver <message_id>              deliver a message's webhook again (same event id)
  send --from <email> --text <text> [--subject s] [--reply-to msg_id] [--name n]
                                      write to the agency as anyone
  llm                                 LLM calls with tokens and cost (agent's and simulator's apart)
  readings                            how each person read each agency email (model or keywords)
`;

const [command = "help", ...rest] = Bun.argv.slice(2);
const base = (process.env.SIM_URL ?? `http://127.0.0.1:${process.env.SIM_PORT ?? 4010}`).replace(/\/+$/, "");

async function ctl(path: string, body?: unknown): Promise<any> {
  const res = await fetch(`${base}/_sim${path}`, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => {
    console.error(`Cannot reach the simulator at ${base}. Start it with: bun run sim`);
    process.exit(2);
  });
  const json = await res.json();
  if (!res.ok) {
    console.error(json.error?.message ?? JSON.stringify(json));
    process.exit(1);
  }
  return json;
}

const hhmm = (iso: string) => iso.slice(11, 16);
const icon = { pass: "✔", fail: "✘", pending: "…" } as Record<string, string>;

async function serve(): Promise<void> {
  const port = Number(process.env.SIM_PORT ?? 4010);
  const hostname = process.env.SIM_HOST ?? "127.0.0.1";
  const apiKey = process.env.SIM_API_KEY ?? "sim_local_key";
  let sim: Simulator | undefined;
  const llm = new LlmRouter({
    upstreamKey: process.env.OPENROUTER_API_KEY || undefined,
    upstreamBaseUrl: process.env.OPENROUTER_BASE_URL || undefined,
    now: () => sim?.clock.nowIso() ?? new Date().toISOString(),
  });
  const useModel = (process.env.SIM_READER ?? (llm.configured ? "model" : "keywords")) === "model" && llm.configured;
  const reader = useModel
    ? new ModelReader(llm.decide, process.env.SIM_READER_MODEL ?? DEFAULT_READER_MODEL, process.env.SIM_READING_CACHE ?? "data/sim-readings.json")
    : new KeywordReader();
  sim = new Simulator({
    scenarios,
    scenario: process.env.SIM_SCENARIO,
    speed: Number(process.env.SIM_SPEED ?? 60),
    seed: Number(process.env.SIM_SEED ?? 1),
    reader,
  });
  const pageFile = Bun.file(new URL("./page.html", import.meta.url));
  Bun.serve({ port, hostname, idleTimeout: 255, fetch: createHandler(sim, { apiKey, llm, page: () => pageFile.text() }) });
  if (process.env.SIM_AUTOSTART === "1") sim.start();
  const url = `http://${hostname}:${port}`;
  console.log(`Lettings Mail Simulator on ${url}  (scenario ${sim.scenario.name}, clock ${sim.clock.nowIso()}, ${sim.clock.running ? "running" : "paused"})

  Agent env:     BASE_URL=${url}  API_KEY=${apiKey}
  Control page:  ${url}/_sim/
  LLM upstream:  ${llm.configured ? "OpenRouter (key set)" : "none — set OPENROUTER_API_KEY to forward /v1 calls"}
  People read:   ${useModel ? `with ${process.env.SIM_READER_MODEL ?? DEFAULT_READER_MODEL} (keywords if it fails)` : "with keyword rules"}

  Next: start your agent (it subscribes its webhook), then \`bun run sim:ctl start\` or press Start on the page.`);
}

async function main(): Promise<void> {
  switch (command) {
    case "serve":
      return serve();
    case "status": {
      const s = await ctl("/state");
      console.log(`${s.scenario.name} · ${s.clock.now} · ${s.clock.running ? `running ×${s.clock.speed}` : "paused"}`);
      console.log(`webhook: ${s.subscription ? s.subscription.url : "not subscribed"} · faults next=[${s.faults.queued.join(",")}] rates=${JSON.stringify(s.faults.rates)}`);
      console.log(`mail: ${s.counts.inbound} in / ${s.counts.outbound} out · agent LLM: ${s.llm?.calls ?? 0} calls, $${(s.llm?.cost ?? 0).toFixed(4)} · people read mail by ${s.reader}${s.llm?.simulator?.calls ? ` (${s.llm.simulator.calls} calls, $${s.llm.simulator.cost.toFixed(4)})` : ""}`);
      for (const a of s.actors) console.log(`  ${a.name.padEnd(26)} ${a.role.padEnd(44)} ${a.state}`);
      return;
    }
    case "start":
      return void console.log(await ctl("/clock", { action: "start", ...(rest[0] ? { speed: Number(rest[0]) } : {}) }));
    case "pause":
      return void console.log(await ctl("/clock", { action: "pause" }));
    case "speed":
      return void console.log(await ctl("/clock", { action: "speed", speed: Number(rest[0]) }));
    case "advance":
      return void console.log(await ctl("/advance", { minutes: Number(rest[0] ?? 1) }));
    case "reset": {
      const s = await ctl("/reset", rest[0] ? { scenario: rest[0] } : {});
      return void console.log(`Reset: ${s.scenario.name} at ${s.clock.now}, paused.`);
    }
    case "checks": {
      const { checks } = await ctl("/checks");
      for (const c of checks) console.log(`${icon[c.status]} ${c.label}\n    ${c.detail}`);
      const failed = checks.filter((c: { status: string }) => c.status === "fail").length;
      const pending = checks.filter((c: { status: string }) => c.status === "pending").length;
      console.log(`\n${checks.length - failed - pending} pass, ${failed} fail, ${pending} pending`);
      process.exit(failed ? 1 : 0);
    }
    case "mail": {
      const { messages } = await ctl("/messages");
      for (const m of messages) {
        const who = m.direction === "inbound" ? `← ${m.from.name ?? m.from.email}` : `→ ${m.to.map((a: { name?: string; email: string }) => a.name ?? a.email).join(", ")}`;
        const first = m.text.split("\n").find((l: string) => l.trim() && !/^(hi|hello|dear)\b/i.test(l.trim())) ?? "";
        console.log(`${hhmm(m.date)} ${m.thread_id.slice(-4)} ${who.padEnd(30)} ${m.subject.slice(0, 40).padEnd(40)} ${first.slice(0, 70)}`);
      }
      return;
    }
    case "fault": {
      const [kind, ...args] = rest;
      if (kind === "rates") {
        const rates = Object.fromEntries(args.map((a) => a.split("=")).map(([k, v]) => [k, Number(v)]));
        return void console.log(await ctl("/faults", { rates }));
      }
      if (kind === "clear") return void console.log(await ctl("/faults", { clear: true }));
      if (kind === "flush") return void console.log(await ctl("/faults", { flush: true }));
      return void console.log(await ctl("/faults", { next: kind }));
    }
    case "redeliver":
      return void console.log(await ctl("/redeliver", { message_id: rest[0] }));
    case "send": {
      const { values } = parseArgs({
        args: rest,
        options: { from: { type: "string" }, text: { type: "string" }, subject: { type: "string" }, "reply-to": { type: "string" }, name: { type: "string" } },
      });
      const m = await ctl("/send", { from: values.from, text: values.text, subject: values.subject, name: values.name, in_reply_to: values["reply-to"] });
      return void console.log(`Sent ${m.id} (thread ${m.thread_id}) at ${m.date}`);
    }
    case "llm": {
      const { calls, totals, simulator } = await ctl("/llm-calls");
      for (const c of calls) {
        console.log(`${hhmm(c.sim_at)} ${c.id} ${c.origin.padEnd(9)} ${c.endpoint.padEnd(9)} ${c.model.padEnd(30)} ${c.status} ${c.latency_ms}ms in=${c.input_tokens ?? "?"} out=${c.output_tokens ?? "?"} $${c.cost ?? "?"}${c.error ? ` ${c.error}` : ""}\n    ${c.params}`);
      }
      if (!totals) return void console.log("LLM router not enabled");
      console.log(`agent: ${totals.calls} calls, ${totals.input_tokens} in / ${totals.output_tokens} out tokens, $${totals.cost.toFixed(5)}`);
      return void console.log(`simulator (reading mail): ${simulator.calls} calls, $${simulator.cost.toFixed(5)}`);
    }
    case "readings": {
      const { reader, readings } = await ctl("/readings");
      for (const r of readings) {
        const answers = Object.entries(r.answers as Record<string, { choice: string; p: number; source: string }>)
          .map(([q, a]) => `${q}=${a.choice}${a.source === "model" ? ` ${a.p.toFixed(2)}` : " kw"}`)
          .join(" ");
        console.log(`${hhmm(r.sim_at)} ${r.reader.padEnd(26)} ${r.messageId} ${answers}${r.error ? `  (model failed: ${r.error})` : ""}`);
      }
      return void console.log(`${readings.length} readings · reader: ${reader}`);
    }
    default:
      console.log(USAGE);
  }
}

await main();
