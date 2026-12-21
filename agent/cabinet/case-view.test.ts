import { afterEach, describe, expect, test } from "bun:test";
import type { Message } from "../../contract/types.ts";
import { IN_MEMORY, openStore, type Store } from "../store/db.ts";
import { caseMessages, cases, events, messages, outbox } from "../store/schema.ts";
import { inboundMessage } from "../testing/fake-server.ts";
import { type CaseContext, caseView, heldMailView } from "./case-view.ts";

const BEN = { email: "ben.cole@example.com", name: "Ben Cole" };

const harbour: CaseContext = {
  landlord: { email: "hannah.okafor@example.com", name: "Hannah Okafor" },
  limit: 250,
  contractors: [{ email: "jobs@brightwater.example", name: "Brightwater Plumbing" }],
};

describe("cabinet detail snapshots", () => {
  let store: Store | undefined;
  afterEach(() => {
    store?.close();
    store = undefined;
  });

  function benCase(): number {
    store = openStore(IN_MEMORY);
    const [row] = store.db
      .insert(cases)
      .values({
        title: "Water through the bathroom ceiling",
        kind: "repair",
        trade: "plumbing",
        urgency: "emergency",
        requesterEmail: "ben.cole@example.com",
        requesterName: "Ben Cole",
        requesterRole: "tenant",
        propertyAddress: "Flat 4, 7 Harbour View",
        control: "handed_over",
        handoverReason: "an emergency goes straight to a person",
        facts: { description: "water dripping through the bathroom light fitting", emergencyHandedOver: true },
        openedAt: "2026-04-13T09:06:00.000Z",
      })
      .returning({ id: cases.id })
      .all();
    return row!.id;
  }

  function keep(message: Message, storedAt: string, direction: "inbound" | "outbound", event: string, caseId: number) {
    store!.db
      .insert(messages)
      .values({ id: message.id, threadId: message.thread_id, fromEmail: message.from.email, subject: message.subject, date: message.date, raw: message, storedAt, status: "done", direction })
      .run();
    store!.db.insert(caseMessages).values({ caseId, messageId: message.id, event: event as "talk", asks: false }).run();
  }

  function event(caseId: number, at: string, simAt: string, type: string, why: string, data: Record<string, unknown> = {}) {
    store!.db.insert(events).values({ at, simAt, type, caseId, why, data }).run();
  }

  function benMorning(): number {
    const id = benCase();
    const opening = inboundMessage("msg_ben", "ben.cole@example.com", "water coming through the ceiling", {
      date: "2026-04-13T09:06:00.000Z",
      text: "It’s dripping through the bathroom light fitting.",
      thread_id: "thr_ben",
      from: BEN,
    });
    keep(opening, "2026-12-21T10:00:01.000Z", "inbound", "opening", id);
    event(id, "2026-12-21T10:00:02.000Z", "2026-04-13T09:06:00.000Z", "case.step", "opening · emergency", { stage: "new", emails: [{ purpose: "ack_emergency", to: "ben.cole@example.com" }] });
    event(id, "2026-12-21T10:00:02.500Z", "2026-04-13T09:07:00.000Z", "case.handed_over", "an emergency goes straight to a person");
    const ack = {
      ...inboundMessage("msg_ack", "office@harbourlane.example", "Re: water", { date: "2026-04-13T09:07:00.000Z", thread_id: "thr_ben", text: "We are treating this as an emergency." }),
      to: [{ email: "ben.cole@example.com", name: "Ben Cole" }],
    };
    keep(ack, "2026-12-21T10:00:03.000Z", "outbound", "sent", id);
    store!.db
      .insert(outbox)
      .values({ caseId: id, toEmail: "ben.cole@example.com", toRole: "requester", purpose: "ack_emergency", text: "We are treating this as an emergency.", status: "sent", messageId: "msg_ack", queuedAt: "2026-12-21T10:00:02.000Z" })
      .run();
    const chase = inboundMessage("msg_chase", "ben.cole@example.com", "Re: water", {
      date: "2026-04-13T09:27:00.000Z",
      thread_id: "thr_ben",
      text: "Hello?? It’s getting worse.",
      from: BEN,
    });
    keep(chase, "2026-12-21T10:00:20.000Z", "inbound", "talk", id);
    event(id, "2026-12-21T10:00:21.000Z", "2026-04-13T09:27:00.000Z", "case.mail_while_with_a_person", "");
    return id;
  }

  test("shows why the agent stopped, how long ago in server time, and the mail that arrived since", () => {
    const id = benMorning();
    const view = caseView(store!, id, harbour)!;
    expect(view.stoppedAt).toBe("2026-04-13T09:07:00.000Z");
    expect(view.mailSinceStop.map((letter) => letter.messageId)).toEqual(["msg_chase"]);
    expect(view.handoverReason).toBe("an emergency goes straight to a person");
    expect(view.serverTime?.toISOString()).toBe("2026-04-13T09:27:00.000Z");
    expect(view.mailSinceStop[0]).toMatchObject({ from: "Ben Cole", arrivedSinceStop: true });
  });

  test("shows what the agent knows, with the landlord, the limit and the contractors for the trade", () => {
    const id = benMorning();
    const { known } = caseView(store!, id, harbour)!;
    expect(known).toContainEqual({ label: "What is wrong", value: "water dripping through the bathroom light fitting" });
    expect(known).toContainEqual({ label: "Landlord", value: "Hannah Okafor · may spend up to £250 without asking" });
    expect(known).toContainEqual({ label: "Contractors", value: "Brightwater Plumbing" });
  });

  test("the emergency window still applies to an unanswered question while a person holds the case", () => {
    const id = benMorning();
    store!.db.update(caseMessages).set({ asks: true }).run();
    const { due } = caseView(store!, id, harbour)!;
    expect(due.wait).toBeNull();
    expect(due.windowHours).toBe(1);
    expect(due.owed).toMatchObject([{ name: "Ben Cole", messageId: "msg_chase", dueAt: "2026-04-13T10:27:00.000Z" }]);
    expect(due.next).toEqual({ kind: "reply", who: "Ben Cole", at: "2026-04-13T10:27:00.000Z" });
  });

  test("keeps the estimate separate from the contractor's reminder and handover times", () => {
    const id = benMorning();
    store!.db.update(cases).set({ control: "agent", stage: "need_quote", urgency: "urgent", waitingSince: "2026-04-13T09:30:00.000Z", facts: { contractor: harbour.contractors[0] } }).run();
    const estimate = new Date("2026-04-13T11:40:00.000Z");
    const view = caseView(store!, id, harbour, estimate)!;
    expect(view.estimatedTime).toEqual(estimate);
    expect(view.due.wait).toMatchObject({ name: "Brightwater Plumbing", remindAt: "2026-04-13T11:30:00.000Z", handOverAt: "2026-04-13T13:30:00.000Z" });
  });

  test("says so when contacts could not be reached", () => {
    const id = benMorning();
    expect(caseView(store!, id, null)!.contextMissing).toBe(true);
  });

  test("lists every email in full, in and out, with recipients and thread, and the agent's steps between them", () => {
    const id = benMorning();
    const timeline = caseView(store!, id, harbour)!.timeline;
    expect(timeline.map((entry) => (entry.type === "letter" ? `${entry.direction} ${entry.messageId} t${entry.thread} ${entry.label}` : entry.text))).toEqual([
      "inbound msg_ben t1 opening",
      "opening · emergency. Queued: emergency acknowledgement to ben.cole@example.com",
      "handed to a person: an emergency goes straight to a person",
      "outbound msg_ack t1 emergency acknowledgement",
      "inbound msg_chase t1 talk",
      "mail added while with an operator. No reply sent.",
    ]);
    expect(timeline[2]).toMatchObject({ important: true });
    expect(timeline[3]).toMatchObject({ to: "Ben Cole", text: "We are treating this as an emergency." });
  });

  test("shows an email still in the outbox, and one that could not be sent, with the reason", () => {
    const id = benMorning();
    store!.db
      .insert(outbox)
      .values({ caseId: id, toEmail: "jobs@brightwater.example", toName: "Brightwater Plumbing", toRole: "contractor", purpose: "ask_quote", text: "Could you attend?", status: "failed", error: "400 bad address", queuedAt: "2026-12-21T10:01:00.000Z" })
      .run();
    expect(caseView(store!, id, harbour)!.timeline.at(-1)).toMatchObject({
      direction: "pending", date: null, to: "Brightwater Plumbing", label: "quote request · not sent: 400 bad address",
    });
  });

  test("returning a case clears the old stop and new-mail summary", () => {
    const id = benMorning();
    store!.db.update(cases).set({ control: "agent" }).run();
    expect(caseView(store!, id, harbour)).toMatchObject({ stoppedAt: null, mailSinceStop: [] });
  });

  test("shows held mail in full with the agent's doubt and the cases it might belong to", () => {
    const id = benMorning();
    const held = inboundMessage("msg_held", "ben.cole@example.com", "Another leak?", { text: "The kitchen tap is dripping too." });
    store!.db.insert(messages).values({ id: held.id, threadId: held.thread_id, fromEmail: held.from.email, subject: held.subject, date: held.date, raw: held, storedAt: "x", status: "awaiting_operator" }).run();
    store!.db
      .insert(events)
      .values({
        at: "x",
        type: "mail.unsure",
        messageId: "msg_held",
        why: "Could be the same leak or a new fault.",
        data: { understanding: { items: [{ case_id: id, sure: false, event: "talk", kind: null, title: null, why: "Could be the same leak or a new fault." }] }, candidates: [id] },
      })
      .run();
    const view = heldMailView(store!, "msg_held")!;
    expect(view.candidates).toMatchObject([{ id, urgency: "emergency", latest: { route: "From Ben Cole", text: "Hello?? It’s getting worse." } }]);
    expect(view.why).toBe("Could be the same leak or a new fault.");
    expect(view.text).toBe("The kitchen tap is dripping too.");
    expect(view.candidates[0]?.title).toBe("Water through the bathroom ceiling");
  });
});
