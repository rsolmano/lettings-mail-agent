import { afterEach, describe, expect, test } from "bun:test";
import { z } from "zod";
import { createApi } from "../api.ts";
import { IN_MEMORY, openStore, type Store } from "../store/db.ts";
import { events } from "../store/schema.ts";
import { type FakeServer, fakeServer } from "../testing/fake-server.ts";
import { createLlm, LlmError } from "./llm.ts";

const TradeSchema = z.object({ trade: z.string().describe("The trade the repair needs.") });

const extractRequest = {
  purpose: "understand msg_1",
  messageId: "msg_1",
  model: "anthropic/claude-haiku-5.5",
  system: "You read lettings mail.",
  user: "The front door does not lock.",
  name: "trade",
  schema: TradeSchema,
  maxTokens: 500,
};

function completion(content: string | null, extra: { finish_reason?: string; refusal?: string } = {}) {
  return {
    id: "gen_1",
    object: "chat.completion",
    created: 1_776_000_000,
    model: "anthropic/claude-haiku-5.5",
    choices: [
      {
        index: 0,
        message: { role: "assistant", content, refusal: extra.refusal ?? null },
        finish_reason: extra.finish_reason ?? "stop",
      },
    ],
    usage: { prompt_tokens: 120, completion_tokens: 8, total_tokens: 128 },
  };
}

function answer(content: string | null, callId = "call_1", extra = {}) {
  return Response.json(completion(content, extra), { headers: { "x-sim-call-id": callId } });
}

describe("llm", () => {
  let server: FakeServer | undefined;
  let store: Store | undefined;
  afterEach(() => {
    server?.stop();
    store?.close();
    server = store = undefined;
  });

  function llmOn(target: FakeServer) {
    store = openStore(IN_MEMORY);
    return createLlm(createApi({ baseUrl: target.url, apiKey: "k" }), store);
  }

  function modelEvents() {
    return store!.db.select().from(events).all();
  }

  test("asks for structured output with the schema, the purpose as the first line, and an output cap", async () => {
    server = fakeServer();
    server.answerChatWith(() => answer('{"trade":"locks"}'));
    await llmOn(server).extract(extractRequest);

    const [request] = server.modelRequests;
    expect(request?.path).toBe("/v1/chat/completions");
    expect(request?.body).toMatchObject({
      model: "anthropic/claude-haiku-5.5",
      max_tokens: 500,
      messages: [
        { role: "system", content: "Purpose: understand msg_1\n\nYou read lettings mail." },
        { role: "user", content: "The front door does not lock." },
      ],
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "trade",
          strict: true,
          schema: {
            type: "object",
            properties: { trade: { type: "string", description: "The trade the repair needs." } },
            required: ["trade"],
          },
        },
      },
    });
  });

  test("returns the parsed answer and records the call with its id, usage, input and output, so it can be replayed", async () => {
    server = fakeServer();
    server.answerChatWith(() => answer('{"trade":"locks"}', "call_42"));
    const output = await llmOn(server).extract(extractRequest);

    expect(output).toEqual({ trade: "locks" });
    expect(modelEvents()).toEqual([
      expect.objectContaining({
        type: "model.called",
        messageId: "msg_1",
        data: expect.objectContaining({
          purpose: "understand msg_1",
          model: "anthropic/claude-haiku-5.5",
          callId: "call_42",
          usage: { prompt_tokens: 120, completion_tokens: 8, total_tokens: 128 },
          input: {
            messages: [
              { role: "system", content: "Purpose: understand msg_1\n\nYou read lettings mail." },
              { role: "user", content: "The front door does not lock." },
            ],
            schema: "trade",
          },
          output: { trade: "locks" },
        }),
      }),
    ]);
  });

  test("refuses an answer that does not fit the schema, and still records the call's id", async () => {
    server = fakeServer();
    server.answerChatWith(() => answer('{"trade":7}'));
    await expect(llmOn(server).extract(extractRequest)).rejects.toBeInstanceOf(LlmError);
    expect(modelEvents()[0]?.data).toMatchObject({ callId: "call_1", error: expect.stringContaining("schema") });
  });

  test("refuses an answer that is not JSON, empty, cut off or refused", async () => {
    server = fakeServer();
    const llm = llmOn(server);
    server.answerChatWith(() => answer("Locks."));
    await expect(llm.extract(extractRequest)).rejects.toThrow("not JSON");
    server.answerChatWith(() => answer(null));
    await expect(llm.extract(extractRequest)).rejects.toThrow("empty");
    server.answerChatWith(() => answer('{"tra', "call_1", { finish_reason: "length" }));
    await expect(llm.extract(extractRequest)).rejects.toThrow("cut off");
    server.answerChatWith(() => answer(null, "call_1", { refusal: "I can't help with that." }));
    await expect(llm.extract(extractRequest)).rejects.toThrow("refused");
  });

  test("records a call the server refuses, with the contract's error code, and does not retry it", async () => {
    server = fakeServer();
    server.answerChatWith(() =>
      Response.json({ error: { code: "model_not_allowed", message: "Not allowed" } }, { status: 400 }),
    );
    await expect(llmOn(server).extract(extractRequest)).rejects.toMatchObject({ status: 400, code: "model_not_allowed" });
    expect(modelEvents()[0]?.data).toMatchObject({ code: "model_not_allowed" });
    expect(server.modelRequests).toHaveLength(1);
  });

  test("does not retry a provider error either: every retry would be another billed call", async () => {
    server = fakeServer();
    server.answerChatWith(() => Response.json({ error: { code: "upstream_error", message: "Busy" } }, { status: 503 }));
    await expect(llmOn(server).extract(extractRequest)).rejects.toMatchObject({ status: 503 });
    expect(server.modelRequests).toHaveLength(1);
  });

  test("sends a decision request as plain state and questions and returns the answers", async () => {
    server = fakeServer();
    const answers = { trade: { type: "choice", choice: "locks", probabilities: { locks: 0.9, other: 0.1 } } };
    server.answerDecisionsWith(() => Response.json({ model: "typesafe/jev-1.16", answers }));
    const questions = {
      trade: { type: "choice" as const, instructions: "Which trade?", criteria: { locks: "Locks", other: "Other" } },
    };
    const result = await llmOn(server).decide({
      purpose: "assess msg_1",
      model: "typesafe/jev-1.16",
      state: "The front door does not lock.",
      questions,
    });

    expect(result).toEqual(answers);
    expect(server.modelRequests[0]).toEqual({
      path: "/v1/decisions",
      body: { model: "typesafe/jev-1.16", state: "The front door does not lock.", questions },
    });
  });

  test("refuses decision answers that leave a question unanswered or have the wrong shape", async () => {
    server = fakeServer();
    const llm = llmOn(server);
    const request = {
      purpose: "assess msg_1",
      model: "typesafe/jev-1.16",
      state: "x",
      questions: { trade: { type: "choice" as const, instructions: "Which trade?" } },
    };
    server.answerDecisionsWith(() => Response.json({ answers: {} }));
    await expect(llm.decide(request)).rejects.toThrow("no answer to trade");
    server.answerDecisionsWith(() => Response.json({ answers: { trade: { type: "choice", probabilities: { locks: "high" } } } }));
    await expect(llm.decide(request)).rejects.toThrow("does not fit its format");
  });
});
