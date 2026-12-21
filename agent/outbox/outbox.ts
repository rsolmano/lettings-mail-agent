import { and, eq } from "drizzle-orm";
import type { Message } from "../../contract/types.ts";
import { type Api, ApiError } from "../api.ts";
import { SYNC_INTERVAL_MS } from "../mail/sync.ts";
import { URGENCIES, type EmailPurpose } from "../rules/vocabulary.ts";
import type { Store } from "../store/db.ts";
import { stamped } from "../store/history.ts";
import { caseMessages, cases, events, messages, outbox } from "../store/schema.ts";

export const SEND_ATTEMPTS = 3;
export const RETRY_AFTER_MS = 5_000;

export interface OutgoingEmail {
  caseId: number;
  toEmail: string;
  toName: string | null;
  toRole: string;
  purpose: EmailPurpose;
  reminder?: boolean;
  inReplyTo: string | null;
  subject: string | null;
  text: string;
}

type Transaction = Parameters<Parameters<Store["db"]["transaction"]>[0]>[0];
type OutboxRow = typeof outbox.$inferSelect;

export function queueEmails(tx: Transaction, emails: OutgoingEmail[], simQueuedAt: string | null): void {
  const queuedAt = new Date().toISOString();
  for (const email of emails) tx.insert(outbox).values({ ...email, queuedAt, simQueuedAt }).run();
}

export class Outbox {
  private running: Promise<void> | null = null;
  private runAgain = false;
  private readonly retryAt = new Map<number, number>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;

  constructor(
    private readonly api: Api,
    private readonly store: Store,
    private readonly retryAfterMs = RETRY_AFTER_MS,
  ) {}

  async start(intervalMs = SYNC_INTERVAL_MS): Promise<void> {
    for (const row of this.store.db.select().from(outbox).where(eq(outbox.status, "sending")).all()) {
      await this.settleUnknown(row).catch((error) => console.error(`outbox: could not check email ${row.id}, will retry: ${reason(error)}`));
    }
    this.timer = setInterval(() => void this.trigger(), intervalMs);
    void this.trigger();
  }

  trigger(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.running) {
      this.runAgain = true;
      return this.running;
    }
    this.running = this.sendUntilNothingIsQueued().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await this.running;
  }

  private async sendUntilNothingIsQueued(): Promise<void> {
    do {
      this.runAgain = false;
      try {
        let next = this.nextQueued();
        while (next && !this.stopped) {
          await this.deliver(next);
          next = this.nextQueued();
        }
      } catch (error) {
        console.error(`outbox: sending stopped, will retry: ${reason(error)}`);
      }
    } while (this.runAgain && !this.stopped);
  }

  private nextQueued(): OutboxRow | undefined {
    const now = Date.now();
    return this.store.db
      .select({ row: outbox, urgency: cases.urgency })
      .from(outbox)
      .innerJoin(cases, eq(cases.id, outbox.caseId))
      .where(eq(outbox.status, "queued"))
      .all()
      .filter(({ row }) => (this.retryAt.get(row.id) ?? 0) <= now)
      .sort((a, b) => URGENCIES.indexOf(a.urgency) - URGENCIES.indexOf(b.urgency) || a.row.id - b.row.id)[0]?.row;
  }

  private async deliver(row: OutboxRow): Promise<void> {
    const claimed = this.store.db
      .update(outbox)
      .set({ status: "sending", attempts: row.attempts + 1 })
      .where(and(eq(outbox.id, row.id), eq(outbox.status, "queued")))
      .returning()
      .all()[0];
    if (!claimed) return;
    try {
      const message = await this.api.send({
        to: [claimed.toEmail],
        text: claimed.text,
        ...(claimed.inReplyTo ? { in_reply_to: claimed.inReplyTo } : {}),
        ...(claimed.subject ? { subject: claimed.subject } : {}),
      });
      this.recordSent(claimed, message);
    } catch (error) {
      if (refused(error)) return this.giveUp(claimed, reason(error));
      console.error(`outbox: email ${claimed.id} may or may not have gone (${reason(error)}); checking before sending again`);
      await this.settleUnknown(claimed);
    }
  }

  private async settleUnknown(row: OutboxRow): Promise<void> {
    const found = await this.findSent(row);
    if (found) return this.recordSent(row, found);
    if (row.attempts >= SEND_ATTEMPTS) return this.giveUp(row, `not sent after ${row.attempts} attempts`);
    this.store.db.update(outbox).set({ status: "queued" }).where(eq(outbox.id, row.id)).run();
    this.retryAt.set(row.id, Date.now() + this.retryAfterMs);
  }

  private async findSent(row: OutboxRow): Promise<Message | null> {
    let cursor: string | null = null;
    do {
      const page = await this.api.listOutbound(row.simQueuedAt, cursor);
      const match = page.messages.find(
        (message) =>
          message.to.some((to) => to.email.toLowerCase() === row.toEmail.toLowerCase()) &&
          (message.in_reply_to ?? null) === row.inReplyTo &&
          message.text === row.text,
      );
      if (match) return match;
      cursor = page.next_cursor;
    } while (cursor);
    return null;
  }

  private recordSent(row: OutboxRow, message: Message): void {
    const now = new Date().toISOString();
    this.store.db.transaction((tx) => {
      tx.update(outbox).set({ status: "sent", messageId: message.id, sentAt: now, error: null }).where(eq(outbox.id, row.id)).run();
      tx.insert(messages)
        .values({
          id: message.id,
          threadId: message.thread_id,
          fromEmail: message.from.email,
          subject: message.subject,
          date: message.date,
          raw: message,
          storedAt: now,
          status: "done",
          direction: "outbound",
        })
        .onConflictDoNothing()
        .run();
      tx.insert(caseMessages)
        .values({ caseId: row.caseId, messageId: message.id, event: "sent", asks: false, handledAt: now })
        .onConflictDoNothing()
        .run();
      tx.insert(events)
        .values(stamped(this.store)({ type: "mail.sent", caseId: row.caseId, messageId: message.id, data: { purpose: row.purpose, to: row.toEmail }, why: row.purpose }))
        .run();
    });
    this.retryAt.delete(row.id);
    console.log(`outbox: sent ${message.id} to ${row.toEmail} (${row.purpose}, case #${row.caseId})`);
  }

  private giveUp(row: OutboxRow, why: string): void {
    const entry = stamped(this.store);
    const handover = `could not send the ${row.purpose.replaceAll("_", " ")} email to ${row.toEmail}: ${why}`;
    this.store.db.transaction((tx) => {
      tx.update(outbox).set({ status: "failed", error: why }).where(eq(outbox.id, row.id)).run();
      tx.insert(events).values(entry({ type: "mail.send_failed", caseId: row.caseId, data: { purpose: row.purpose, to: row.toEmail }, why })).run();
      const moved = tx
        .update(cases)
        .set({ control: "handed_over", handoverReason: handover })
        .where(and(eq(cases.id, row.caseId), eq(cases.control, "agent")))
        .returning({ id: cases.id })
        .all();
      if (moved.length > 0) tx.insert(events).values(entry({ type: "case.handed_over", caseId: row.caseId, why: handover })).run();
    });
    this.retryAt.delete(row.id);
    console.error(`outbox: gave up on email ${row.id} to ${row.toEmail}: ${why}`);
  }
}

function refused(error: unknown): boolean {
  return error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
