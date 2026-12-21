import { zodResponseFormat } from "openai/helpers/zod";
import type { ChatCompletion } from "openai/resources/chat/completions";
import { z } from "zod";
import { type Api, ApiError } from "../api.ts";
import type { Store } from "../store/db.ts";
import { stamped } from "../store/history.ts";
import { events } from "../store/schema.ts";

export interface CallContext {
  purpose: string;
  messageId?: string;
  caseId?: number;
}

export interface ExtractRequest<T = unknown> extends CallContext {
  model: string;
  system: string;
  user: string;
  name: string;
  schema: z.ZodType<T>;
  maxTokens: number;
}

export type DecisionQuestion = {
  type: "choice" | "noul" | "score";
  instructions: string;
  criteria?: Record<string, string>;
};

export interface DecideRequest extends CallContext {
  model: string;
  state: unknown;
  questions: Record<string, DecisionQuestion>;
}

export const DecisionAnswerSchema = z.looseObject({
  type: z.string(),
  choice: z.string().optional(),
  probabilities: z.record(z.string(), z.number()).optional(),
  confidence: z.number().optional(),
  noul: z.number().optional(),
});
export type DecisionAnswer = z.infer<typeof DecisionAnswerSchema>;
export type DecisionAnswers = Record<string, DecisionAnswer>;

const DecisionResponseSchema = z.looseObject({ answers: z.record(z.string(), DecisionAnswerSchema) });

export interface Llm {
  extract<T>(request: ExtractRequest<T>): Promise<T>;
  decide(request: DecideRequest): Promise<DecisionAnswers>;
}

export class LlmError extends Error {}

export function checkStructuredOutput<T>(name: string, schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new LlmError(`${name}: the answer does not fit its schema (${z.prettifyError(result.error)})`);
  return result.data;
}

export function checkDecisionAnswers(questions: Record<string, DecisionQuestion>, body: unknown): DecisionAnswers {
  const result = DecisionResponseSchema.safeParse(body);
  if (!result.success) throw new LlmError(`decisions: the answer does not fit its format (${z.prettifyError(result.error)})`);
  for (const name of Object.keys(questions)) {
    if (!(name in result.data.answers)) throw new LlmError(`decisions: no answer to ${name}`);
  }
  return result.data.answers;
}

export function createLlm(api: Api, store: Store): Llm {
  async function recorded<Body, T>(
    context: CallContext,
    model: string,
    input: unknown,
    call: () => Promise<{ body: Body; callId: string | null }>,
    read: (body: Body) => T,
  ): Promise<T> {
    const started = performance.now();
    let callId: string | null = null;
    let usage: unknown = null;
    try {
      const answer = await call();
      callId = answer.callId;
      usage = (answer.body as { usage?: unknown } | null)?.usage ?? null;
      const output = read(answer.body);
      record(context, { model, callId, usage, ms: elapsed(started), input, output });
      return output;
    } catch (error) {
      const code = error instanceof ApiError ? error.code : null;
      record(context, { model, callId, usage, ms: elapsed(started), input, error: reason(error), code });
      throw error;
    }
  }

  function record(context: CallContext, data: Record<string, unknown>): void {
    store.db
      .insert(events)
      .values(
        stamped(store)({
          type: "model.called",
          messageId: context.messageId ?? null,
          caseId: context.caseId ?? null,
          data: { purpose: context.purpose, ...data },
        }),
      )
      .run();
    const outcome = data.error ? `failed: ${data.error}` : "ok";
    console.log(`llm: ${context.purpose} ${data.model} ${data.ms} ms, call ${data.callId ?? "?"}, ${outcome}`);
  }

  return {
    extract<T>(request: ExtractRequest<T>): Promise<T> {
      const body = {
        model: request.model,
        messages: [
          { role: "system" as const, content: `Purpose: ${request.purpose}\n\n${request.system}` },
          { role: "user" as const, content: request.user },
        ],
        response_format: zodResponseFormat(request.schema, request.name),
        max_tokens: request.maxTokens,
      };
      return recorded(request, request.model, { messages: body.messages, schema: request.name }, () => api.chat(body), (answer) =>
        checkStructuredOutput(request.name, request.schema, structuredContent(request.name, answer)),
      );
    },

    decide(request: DecideRequest): Promise<DecisionAnswers> {
      const body = { model: request.model, state: request.state, questions: request.questions };
      return recorded(request, request.model, { state: body.state, questions: body.questions }, () => api.decide(body), (answer) =>
        checkDecisionAnswers(request.questions, answer),
      );
    },
  };
}

function structuredContent(name: string, completion: ChatCompletion): unknown {
  const choice = completion.choices[0];
  if (!choice) throw new LlmError(`${name}: the answer has no choices`);
  if (choice.message.refusal) throw new LlmError(`${name}: the model refused (${choice.message.refusal})`);
  if (choice.finish_reason === "length") throw new LlmError(`${name}: the answer was cut off at the token limit`);
  const content = choice.message.content;
  if (!content) throw new LlmError(`${name}: the answer is empty`);
  try {
    return JSON.parse(content);
  } catch {
    throw new LlmError(`${name}: the answer is not JSON`);
  }
}

function elapsed(started: number): number {
  return Math.round(performance.now() - started);
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
