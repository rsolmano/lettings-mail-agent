import OpenAI, { APIConnectionError, APIConnectionTimeoutError, APIError } from "openai";
import type { ChatCompletion, ChatCompletionCreateParamsNonStreaming } from "openai/resources/chat/completions";
import type {
  ApiError as ApiErrorBody,
  ContactList,
  DecisionRequest,
  Message,
  MessageList,
  Role,
  SendMessage,
  Subscribed,
} from "../contract/types.ts";
import type { Config } from "./config.ts";
import { POLICY } from "./rules/policy.ts";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export type Api = ReturnType<typeof createApi>;

export const INBOX_PAGE_SIZE = 100;
export const MODEL_TIMEOUT_MS = POLICY.modelTimeoutMs;
export const SEND_TIMEOUT_MS = 30_000;
export const CALL_ID_HEADER = "x-sim-call-id";

export type ContactFilter = { email: string } | { role: Role };

export interface ModelAnswer<T> {
  body: T;
  callId: string | null;
}

interface Answer {
  data: unknown;
  headers: Headers;
}

export function createApi({ baseUrl, apiKey }: Pick<Config, "baseUrl" | "apiKey">) {
  const models = new OpenAI({ baseURL: `${baseUrl}/v1`, apiKey, maxRetries: 0, timeout: MODEL_TIMEOUT_MS });

  async function send(method: string, path: string, body?: unknown, timeoutMs?: number): Promise<Answer> {
    const init: RequestInit = { method, headers: { authorization: `Bearer ${apiKey}` } };
    if (body !== undefined) {
      init.headers = { ...init.headers, "content-type": "application/json" };
      init.body = JSON.stringify(body);
    }
    if (timeoutMs !== undefined) init.signal = AbortSignal.timeout(timeoutMs);

    let res: Response;
    try {
      res = await fetch(`${baseUrl}${path}`, init);
    } catch (error) {
      if (error instanceof DOMException && error.name === "TimeoutError") {
        throw new ApiError(0, "timeout", `${method} ${path}: no answer within ${timeoutMs} ms`);
      }
      const reason = error instanceof Error ? error.message : String(error);
      throw new ApiError(0, "unreachable", `${method} ${path}: cannot reach ${baseUrl} (${reason})`);
    }

    const data: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const e = (data as ApiErrorBody | null)?.error;
      throw new ApiError(res.status, e?.code ?? "http_error", `${method} ${path}: ${res.status} ${e?.message ?? res.statusText}`);
    }
    return { data, headers: res.headers };
  }

  async function request<T>(method: string, path: string, body?: unknown, timeoutMs?: number): Promise<T> {
    return (await send(method, path, body, timeoutMs)).data as T;
  }

  async function chat(body: ChatCompletionCreateParamsNonStreaming): Promise<ModelAnswer<ChatCompletion>> {
    const path = "POST /v1/chat/completions";
    try {
      const { data, response } = await models.chat.completions.create(body).withResponse();
      return { body: data, callId: response.headers.get(CALL_ID_HEADER) };
    } catch (error) {
      if (error instanceof APIConnectionTimeoutError) {
        throw new ApiError(0, "timeout", `${path}: no answer within ${MODEL_TIMEOUT_MS} ms`);
      }
      if (error instanceof APIConnectionError) throw new ApiError(0, "unreachable", `${path}: cannot reach ${baseUrl}`);
      if (error instanceof APIError) {
        throw new ApiError(error.status ?? 0, error.code ?? "http_error", `${path}: ${error.status} ${error.message}`);
      }
      throw error;
    }
  }

  return {
    subscribe: (url: string) => request<Subscribed>("POST", "/subscriptions", { url }),
    listInbound: (cursor: string | null) => {
      const query = new URLSearchParams({ direction: "inbound", limit: String(INBOX_PAGE_SIZE) });
      if (cursor) query.set("cursor", cursor);
      return request<MessageList>("GET", `/messages?${query}`);
    },
    send: (message: SendMessage) => request<Message>("POST", "/messages", message, SEND_TIMEOUT_MS),
    listOutbound: (since: string | null, cursor: string | null) => {
      const query = new URLSearchParams({ direction: "outbound", limit: String(INBOX_PAGE_SIZE) });
      if (since) query.set("since", since);
      if (cursor) query.set("cursor", cursor);
      return request<MessageList>("GET", `/messages?${query}`);
    },
    findContacts: async (filter: ContactFilter) => {
      const query = new URLSearchParams(filter);
      const { contacts } = await request<ContactList>("GET", `/contacts?${query}`);
      return contacts;
    },
    chat,
    decide: async (body: DecisionRequest): Promise<ModelAnswer<unknown>> => {
      const { data, headers } = await send("POST", "/v1/decisions", body, MODEL_TIMEOUT_MS);
      return { body: data, callId: headers.get(CALL_ID_HEADER) };
    },
  };
}
