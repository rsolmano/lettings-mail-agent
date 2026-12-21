import { afterEach, describe, expect, test } from "bun:test";
import { estimatedNow, serverNow } from "./clock.ts";
import { IN_MEMORY, openStore, type Store } from "./store/db.ts";
import { messages } from "./store/schema.ts";
import { inboundMessage } from "./testing/fake-server.ts";

describe("serverNow", () => {
  let store: Store | undefined;
  afterEach(() => {
    store?.close();
    store = undefined;
  });

  function storeMailDated(...dates: string[]): Store {
    const opened = openStore(IN_MEMORY);
    dates.forEach((date, index) => {
      const message = { ...inboundMessage(`msg_${index}`), date };
      opened.db
        .insert(messages)
        .values({
          id: message.id,
          threadId: message.thread_id,
          fromEmail: message.from.email,
          subject: message.subject,
          date: message.date,
          raw: message,
          storedAt: "2026-12-20T10:00:00.000Z",
        })
        .run();
    });
    return opened;
  }

  test("is unknown before any mail has been seen", () => {
    store = storeMailDated();
    expect(serverNow(store)).toBeNull();
  });

  test("is the latest date in the mailbox, whatever order the mail was stored in", () => {
    store = storeMailDated("2026-04-13T09:33:00.000Z", "2026-04-13T10:05:00.000Z", "2026-04-13T09:02:00.000Z");
    expect(serverNow(store)?.toISOString()).toBe("2026-04-13T10:05:00.000Z");
  });

  test("compares dates as moments, not as text, so a time zone offset counts", () => {
    store = storeMailDated("2026-04-13T10:05:00.000Z", "2026-04-13T10:30:00+02:00");
    expect(serverNow(store)?.toISOString()).toBe("2026-04-13T10:05:00.000Z");
  });

  test("ignores a date it cannot read", () => {
    store = storeMailDated("2026-04-13T09:02:00.000Z", "not a date");
    expect(serverNow(store)?.toISOString()).toBe("2026-04-13T09:02:00.000Z");
  });
});

describe("estimatedNow", () => {
  let store: Store | undefined;
  afterEach(() => {
    store?.close();
    store = undefined;
  });

  type Seen = { date: string; storedAt: string; direction: "inbound" | "outbound" };

  function storeSeen(...seen: Seen[]): Store {
    const opened = openStore(IN_MEMORY);
    seen.forEach(({ date, storedAt, direction }, index) => {
      const message = { ...inboundMessage(`msg_${index}`), date };
      opened.db
        .insert(messages)
        .values({ id: message.id, threadId: message.thread_id, fromEmail: message.from.email, subject: message.subject, date, raw: message, storedAt, direction })
        .run();
    });
    return opened;
  }

  const real = (seconds: number) => new Date(Date.UTC(2026, 11, 21, 10, 0, seconds)).toISOString();

  test("moves the last seen server time on by the real time since, at the rate measured between our own sent emails", () => {
    store = storeSeen(
      { date: "2026-04-13T09:04:00.000Z", storedAt: real(0), direction: "outbound" },
      { date: "2026-04-13T09:34:00.000Z", storedAt: real(30), direction: "outbound" },
      { date: "2026-04-13T09:40:00.000Z", storedAt: real(36), direction: "inbound" },
    );
    expect(estimatedNow(store, new Date(real(46)))?.toISOString()).toBe("2026-04-13T09:50:00.000Z");
  });

  test("is unknown until two sent emails lie at least ten real seconds apart", () => {
    store = storeSeen(
      { date: "2026-04-13T09:04:00.000Z", storedAt: real(0), direction: "outbound" },
      { date: "2026-04-13T09:10:00.000Z", storedAt: real(5), direction: "outbound" },
    );
    expect(estimatedNow(store, new Date(real(50)))).toBeNull();
  });

  test("ignores inbound mail for the rate, since mail read late after a restart would inflate it", () => {
    store = storeSeen(
      { date: "2026-04-13T09:02:00.000Z", storedAt: real(60), direction: "inbound" },
      { date: "2026-04-13T11:00:00.000Z", storedAt: real(60), direction: "inbound" },
    );
    expect(estimatedNow(store, new Date(real(120)))).toBeNull();
  });
});
