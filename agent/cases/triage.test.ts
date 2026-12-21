import { afterEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { Message } from "../../contract/types.ts";
import { createApi } from "../api.ts";
import type { DecisionAnswers, ExtractRequest } from "../llm/llm.ts";
import { IN_MEMORY, openStore, type Store } from "../store/db.ts";
import { caseMessages, cases, events, messages } from "../store/schema.ts";
import { choice, fakeLlm } from "../testing/fake-llm.ts";
import { type FakeServer, fakeServer, inboundMessage, waitUntil } from "../testing/fake-server.ts";
import type { Understanding, UnderstoodItem } from "./prompts/understand.ts";
import { ContactBook } from "./contacts.ts";
import { Triage, UNDERSTAND_ATTEMPTS } from "./triage.ts";

const noDetails = { description: null, specifics: null, access: null, amount: null, slot: null };

function opening(kind: UnderstoodItem["kind"], title: string, extra: Partial<UnderstoodItem> = {}): UnderstoodItem {
  return { case_id: null, sure: true, event: "opening", kind, title, trade: null, details: noDetails, asks: true, why: "A new problem.", ...extra };
}

function attachedTo(caseId: number, event: UnderstoodItem["event"], extra: Partial<UnderstoodItem> = {}): UnderstoodItem {
  return { case_id: caseId, sure: true, event, kind: null, title: null, trade: null, details: noDetails, asks: true, why: "The same problem.", ...extra };
}

function urgencyAnswer(urgency: "emergency" | "urgent" | "routine"): DecisionAnswers {
  const probabilities = { emergency: 0, urgent: 0, routine: 0, [urgency]: 1 };
  return { urgency: choice(probabilities), for_a_person: choice({ none: 1 }) };
}

function messageIdOf(request: { purpose: string }): string {
  return request.purpose.split(" ")[1] ?? "";
}

describe("triage", () => {
  let server: FakeServer | undefined;
  let store: Store | undefined;
  let triage: Triage | undefined;
  afterEach(async () => {
    await triage?.stop();
    store?.close();
    server?.stop();
    triage = store = server = undefined;
  });

  function setUp(
    understandings: Record<string, Understanding | ((request: ExtractRequest) => Understanding | Promise<Understanding>)>,
    urgencies: Record<string, "emergency" | "urgent" | "routine"> = {},
  ) {
    server = fakeServer();
    store = openStore(IN_MEMORY);
    const llm = fakeLlm({
      extract: (request) => {
        const scripted = understandings[messageIdOf(request)];
        if (!scripted) throw new Error(`nothing scripted for ${request.purpose}`);
        return typeof scripted === "function" ? scripted(request) : scripted;
      },
      decide: (request) => urgencyAnswer(urgencies[messageIdOf(request)] ?? "routine"),
    });
    triage = new Triage(new ContactBook(createApi({ baseUrl: server.url, apiKey: "k" })), llm, store, 0);
    return { llm, store, triage };
  }

  function arrive(...mail: Message[]) {
    for (const message of mail) {
      store!.db
        .insert(messages)
        .values({
          id: message.id,
          threadId: message.thread_id,
          fromEmail: message.from.email,
          subject: message.subject,
          date: message.date,
          raw: message,
          storedAt: new Date().toISOString(),
        })
        .run();
    }
    triage!.trigger();
  }

  function statusOf(id: string) {
    return store!.db.select({ status: messages.status }).from(messages).where(eq(messages.id, id)).get()?.status;
  }

  function eventTypes(messageId: string) {
    return store!.db.select().from(events).where(eq(events.messageId, messageId)).all().map((entry) => entry.type);
  }

  const maya = inboundMessage("msg_maya", "maya.ellis@example.com", "Front door won't lock", {
    from: { email: "maya.ellis@example.com", name: "Maya Ellis" },
  });

  test("opens a case for a tenant's first email with who, property, kind, trade, urgency and why", async () => {
    setUp(
      { msg_maya: { items: [opening("repair", "Front door does not lock", { trade: "locks" })], not_a_case: null } },
      { msg_maya: "urgent" },
    );
    arrive(maya);
    await waitUntil(() => statusOf("msg_maya") === "done");

    expect(store!.db.select().from(cases).all()).toEqual([
      expect.objectContaining({
        id: 1,
        title: "Front door does not lock",
        kind: "repair",
        trade: "locks",
        stage: "new",
        control: "agent",
        work: "pending",
        urgency: "urgent",
        urgencyWhy: expect.stringContaining("urgency urgent 1.00"),
        requesterEmail: "maya.ellis@example.com",
        requesterName: "Maya Ellis",
        requesterRole: "tenant",
        propertyId: "prop_19_ash_2",
        propertyAddress: "Flat 2, 19 Ash Grove, Bristol BS5 7QP",
        openedAt: maya.date,
      }),
    ]);
    expect(store!.db.select().from(caseMessages).all()).toEqual([
      expect.objectContaining({ caseId: 1, messageId: "msg_maya", event: "opening", asks: true }),
    ]);
    expect(eventTypes("msg_maya")).toEqual(["case.opened", "urgency.set", "mail.attached"]);
  });

  test("tells the model who is writing and which contractors' trades exist", async () => {
    const { llm } = setUp({ msg_maya: { items: [opening("repair", "Front door does not lock")], not_a_case: null } });
    arrive(maya);
    await waitUntil(() => statusOf("msg_maya") === "done");

    const [request] = llm.extracts;
    expect(request?.user).toContain("Who: tenant, of Flat 2, 19 Ash Grove, Bristol BS5 7QP");
    expect(request?.system).toContain("locks, doors, electrical");
  });

  test("offers the tenant's open case for a follow-up in a new thread and attaches it there", async () => {
    const followUp = inboundMessage("msg_chase", "maya.ellis@example.com", "Front door — is anyone coming?", {
      thread_id: "thr_new",
      date: "2026-04-13T10:05:00.000Z",
    });
    const { llm } = setUp({
      msg_maya: { items: [opening("repair", "Front door does not lock")], not_a_case: null },
      msg_chase: { items: [attachedTo(1, "talk")], not_a_case: null },
    });
    arrive(maya);
    await waitUntil(() => statusOf("msg_maya") === "done");
    arrive(followUp);
    await waitUntil(() => statusOf("msg_chase") === "done");

    expect(llm.extracts[1]?.user).toContain('#1 "Front door does not lock": repair, stage new');
    expect(store!.db.select().from(cases).all()).toHaveLength(1);
    expect(store!.db.select({ messageId: caseMessages.messageId, event: caseMessages.event }).from(caseMessages).all()).toEqual([
      { messageId: "msg_maya", event: "opening" },
      { messageId: "msg_chase", event: "talk" },
    ]);
  });

  test("a bare approval is read with the full parent and quote even outside the last three messages", async () => {
    const { llm, store } = setUp({ yes: { items: [attachedTo(1, "conditional_approval")], not_a_case: null } });
    store.db.insert(cases).values({
      title: "Door", kind: "repair", urgency: "urgent", stage: "need_approval", openedAt: maya.date,
      requesterEmail: maya.from.email, propertyId: "prop_19_ash_2",
      facts: { quote: { amount: 290, slot: null, messageId: "quote" } },
    }).run();
    const texts = ["Mechanism and cylinder, £290 fitted.", `${"Long explanation. ".repeat(25)}If the cylinder alone won't fix it, do you approve £290?`, "One", "Two", "Three"];
    for (const [i, id] of ["quote", "parent", "m1", "m2", "m3"].entries()) {
      const message = inboundMessage(id, i === 0 ? "jobs@marlowelocks.example" : "office@harbourlane.example", "Door", {
        date: `2026-04-13T09:1${i}:00Z`, text: texts[i]!, direction: i === 0 ? "inbound" : "outbound",
      });
      store.db.insert(messages).values({ id, threadId: message.thread_id, fromEmail: message.from.email, subject: message.subject,
        date: message.date, raw: message, direction: message.direction, status: "done", storedAt: message.date }).run();
      store.db.insert(caseMessages).values({ caseId: 1, messageId: id, event: i === 0 ? "quote" : "sent" }).run();
    }
    arrive(inboundMessage("yes", "owen.shaw@example.com", "Re: Door", { in_reply_to: "parent", text: "All right, approved." }));
    await waitUntil(() => statusOf("yes") === "done");
    expect(llm.extracts[0]?.user).toContain(`[reply target parent] ${texts[1]}`);
    expect(llm.extracts[0]?.user).toContain(`[current quote quote] ${texts[0]}`);
  });

  test("shows a landlord the open cases on the property they own", async () => {
    const owen = inboundMessage("msg_owen", "owen.shaw@example.com", "Flat 2", { date: "2026-04-13T10:20:00.000Z" });
    const { llm } = setUp({
      msg_maya: { items: [opening("repair", "Front door does not lock")], not_a_case: null },
      msg_owen: { items: [attachedTo(1, "talk")], not_a_case: null },
    });
    arrive(maya);
    await waitUntil(() => statusOf("msg_maya") === "done");
    arrive(owen);
    await waitUntil(() => statusOf("msg_owen") === "done");
    expect(llm.extracts[1]?.user).toContain("#1");
  });

  test("opens two cases for an email with two separate problems, and links the email to both", async () => {
    setUp({
      msg_maya: {
        items: [opening("repair", "Boiler broken"), opening("landlord_permission", "Permission to keep a cat")],
        not_a_case: null,
      },
    });
    arrive(maya);
    await waitUntil(() => statusOf("msg_maya") === "done");
    expect(store!.db.select({ title: cases.title }).from(cases).all()).toEqual([
      { title: "Boiler broken" },
      { title: "Permission to keep a cat" },
    ]);
    expect(store!.db.select({ caseId: caseMessages.caseId }).from(caseMessages).all()).toEqual([{ caseId: 1 }, { caseId: 2 }]);
  });

  test("lists an email that needs nothing as not a case, without assessing it", async () => {
    const outOfOffice = inboundMessage("msg_ooo", "owen.shaw@example.com", "Automatic reply: Out of office");
    const { llm } = setUp({ msg_ooo: { items: [], not_a_case: "An automatic reply; no case involves Owen." } });
    arrive(outOfOffice);
    await waitUntil(() => statusOf("msg_ooo") === "done");

    expect(llm.decisions).toHaveLength(0);
    expect(store!.db.select().from(cases).all()).toEqual([]);
    expect(store!.db.select({ type: events.type, why: events.why }).from(events).all()).toContainEqual({
      type: "mail.no_case",
      why: "An automatic reply; no case involves Owen.",
    });
  });

  test("attaches a thank-you without waking the case or assessing it", async () => {
    const thanks = inboundMessage("msg_thanks", "maya.ellis@example.com", "Re: Front door", { date: "2026-04-13T10:56:00.000Z" });
    const { llm } = setUp({
      msg_maya: { items: [opening("repair", "Front door does not lock")], not_a_case: null },
      msg_thanks: { items: [attachedTo(1, "no_reply_needed", { asks: false })], not_a_case: null },
    });
    arrive(maya);
    await waitUntil(() => statusOf("msg_maya") === "done");
    store!.db.update(cases).set({ work: "idle" }).run();
    arrive(thanks);
    await waitUntil(() => statusOf("msg_thanks") === "done");

    expect(llm.decisions).toHaveLength(1);
    expect(store!.db.select({ work: cases.work }).from(cases).get()).toEqual({ work: "idle" });
  });

  test("holds an email it cannot place for the operator and changes no case", async () => {
    const other = inboundMessage("msg_other", "maya.ellis@example.com", "Another thing", { thread_id: "thr_x" });
    setUp({
      msg_maya: { items: [opening("repair", "Front door does not lock")], not_a_case: null },
      msg_other: { items: [attachedTo(1, "talk", { sure: false, why: "Same tenant, maybe another fault." })], not_a_case: null },
    });
    arrive(maya);
    await waitUntil(() => statusOf("msg_maya") === "done");
    arrive(other);
    await waitUntil(() => statusOf("msg_other") === "awaiting_operator");

    expect(store!.db.select().from(caseMessages).all()).toHaveLength(1);
    expect(eventTypes("msg_other")).toEqual(["mail.unsure"]);
    expect(store!.db.select().from(events).where(eq(events.type, "mail.unsure")).get()?.data).toMatchObject({ candidates: [1] });
  });

  test("an email the operator placed in a case is understood again with only that case and their answer, and taken as sure", async () => {
    const other = inboundMessage("msg_other", "maya.ellis@example.com", "Another thing", { thread_id: "thr_x" });
    const { llm } = setUp({
      msg_maya: { items: [opening("repair", "Front door does not lock")], not_a_case: null },
      msg_other: { items: [attachedTo(1, "details_given", { sure: false })], not_a_case: null },
    });
    arrive(maya);
    await waitUntil(() => statusOf("msg_maya") === "done");
    store!.db.insert(cases).values({ title: "Another case", kind: "other", urgency: "routine", requesterEmail: "maya.ellis@example.com", openedAt: "x" }).run();
    store!.db.insert(messages).values({ id: other.id, threadId: other.thread_id, fromEmail: other.from.email, subject: other.subject, date: other.date, raw: other, storedAt: "x", operatorCase: "1" }).run();
    triage!.trigger();
    await waitUntil(() => statusOf("msg_other") === "done");

    const asked = llm.extracts.at(-1)!.user;
    expect(asked).toContain("#1 ");
    expect(asked).not.toContain("#2 ");
    expect(asked).toContain("A MEMBER OF STAFF HAS DECIDED\nThis email belongs to case #1.");
    expect(store!.db.select().from(caseMessages).where(eq(caseMessages.messageId, "msg_other")).all()).toEqual([
      expect.objectContaining({ caseId: 1, event: "details_given" }),
    ]);
  });

  test("an email the operator called a new case opens one even if the model would rather attach it", async () => {
    const other = inboundMessage("msg_other", "maya.ellis@example.com", "Another thing", { thread_id: "thr_x" });
    const { llm } = setUp({ msg_other: { items: [opening("repair", "Dripping tap", { sure: false })], not_a_case: null } });
    store!.db.insert(messages).values({ id: other.id, threadId: other.thread_id, fromEmail: other.from.email, subject: other.subject, date: other.date, raw: other, storedAt: "x", operatorCase: "new" }).run();
    triage!.trigger();
    await waitUntil(() => statusOf("msg_other") === "done");

    expect(llm.extracts[0]!.user).toContain("CASES THAT MAY BE RELATED\nNone.");
    expect(llm.extracts[0]!.user).toContain("This email starts a new case");
    expect(store!.db.select({ title: cases.title }).from(cases).all()).toEqual([{ title: "Dripping tap" }]);
  });

  test("raises a case's urgency with the next email, but never lowers it from an emergency", async () => {
    const worse = inboundMessage("msg_worse", "maya.ellis@example.com", "Worse", { date: "2026-04-13T09:30:00.000Z" });
    const calmer = inboundMessage("msg_calmer", "maya.ellis@example.com", "Calmer", { date: "2026-04-13T09:40:00.000Z" });
    setUp(
      {
        msg_maya: { items: [opening("repair", "Front door does not lock")], not_a_case: null },
        msg_worse: { items: [attachedTo(1, "talk")], not_a_case: null },
        msg_calmer: { items: [attachedTo(1, "talk")], not_a_case: null },
      },
      { msg_maya: "urgent", msg_worse: "emergency", msg_calmer: "routine" },
    );
    arrive(maya, worse, calmer);
    await waitUntil(() => statusOf("msg_calmer") === "done");

    expect(store!.db.select({ urgency: cases.urgency }).from(cases).get()).toEqual({ urgency: "emergency" });
    const changes = store!.db.select().from(events).where(eq(events.type, "urgency.set")).all();
    expect(changes.map((change) => change.data)).toEqual([{ to: "urgent" }, { from: "urgent", to: "emergency" }]);
  });

  test("refuses a case number that was not offered, and tries again", async () => {
    let tries = 0;
    setUp({
      msg_maya: () => {
        tries++;
        return tries === 1
          ? { items: [attachedTo(7, "talk")], not_a_case: null }
          : { items: [opening("repair", "Front door does not lock")], not_a_case: null };
      },
    });
    arrive(maya);
    await waitUntil(() => statusOf("msg_maya") === "done");
    expect(eventTypes("msg_maya")).toEqual(["mail.not_understood", "case.opened", "urgency.set", "mail.attached"]);
  });

  test(`gives up after ${UNDERSTAND_ATTEMPTS} failed attempts and shows the email as failed`, async () => {
    setUp({});
    triage!.start(5);
    arrive(maya);
    await waitUntil(() => statusOf("msg_maya") === "failed");
    expect(eventTypes("msg_maya").filter((type) => type.startsWith("mail."))).toEqual([
      "mail.not_understood",
      "mail.not_understood",
      "mail.failed",
    ]);
  });

  test("handles one sender's mail one at a time in order, while other senders go ahead", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const second = inboundMessage("msg_maya_2", "maya.ellis@example.com", "Again", { date: "2026-04-13T09:10:00.000Z" });
    const ben = inboundMessage("msg_ben", "ben.cole@example.com", "Leak", { date: "2026-04-13T09:06:00.000Z" });
    setUp({
      msg_maya: async () => {
        await gate;
        return { items: [opening("repair", "Front door does not lock")], not_a_case: null };
      },
      msg_maya_2: { items: [attachedTo(2, "talk")], not_a_case: null },
      msg_ben: { items: [opening("repair", "Water through the ceiling")], not_a_case: null },
    });
    arrive(maya, second, ben);

    await waitUntil(() => statusOf("msg_ben") === "done");
    expect(statusOf("msg_maya")).toBe("processing");
    expect(statusOf("msg_maya_2")).toBe("new");

    release();
    await waitUntil(() => statusOf("msg_maya_2") === "done");
    expect(store!.db.select({ caseId: caseMessages.caseId }).from(caseMessages).where(eq(caseMessages.messageId, "msg_maya_2")).get()).toEqual({
      caseId: 2,
    });
  });

  test("on start-up, takes up again mail that was being understood when the agent stopped", async () => {
    setUp({ msg_maya: { items: [opening("repair", "Front door does not lock")], not_a_case: null } });
    store!.db
      .insert(messages)
      .values({
        id: maya.id,
        threadId: maya.thread_id,
        fromEmail: maya.from.email,
        subject: maya.subject,
        date: maya.date,
        raw: maya,
        storedAt: "x",
        status: "processing",
      })
      .run();
    triage!.start(1_000);
    await waitUntil(() => statusOf("msg_maya") === "done");
  });
});
