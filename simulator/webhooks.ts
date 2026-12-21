import type { Message, Subscribed, Subscription, WebhookPayload } from "../contract/types.ts";
import { signWebhook } from "../contract/signature.ts";
import type { SimClock } from "./clock.ts";
import { ApiFailure } from "./errors.ts";
import { newId } from "./ids.ts";

export type Fault = "drop" | "duplicate" | "reorder";
export const FAULTS: readonly Fault[] = ["drop", "duplicate", "reorder"];

export interface FaultRates {
  drop: number;
  duplicate: number;
  reorder: number;
}

export interface DeliveryRecord {
  event_id: string;
  type: WebhookPayload["type"];
  message_id: string | null;
  attempt: number;
  fault: Fault | null;
  ok: boolean;
  http_status: number | null;
  error: string | null;
  sim_at: string;
  real_at: string;
}

export interface WebhookOptions {
  /** Real-time waits before retries 1..n of a failed delivery (contract: 2, 5 and 15 s). */
  retryDelaysMs: number[];
  timeoutMs: number;
  /** Real-time limit on holding a `reorder`ed event when no later event comes to overtake it. */
  holdMs: number;
  random: () => number;
}

export const DEFAULT_WEBHOOK_OPTIONS: Omit<WebhookOptions, "random"> = {
  retryDelaysMs: [2000, 5000, 15000],
  timeoutMs: 5000,
  holdMs: 5000,
};

/**
 * Delivers signed webhooks to the one subscribed URL. Faults model the contract's warnings:
 * `drop` never delivers, `duplicate` delivers the same event twice, `reorder` holds the event until
 * the next one has been delivered (or `holdMs` passes).
 */
export class WebhookDispatcher {
  subscription: Subscription | null = null;
  rates: FaultRates = { drop: 0, duplicate: 0, reorder: 0 };
  readonly queued: Fault[] = [];
  readonly log: DeliveryRecord[] = [];
  private readonly events = new Map<string, WebhookPayload>();
  private held: WebhookPayload[] = [];
  private readonly inFlight = new Set<Promise<void>>();
  private stopped = false;

  constructor(
    private readonly clock: SimClock,
    private readonly opts: WebhookOptions,
  ) {}

  async subscribe(url: unknown): Promise<Subscribed> {
    if (typeof url !== "string" || !/^https?:\/\/[^\s]+$/i.test(url) || !URL.canParse(url)) {
      throw new ApiFailure(422, "validation_error", "url must be an http(s) URL.");
    }
    this.subscription = {
      id: newId("sub"),
      url,
      secret: `whsec_${newId("x", 24).slice(2)}`,
      created_at: this.clock.nowIso(),
    };
    const ping: WebhookPayload = { id: newId("evt"), type: "ping", created_at: this.clock.nowIso(), data: {} };
    const r = await this.attempt(ping, 1, null);
    return { subscription: this.subscription, ping: { delivered: r.ok, http_status: r.http_status, error: r.error } };
  }

  messageReceived(msg: Message): void {
    const event: WebhookPayload = {
      id: newId("evt"),
      type: "message.received",
      created_at: msg.date,
      data: { message_id: msg.id, thread_id: msg.thread_id },
    };
    this.events.set(msg.id, event);
    const fault = this.queued.shift() ?? this.rollFault();
    if (fault === "drop") {
      this.record(event, 0, fault, false, null, "dropped by fault injection");
    } else if (fault === "reorder") {
      this.held.push(event);
      this.record(event, 0, fault, false, null, "held back to arrive out of order");
      setTimeout(() => this.release(event), this.opts.holdMs);
    } else {
      const delivery = this.track(this.deliver(event, fault));
      if (this.held.length) {
        const overtaken = this.held;
        this.held = [];
        void delivery.then(() => overtaken.forEach((e) => this.track(this.deliver(e, "reorder"))));
      }
    }
  }

  /** Delivers an already-sent message's event again, with the same event id. */
  redeliver(messageId: string): boolean {
    const event = this.events.get(messageId);
    if (!event) return false;
    this.track(this.deliver(event, "duplicate"));
    return true;
  }

  flushHeld(): void {
    for (const e of [...this.held]) this.release(e);
  }

  /** Resolves once no delivery or retry is in flight (held events stay held). */
  async settle(): Promise<void> {
    while (this.inFlight.size) await Promise.allSettled([...this.inFlight]);
  }

  stop(): void {
    this.stopped = true;
    this.held = [];
  }

  private release(event: WebhookPayload): void {
    const i = this.held.indexOf(event);
    if (i < 0) return;
    this.held.splice(i, 1);
    this.track(this.deliver(event, "reorder"));
  }

  private rollFault(): Fault | null {
    const r = this.opts.random();
    let acc = 0;
    for (const f of FAULTS) {
      acc += this.rates[f];
      if (r < acc) return f;
    }
    return null;
  }

  private track(p: Promise<void>): Promise<void> {
    this.inFlight.add(p);
    void p.finally(() => this.inFlight.delete(p));
    return p;
  }

  private async deliver(event: WebhookPayload, fault: Fault | null): Promise<void> {
    await this.withRetries(event, fault);
    if (fault === "duplicate") await this.withRetries(event, fault);
  }

  private async withRetries(event: WebhookPayload, fault: Fault | null): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      if (this.stopped) return;
      const r = await this.attempt(event, attempt, fault);
      const wait = this.opts.retryDelaysMs[attempt - 1];
      if (r.ok || wait === undefined || !this.subscription) return;
      await Bun.sleep(wait);
    }
  }

  private async attempt(event: WebhookPayload, attempt: number, fault: Fault | null): Promise<DeliveryRecord> {
    const sub = this.subscription;
    if (!sub) return this.record(event, attempt, fault, false, null, "no subscription");
    const body = JSON.stringify(event);
    const ts = Math.floor(Date.now() / 1000).toString();
    try {
      const res = await fetch(sub.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-sim-timestamp": ts,
          "x-sim-signature": signWebhook(sub.secret, ts, body),
          "x-sim-event-id": event.id,
          "x-sim-delivery-attempt": String(attempt),
        },
        body,
        signal: AbortSignal.timeout(this.opts.timeoutMs),
      });
      await res.arrayBuffer().catch(() => undefined);
      return this.record(event, attempt, fault, res.ok, res.status, res.ok ? null : `HTTP ${res.status}`);
    } catch (err) {
      return this.record(event, attempt, fault, false, null, err instanceof Error ? err.message : String(err));
    }
  }

  private record(
    event: WebhookPayload,
    attempt: number,
    fault: Fault | null,
    ok: boolean,
    status: number | null,
    error: string | null,
  ): DeliveryRecord {
    const rec: DeliveryRecord = {
      event_id: event.id,
      type: event.type,
      message_id: event.data.message_id ?? null,
      attempt,
      fault,
      ok,
      http_status: status,
      error,
      sim_at: this.clock.nowIso(),
      real_at: new Date().toISOString(),
    };
    this.log.push(rec);
    return rec;
  }
}
