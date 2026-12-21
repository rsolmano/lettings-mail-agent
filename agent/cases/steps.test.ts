import { afterEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { Message } from "../../contract/types.ts";
import { createApi } from "../api.ts";
import type { MailEvent } from "../rules/vocabulary.ts";
import { IN_MEMORY, openStore, type Store } from "../store/db.ts";
import { caseMessages, cases, decisions, events, messages, outbox } from "../store/schema.ts";
import { type FakeServer, fakeServer, inboundMessage, waitUntil } from "../testing/fake-server.ts";
import type { ExtractRequest } from "../llm/llm.ts";
import { type FakeLlm, fakeLlm } from "../testing/fake-llm.ts";
import { ContactBook } from "./contacts.ts";
import { closeByOperator, returnCase, takeOver } from "../cabinet/actions.ts";
import { CaseSteps, STEP_ATTEMPTS } from "./steps.ts";

const noDetails = { description: null, specifics: null, access: null, amount: null, slot: null };
const routine = { topic: { handOver: false }, urgency: "urgent" };

describe("case steps", () => {
  let server: FakeServer | undefined;
  let store: Store | undefined;
  let steps: CaseSteps | undefined;
  afterEach(async () => {
    await steps?.stop();
    store?.close();
    server?.stop();
    steps = store = server = undefined;
  });

  function setUp(contacts?: (api: ReturnType<typeof createApi>) => ContactBook, llm: FakeLlm = writer()) {
    server = fakeServer();
    store = openStore(IN_MEMORY);
    const api = createApi({ baseUrl: server.url, apiKey: "k" });
    steps = new CaseSteps(contacts ? contacts(api) : new ContactBook(api), llm, store, 0);
    return llm;
  }

  function writer(text: (request: ExtractRequest) => string = (request) => `Written for ${request.purpose}.`) {
    return fakeLlm({ extract: (request) => ({ text: text(request) }) });
  }

  function openCase(extra: Partial<typeof cases.$inferInsert> = {}): number {
    const [row] = store!.db
      .insert(cases)
      .values({
        title: "Front door does not lock",
        kind: "repair",
        trade: "locks",
        urgency: "urgent",
        requesterEmail: "maya.ellis@example.com",
        requesterName: "Maya Ellis",
        requesterRole: "tenant",
        propertyId: "prop_19_ash_2",
        propertyAddress: "Flat 2, 19 Ash Grove, Bristol BS5 7QP",
        openedAt: "2026-04-13T09:02:00.000Z",
        ...extra,
      })
      .returning({ id: cases.id })
      .all();
    return row!.id;
  }

  function arrive(caseId: number, message: Message, event: MailEvent, details: Record<string, unknown> = noDetails, assessment: Record<string, unknown> = routine) {
    store!.db
      .insert(messages)
      .values({
        id: message.id,
        threadId: message.thread_id,
        fromEmail: message.from.email,
        subject: message.subject,
        date: message.date,
        raw: message,
        storedAt: "x",
        status: "done",
      })
      .run();
    store!.db.insert(caseMessages).values({ caseId, messageId: message.id, event, details, asks: true, assessment }).run();
    store!.db.update(cases).set({ work: "pending" }).where(eq(cases.id, caseId)).run();
  }

  function caseRow(id: number) {
    return store!.db.select().from(cases).where(eq(cases.id, id)).get()!;
  }

  function eventsOf(id: number) {
    return store!.db.select().from(events).where(eq(events.caseId, id)).all();
  }

  test("moves a new repair to the stage its first email calls for, and marks the email taken", async () => {
    setUp();
    const id = openCase();
    arrive(id, inboundMessage("msg_1"), "opening", { ...noDetails, description: "The key turns but the door doesn't lock." });
    steps!.trigger();
    await waitUntil(() => caseRow(id).work === "idle");

    expect(caseRow(id)).toMatchObject({ stage: "need_details", control: "agent", facts: { description: "The key turns but the door doesn't lock." } });
    expect(store!.db.select({ handledAt: caseMessages.handledAt }).from(caseMessages).get()?.handledAt).not.toBeNull();
    expect(eventsOf(id)).toEqual([
      expect.objectContaining({
        type: "case.step",
        messageId: "msg_1",
        why: "opening · repair · details missing (what exactly happens, when someone can get in)",
        data: { stage: "need_details", control: "agent", emails: [{ purpose: "ask_details", to: "maya.ellis@example.com", role: "requester" }] },
      }),
    ]);
  });

  test("takes several new emails in date order in one go, using the landlord and limit on record", async () => {
    setUp();
    const id = openCase({ stage: "need_details", facts: { description: "Door won't lock" } });
    arrive(id, inboundMessage("msg_access", "maya.ellis@example.com", "Re", { date: "2026-04-13T09:17:00.000Z" }), "details_given", {
      ...noDetails,
      access: "Home all day",
      specifics: "The latch catches, the handle does nothing",
    });
    const quote = inboundMessage("msg_quote", "jobs@marlowelocks.example", "Re: Front door", { date: "2026-04-13T09:44:00.000Z", text: "£290 fitted, today 14–16." });
    arrive(id, quote, "quote", { ...noDetails, amount: 290, slot: "today 14–16" });
    steps!.trigger();
    await waitUntil(() => caseRow(id).work === "idle");

    expect(caseRow(id).stage).toBe("need_approval");
    expect(eventsOf(id).map((entry) => entry.why)).toEqual([
      "need_details · details_given · details complete",
      "need_quote · quote · £290 above the £200 limit",
    ]);
  });

  test("hands a case over with the reason, and afterwards only marks new mail as taken", async () => {
    setUp();
    const id = openCase({ urgency: "emergency" });
    arrive(id, inboundMessage("msg_1"), "opening");
    steps!.trigger();
    await waitUntil(() => caseRow(id).work === "idle");
    expect(caseRow(id)).toMatchObject({ control: "handed_over", handoverReason: "an emergency goes straight to a person" });

    arrive(id, inboundMessage("msg_2", "maya.ellis@example.com", "Worse", { date: "2026-04-13T09:20:00.000Z" }), "talk");
    steps!.trigger();
    await waitUntil(() => caseRow(id).work === "idle");
    expect(eventsOf(id).map((entry) => entry.type)).toEqual(["case.step", "case.handed_over", "case.mail_while_with_a_person"]);
  });

  test("queues the fixed acknowledgement or refusal a step calls for, as a reply in the writer's thread", async () => {
    setUp();
    const id = openCase({
      kind: "data_request",
      requesterEmail: "checks@cedar-references.example",
      requesterName: null,
      requesterRole: null,
      propertyId: null,
    });
    arrive(id, inboundMessage("msg_ref", "checks@cedar-references.example", "Reference for Ben Cole"), "opening");
    steps!.trigger();
    await waitUntil(() => caseRow(id).work === "idle");

    const [queued] = store!.db.select().from(outbox).all();
    expect(queued).toMatchObject({
      caseId: id,
      toEmail: "checks@cedar-references.example",
      toRole: "requester",
      purpose: "decline_data_request",
      inReplyTo: "msg_ref",
      subject: null,
      status: "queued",
    });
    expect(queued?.text).toStartWith("Hello,\n\nThank you for your email. We do not share personal information");
    expect(queued?.text).not.toContain("Ben");
  });

  test("has the model write the emails that need writing, and queues them in the right threads", async () => {
    const llm = setUp();
    const id = openCase({ stage: "need_details", facts: { description: "Door won't lock" } });
    arrive(id, inboundMessage("msg_access", "maya.ellis@example.com", "Re: Front door", { date: "2026-04-13T09:17:00.000Z" }), "details_given", {
      ...noDetails,
      access: "Home all day",
      specifics: "The latch catches, the handle does nothing",
    });
    steps!.trigger();
    await waitUntil(() => caseRow(id).work === "idle");

    expect(llm.extracts.map((request) => request.purpose)).toEqual(["write ask_quote for case #1", "write update_requester for case #1"]);
    expect(llm.extracts[0]?.system).toContain("The recipient: Marlowe Locks (contractor).");
    expect(llm.extracts[0]?.user).toContain("Home all day");
    expect(store!.db.select({ to: outbox.toEmail, purpose: outbox.purpose, inReplyTo: outbox.inReplyTo, subject: outbox.subject, text: outbox.text }).from(outbox).all()).toEqual([
      {
        to: "jobs@marlowelocks.example",
        purpose: "ask_quote",
        inReplyTo: null,
        subject: "Front door does not lock — Flat 2, 19 Ash Grove, Bristol BS5 7QP",
        text: "Written for write ask_quote for case #1.",
      },
      { to: "maya.ellis@example.com", purpose: "update_requester", inReplyTo: "msg_access", subject: null, text: "Written for write update_requester for case #1." },
    ]);
  });

  test("an email a rule stops is not sent; the case goes back to where it was and to a person, and the tenant is told", async () => {
    setUp(undefined, writer(() => "Please go ahead at £290."));
    const id = openCase({ stage: "need_details", facts: { description: "Door won't lock" } });
    arrive(id, inboundMessage("msg_access", "maya.ellis@example.com", "Re: Front door", { date: "2026-04-13T09:17:00.000Z" }), "details_given", {
      ...noDetails,
      access: "Home all day",
      specifics: "The latch catches, the handle does nothing",
    });
    steps!.trigger();
    await waitUntil(() => caseRow(id).work === "idle");

    expect(caseRow(id)).toMatchObject({
      stage: "need_details",
      control: "handed_over",
      handoverReason:
        "the agent tried to send the ask quote email to jobs@marlowelocks.example, and a rule stopped it: £290 is above the property's £200 limit and the landlord has not agreed to it in writing",
    });
    expect(store!.db.select({ to: outbox.toEmail, purpose: outbox.purpose }).from(outbox).all()).toEqual([
      { to: "maya.ellis@example.com", purpose: "ack_handover" },
    ]);
    expect(eventsOf(id).map((entry) => entry.type)).toContain("guard.blocked");
  });

  for (const replyTo of ["latest", "superseded", null]) {
    test(`a landlord yes must answer the latest sent approval request: ${replyTo}`, async () => {
      setUp();
      const id = openCase({
        stage: "need_approval",
        facts: { contractor: { email: "jobs@marlowelocks.example", name: "Marlowe Locks" }, quote: { amount: 290, slot: null, messageId: "quote" } },
      });
      const owner = "owen.shaw@example.com";
      for (const messageId of ["superseded", "latest"]) {
        store!.db.insert(outbox).values({
          caseId: id, messageId, toRole: "landlord", toEmail: owner, purpose: "ask_approval", status: "sent",
          queuedAt: "2026-04-13T09:00:00Z", text: "Do you approve £290 fitted?",
        }).run();
      }
      arrive(id, inboundMessage("yes", owner, "Re: lock", { text: "All right, approved.", in_reply_to: replyTo }), "approval");
      steps!.trigger();
      await waitUntil(() => caseRow(id).work === "idle");
      const queued = store!.db.select().from(outbox).where(eq(outbox.status, "queued")).all();
      expect(queued.map((row) => row.purpose)).toEqual([replyTo === "latest" ? "go_ahead" : "ack_handover"]);
      expect(caseRow(id).control).toBe(replyTo === "latest" ? "agent" : "handed_over");
    });
  }

  test("a contractor answer becomes a fresh question about the exact quote, never a booking", async () => {
    setUp(undefined, writer(({ purpose }) => purpose.includes("ask_clarification")
      ? "Would replacing just the cylinder fix it?"
      : "The mechanism has failed. A cylinder alone would leave it broken."));
    const id = openCase({
      stage: "need_approval",
      facts: { contractor: { email: "jobs@marlowelocks.example", name: "Marlowe Locks" }, quote: { amount: 290, slot: null, messageId: "quote" } },
    });
    const question = inboundMessage("question", "owen.shaw@example.com", "Re: lock", { text: "Can't they just change the cylinder?" });
    arrive(id, question, "clarification_needed");
    steps!.trigger();
    await waitUntil(() => caseRow(id).work === "idle");
    expect(caseRow(id).facts.clarification?.messageId).toBe(question.id);
    expect(store!.db.select().from(outbox).all().map((row) => row.purpose)).toEqual(["ask_clarification", "ack_clarification"]);
    const answer = inboundMessage("answer", "jobs@marlowelocks.example", "Re: quote", { text: "The mechanism has failed. £290 covers both." });
    arrive(id, answer, "clarification_given");
    steps!.trigger();
    await waitUntil(() => caseRow(id).work === "idle");
    expect(caseRow(id).stage).toBe("need_approval");
    const request = store!.db.select().from(outbox).all().at(-1)!;
    expect(request).toMatchObject({ purpose: "ask_approval", toEmail: question.from.email, inReplyTo: question.id });
    expect(request.text).toContain("The mechanism has failed.");
    expect(request.text).toContain("Do you approve the £290 quote from Marlowe Locks");
  });

  test("a subject line the model puts in the body is not sent as text", async () => {
    setUp(undefined, writer(() => "Subject: Re: Front door\n\nHi Maya,\n\nWhen could a locksmith get in?\n\nHarbour Lane Lettings"));
    const id = openCase();
    arrive(id, inboundMessage("msg_1"), "opening", { ...noDetails, description: "Door won't lock" });
    steps!.trigger();
    await waitUntil(() => caseRow(id).work === "idle");
    expect(store!.db.select().from(outbox).get()?.text).toStartWith("Hi Maya,");
  });

  test("never replies to an automatic reply: an email to its sender starts a new thread", async () => {
    setUp();
    const id = openCase({
      stage: "need_quote",
      facts: { description: "Door won't lock", access: "Home all day", contractor: { email: "jobs@marlowelocks.example", name: "Marlowe Locks" } },
    });
    arrive(id, inboundMessage("msg_ooo", "owen.shaw@example.com", "Automatic reply: Out of office", { date: "2026-04-13T09:25:00.000Z" }), "no_reply_needed");
    const quote = inboundMessage("msg_quote", "jobs@marlowelocks.example", "Re: Front door", { date: "2026-04-13T09:44:00.000Z", text: "£290 fitted." });
    arrive(id, quote, "quote", { ...noDetails, amount: 290 });
    steps!.trigger();
    await waitUntil(() => caseRow(id).work === "idle");

    expect(store!.db.select({ to: outbox.toEmail, inReplyTo: outbox.inReplyTo }).from(outbox).all()).toEqual([
      { to: "owen.shaw@example.com", inReplyTo: null },
    ]);
  });

  test("closes a case when its last step reaches closed, with the server's time", async () => {
    setUp();
    const id = openCase({ kind: "data_request", requesterEmail: "checks@cedar-references.example", requesterRole: null, propertyId: null });
    arrive(id, inboundMessage("msg_1", "checks@cedar-references.example", "Reference", { date: "2026-04-13T09:18:00.000Z" }), "opening");
    steps!.trigger();
    await waitUntil(() => caseRow(id).work === "idle");
    expect(caseRow(id)).toMatchObject({ stage: "closed", closedAt: "2026-04-13T09:18:00.000Z" });
    expect(eventsOf(id).map((entry) => entry.type)).toContain("case.closed");
  });

  test("an email that arrives during a step leaves the case pending, so it is moved again", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    class SlowBook extends ContactBook {
      override async landlordOf(propertyId: string | null) {
        await gate;
        return super.landlordOf(propertyId);
      }
    }
    setUp((api) => new SlowBook(api));
    const id = openCase();
    arrive(id, inboundMessage("msg_1"), "opening", { ...noDetails, description: "Door won't lock" });
    steps!.trigger();
    await waitUntil(() => caseRow(id).work === "processing");
    arrive(id, inboundMessage("msg_2", "maya.ellis@example.com", "Access", { date: "2026-04-13T09:17:00.000Z" }), "details_given", {
      ...noDetails,
      access: "Home all day",
      specifics: "The latch catches, the handle does nothing",
    });
    release();
    await waitUntil(() => caseRow(id).stage === "need_quote");
    expect(eventsOf(id).map((entry) => entry.messageId)).toEqual(["msg_1", "msg_2"]);
  });

  test(`gives up on a case after ${STEP_ATTEMPTS} failed attempts and shows it as failed`, async () => {
    class BrokenBook extends ContactBook {
      override async landlordOf(): Promise<never> {
        throw new Error("contacts unavailable");
      }
    }
    setUp((api) => new BrokenBook(api));
    const id = openCase();
    arrive(id, inboundMessage("msg_1"), "opening");
    steps!.start(5);
    await waitUntil(() => caseRow(id).work === "failed");
    expect(eventsOf(id).map((entry) => entry.type)).toEqual(["case.step_failed", "case.step_failed", "case.failed"]);
  });

  function decide(caseId: number, action: "get_contractor" | "reply_and_close" | "resume" | "close", text = "") {
    store!.db.insert(decisions).values({ caseId, action, text, at: new Date().toISOString() }).run();
    store!.db.update(cases).set({ control: "agent", work: "pending" }).where(eq(cases.id, caseId)).run();
  }

  test("carries out the operator's decision once, before newer mail, with the decision in the writer's instructions", async () => {
    const llm = setUp();
    const id = openCase({ urgency: "emergency", control: "handed_over", facts: { description: "Door won't lock", emergencyHandedOver: true } });
    arrive(id, inboundMessage("msg_1"), "opening");
    store!.db.update(caseMessages).set({ handledAt: "earlier" }).run();
    decide(id, "get_contractor", "She is home all day.");
    steps!.trigger();
    await waitUntil(() => caseRow(id).work === "idle");

    expect(caseRow(id)).toMatchObject({ stage: "need_quote", control: "agent", facts: { operatorDecision: { action: "get_contractor", text: "She is home all day." } } });
    expect(store!.db.select({ purpose: outbox.purpose, to: outbox.toEmail }).from(outbox).all()).toEqual([
      { purpose: "ask_quote", to: "jobs@marlowelocks.example" },
      { purpose: "update_requester", to: "maya.ellis@example.com" },
    ]);
    expect(llm.extracts[0]!.system).toContain('A member of staff decided this about the case: "She is home all day."');
    expect(store!.db.select().from(decisions).get()?.takenAt).not.toBeNull();
    expect(eventsOf(id).at(-1)).toMatchObject({ type: "case.step", why: "decision · get contractor · Marlowe Locks", data: expect.objectContaining({ decision: 1 }) });

    store!.db.update(cases).set({ work: "pending" }).run();
    steps!.trigger();
    await waitUntil(() => caseRow(id).work === "idle");
    expect(store!.db.select().from(outbox).all()).toHaveLength(2);
  });

  test("a step the operator interrupts by taking the case over is dropped: nothing is sent and the case stays theirs", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    setUp(undefined, fakeLlm({ extract: async () => (await gate, { text: "Could you quote?" }) }));
    const id = openCase({ stage: "need_details", facts: { description: "Door won't lock" } });
    arrive(id, inboundMessage("msg_1"), "details_given", { ...noDetails, access: "Home all day", specifics: "The key spins" });
    steps!.trigger();
    await waitUntil(() => caseRow(id).work === "processing");
    store!.db.update(cases).set({ control: "taken_over" }).where(eq(cases.id, id)).run();
    release();
    await waitUntil(() => caseRow(id).work === "idle");

    expect(caseRow(id)).toMatchObject({ control: "taken_over", stage: "need_details" });
    expect(store!.db.select().from(outbox).all()).toEqual([]);
    expect(eventsOf(id).map((entry) => entry.type)).toEqual(["case.mail_while_with_a_person"]);
  });

  function emergencyReturned(llm: FakeLlm) {
    setUp(undefined, llm);
    const id = openCase({ urgency: "emergency", control: "handed_over", work: "idle", facts: { description: "Door won't lock", emergencyHandedOver: true } });
    arrive(id, inboundMessage("msg_1"), "opening");
    store!.db.update(caseMessages).set({ handledAt: "earlier" }).run();
    store!.db.update(cases).set({ work: "idle" }).run();
    const parties = { limit: 200, landlord: { email: "owen.shaw@example.com", name: "Owen" }, contractors: [{ email: "jobs@marlowelocks.example", name: "Marlowe Locks" }] };
    expect(returnCase(store!, id, { action: "get_contractor", text: "Go now.", urgency: "" }, parties)).toHaveProperty("done");
    return id;
  }

  function gated() {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { release, llm: fakeLlm({ extract: async () => (await gate, { text: "Could you quote?" }) }) };
  }

  test("a decision the operator overtakes by taking the case over is never carried out, during the step or after", async () => {
    const { release, llm } = gated();
    const id = emergencyReturned(llm);
    steps!.trigger();
    await waitUntil(() => caseRow(id).work === "processing");
    expect(takeOver(store!, id)).toHaveProperty("done");
    release();
    await waitUntil(() => caseRow(id).work === "idle");

    expect(caseRow(id)).toMatchObject({ control: "taken_over", stage: "new" });
    expect(store!.db.select().from(outbox).all()).toEqual([]);
    expect(eventsOf(id).map((entry) => entry.type)).toContain("decision.superseded");

    expect(closeByOperator(store!, id)).toHaveProperty("done");
    store!.db.update(cases).set({ work: "pending" }).run();
    steps!.trigger();
    await waitUntil(() => caseRow(id).work === "idle");
    expect(store!.db.select().from(outbox).all()).toEqual([]);
  });

  test("a step during which the operator took the case over and returned it is dropped; only their decision is carried out", async () => {
    const { release, llm } = gated();
    setUp(undefined, llm);
    const kase = openCase({ stage: "need_details", facts: { description: "Door won't lock" } });
    arrive(kase, inboundMessage("msg_1"), "details_given", { ...noDetails, access: "Home all day", specifics: "The key spins" });
    steps!.trigger();
    await waitUntil(() => caseRow(kase).work === "processing");
    takeOver(store!, kase);
    expect(returnCase(store!, kase, { action: "close", text: "Sorted by phone.", urgency: "" }, null)).toHaveProperty("done");
    release();
    await waitUntil(() => caseRow(kase).stage === "closed" && caseRow(kase).work === "idle");

    expect(store!.db.select().from(outbox).all()).toEqual([]);
  });

  test("mail that arrived while the operator held the case is not answered by the agent after they close or return it", async () => {
    setUp();
    const id = openCase({ control: "taken_over", work: "idle" });
    arrive(id, inboundMessage("msg_late", "maya.ellis@example.com", "Re", { date: "2026-04-13T10:00:00.000Z" }), "talk");
    expect(closeByOperator(store!, id)).toHaveProperty("done");
    expect(store!.db.select({ handledAt: caseMessages.handledAt }).from(caseMessages).get()?.handledAt).not.toBeNull();
    steps!.trigger();
    await waitUntil(() => caseRow(id).work === "idle");
    expect(store!.db.select().from(outbox).all()).toEqual([]);
    expect(caseRow(id).stage).toBe("closed");
  });

  test("on start-up, takes up again a case that was being moved when the agent stopped", async () => {
    setUp();
    const id = openCase();
    arrive(id, inboundMessage("msg_1"), "opening");
    store!.db.update(cases).set({ work: "processing" }).run();
    steps!.start(1_000);
    await waitUntil(() => caseRow(id).work === "idle");
  });

  describe("timers", () => {
    const owen = "owen.shaw@example.com";
    const marlowe = { email: "jobs@marlowelocks.example", name: "Marlowe Locks" };
    const quoted = {
      description: "Door won't lock",
      specifics: "The latch catches, the handle does nothing",
      access: "Home all day",
      contractor: marlowe,
      triedContractors: [marlowe.email],
      quote: { amount: 290, slot: null, messageId: "quote" },
    };

    function awaitingApproval(): number {
      return openCase({ stage: "need_approval", work: "idle", facts: quoted, waitingSince: "2026-04-13T09:46:00.000Z" });
    }

    function serverTimeIs(time: string) {
      const message = inboundMessage(`msg_clock_${time}`, "someone@example.com", "Elsewhere", { date: `2026-04-13T${time}:00.000Z` });
      store!.db
        .insert(messages)
        .values({ id: message.id, threadId: message.thread_id, fromEmail: message.from.email, subject: message.subject, date: message.date, raw: message, storedAt: "x", status: "done" })
        .run();
    }

    test("a step that asks the person the case then waits for begins the wait at the server's time", async () => {
      setUp();
      const id = openCase({ stage: "need_quote", facts: { ...quoted, quote: undefined } });
      arrive(id, inboundMessage("msg_quote", marlowe.email, "Re", { date: "2026-04-13T09:44:00.000Z", text: "£290 fitted." }), "quote", { ...noDetails, amount: 290 });
      steps!.trigger();
      await waitUntil(() => caseRow(id).work === "idle");
      expect(caseRow(id)).toMatchObject({ stage: "need_approval", waitingSince: "2026-04-13T09:44:00.000Z", remindedAt: null });
    });

    test("nothing happens before half the window", async () => {
      setUp();
      const id = awaitingApproval();
      serverTimeIs("11:45");
      steps!.trigger();
      await Bun.sleep(20);
      expect(caseRow(id).work).toBe("idle");
      expect(store!.db.select().from(outbox).all()).toEqual([]);
    });

    test("at half the window the silent landlord is asked again, once, as a reminder written as one", async () => {
      const llm = setUp();
      const id = awaitingApproval();
      serverTimeIs("11:50");
      steps!.trigger();
      await waitUntil(() => store!.db.select().from(outbox).all().length > 0 && caseRow(id).work === "idle");

      expect(store!.db.select().from(outbox).get()).toMatchObject({ toEmail: owen, purpose: "ask_approval", reminder: true });
      expect(caseRow(id)).toMatchObject({ stage: "need_approval", control: "agent", waitingSince: "2026-04-13T09:46:00.000Z", remindedAt: "2026-04-13T11:50:00.000Z" });
      expect(eventsOf(id).map((entry) => entry.why)).toEqual(["timer · reminder · ask approval"]);
      expect(llm.extracts.at(-1)?.system).toContain("This is a reminder. We wrote to Owen Shaw about this at 09:46");

      steps!.trigger();
      await Bun.sleep(20);
      expect(store!.db.select().from(outbox).all()).toHaveLength(1);
    });

    test("at the full window the case goes to a person with who was silent, and nobody is emailed", async () => {
      setUp();
      const id = awaitingApproval();
      store!.db.update(cases).set({ remindedAt: "2026-04-13T11:50:00.000Z" }).where(eq(cases.id, id)).run();
      serverTimeIs("13:50");
      steps!.trigger();
      await waitUntil(() => caseRow(id).control === "handed_over" && caseRow(id).work === "idle");

      expect(caseRow(id)).toMatchObject({
        stage: "need_approval",
        handoverReason: "Owen Shaw (landlord) has not answered the request for written approval since 09:46 (4 h)",
        waitingSince: null,
      });
      expect(store!.db.select().from(outbox).all()).toEqual([]);
      expect(eventsOf(id).map((entry) => entry.type)).toEqual(["case.step", "case.handed_over"]);
    });

    test("an answer from the awaited person is taken before a due reminder, and begins the wait again", async () => {
      setUp();
      const id = awaitingApproval();
      arrive(id, inboundMessage("msg_q", owen, "Re", { date: "2026-04-13T12:00:00.000Z", text: "Can't they just change the cylinder?" }), "talk");
      steps!.trigger();
      await waitUntil(() => caseRow(id).work === "idle" && store!.db.select().from(outbox).all().length > 0);

      expect(store!.db.select().from(outbox).all()).toEqual([expect.objectContaining({ toEmail: owen, purpose: "ask_approval", reminder: false })]);
      expect(caseRow(id)).toMatchObject({ waitingSince: "2026-04-13T12:00:00.000Z", remindedAt: null });
    });

    test("a landlord's yes to the original request still counts after a reminder of it", async () => {
      setUp();
      const id = awaitingApproval();
      for (const [messageId, reminder] of [["original", false], ["reminder", true]] as const) {
        store!.db.insert(outbox).values({
          caseId: id, messageId, reminder, toRole: "landlord", toEmail: owen, purpose: "ask_approval", status: "sent",
          queuedAt: "2026-04-13T09:46:00Z", text: "Marlowe quote £290 to fix the lock. Do you approve the £290 quote from Marlowe Locks for this work?",
        }).run();
      }
      arrive(id, inboundMessage("yes", owen, "Re: lock", { date: "2026-04-13T12:10:00.000Z", text: "All right, approved.", in_reply_to: "original" }), "approval");
      steps!.trigger();
      await waitUntil(() => caseRow(id).work === "idle");
      expect(caseRow(id)).toMatchObject({ stage: "need_booking", control: "agent" });
      expect(store!.db.select().from(outbox).where(eq(outbox.status, "queued")).all().map((row) => row.purpose)).toEqual(["go_ahead"]);
    });
  });
});
