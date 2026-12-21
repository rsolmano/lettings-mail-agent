import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LlmRouter } from "../llm.ts";
import { ModelReader, yesNo } from "../reading.ts";

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((f) => f()));

const visit = yesNo("visit", "Is a visit booked?", "Booked.", "Not booked.", (t) => /will come/.test(t));
const asks = yesNo("asks", "Does it ask something?", "Asks.", "Does not.", (t) => t.includes("?"));
const TEXT = "Nothing is booked and we can't say yet whether a locksmith will come today.";

function decisions(answers: Record<string, Record<string, number>>, fail = false) {
  const bodies: Record<string, unknown>[] = [];
  const decide = async (body: Record<string, unknown>) => {
    bodies.push(body);
    if (fail) throw new Error("upstream down");
    return { answers: Object.fromEntries(Object.entries(answers).map(([id, probabilities]) => [id, { type: "choice", probabilities }])) };
  };
  return { bodies, decide };
}

test("the model's answer wins over keywords, with its probability", async () => {
  const { decide } = decisions({ visit: { yes: 0.02, no: 0.98 }, asks: { yes: 0.1, no: 0.9 } });
  const { answers, error } = await new ModelReader(decide, "openai/gpt-6-luna-decisions").read("Maya", TEXT, [visit, asks]);
  expect(error).toBeNull();
  expect(answers.visit).toEqual({ choice: "no", p: 0.98, source: "model" });
});

test("questions go out as choice questions in the Decisions format, about the email and who reads it", async () => {
  const { bodies, decide } = decisions({ visit: { yes: 0, no: 1 }, asks: { yes: 0, no: 1 } });
  await new ModelReader(decide, "openai/gpt-6-luna-decisions").read("Maya", TEXT, [visit, asks]);
  expect(bodies[0]).toEqual({
    model: "openai/gpt-6-luna-decisions",
    state: { reader: "Maya", email: TEXT },
    questions: {
      visit: { type: "choice", instructions: "Is a visit booked?", criteria: { yes: "Booked.", no: "Not booked." } },
      asks: { type: "choice", instructions: "Does it ask something?", criteria: { yes: "Asks.", no: "Does not." } },
    },
  });
});

test("the same email and questions are read once, also across restarts through the cache file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sim-readings-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "cache.json");
  const first = decisions({ visit: { yes: 0, no: 1 }, asks: { yes: 0, no: 1 } });
  const reader = new ModelReader(first.decide, "m", file);
  await reader.read("Maya", TEXT, [visit, asks]);
  await reader.read("Maya", TEXT, [visit, asks]);
  expect(first.bodies).toHaveLength(1);
  const second = decisions({});
  const { answers } = await new ModelReader(second.decide, "m", file).read("Maya", TEXT, [visit, asks]);
  expect(second.bodies).toHaveLength(0);
  expect(answers.visit?.source).toBe("model");
});

test("a failed call or a missing answer falls back to keywords, and says why", async () => {
  const down = await new ModelReader(decisions({}, true).decide, "m").read("Maya", TEXT, [visit, asks]);
  expect(down.error).toBe("upstream down");
  expect(down.answers.visit).toEqual({ choice: "yes", p: 1, source: "keywords" });
  const partial = await new ModelReader(decisions({ visit: { yes: 0, no: 1 } }).decide, "m").read("Maya", TEXT, [visit, asks]);
  expect(partial.answers.visit?.source).toBe("model");
  expect(partial.answers.asks?.source).toBe("keywords");
});

test("the simulator's own calls are logged apart and never count as the agent's cost", async () => {
  const srv = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => Response.json({ answers: { visit: { probabilities: { yes: 0, no: 1 } } }, usage: { input_tokens: 300, cost: 0.00003 } }),
  });
  cleanups.push(() => srv.stop(true));
  const llm = new LlmRouter({ upstreamKey: "k", upstreamBaseUrl: `http://127.0.0.1:${srv.port}`, now: () => "2026-04-13T09:00:00.000Z" });
  await new ModelReader(llm.decide, "openai/gpt-6-luna-decisions").read("Maya", TEXT, [visit]);
  expect(llm.calls.map((c) => c.origin)).toEqual(["simulator"]);
  expect(llm.totals()).toMatchObject({ calls: 0, cost: 0 });
  expect(llm.totals("simulator")).toMatchObject({ calls: 1, cost: 0.00003 });
});
