import { verifyWebhook } from "../contract/signature.ts";
import { WEBHOOK_HEADERS, type WebhookPayload } from "../contract/types.ts";
import type { Api } from "./api.ts";

export const WEBHOOK_PATH = "/webhook";

export class SubscribeError extends Error {}

export class Webhook {
  private secret: string | null = null;

  constructor(private readonly onMessageReceived: () => void = () => {}) {}

  async subscribe(api: Api, url: string): Promise<void> {
    const { subscription, ping } = await api.subscribe(url);
    this.secret = subscription.secret;
    if (!ping.delivered) {
      const reason = ping.error ?? `HTTP ${ping.http_status}`;
      throw new SubscribeError(
        `subscribed ${url}, but the server's ping did not reach it (${reason}). Is AGENT_PUBLIC_URL right and the tunnel running?`,
      );
    }
    console.log(`webhook: subscribed ${url}`);
  }

  async handle(req: Request): Promise<Response> {
    const raw = await req.text();
    if (!this.isTrusted(req, raw)) return new Response("Invalid signature", { status: 401 });

    const event = parse(raw);
    if (!event) return new Response("Invalid JSON", { status: 400 });

    const message = event.data.message_id ? ` ${event.data.message_id}` : "";
    const attempt = req.headers.get(WEBHOOK_HEADERS.attempt) ?? "?";
    console.log(`webhook: ${event.type}${message} (event ${event.id}, attempt ${attempt})`);
    if (event.type === "message.received") this.onMessageReceived();
    return new Response("ok");
  }

  private isTrusted(req: Request, raw: string): boolean {
    if (this.secret === null) return isPing(raw);
    return verifyWebhook(
      this.secret,
      req.headers.get(WEBHOOK_HEADERS.timestamp),
      raw,
      req.headers.get(WEBHOOK_HEADERS.signature),
    );
  }
}

function isPing(raw: string): boolean {
  return parse(raw)?.type === "ping";
}

function parse(raw: string): WebhookPayload | null {
  try {
    return JSON.parse(raw) as WebhookPayload;
  } catch {
    return null;
  }
}
