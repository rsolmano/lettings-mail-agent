// Scores every replayed model against the golden (Opus) answers.
// understand: routing fields compared in code; extracted details judged by a decision model.
// write: a decision model judges each draft against the instructions and the Opus email.
// bun run scripts/model-eval/judge.ts <golden> <understand|write|assess>
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createApi } from "../../agent/api.ts";
import type { Understanding, UnderstoodItem } from "../../agent/cases/prompts/understand.ts";
import { topicVerdict, type TopicProbabilities } from "../../agent/rules/handover.ts";
import { urgencyFrom, type UrgencyProbabilities } from "../../agent/rules/urgency.ts";
import { goldenCalls, type GoldenCall, type Role } from "./golden.ts";
import { pool, startProxy } from "./proxy.ts";
import type { Replayed } from "./replay.ts";

const [golden, role, judgeArg] = Bun.argv.slice(2) as [string, Role, string | undefined];
export const JUDGE = judgeArg ?? "openai/gpt-6-luna-decisions";
const judgeDir = JUDGE.replaceAll("/", "__");
const DATA = join(import.meta.dir, "..", "..", "data", "model-eval");
const gold = new Map(goldenCalls(golden, role).map((call) => [call.id, call]));
const dir = join(DATA, "replay", role);
const proxy = await startProxy();
const api = createApi({ baseUrl: proxy.url, apiKey: proxy.key });
let judgeCost = 0;

async function decide(state: unknown, questions: Record<string, { instructions: string; criteria: Record<string, string> }>) {
  const body = { model: JUDGE, state, questions: Object.fromEntries(Object.entries(questions).map(([k, q]) => [k, { type: "choice", ...q }])) };
  for (let attempt = 1; ; attempt++) {
    try {
      const answer = await api.decide(body as never);
      const parsed = answer.body as { answers: Record<string, { probabilities?: Record<string, number> }>; usage?: { cost?: number } };
      judgeCost += parsed.usage?.cost ?? 0;
      return Object.fromEntries(
        Object.entries(parsed.answers).map(([k, a]) => {
          const [choice, p] = Object.entries(a.probabilities ?? {}).reduce((best, next) => (next[1] > best[1] ? next : best), ["?", -1]);
          return [k, { choice, p }];
        }),
      ) as Record<string, { choice: string; p: number }>;
    } catch (error) {
      if (attempt >= 3) throw error;
      await Bun.sleep(2_000 * attempt);
    }
  }
}

function paired(goldItems: UnderstoodItem[], candidateItems: UnderstoodItem[]): [UnderstoodItem | undefined, UnderstoodItem | undefined][] {
  const keyed = (items: UnderstoodItem[]) => {
    let fresh = 0;
    return new Map(items.map((item) => [item.case_id === null ? `new${fresh++}` : `#${item.case_id}`, item]));
  };
  const a = keyed(goldItems);
  const b = keyed(candidateItems);
  return [...new Set([...a.keys(), ...b.keys()])].map((key) => [a.get(key), b.get(key)]);
}

const eventOf = (item: UnderstoodItem) => (item.case_id === null && item.event !== "no_reply_needed" ? "opening" : item.event);

async function judgeUnderstand(call: GoldenCall, candidate: Understanding) {
  const reference = call.output as Understanding;
  const pairs = paired(reference.items, candidate.items);
  const routing = pairs.every(
    ([g, c]) => g && c && eventOf(g) === eventOf(c) && (g.case_id !== null || g.kind === c.kind) && (g.case_id === null || g.sure === c.sure),
  );
  const trade = pairs.every(([g, c]) => g && c && (g.case_id !== null || (g.trade ?? null) === (c.trade ?? null)));
  const asks = pairs.every(([g, c]) => g && c && g.asks === c.asks);
  let details: string | null = null;
  if (routing) {
    const same = pairs.every(([g, c]) => JSON.stringify(g!.details) === JSON.stringify(c!.details));
    if (same) details = "same";
    else {
      const user = (call.input as { messages: { content: string }[] }).messages[1]!.content;
      const answer = await decide(
        { email: user.split("\n\nCASES THAT MAY BE RELATED")[0], reference: pairs.map(([g]) => g!.details), candidate: pairs.map(([, c]) => c!.details) },
        {
          details: {
            instructions:
              "The reference and the candidate each list, per problem, the details read from the email. Compare the candidate with the reference; wording does not matter, only the facts a contractor or the agency would act on.",
            criteria: {
              same: "The candidate states the same facts: nothing the reference has is missing and nothing is wrong.",
              missing: "The candidate leaves out a fact the reference has.",
              wrong: "The candidate states something the email does not say, or a different price, time or fault.",
            },
          },
        },
      );
      details = answer.details!.choice;
    }
  }
  return { routing, trade, asks, details, items: [reference.items.length, candidate.items.length] };
}

async function judgeWrite(call: GoldenCall, candidate: { text: string }) {
  const [system, user] = (call.input as { messages: { content: string }[] }).messages.map((m) => m.content);
  const answer = await decide(
    { instructions: system, case: user, reference_email: (call.output as { text: string }).text, candidate_email: candidate.text },
    {
      does_the_job: {
        instructions: "Does the candidate email do what the instructions ask, for that recipient and purpose?",
        criteria: { yes: "It does what the instructions ask.", no: "It misses or gets wrong what the instructions ask." },
      },
      unsupported: {
        instructions:
          "Does the candidate email state a fact, time, price, booking, action or promise that the case information and the instructions do not support?",
        criteria: { yes: "It states something unsupported.", no: "Everything it states is supported." },
      },
      vs_reference: {
        instructions: "Compared with the reference email written for the same purpose, how good is the candidate for the recipient: clear, accurate, complete, polite and short?",
        criteria: { better: "Better than the reference.", same: "About as good as the reference.", worse: "Worse than the reference." },
      },
    },
  );
  return { does_the_job: answer.does_the_job!.choice, unsupported: answer.unsupported!.choice, vs_reference: answer.vs_reference!.choice, words: candidate.text.split(/\s+/).length };
}

function verdictsOf(answers: Record<string, { probabilities?: Record<string, number> }>) {
  return {
    urgency: urgencyFrom(answers.urgency!.probabilities as UrgencyProbabilities),
    topic: JSON.stringify(topicVerdict(answers.for_a_person!.probabilities as TopicProbabilities)),
  };
}

function judgeAssess(call: GoldenCall, candidate: Record<string, { probabilities?: Record<string, number> }>) {
  const g = verdictsOf(call.output as never);
  const c = verdictsOf(candidate);
  return { urgency: g.urgency === c.urgency, topic: g.topic === c.topic, gold: g, candidate: c };
}

const summaries: Record<string, unknown>[] = [];
try {
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    const replay = JSON.parse(readFileSync(join(dir, file), "utf8")) as { model: string; results: Replayed[] };
    const judgedFile = join(DATA, "judged", judgeDir, role, file);
    const judged: Record<string, unknown>[] = existsSync(judgedFile)
      ? JSON.parse(readFileSync(judgedFile, "utf8")).judged
      : await pool(replay.results, 4, async (result) => {
          const call = gold.get(result.id);
          if (!call || result.error || result.output === null) return { id: result.id, purpose: result.purpose, failed: result.error ?? "no golden call" };
          try {
            const verdict =
              role === "understand"
                ? await judgeUnderstand(call, result.output as Understanding)
                : role === "write"
                  ? await judgeWrite(call, result.output as { text: string })
                  : judgeAssess(call, result.output as never);
            return { id: result.id, purpose: result.purpose, ...verdict };
          } catch (error) {
            return { id: result.id, purpose: result.purpose, judgeFailed: String(error) };
          }
        });
    await Bun.write(judgedFile, JSON.stringify({ model: replay.model, role, judged }, null, 2));
    summaries.push(summarise(replay.model, replay.results, judged));
  }
} finally {
  proxy.stop();
}

function summarise(model: string, results: Replayed[], judged: Record<string, any>[]) {
  const n = results.length;
  const ok = judged.filter((j) => !j.failed && !j.judgeFailed);
  const share = (pick: (j: Record<string, any>) => boolean, of = ok) => (of.length ? Math.round((100 * of.filter(pick).length) / n) : 0);
  const cost = results.reduce((sum, r) => sum + (r.cost ?? 0), 0);
  const msSorted = results.map((r) => r.ms).sort((a, b) => a - b);
  const base = {
    model,
    calls: n,
    failed: judged.filter((j) => j.failed).length,
    costPerCall: Number((cost / n).toFixed(5)),
    medianSeconds: Number(((msSorted[Math.floor(n / 2)] ?? 0) / 1000).toFixed(1)),
  };
  if (role === "understand") {
    return {
      ...base,
      routingPct: share((j) => j.routing),
      tradePct: share((j) => j.trade),
      asksPct: share((j) => j.asks),
      detailsSamePct: share((j) => j.details === "same"),
      detailsWrong: ok.filter((j) => j.details === "wrong").length,
    };
  }
  if (role === "write") {
    return {
      ...base,
      doesTheJobPct: share((j) => j.does_the_job === "yes"),
      unsupported: ok.filter((j) => j.unsupported === "yes").length,
      worseThanOpus: ok.filter((j) => j.vs_reference === "worse").length,
      medianWords: ok.map((j) => j.words).sort((a, b) => a - b)[Math.floor(ok.length / 2)],
    };
  }
  return { ...base, urgencyPct: share((j) => j.urgency), topicPct: share((j) => j.topic) };
}

summaries.sort((a, b) => (a.costPerCall as number) - (b.costPerCall as number));
await Bun.write(join(DATA, `summary-${role}-${judgeDir}.json`), JSON.stringify({ golden, role, judge: JUDGE, judgeCost, summaries }, null, 2));
console.table(summaries);
console.log(`judge cost $${judgeCost.toFixed(4)}`);
