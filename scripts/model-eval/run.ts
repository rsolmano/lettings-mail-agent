// One unattended morning: simulator + agent on spare ports, a scripted operator, then the run's
// checks, model calls and costs written to data/model-eval/<name>/.
// bun run scripts/model-eval/run.ts <name> [--hours 5] [--speed 60] [--ports 0] [MODEL_WRITE=... MODEL_UNDERSTAND=... MODEL_ASSESS=...]
import { Database } from "bun:sqlite";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const [name, ...args] = Bun.argv.slice(2);
if (!name) throw new Error("usage: run.ts <name> [--hours n] [MODEL_X=id ...]");
const option = (flag: string, fallback: number) => (args.includes(flag) ? Number(args[args.indexOf(flag) + 1]) : fallback);
const hours = option("--hours", 5);
const speed = option("--speed", 60);
const portOffset = option("--ports", 0);
const models = Object.fromEntries(args.filter((arg) => /^MODEL_[A-Z]+=/.test(arg)).map((arg) => arg.split("=") as [string, string]));

const SIM_PORT = 4110 + portOffset;
const AGENT_PORT = 4120 + portOffset;
const PASSWORD = "model-eval";
const sim = `http://127.0.0.1:${SIM_PORT}`;
const agent = `http://127.0.0.1:${AGENT_PORT}`;
const auth = { authorization: `Basic ${btoa(`eval:${PASSWORD}`)}` };
const out = join(ROOT, "data", "model-eval", name);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const dbPath = join(out, "agent.sqlite");

const child = Bun.spawn([process.execPath, "run", join(ROOT, "scripts", "start.ts"), "--sim"], {
  cwd: ROOT,
  env: {
    ...process.env,
    ...models,
    SIM_PORT: String(SIM_PORT),
    AGENT_PORT: String(AGENT_PORT),
    SIM_SCENARIO: "example-morning",
    SIM_AUTOSTART: "1",
    SIM_SPEED: String(speed),
    SIM_SEED: "1",
    SIM_AGENT_DB: dbPath,
    CABINET_PASSWORD: PASSWORD,
  },
  stdout: Bun.file(join(out, "run.log")),
  stderr: Bun.file(join(out, "run.err.log")),
});

const json = async (url: string, init?: RequestInit) => (await fetch(url, init)).json() as Promise<any>;
const form = (fields: Record<string, string>) => ({
  method: "POST",
  headers: { ...auth, origin: agent, accept: "application/json" },
  body: new URLSearchParams(fields),
});

async function until(check: () => Promise<boolean>, ms: number): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check().catch(() => false)) return;
    await Bun.sleep(500);
  }
  throw new Error("timed out");
}

const operatorLog: string[] = [];
const OPERATOR_TEXT = "A member of staff has looked at this and will phone them today.";

async function actAsOperator(): Promise<void> {
  const view = await json(`${agent}/api/cabinet`, { headers: auth });
  for (const row of view.casesForYou ?? []) {
    if (row.control !== "handed_over") continue;
    const detail = await json(`${agent}/api/cases/${row.id}`, { headers: auth });
    const offered: string[] = detail.choices.offered.map((choice: { action: string }) => choice.action);
    const action = ["get_contractor", "reply_and_close", "refuse_and_close", "close"].find((a) => offered.includes(a));
    if (!action) continue;
    const result = await json(`${agent}/cases/${row.id}/return`, form({ action, text: action === "reply_and_close" ? OPERATOR_TEXT : "", urgency: row.urgency }));
    operatorLog.push(`${view.serverTime} #${row.id} ${row.title}: ${action} → ${JSON.stringify(result)}`);
  }
  for (const mail of view.unsureMail ?? []) {
    const held = await json(`${agent}/api/mail/${encodeURIComponent(mail.messageId)}`, { headers: auth });
    const answer = held.candidates[0] ? String(held.candidates[0].id) : "new";
    const result = await json(`${agent}/mail/${encodeURIComponent(mail.messageId)}/resolve`, form({ answer }));
    operatorLog.push(`${view.serverTime} held ${mail.messageId}: ${answer} → ${JSON.stringify(result)}`);
  }
}

const started = Date.now();
try {
  await until(async () => (await fetch(`${agent}/health`)).ok, 60_000);
  const startAt = Date.parse((await json(`${sim}/_sim/state`)).clock.now);
  const endAt = startAt + hours * 3_600_000;
  for (;;) {
    const state = await json(`${sim}/_sim/state`);
    if (Date.parse(state.clock.now) >= endAt) break;
    await actAsOperator().catch((error) => operatorLog.push(`operator failed: ${error}`));
    await Bun.sleep(5_000);
  }
  await json(`${sim}/_sim/clock`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "pause" }) });
  await Bun.sleep(3_000);
  const { checks } = await json(`${sim}/_sim/checks`);
  const llm = await json(`${sim}/_sim/llm-calls`);
  const { messages } = await json(`${sim}/_sim/messages`);
  await Bun.write(join(out, "checks.json"), JSON.stringify(checks, null, 2));
  await Bun.write(join(out, "llm-calls.json"), JSON.stringify(llm, null, 2));
  await Bun.write(join(out, "messages.json"), JSON.stringify(messages, null, 2));
  await Bun.write(join(out, "operator.log"), operatorLog.join("\n"));
  const count = (status: string) => checks.filter((check: { status: string }) => check.status === status).length;
  const summary = {
    name,
    models,
    hours,
    speed,
    realMinutes: Math.round((Date.now() - started) / 6_000) / 10,
    checks: { pass: count("pass"), fail: count("fail"), pending: count("pending") },
    agent: llm.totals,
    simulatorReading: llm.simulator,
    operator: operatorLog.length,
  };
  await Bun.write(join(out, "summary.json"), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
} finally {
  child.kill("SIGTERM");
  await child.exited;
}

const db = new Database(dbPath, { readonly: true });
const calls = db
  .query("select id, case_id as caseId, message_id as messageId, data from events where type = 'model.called' order by id")
  .all()
  .map((row: any) => ({ ...row, data: JSON.parse(row.data) }));
const blocked = db.query("select count(*) as n from events where type = 'guard.blocked'").get() as { n: number };
const handedOver = db.query("select why from events where type = 'case.handed_over' order by id").all();
await Bun.write(join(out, "model-calls.json"), JSON.stringify(calls, null, 2));
await Bun.write(join(out, "agent-outcome.json"), JSON.stringify({ guardBlocked: blocked.n, handedOver }, null, 2));
console.log(`${calls.length} model calls exported, ${blocked.n} guard blocks, ${handedOver.length} hand-overs`);
