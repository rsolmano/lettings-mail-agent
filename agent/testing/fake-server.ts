import { signWebhook } from "../../contract/signature.ts";
import {
  type Contact,
  type Message,
  type MessageList,
  type SendMessage,
  type Subscribe,
  type Subscribed,
  WEBHOOK_HEADERS,
  type WebhookPayload,
} from "../../contract/types.ts";
import { TEST_CONTACTS } from "./contacts.ts";

export interface FakeServerBehaviour {
  rejectKey?: boolean;
  pingFails?: boolean;
  pageSize?: number;
  readDelayMs?: number;
}

export type FakeServer = ReturnType<typeof fakeServer>;

export const AGENCY_ADDRESS = "office@harbourlane.example";

export type SendFailure = { status: number; afterSending: boolean };

export type ModelHandler = (body: Record<string, unknown>) => Response;

const noModel: ModelHandler = () =>
  Response.json({ error: { code: "upstream_unavailable", message: "No model in this test" } }, { status: 503 });

export function fakeServer(behaviour: FakeServerBehaviour = {}) {
  const secret = "whsec_test";
  const subscribed: string[] = [];
  const inbox: Message[] = [];
  const inboxReads: (string | null)[] = [];
  let failingReads = 0;
  const modelRequests: { path: string; body: Record<string, unknown> }[] = [];
  let answerChat = noModel;
  let answerDecisions = noModel;
  const contacts: Contact[] = [...TEST_CONTACTS];
  const pageSize = behaviour.pageSize ?? 100;
  const sent: Message[] = [];
  const sendFailures: SendFailure[] = [];
  let clock = "2026-04-13T09:00:00.000Z";

  const server = Bun.serve({
    port: 0,
    routes: {
      "/subscriptions": {
        POST: async (req) => {
          if (behaviour.rejectKey) {
            return Response.json({ error: { code: "unauthorized", message: "Unknown API key" } }, { status: 401 });
          }
          const { url } = (await req.json()) as Subscribe;
          subscribed.push(url);
          let ping: Subscribed["ping"] = { delivered: false, http_status: null, error: "connection refused" };
          if (!behaviour.pingFails) {
            const res = await deliverSigned(url, secret, webhookEvent("ping"));
            ping = { delivered: res.ok, http_status: res.status, error: null };
          }
          const subscription = { id: "sub_1", url, secret, created_at: new Date().toISOString() };
          return Response.json({ subscription, ping } satisfies Subscribed, { status: 201 });
        },
      },
      "/messages": {
        GET: async (req) => {
          const query = new URL(req.url).searchParams;
          if (query.get("direction") === "outbound") return Response.json(sentSince(query.get("since")));
          const cursor = query.get("cursor");
          inboxReads.push(cursor);
          if (behaviour.readDelayMs) await Bun.sleep(behaviour.readDelayMs);
          if (failingReads > 0) {
            failingReads--;
            return Response.json({ error: { code: "unavailable", message: "Try again" } }, { status: 503 });
          }
          const start = cursor ? Number(cursor.replace("pos_", "")) : 0;
          const end = Math.min(start + pageSize, inbox.length);
          const page: MessageList = {
            messages: inbox.slice(start, end),
            next_cursor: end < inbox.length ? `pos_${end}` : null,
            cursor: `pos_${end}`,
          };
          return Response.json(page);
        },
        POST: async (req) => {
          const body = (await req.json()) as SendMessage;
          const failure = sendFailures.shift();
          if (failure && !failure.afterSending) return sendError(failure.status);
          const original = body.in_reply_to ? [...inbox, ...sent].find((message) => message.id === body.in_reply_to) : undefined;
          if (body.in_reply_to && !original) {
            return Response.json({ error: { code: "not_found", message: "No such message" } }, { status: 404 });
          }
          const id = `msg_out_${sent.length + 1}`;
          const message: Message = {
            id,
            thread_id: original?.thread_id ?? `thr_${id}`,
            direction: "outbound",
            from: { email: AGENCY_ADDRESS, name: "Harbour Lane Lettings" },
            to: body.to.map((email) => ({ email })),
            cc: (body.cc ?? []).map((email) => ({ email })),
            subject: body.subject ?? (original ? `Re: ${original.subject}` : "(no subject)"),
            text: body.text,
            date: clock,
            in_reply_to: body.in_reply_to ?? null,
            headers: { message_id: `<${id}@harbourlane.example>`, in_reply_to: null, references: [] },
          };
          sent.push(message);
          if (failure) return sendError(failure.status);
          return Response.json(message, { status: 201 });
        },
      },
      "/contacts": {
        GET: (req) => {
          const query = new URL(req.url).searchParams;
          const email = query.get("email")?.toLowerCase();
          const role = query.get("role");
          const found = contacts.filter(
            (contact) => (!email || contact.email.toLowerCase() === email) && (!role || contact.role === role),
          );
          return Response.json({ contacts: found });
        },
      },
      "/v1/chat/completions": {
        POST: async (req) => {
          const body = (await req.json()) as Record<string, unknown>;
          modelRequests.push({ path: "/v1/chat/completions", body });
          return answerChat(body);
        },
      },
      "/v1/decisions": {
        POST: async (req) => {
          const body = (await req.json()) as Record<string, unknown>;
          modelRequests.push({ path: "/v1/decisions", body });
          return answerDecisions(body);
        },
      },
    },
  });

  function sentSince(since: string | null): MessageList {
    const messages = sent.filter((message) => !since || Date.parse(message.date) >= Date.parse(since));
    return { messages, next_cursor: null, cursor: `sent_${sent.length}` };
  }

  return {
    url: server.url.origin,
    modelRequests,
    addContacts: (...more: Contact[]) => contacts.push(...more),
    sent,
    failNextSends: (...failures: SendFailure[]) => sendFailures.push(...failures),
    setClock: (date: string) => {
      clock = date;
    },
    answerChatWith: (handler: ModelHandler) => {
      answerChat = handler;
    },
    answerDecisionsWith: (handler: ModelHandler) => {
      answerDecisions = handler;
    },
    secret,
    subscribed,
    inboxReads,
    receive: (...mail: Message[]) => inbox.push(...mail),
    failNextReads: (count: number) => {
      failingReads = count;
    },
    stop: () => server.stop(true),
  };
}

export function inboundMessage(
  id: string,
  from = "maya.ellis@example.com",
  subject = "Front door won't lock",
  overrides: Partial<Message> = {},
): Message {
  return {
    id,
    thread_id: `thr_${id}`,
    direction: "inbound",
    from: { email: from },
    to: [{ email: "office@harbourlane.example" }],
    cc: [],
    subject,
    text: "The key turns but the door doesn't lock.",
    date: "2026-04-13T09:02:00.000Z",
    in_reply_to: null,
    headers: { message_id: `<${id}@example.com>`, in_reply_to: null, references: [] },
    ...overrides,
  };
}

function sendError(status: number): Response {
  return Response.json({ error: { code: status >= 500 ? "unavailable" : "validation_error", message: "Send failed" } }, { status });
}

export function webhookEvent(type: WebhookPayload["type"], message_id?: string): WebhookPayload {
  return {
    id: `evt_${type}_${message_id ?? ""}`,
    type,
    created_at: new Date().toISOString(),
    data: message_id ? { message_id } : {},
  };
}

export function deliverSigned(url: string, secret: string, payload: WebhookPayload) {
  return deliver(url, payload, (timestamp, body) => signWebhook(secret, timestamp, body));
}

export function deliverForged(url: string, payload: WebhookPayload) {
  return deliver(url, payload, () => "sha256=forged");
}

function deliver(url: string, payload: WebhookPayload, sign: (timestamp: string, body: string) => string) {
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  return fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [WEBHOOK_HEADERS.timestamp]: timestamp,
      [WEBHOOK_HEADERS.signature]: sign(timestamp, body),
    },
    body,
  });
}

export async function waitUntil(condition: () => boolean, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`condition not met within ${timeoutMs} ms`);
    await Bun.sleep(5);
  }
}

export function unusedPort(): number {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = probe.port as number;
  probe.stop(true);
  return port;
}
