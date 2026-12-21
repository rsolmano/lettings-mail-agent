import { errorResponse } from "./errors.ts";
import { newId } from "./ids.ts";

export const CHAT_MODELS = [
  "anthropic/claude-sonnet-5.5",
  "anthropic/claude-haiku-5.5",
  "anthropic/claude-opus-5.5",
  "openai/gpt-5.6-terra",
  "openai/gpt-5.6-luna",
  "google/gemini-4-hydrogen",
  "google/gemini-3.8-flash",
  "deepseek/deepseek-v4.1-flash",
  "moonshotai/kimi-k3.1-pro",
  "z-ai/glm-5.4",
  "z-ai/glm-5.3-flash",
  "qwen/qwen4-35b-a3b",
  "google/gemma-4-31b-it",
] as const;
export const DECISION_MODELS = ["typesafe/jev-1.16", "openai/gpt-6-luna-decisions"] as const;

export type CallOrigin = "agent" | "simulator";

export interface LlmCall {
  id: string;
  origin: CallOrigin;
  endpoint: "chat" | "decisions";
  model: string;
  stream: boolean;
  sim_at: string;
  real_at: string;
  status: number;
  latency_ms: number;
  input_tokens: number | null;
  output_tokens: number | null;
  cost: number | null;
  error: string | null;
  params: string;
  request: string;
  response: string;
}

export interface LlmOptions {
  upstreamKey?: string;
  upstreamBaseUrl?: string;
  now: () => string;
  timeoutMs?: number;
}

const SNIPPET = 4000;
const clip = (s: string) => (s.length > SNIPPET ? `${s.slice(0, SNIPPET)}… (${s.length} chars)` : s);

const oaiError = (status: number, code: string, message: string) => errorResponse(status, code, message, "invalid_request_error");

export class LlmRouter {
  readonly calls: LlmCall[] = [];

  constructor(private readonly opts: LlmOptions) {}

  get configured(): boolean {
    return Boolean(this.opts.upstreamKey);
  }

  totals(origin: CallOrigin = "agent") {
    const calls = this.calls.filter((c) => c.origin === origin);
    return {
      calls: calls.length,
      cost: calls.reduce((sum, c) => sum + (c.cost ?? 0), 0),
      input_tokens: calls.reduce((sum, c) => sum + (c.input_tokens ?? 0), 0),
      output_tokens: calls.reduce((sum, c) => sum + (c.output_tokens ?? 0), 0),
    };
  }

  decide = async (body: Record<string, unknown>): Promise<unknown> => {
    const req = new Request("http://simulator/v1/decisions", { method: "POST", body: JSON.stringify(body) });
    const res = await this.handle(req, "/v1/decisions", "simulator");
    const text = await res.text();
    if (!res.ok) throw new Error(`decisions ${res.status}: ${text.slice(0, 200)}`);
    return JSON.parse(text);
  };

  clear(): void {
    this.calls.length = 0;
  }

  handle = async (req: Request, path: string, origin: CallOrigin = "agent"): Promise<Response> => {
    if (path === "/v1/models" && req.method === "GET") {
      const data = [...CHAT_MODELS, ...DECISION_MODELS].map((id) => ({ id, object: "model", owned_by: id.split("/")[0] }));
      return Response.json({ object: "list", data });
    }
    const endpoint = path === "/v1/chat/completions" ? "chat" : path === "/v1/decisions" ? "decisions" : null;
    if (!endpoint || req.method !== "POST") return oaiError(404, "not_found", "No such route. There are no embeddings, no Responses API and no provider-native routes.");

    const raw = await req.text();
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return oaiError(400, "invalid_json", "Body must be valid JSON.");
    }
    const model = typeof body.model === "string" ? body.model : "";
    const allowed: readonly string[] = endpoint === "chat" ? CHAT_MODELS : DECISION_MODELS;
    if (!allowed.includes(model)) {
      const hint = endpoint === "chat" && (DECISION_MODELS as readonly string[]).includes(model) ? " Decision models are served by POST /v1/decisions." : "";
      return oaiError(400, "model_not_allowed", `Model ${JSON.stringify(model)} is not allowed for this key.${hint}`);
    }
    if (!this.opts.upstreamKey) {
      return errorResponse(503, "upstream_not_configured", "The simulator has no OPENROUTER_API_KEY, so it cannot call models.", "server_error");
    }

    const params = requestParams(body);
    const stream = endpoint === "chat" && body.stream === true;
    if (stream && !(body.stream_options as { include_usage?: boolean } | undefined)?.include_usage) {
      body.stream_options = { ...(body.stream_options as object | undefined), include_usage: true };
    }
    const call: LlmCall = {
      id: newId("call"),
      origin,
      endpoint,
      model,
      stream,
      sim_at: this.opts.now(),
      real_at: new Date().toISOString(),
      status: 0,
      latency_ms: 0,
      input_tokens: null,
      output_tokens: null,
      cost: null,
      error: null,
      params,
      request: clip(raw),
      response: "",
    };
    this.calls.push(call);
    const started = performance.now();
    const base = (this.opts.upstreamBaseUrl ?? "https://openrouter.ai/api/v1").replace(/\/+$/, "");

    let upstream: Response;
    try {
      upstream = await fetch(`${base}/${endpoint === "chat" ? "chat/completions" : "decisions"}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.opts.upstreamKey}`,
          "content-type": "application/json",
          "x-title": "Lettings Mail Simulator",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 300_000),
      });
    } catch (err) {
      failed(call, started, err, "Upstream request failed");
      return withCallId(errorResponse(502, "upstream_error", call.error!, "server_error"), call.id);
    }

    call.status = upstream.status;
    const headers = new Headers({ "content-type": upstream.headers.get("content-type") ?? "application/json", "x-sim-call-id": call.id });
    if (stream && upstream.ok && upstream.body) {
      const [toClient, toLog] = upstream.body.tee();
      void new Response(toLog)
        .text()
        .then((text) => {
          call.latency_ms = Math.round(performance.now() - started);
          call.response = clip(text);
          recordUsage(call, lastSseUsage(text));
        })
        .catch((err: unknown) => failed(call, started, err, "Stream broke off"));
      return new Response(toClient, { status: upstream.status, headers });
    }
    let text: string;
    try {
      text = await upstream.text();
    } catch (err) {
      failed(call, started, err, "Reading the upstream response failed");
      return withCallId(errorResponse(502, "upstream_error", call.error!, "server_error"), call.id);
    }
    call.latency_ms = Math.round(performance.now() - started);
    call.response = clip(text);
    try {
      const parsed = JSON.parse(text) as { usage?: Usage; error?: { message?: string } };
      recordUsage(call, parsed.usage);
      if (!upstream.ok) call.error = parsed.error?.message ?? `HTTP ${upstream.status}`;
    } catch {
      if (!upstream.ok) call.error = `HTTP ${upstream.status}`;
    }
    return new Response(text, { status: upstream.status, headers });
  };
}

interface Usage {
  prompt_tokens?: number;
  completion_tokens?: number;
  input_tokens?: number;
  output_tokens?: number;
  cost?: number;
}

function recordUsage(call: LlmCall, usage: Usage | undefined): void {
  if (!usage) return;
  call.input_tokens = usage.prompt_tokens ?? usage.input_tokens ?? null;
  call.output_tokens = usage.completion_tokens ?? usage.output_tokens ?? null;
  call.cost = typeof usage.cost === "number" ? usage.cost : null;
}

function lastSseUsage(text: string): Usage | undefined {
  let usage: Usage | undefined;
  for (const line of text.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") continue;
    try {
      const chunk = JSON.parse(data) as { usage?: Usage };
      if (chunk.usage) usage = chunk.usage;
    } catch {
    }
  }
  return usage;
}

function failed(call: LlmCall, started: number, err: unknown, what: string): void {
  call.status = 502;
  call.latency_ms = Math.round(performance.now() - started);
  call.error = `${what}: ${err instanceof Error ? err.message : String(err)}`;
}

function requestParams(body: Record<string, unknown>): string {
  const { messages: _m, state: _s, questions, tools, ...rest } = body;
  const params: Record<string, unknown> = { ...rest };
  if (Array.isArray(tools)) params.tools = tools.map((t) => (t as { function?: { name?: string } }).function?.name ?? "?");
  if (questions && typeof questions === "object") params.questions = Object.keys(questions);
  return clip(JSON.stringify(params));
}

function withCallId(res: Response, id: string): Response {
  res.headers.set("x-sim-call-id", id);
  return res;
}
