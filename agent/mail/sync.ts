import { eq } from "drizzle-orm";
import type { Message } from "../../contract/types.ts";
import type { Api } from "../api.ts";
import type { Store } from "../store/db.ts";
import { events, messages, syncState } from "../store/schema.ts";

export const SYNC_INTERVAL_MS = 5_000;

const SYNC_STATE_ROW = 1;

export type NewMailHandler = (message: Message) => void;

export class InboxSync {
  private running: Promise<void> | null = null;
  private runAgain = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;

  constructor(
    private readonly api: Api,
    private readonly store: Store,
    private readonly onNewMail: NewMailHandler = () => {},
  ) {}

  start(intervalMs = SYNC_INTERVAL_MS): Promise<void> {
    this.timer = setInterval(() => void this.trigger(), intervalMs);
    return this.trigger();
  }

  trigger(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.running) {
      this.runAgain = true;
      return this.running;
    }
    this.running = this.syncUntilNothingIsPending().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await this.running;
  }

  private async syncUntilNothingIsPending(): Promise<void> {
    do {
      this.runAgain = false;
      await this.syncOnce().catch(logSyncFailure);
    } while (this.runAgain && !this.stopped);
  }

  private async syncOnce(): Promise<void> {
    let cursor = this.storedCursor();
    while (!this.stopped) {
      const page = await this.api.listInbound(cursor);
      if (this.stopped) return;
      const fresh = this.savePage(page.messages, page.cursor);
      fresh.forEach((message) => {
        logNewMail(message);
        this.onNewMail(message);
      });
      if (!page.next_cursor) return;
      cursor = page.next_cursor;
    }
  }

  private storedCursor(): string | null {
    const row = this.store.db.select().from(syncState).where(eq(syncState.id, SYNC_STATE_ROW)).get();
    return row?.inboxCursor ?? null;
  }

  private savePage(page: Message[], cursor: string): Message[] {
    const now = new Date().toISOString();
    return this.store.db.transaction((tx) => {
      const fresh: Message[] = [];
      for (const message of page) {
        const inserted = tx
          .insert(messages)
          .values({
            id: message.id,
            threadId: message.thread_id,
            fromEmail: message.from.email,
            subject: message.subject,
            date: message.date,
            raw: message,
            storedAt: now,
          })
          .onConflictDoNothing()
          .returning({ id: messages.id })
          .all();
        if (inserted.length === 0) continue;
        tx.insert(events).values({ at: now, type: "mail.received", messageId: message.id }).run();
        fresh.push(message);
      }
      tx.insert(syncState)
        .values({ id: SYNC_STATE_ROW, inboxCursor: cursor })
        .onConflictDoUpdate({ target: syncState.id, set: { inboxCursor: cursor } })
        .run();
      return fresh;
    });
  }
}

function logNewMail(message: Message): void {
  console.log(`mail: new ${message.id} from ${message.from.email} "${message.subject}"`);
}

function logSyncFailure(error: unknown): void {
  const reason = error instanceof Error ? error.message : String(error);
  console.error(`mail: inbox sync failed, will retry: ${reason}`);
}
