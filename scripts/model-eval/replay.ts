// Replays the golden run's model calls on other models through the simulator's proxy, so only the
// brief's models can be called. Results go to data/model-eval/replay/<role>/<model>.json.
// bun run scripts/model-eval/replay.ts <golden-name> <understand|write|assess> <model> [<model> ...]
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { zodResponseFormat } from "openai/helpers/zod";
import type { z } from "zod";
import { createApi } from "../../agent/api.ts";
import { checkDecisionAnswers, checkStructuredOutput } from "../../agent/llm/llm.ts";
import { MAX_OUTPUT_TOKENS } from "../../agent/llm/models.ts";
import { UNDERSTANDING, UnderstandingSchema } from "../../agent/cases/prompts/understand.ts";
import { WRITTEN_EMAIL, WrittenEmailSchema } from "../../agent/cases/prompts/write.ts";
import { goldenCalls, type GoldenCall, type Role } from "./golden.ts";
import { pool, startProxy } from "./proxy.ts";

const [golden, role, ...models] = Bun.argv.slice(2) as [string, Role, ...string[]];
if (!golden || !role || models.length === 0) throw new Error("usage: replay.ts <golden> <role> <model>...");

const SCHEMAS: Record<string, z.ZodType> = { [UNDERSTANDING]: UnderstandingSchema, [WRITTEN_EMAIL]: WrittenEmailSchema };
const ONE_AT_A_TIME = new Set(["anthropic/claude-opus-5.5"]);

export interface Replayed {
  id: number;
  purpose: string;
  output: unknown;
  error: string | null;
  ms: number;
  cost: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  rateLimited?: number;
}

const proxy = await startProxy();
const api = createApi({ baseUrl: proxy.url, apiKey: proxy.key });
const calls = goldenCalls(golden, role);
console.log(`${calls.length} ${role} calls from ${golden}`);

async function replay(call: GoldenCall, model: string): Promise<Replayed> {
  for (let attempt = 1; ; attempt++) {
    const result = await replayOnce(call, model);
    if (!result.error?.includes(" 429 ") || attempt >= 5) return { ...result, rateLimited: attempt - 1 };
    await Bun.sleep(15_000 * attempt);
  }
}

async function replayOnce(call: GoldenCall, model: string): Promise<Replayed> {
  const started = performance.now();
  const base = { id: call.id, purpose: call.purpose };
  let usage: { cost?: number; prompt_tokens?: number; completion_tokens?: number } | undefined;
  try {
    let output: unknown;
    if (role === "assess") {
      const input = call.input as { state: unknown; questions: Record<string, any> };
      const answer = await api.decide({ model, state: input.state, questions: input.questions } as never);
      usage = (answer.body as { usage?: typeof usage }).usage;
      output = checkDecisionAnswers(input.questions, answer.body);
    } else {
      const input = call.input as { messages: { role: "system" | "user"; content: string }[]; schema: string };
      const schema = SCHEMAS[input.schema]!;
      const answer = await api.chat({
        model,
        messages: input.messages,
        response_format: zodResponseFormat(schema, input.schema),
        max_tokens: MAX_OUTPUT_TOKENS[role],
      });
      usage = answer.body.usage as typeof usage;
      const choice = answer.body.choices[0];
      if (choice?.finish_reason === "length") throw new Error("cut off at the token limit");
      output = checkStructuredOutput(input.schema, schema, JSON.parse(choice?.message.content ?? ""));
    }
    return { ...base, output, error: null, ...measured(started, usage) };
  } catch (error) {
    return { ...base, output: null, error: error instanceof Error ? error.message : String(error), ...measured(started, usage) };
  }
}

function measured(started: number, usage: { cost?: number; prompt_tokens?: number; completion_tokens?: number } | undefined) {
  return {
    ms: Math.round(performance.now() - started),
    cost: usage?.cost ?? null,
    inputTokens: usage?.prompt_tokens ?? null,
    outputTokens: usage?.completion_tokens ?? null,
  };
}

try {
  await Promise.all(
    models.map(async (model) => {
      const dir = join(import.meta.dir, "..", "..", "data", "model-eval", "replay", role);
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${model.replaceAll("/", "__")}.json`);
      if (existsSync(file)) return console.log(`${model}: already replayed`);
      const results = await pool(calls, ONE_AT_A_TIME.has(model) ? 1 : 4, (call) => replay(call, model), ONE_AT_A_TIME.has(model) ? 3_200 : 0);
      await Bun.write(file, JSON.stringify({ model, role, golden, results }, null, 2));
      const cost = results.reduce((sum, r) => sum + (r.cost ?? 0), 0);
      console.log(`${model}: ${results.filter((r) => r.error).length}/${results.length} failed, $${cost.toFixed(4)}`);
    }),
  );
} finally {
  proxy.stop();
}
