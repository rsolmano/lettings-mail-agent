import { afterEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createApi } from "../api.ts";
import type { Urgency } from "../rules/vocabulary.ts";
import { IN_MEMORY, openStore, type Store } from "../store/db.ts";
import { caseMessages, cases, events, messages, outbox as outboxTable } from "../store/schema.ts";
import { type FakeServer, fakeServer, waitUntil } from "../testing/fake-server.ts";
import { type OutgoingEmail, Outbox, queueEmails, SEND_ATTEMPTS } from "./outbox.ts";

describe("outbox", () => {
  let server: FakeServer | undefined;
  let store: Store | undefined;
  let outbox: Outbox | undefined;
  afterEach(async () => {
    await outbox?.stop();
    store?.close();
    server?.stop();
    outbox = store = server = undefined;
  });

  function setUp() {
    server = fakeServer();
    store = openStore(IN_MEMORY);
    outbox = new Outbox(createApi({ baseUrl: server.url, apiKey: "k" }), store, 0);
    return { server, store, outbox };
  }

  function openCase(urgency: Urgency = "urgent"): number {
    const [row] = store!.db
      .insert(cases)
      .values({ title: "Front door does not lock", kind: "repair", urgency, requesterEmail: "maya.ellis@example.com", openedAt: "x" })
      .returning({ id: cases.id })
      .all();
    return row!.id;
  }

  function email(caseId: number, extra: Partial<OutgoingEmail> = {}): OutgoingEmail {
    return {
      caseId,
      toEmail: "maya.ellis@example.com",
      toName: "Maya Ellis",
      toRole: "requester",
      purpose: "ask_details",
      inReplyTo: null,
      subject: "Front door does not lock",
      text: "Hello Maya, when could a locksmith get in?",
      ...extra,
    };
  }

  function queue(...emails: OutgoingEmail[]) {
    store!.db.transaction((tx) => queueEmails(tx, emails, "2026-04-13T09:00:00.000Z"));
  }

  function statuses() {
    return store!.db.select({ id: outboxTable.id, status: outboxTable.status }).from(outboxTable).all();
  }

  test("sends a queued email and records it as the case's outbound mail", async () => {
    setUp();
    const id = openCase();
    queue(email(id));
    await outbox!.trigger();

    expect(server!.sent).toHaveLength(1);
    expect(server!.sent[0]).toMatchObject({ to: [{ email: "maya.ellis@example.com" }], subject: "Front door does not lock" });
    expect(statuses()).toEqual([{ id: 1, status: "sent" }]);
    expect(store!.db.select({ id: messages.id, direction: messages.direction }).from(messages).all()).toEqual([
      { id: "msg_out_1", direction: "outbound" },
    ]);
    expect(store!.db.select({ event: caseMessages.event }).from(caseMessages).all()).toEqual([{ event: "sent" }]);
    expect(store!.db.select({ type: events.type }).from(events).all()).toEqual([{ type: "mail.sent" }]);
  });

  test("sends the most urgent case's email first", async () => {
    setUp();
    const routine = openCase("routine");
    const emergency = openCase("emergency");
    queue(email(routine, { toEmail: "sofia.reyes@example.com" }), email(emergency, { toEmail: "ben.cole@example.com" }));
    await outbox!.trigger();
    expect(server!.sent.map((message) => message.to[0]?.email)).toEqual(["ben.cole@example.com", "sofia.reyes@example.com"]);
  });

  test("never sends twice when the server sent it but the answer was lost", async () => {
    setUp();
    server!.failNextSends({ status: 503, afterSending: true });
    queue(email(openCase()));
    await outbox!.trigger();
    expect(server!.sent).toHaveLength(1);
    expect(statuses()).toEqual([{ id: 1, status: "sent" }]);
  });

  test("sends again when the server did not send it", async () => {
    setUp();
    server!.failNextSends({ status: 503, afterSending: false });
    queue(email(openCase()));
    await outbox!.trigger();
    expect(server!.sent).toHaveLength(1);
    expect(statuses()).toEqual([{ id: 1, status: "sent" }]);
  });

  test("an email the server refuses is not retried, and its case goes to a person", async () => {
    setUp();
    server!.failNextSends({ status: 422, afterSending: false });
    const id = openCase();
    queue(email(id));
    await outbox!.trigger();

    expect(statuses()).toEqual([{ id: 1, status: "failed" }]);
    expect(store!.db.select({ control: cases.control, reason: cases.handoverReason }).from(cases).get()).toEqual({
      control: "handed_over",
      reason: expect.stringContaining("could not send the ask details email to maya.ellis@example.com"),
    });
  });

  test(`gives up after ${SEND_ATTEMPTS} attempts that did not go, and the case goes to a person`, async () => {
    setUp();
    const failures = Array.from({ length: SEND_ATTEMPTS }, () => ({ status: 503, afterSending: false }));
    server!.failNextSends(...failures);
    queue(email(openCase()));
    await outbox!.trigger();
    expect(statuses()).toEqual([{ id: 1, status: "failed" }]);
    expect(store!.db.select({ control: cases.control }).from(cases).get()).toEqual({ control: "handed_over" });
    expect(server!.sent).toHaveLength(0);
  });

  test("on start-up, an email left sending that the server has is recorded, not sent again", async () => {
    setUp();
    const id = openCase();
    queue(email(id));
    await outbox!.trigger();
    store!.db.update(outboxTable).set({ status: "sending" }).run();
    store!.db.delete(caseMessages).run();
    store!.db.delete(messages).run();

    const restarted = new Outbox(createApi({ baseUrl: server!.url, apiKey: "k" }), store!, 0);
    await restarted.start(1_000);
    await restarted.stop();
    expect(server!.sent).toHaveLength(1);
    expect(statuses()).toEqual([{ id: 1, status: "sent" }]);
  });

  test("on start-up, an email left sending that the server never got is sent", async () => {
    setUp();
    queue(email(openCase()));
    store!.db.update(outboxTable).set({ status: "sending", attempts: 1 }).run();
    await outbox!.start(1_000);
    await waitUntil(() => statuses()[0]?.status === "sent");
    expect(server!.sent).toHaveLength(1);
  });

  test("replies in the thread it is given", async () => {
    setUp();
    server!.receive({
      id: "msg_in",
      thread_id: "thr_maya",
      direction: "inbound",
      from: { email: "maya.ellis@example.com" },
      to: [],
      cc: [],
      subject: "Front door won't lock",
      text: "x",
      date: "2026-04-13T09:02:00.000Z",
      in_reply_to: null,
      headers: { message_id: "<m>", in_reply_to: null, references: [] },
    });
    queue(email(openCase(), { inReplyTo: "msg_in", subject: null }));
    await outbox!.trigger();
    expect(server!.sent[0]).toMatchObject({ thread_id: "thr_maya", in_reply_to: "msg_in", subject: "Re: Front door won't lock" });
  });
});
