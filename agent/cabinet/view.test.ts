import { expect, test } from "bun:test";
import { IN_MEMORY, openStore } from "../store/db.ts";
import { cases, messages, outbox } from "../store/schema.ts";
import { inboundMessage } from "../testing/fake-server.ts";
import { cabinetView } from "./view.ts";

test("times the approval request from sent mail, not a later tenant update or a pending reminder", async () => {
  const store = openStore(IN_MEMORY);
  try {
    const property = { id: "p1", address: "Flat 2", approval_limit: { amount: 200, currency: "GBP" } };
    const landlord = { name: "Peter", email: "peter@example.com", role: "landlord" as const, phone: null, trades: [], properties: [property] };
    const contacts = { landlordOf: async () => ({ property, landlord }) };
    const date = "2026-04-13T09:46:00.000Z";
    const { id } = store.db
      .insert(cases)
      .values({
        kind: "repair",
        title: "Door",
        urgency: "urgent",
        stage: "need_approval",
        propertyId: "p1",
        requesterEmail: "maya@example.com",
        openedAt: date,
        waitingSince: date,
        facts: { quote: { amount: 290, slot: null, messageId: "quote" } },
      })
      .returning()
      .get();
    const raw = { ...inboundMessage("request", "agency@example.com", "Door", { date }), direction: "outbound" as const };
    store.db
      .insert(messages)
      .values({
        id: raw.id,
        threadId: raw.thread_id,
        fromEmail: raw.from.email,
        subject: raw.subject,
        date,
        raw,
        storedAt: date,
        direction: "outbound",
      })
      .run();
    const request = {
      caseId: id,
      toName: landlord.name,
      toEmail: landlord.email,
      toRole: "landlord",
      purpose: "ask_approval" as const,
      queuedAt: date,
      text: "Approve?",
    };
    store.db
      .insert(outbox)
      .values({ ...request, status: "sent", messageId: raw.id })
      .run();
    store.db
      .insert(outbox)
      .values({ ...request, purpose: "update_requester", toRole: "requester", toName: "Maya" })
      .run();
    store.db
      .insert(outbox)
      .values({ ...request, reminder: true })
      .run();
    expect((await cabinetView(store, contacts)).working[0]).toMatchObject({
      quote: 290,
      limit: 200,
      request: { name: "Peter", sentAt: date },
      due: { next: { kind: "reminder", at: "2026-04-13T11:46:00.000Z", who: "Peter" } },
    });
    store.db.insert(outbox).values(request).run();
    const unavailable = {
      landlordOf: async () => {
        throw new Error("offline");
      },
    };
    expect((await cabinetView(store, unavailable)).working[0]).toMatchObject({ quote: 290, limit: null, request: { name: "Peter", sentAt: null } });
  } finally {
    store.close();
  }
});
