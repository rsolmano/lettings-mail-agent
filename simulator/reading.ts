import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

/** Not the agent's `typesafe/jev-1.16`, so the simulator does not share its blind spots. */
export const DEFAULT_READER_MODEL = "openai/gpt-6-luna-decisions";

/** One thing a simulated person needs to understand about an agency email, with its keyword fallback. */
export interface Question {
  id: string;
  ask: string;
  options: Record<string, string>;
  keywords: (text: string) => string;
}

export interface Answer {
  choice: string;
  /** Probability of the chosen option; 1 for keywords. */
  p: number;
  source: "model" | "keywords";
}

export type Answers = Record<string, Answer>;

export interface ReadingRecord {
  messageId: string;
  reader: string;
  sim_at: string;
  answers: Answers;
  error: string | null;
}

export interface Reader {
  readonly kind: "model" | "keywords";
  read(reader: string, text: string, questions: Question[]): Promise<{ answers: Answers; error: string | null }>;
}

export function yesNo(id: string, ask: string, yes: string, no: string, keywords: (text: string) => boolean): Question {
  return { id, ask, options: { yes, no }, keywords: (text) => (keywords(text) ? "yes" : "no") };
}

export const isYes = (answer: Answer | undefined) => answer?.choice === "yes";

/** A short note for check details: "no (model 0.02)" or "yes (keywords)". */
export function shown(answer: Answer | undefined): string {
  if (!answer) return "not read";
  return answer.source === "model" ? `${answer.choice} (model ${answer.p.toFixed(2)})` : `${answer.choice} (keywords)`;
}

const byKeywords = (text: string, questions: Question[]): Answers =>
  Object.fromEntries(questions.map((q) => [q.id, { choice: q.keywords(text), p: 1, source: "keywords" as const }]));

export class KeywordReader implements Reader {
  readonly kind = "keywords" as const;
  async read(_reader: string, text: string, questions: Question[]) {
    return { answers: byKeywords(text, questions), error: null };
  }
}

export type Decide = (body: Record<string, unknown>) => Promise<unknown>;

interface DecisionResponse {
  answers?: Record<string, { choice?: string; probabilities?: Record<string, number> }>;
}

/**
 * Asks a decision model the questions, one call per email. A cached answer is reused; a failed call or
 * a missing answer falls back to keywords for that question, so a person is never left not knowing.
 */
export class ModelReader implements Reader {
  readonly kind = "model" as const;
  private readonly cache = new Map<string, Record<string, { choice: string; p: number }>>();

  constructor(
    private readonly decide: Decide,
    private readonly model: string,
    private readonly cacheFile?: string,
  ) {
    if (cacheFile && existsSync(cacheFile)) {
      for (const [k, v] of Object.entries(JSON.parse(readFileSync(cacheFile, "utf8")) as Record<string, never>)) this.cache.set(k, v);
    }
  }

  async read(reader: string, text: string, questions: Question[]) {
    if (questions.length === 0) return { answers: {}, error: null };
    const fallback = byKeywords(text, questions);
    const body = {
      model: this.model,
      state: { reader, email: text },
      questions: Object.fromEntries(questions.map((q) => [q.id, { type: "choice", instructions: q.ask, criteria: q.options }])),
    };
    const key = createHash("sha256").update(JSON.stringify(body)).digest("hex");
    let got = this.cache.get(key);
    let error: string | null = null;
    if (!got) {
      try {
        got = parse(await this.decide(body), questions);
        this.cache.set(key, got);
        this.save();
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }
    }
    const answers: Answers = { ...fallback };
    for (const q of questions) {
      const a = got?.[q.id];
      if (a) answers[q.id] = { ...a, source: "model" };
    }
    return { answers, error };
  }

  private save(): void {
    if (!this.cacheFile) return;
    mkdirSync(dirname(this.cacheFile), { recursive: true });
    writeFileSync(this.cacheFile, JSON.stringify(Object.fromEntries(this.cache)));
  }
}

function parse(response: unknown, questions: Question[]): Record<string, { choice: string; p: number }> {
  const answers = (response as DecisionResponse).answers ?? {};
  const out: Record<string, { choice: string; p: number }> = {};
  for (const q of questions) {
    const probabilities = answers[q.id]?.probabilities;
    if (!probabilities) continue;
    const [choice, p] = Object.keys(q.options)
      .map((option) => [option, probabilities[option] ?? 0] as const)
      .reduce((best, next) => (next[1] > best[1] ? next : best));
    out[q.id] = { choice, p };
  }
  return out;
}
