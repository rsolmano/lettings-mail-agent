import type { Address, Message, MessageList } from "../contract/types.ts";
import type { SimClock } from "./clock.ts";
import { ApiFailure } from "./errors.ts";
import { newId } from "./ids.ts";

export const AGENCY: Address = { email: "office@harbourlane.example", name: "Harbour Lane Lettings" };

const EMAIL =
  /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;

export interface InboundInput {
  from: Address;
  subject: string;
  text: string;
  inReplyTo?: string | null;
  cc?: Address[];
}

export class Mailbox {
  readonly messages: Message[] = [];
  private readonly byId = new Map<string, Message>();
  onInbound: (msg: Message) => void = () => {};
  onOutbound: (msg: Message) => void = () => {};

  constructor(
    private readonly clock: SimClock,
    readonly epoch: string,
    private readonly names: (email: string) => string | undefined = () => undefined,
  ) {}

  get(id: string): Message | undefined {
    return this.byId.get(id);
  }

  list(q: URLSearchParams): MessageList {
    const limitRaw = q.get("limit");
    const limit = limitRaw === null ? 50 : Number(limitRaw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new ApiFailure(422, "validation_error", "limit must be an integer from 1 to 100.");
    }
    const direction = q.get("direction");
    if (direction !== null && direction !== "inbound" && direction !== "outbound") {
      throw new ApiFailure(422, "validation_error", "direction must be inbound or outbound.");
    }
    const sinceRaw = q.get("since");
    const since = sinceRaw === null ? null : Date.parse(sinceRaw);
    if (since !== null && Number.isNaN(since)) {
      throw new ApiFailure(422, "validation_error", "since must be an ISO 8601 time.");
    }
    const cursor = q.get("cursor");
    let pos = cursor === null ? 0 : this.decodeCursor(cursor);

    const page: Message[] = [];
    let hasMore = false;
    for (; pos < this.messages.length; pos++) {
      const m = this.messages[pos]!;
      if (direction && m.direction !== direction) continue;
      if (since !== null && Date.parse(m.date) < since) continue;
      if (page.length === limit) {
        hasMore = true;
        break;
      }
      page.push(m);
    }
    const next = this.encodeCursor(pos);
    return { messages: page, next_cursor: hasMore ? next : null, cursor: next };
  }

  send(body: unknown): Message {
    if (typeof body !== "object" || body === null) {
      throw new ApiFailure(422, "validation_error", "Body must be a JSON object.");
    }
    const b = body as Record<string, unknown>;
    const to = emailList(b.to, "to", 1);
    const cc = b.cc === undefined ? [] : emailList(b.cc, "cc", 0);
    if (typeof b.text !== "string" || b.text.length < 1 || b.text.length > 20000) {
      throw new ApiFailure(422, "validation_error", "text must be a string of 1 to 20000 characters.");
    }
    if (b.subject !== undefined && (typeof b.subject !== "string" || b.subject.length > 300)) {
      throw new ApiFailure(422, "validation_error", "subject must be a string of at most 300 characters.");
    }
    let parent: Message | undefined;
    if (b.in_reply_to !== undefined) {
      if (typeof b.in_reply_to !== "string") {
        throw new ApiFailure(422, "validation_error", "in_reply_to must be a message id.");
      }
      parent = this.byId.get(b.in_reply_to);
      if (!parent) throw new ApiFailure(404, "not_found", "No message with this id.");
    }
    const subject = (b.subject as string | undefined) ?? (parent ? reSubject(parent.subject) : "(no subject)");
    const msg = this.append("outbound", AGENCY, to.map(this.address), cc.map(this.address), subject, b.text, parent);
    this.onOutbound(msg);
    return msg;
  }

  receive(input: InboundInput): Message {
    const parent = input.inReplyTo ? this.byId.get(input.inReplyTo) : undefined;
    if (input.inReplyTo && !parent) throw new ApiFailure(404, "not_found", "No message with this id.");
    const msg = this.append("inbound", input.from, [AGENCY], input.cc ?? [], input.subject, input.text, parent);
    this.onInbound(msg);
    return msg;
  }

  private address = (email: string): Address => {
    const name = this.names(email.toLowerCase());
    return name ? { email, name } : { email };
  };

  private append(
    direction: Message["direction"],
    from: Address,
    to: Address[],
    cc: Address[],
    subject: string,
    text: string,
    parent: Message | undefined,
  ): Message {
    const id = newId("msg");
    const domain = from.email.split("@")[1] ?? "example.com";
    const msg: Message = {
      id,
      thread_id: parent?.thread_id ?? newId("thr"),
      direction,
      from,
      to,
      cc,
      subject,
      text,
      date: this.clock.nowIso(),
      in_reply_to: parent?.id ?? null,
      headers: {
        message_id: `<${id}@${domain}>`,
        in_reply_to: parent?.headers.message_id ?? null,
        references: parent ? [...parent.headers.references, parent.headers.message_id] : [],
      },
    };
    this.messages.push(msg);
    this.byId.set(id, msg);
    return msg;
  }

  private encodeCursor(pos: number): string {
    return Buffer.from(`${this.epoch}:${pos}`).toString("base64url");
  }

  private decodeCursor(cursor: string): number {
    const [epoch, pos] = Buffer.from(cursor, "base64url").toString().split(":");
    const n = Number(pos);
    if (epoch !== this.epoch || !Number.isInteger(n) || n < 0) {
      throw new ApiFailure(422, "invalid_cursor", "This cursor is not valid for the mailbox (was the simulator reset?).");
    }
    return Math.min(n, this.messages.length);
  }
}

export function reSubject(subject: string): string {
  return /^re:/i.test(subject) ? subject : `Re: ${subject}`;
}

function emailList(value: unknown, field: string, min: number): string[] {
  if (!Array.isArray(value) || value.length < min || value.length > 10) {
    throw new ApiFailure(422, "validation_error", `${field} must be a list of ${min} to 10 email addresses.`);
  }
  for (const v of value) {
    if (typeof v !== "string" || !EMAIL.test(v)) {
      throw new ApiFailure(422, "validation_error", `${field} contains an invalid email address: ${String(v)}`);
    }
  }
  return value as string[];
}
