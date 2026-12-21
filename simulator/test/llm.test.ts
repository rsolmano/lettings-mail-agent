import { afterEach, expect, test } from "bun:test";
import { LlmRouter } from "../llm.ts";
import { startSim, tinyScenario } from "./harness.ts";

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((f) => f()));

interface Seen {
  path: string;
  auth: string | null;
  body: Record<string, unknown>;
}

function fakeUpstream() {
  const seen: Seen[] = [];
  const srv = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (req) => {
      const body = (await req.json()) as Record<string, unknown>;
      seen.push({ path: new URL(req.url).pathname, auth: req.headers.get("authorization"), body });
      if (body.model === "z-ai/glm-5.4") return Response.json({ error: { message: "Rate limited", code: 429 } }, { status: 429 });
      if (body.model === "google/gemma-4-31b-it") {
        const broken = new ReadableStream({
          async pull(c) {
            c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "Hel" } }] })}\n\n`));
            await Bun.sleep(20);
            c.error(new Error("connection reset"));
          },
        });
        return new Response(broken, { headers: { "content-type": "text/event-stream" } });
      }
      if (body.model === "qwen/qwen4-35b-a3b") {
        return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("{")); } }), { headers: { "content-type": "application/json" } });
      }
      if (new URL(req.url).pathname.endsWith("/decisions")) {
        return Response.json({ model: body.model, answers: {}, usage: { input_tokens: 370, output_tokens: 61, cost: 0.00000777 } });
      }
      if (body.stream) {
        const chunks = [
          { choices: [{ delta: { content: "Hel" } }] },
          { choices: [{ delta: { content: "lo" } }] },
          { choices: [], usage: { prompt_tokens: 12, completion_tokens: 2, cost: 0.00003 } },
        ];
        const sse = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
        return new Response(sse, { headers: { "content-type": "text/event-stream" } });
      }
      return Response.json({ choices: [{ message: { role: "assistant", content: "Hello" } }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.0001 } });
    },
  });
  cleanups.push(() => srv.stop(true));
  return { seen, base: `http://127.0.0.1:${srv.port}/api/v1` };
}

function setup(upstreamKey?: string, timeoutMs?: number) {
  const up = fakeUpstream();
  const llm = new LlmRouter({ upstreamKey, upstreamBaseUrl: up.base, now: () => "2026-04-13T09:00:00.000Z", timeoutMs });
  const s = startSim({ scenarios: [tinyScenario] }, { llm });
  cleanups.push(s.stop);
  const post = (path: string, body: unknown) => s.api(path, { method: "POST", body: JSON.stringify(body) });
  return { s, llm, up, post };
}

const chat = { model: "anthropic/claude-haiku-5.5", messages: [{ role: "user", content: "Hi" }], temperature: 0 };

test("lists exactly the fifteen configured models", async () => {
  const { s } = setup("or_key");
  const body = await (await s.api("/v1/models")).json();
  expect(body.data).toHaveLength(15);
  expect(body.data.map((m: { id: string }) => m.id)).toContain("typesafe/jev-1.16");
});

test("refuses models outside the allow-list, and decision models on chat", async () => {
  const { post, up } = setup("or_key");
  const res = await post("/v1/chat/completions", { ...chat, model: "openai/gpt-4o" });
  expect(res.status).toBe(400);
  expect((await res.json()).error.code).toBe("model_not_allowed");
  const wrong = await post("/v1/chat/completions", { ...chat, model: "typesafe/jev-1.16" });
  expect((await wrong.json()).error.message).toContain("/v1/decisions");
  expect(up.seen).toHaveLength(0);
});

test("without an upstream key, allowed models answer 503 upstream_not_configured", async () => {
  const { post } = setup(undefined);
  const res = await post("/v1/chat/completions", chat);
  expect(res.status).toBe(503);
  expect((await res.json()).error.code).toBe("upstream_not_configured");
});

test("forwards chat unchanged with the upstream key and logs tokens and cost", async () => {
  const { post, up, llm } = setup("or_key");
  const res = await post("/v1/chat/completions", chat);
  expect(res.status).toBe(200);
  expect(res.headers.get("x-sim-call-id")).toStartWith("call_");
  expect((await res.json()).choices[0].message.content).toBe("Hello");
  expect(up.seen[0]).toEqual({ path: "/api/v1/chat/completions", auth: "Bearer or_key", body: chat });
  expect(llm.calls[0]).toMatchObject({ model: chat.model, status: 200, input_tokens: 10, output_tokens: 5, cost: 0.0001 });
});

test("streams pass through and the usage chunk is logged", async () => {
  const { post, up, llm } = setup("or_key");
  const res = await post("/v1/chat/completions", { ...chat, stream: true });
  const text = await res.text();
  expect(text).toContain('"content":"Hel"');
  expect(text).toContain("[DONE]");
  expect(up.seen[0]!.body.stream_options).toEqual({ include_usage: true });
  await Bun.sleep(10);
  expect(llm.calls[0]).toMatchObject({ stream: true, input_tokens: 12, output_tokens: 2, cost: 0.00003 });
});

test("decisions are forwarded in their own format", async () => {
  const { post, up, llm } = setup("or_key");
  const req = { model: "typesafe/jev-1.16", state: "The front door no longer locks.", questions: { trade: { type: "choice", criteria: { locksmith: "Locks" } } } };
  const res = await post("/v1/decisions", req);
  expect(res.status).toBe(200);
  expect(up.seen[0]).toEqual({ path: "/api/v1/decisions", auth: "Bearer or_key", body: req });
  expect(llm.calls[0]).toMatchObject({ endpoint: "decisions", input_tokens: 370, cost: 0.00000777 });
  expect((await post("/v1/decisions", { ...req, model: "anthropic/claude-haiku-5.5" })).status).toBe(400);
});

test("upstream errors come back as they are and are logged", async () => {
  const { post, llm } = setup("or_key");
  const res = await post("/v1/chat/completions", { ...chat, model: "z-ai/glm-5.4" });
  expect(res.status).toBe(429);
  expect(llm.calls[0]).toMatchObject({ status: 429, error: "Rate limited" });
});

test("there are no other /v1 routes", async () => {
  const { post } = setup("or_key");
  expect((await post("/v1/embeddings", { model: "x", input: "y" })).status).toBe(404);
});

test("a stream that breaks off is logged as failed and does not take the simulator down", async () => {
  const { post, llm } = setup("or_key");
  const res = await post("/v1/chat/completions", { ...chat, model: "google/gemma-4-31b-it", stream: true });
  await res.text().catch(() => "");
  await Bun.sleep(50);
  expect(llm.calls[0]).toMatchObject({ status: 502 });
  expect(llm.calls[0]!.error).toStartWith("Stream broke off");
  expect((await post("/v1/chat/completions", chat)).status).toBe(200);
});

test("a response body that never completes answers 502 and is logged as failed", async () => {
  const { post, llm } = setup("or_key", 100);
  const res = await post("/v1/chat/completions", { ...chat, model: "qwen/qwen4-35b-a3b" });
  expect(res.status).toBe(502);
  expect((await res.json()).error.code).toBe("upstream_error");
  expect(llm.calls[0]).toMatchObject({ status: 502 });
  expect(llm.calls[0]!.error).toStartWith("Reading the upstream response failed");
});

test("request parameters such as metadata are logged apart from the content", async () => {
  const { post, llm } = setup("or_key");
  const long = "x".repeat(10_000);
  await post("/v1/chat/completions", {
    ...chat,
    messages: [{ role: "system", content: long }],
    metadata: { purpose: "triage" },
    tools: [{ type: "function", function: { name: "send_email" } }],
  });
  expect(JSON.parse(llm.calls[0]!.params)).toEqual({ model: chat.model, temperature: 0, metadata: { purpose: "triage" }, tools: ["send_email"] });
});
