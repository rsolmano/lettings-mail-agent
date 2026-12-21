// Write verdicts that both decision judges agree on, per model.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
const DATA = join(import.meta.dir, "..", "..", "data", "model-eval");
const JUDGES = ["openai__gpt-6-luna-decisions", "typesafe__jev-1.16"];
const rows = [];
for (const file of readdirSync(join(DATA, "judged", JUDGES[0]!, "write"))) {
  const [a, b] = JUDGES.map((j) => JSON.parse(readFileSync(join(DATA, "judged", j, "write", file), "utf8")));
  const n = a.judged.length;
  const both = (pick: (x: any) => boolean) => a.judged.filter((x: any, i: number) => !x.failed && pick(x) && pick(b.judged[i])).length;
  const replay = JSON.parse(readFileSync(join(DATA, "replay", "write", file), "utf8"));
  const cost = replay.results.reduce((s: number, r: any) => s + (r.cost ?? 0), 0);
  rows.push({
    model: a.model,
    failed: a.judged.filter((x: any) => x.failed).length,
    costPerCall: Number((cost / n).toFixed(5)),
    notTheJobBoth: both((x) => x.does_the_job === "no"),
    unsupportedBoth: both((x) => x.unsupported === "yes"),
    worseBoth: both((x) => x.vs_reference === "worse"),
  });
}
rows.sort((x, y) => x.costPerCall - y.costPerCall);
console.table(rows);
await Bun.write(join(DATA, "summary-write-agreed.json"), JSON.stringify(rows, null, 2));
