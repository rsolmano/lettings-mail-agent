import { afterEach, describe, expect, test } from "bun:test";
import type { Message } from "../../contract/types.ts";
import { IN_MEMORY, openStore, type Store } from "../store/db.ts";
import { caseMessages, cases, events, messages, outbox } from "../store/schema.ts";
import { inboundMessage } from "../testing/fake-server.ts";
import { casePage, heldMailPage } from "./case-page.ts";
import { type CaseContext, caseView, heldMailView } from "./case-view.ts";

const BEN = { email: "ben.cole@example.com", name: "Ben Cole" };

const harbour: CaseContext = {
  landlord: { email: "hannah.okafor@example.com", name: "Hannah Okafor" },
  limit: 250,
  contractors: [{ email: "jobs@brightwater.example", name: "Brightwater Plumbing" }],
};

describe("case page", () => {
  let store: Store | undefined;
  afterEach(() => {
    store?.close();
    store = undefined;
  });

  function leoCase(): number {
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

  function leoMorning(): number {
    const id = leoCase();
    const opening = inboundMessage("msg_ben", "ben.cole@example.com", "water coming through the ceiling", {
      date: "2026-04-13T09:06:00.000Z",
      text: "It’s dripping through the bathroom light fitting.",
      thread_id: "thr_leo",
      from: BEN,
    });
    keep(opening, "2026-12-21T10:00:01.000Z", "inbound", "opening", id);
    event(id, "2026-12-21T10:00:02.000Z", "2026-04-13T09:06:00.000Z", "case.step", "opening · emergency", { stage: "new", emails: [{ purpose: "ack_emergency", to: "ben.cole@example.com" }] });
    event(id, "2026-12-21T10:00:02.500Z", "2026-04-13T09:07:00.000Z", "case.handed_over", "an emergency goes straight to a person");
    const ack = {
      ...inboundMessage("msg_ack", "office@harbourlane.example", "Re: water", { date: "2026-04-13T09:07:00.000Z", thread_id: "thr_leo", text: "We are treating this as an emergency." }),
      to: [{ email: "ben.cole@example.com", name: "Ben Cole" }],
    };
    keep(ack, "2026-12-21T10:00:03.000Z", "outbound", "sent", id);
    store!.db
      .insert(outbox)
      .values({ caseId: id, toEmail: "ben.cole@example.com", toRole: "requester", purpose: "ack_emergency", text: "We are treating this as an emergency.", status: "sent", messageId: "msg_ack", queuedAt: "2026-12-21T10:00:02.000Z" })
      .run();
    const chase = inboundMessage("msg_chase", "ben.cole@example.com", "Re: water", {
      date: "2026-04-13T09:27:00.000Z",
      thread_id: "thr_leo",
      text: "Hello?? It’s getting worse.",
      from: BEN,
    });
    keep(chase, "2026-12-21T10:00:20.000Z", "inbound", "talk", id);
    event(id, "2026-12-21T10:00:21.000Z", "2026-04-13T09:27:00.000Z", "case.mail_while_with_a_person", "");
    return id;
  }

  test("shows why the agent stopped, how long ago in server time, and the mail that arrived since", () => {
    const id = leoMorning();
    const view = caseView(store!, id, harbour)!;
    expect(view.stoppedAt).toBe("2026-04-13T09:07:00.000Z");
    expect(view.mailSinceStop.map((letter) => letter.messageId)).toEqual(["msg_chase"]);
    const page = casePage(view);
    expect(page).toContain("An emergency goes straight to a person");
    expect(page).toContain("Since 09:07, <b>20 min ago</b>");
    expect(page).toContain('<span class="new">1 new email since</span> 09:27 Ben Cole');
    expect(page).not.toContain('http-equiv="refresh"');
  });

  test("shows a reply owed to an asking email that came while a person held the case, overdue by the emergency hour", () => {
    const id = leoMorning();
    store!.db.update(caseMessages).set({ asks: true }).run();
    const later = inboundMessage("msg_late", "someone@example.com", "Elsewhere", { date: "2026-04-13T10:40:00.000Z" });
    store!.db.insert(messages).values({ id: later.id, threadId: later.thread_id, fromEmail: later.from.email, subject: later.subject, date: later.date, raw: later, storedAt: "x" }).run();
    const page = casePage(caseView(store!, id, harbour)!);
    expect(page).toContain(`Ben Cole's email of 09:27, due <span class="over">10:27</span>`);
    expect(page).toContain("emergency: reply within 1 h");
    expect(page).not.toContain("<dt>Reminder</dt>");
  });

  test("shows whom the agent waits for, since when, when the reminder and the hand-over are due", () => {
    const id = leoMorning();
    store!.db
      .update(cases)
      .set({ control: "agent", stage: "need_quote", urgency: "urgent", waitingSince: "2026-04-13T09:30:00.000Z", facts: { contractor: harbour.contractors[0] } })
      .run();
    const page = casePage(caseView(store!, id, harbour, new Date("2026-04-13T11:40:00.000Z"))!);
    expect(page).toContain("contractor · Brightwater Plumbing, asked 09:30");
    expect(page).toContain(`<dt>Reminder</dt><dd>due <span class="soon">11:30</span></dd>`);
    expect(page).toContain(`<dt>To a person</dt><dd>at <span class="">13:30</span> if Brightwater Plumbing stays silent</dd>`);
    expect(page).toContain("≈ 11:40 estimated");
  });

  test("shows what the agent knows, with the landlord, the limit and the contractors for the trade", () => {
    const id = leoMorning();
    const page = casePage(caseView(store!, id, harbour)!);
    expect(page).toContain("<dt>What is wrong</dt><dd>water dripping through the bathroom light fitting</dd>");
    expect(page).toContain("Hannah Okafor · may spend up to £250 without asking");
    expect(page).toContain("<dt>Contractors</dt><dd>Brightwater Plumbing</dd>");
  });

  test("says so when contacts could not be reached", () => {
    const id = leoMorning();
    expect(casePage(caseView(store!, id, null)!)).toContain("Contacts could not be reached");
  });

  test("lists every email in full, in and out, with recipients and thread, and the agent's steps between them", () => {
    const id = leoMorning();
    const timeline = caseView(store!, id, harbour)!.timeline;
    expect(timeline.map((entry) => (entry.type === "letter" ? `${entry.direction} ${entry.messageId} t${entry.thread} ${entry.label}` : entry.text))).toEqual([
      "inbound msg_ben t1 opening",
      "step: opening · emergency → new; emails: ack emergency to ben.cole@example.com",
      "handed to a person: an emergency goes straight to a person",
      "outbound msg_ack t1 ack emergency",
      "inbound msg_chase t1 talk",
      "with a person: mail attached, nothing sent",
    ]);
    const page = casePage(caseView(store!, id, harbour)!);
    expect(page).toContain("agency → <b>Ben Cole</b> · thread 1 · ack emergency");
    expect(page).toContain("We are treating this as an emergency.");
  });

  test("shows an email still in the outbox, and one that could not be sent, with the reason", () => {
    const id = leoMorning();
    store!.db
      .insert(outbox)
      .values({ caseId: id, toEmail: "jobs@brightwater.example", toName: "Brightwater Plumbing", toRole: "contractor", purpose: "ask_quote", text: "Could you attend?", status: "failed", error: "400 bad address", queuedAt: "2026-12-21T10:01:00.000Z" })
      .run();
    const page = casePage(caseView(store!, id, harbour)!);
    expect(page).toContain("agency → <b>Brightwater Plumbing</b> · ask quote · not sent: 400 bad address");
  });

  test("offers the choices open to the case, says why the others are not, and keeps what the operator typed after a refusal", () => {
    const id = leoMorning();
    const choices = {
      offered: [{ action: "get_contractor" as const, label: "Get a contractor", detail: "Ask Brightwater Plumbing now." }],
      unavailable: [{ action: "resume" as const, label: "Resume where it stopped", whyNot: "the agent had not started this case" }],
    };
    const page = casePage(caseView(store!, id, harbour)!, { choices, refused: "Write what the agent should tell them.", draft: { action: "get_contractor", text: "He is home all day." } });
    expect(page).toContain(`<form method="post" action="/cases/${id}/return">`);
    expect(page).toContain('<input type="radio" name="action" value="get_contractor" required checked><span>Get a contractor<small>Ask Brightwater Plumbing now.</small>');
    expect(page).toContain("Resume where it stopped<small>Not offered: the agent had not started this case.</small>");
    expect(page).toContain('<option value="emergency" selected>Emergency</option>');
    expect(page).toContain(">He is home all day.</textarea>");
    expect(page).toContain('<div class="refused">Write what the agent should tell them.</div>');
  });

  test("a taken-over case offers an email to the case's people, closing, and the return form", () => {
    const id = leoMorning();
    store!.db.update(cases).set({ control: "taken_over" }).run();
    const recipients = [
      { email: "ben.cole@example.com", name: "Ben Cole", role: "requester" as const, confirmed: true, note: "tenant" },
      { email: "jobs@brightwater.example", name: "Brightwater Plumbing", role: "contractor" as const, confirmed: true, note: "contractor for plumbing" },
    ];
    const page = casePage(caseView(store!, id, harbour)!, { recipients });
    expect(page).toContain("You have taken this case over; the agent sends nothing on it.");
    expect(page).toContain(`<form method="post" action="/cases/${id}/send">`);
    expect(page).toContain('<option value="jobs@brightwater.example">Brightwater Plumbing · contractor for plumbing</option>');
    expect(page).toContain("Hello,\n\n\n\nHarbour Lane Lettings</textarea>");
    expect(page).toContain(`<form method="post" action="/cases/${id}/close">`);
    expect(page).toContain(`<form method="post" action="/cases/${id}/return">`);
    expect(page).not.toContain("/take-over");
  });

  test("any open case can be taken over, also while the agent works on it", () => {
    const id = leoCase();
    store!.db.update(cases).set({ control: "agent", stage: "need_quote" }).run();
    expect(casePage(caseView(store!, id, harbour)!)).toContain(`<form method="post" action="/cases/${id}/take-over">`);
    store!.db.update(cases).set({ stage: "closed" }).run();
    expect(casePage(caseView(store!, id, harbour)!)).not.toContain("/take-over");
  });

  test("says the agent is working when the case is not with a person", () => {
    const id = leoCase();
    store!.db.update(cases).set({ control: "agent" }).run();
    const page = casePage(caseView(store!, id, harbour)!);
    expect(page).not.toContain("Why the agent stopped");
    expect(page).toContain("The agent is working on this case");
  });

  test("escapes what people wrote", () => {
    const id = leoCase();
    keep(inboundMessage("msg_x", "ben.cole@example.com", "x", { text: "<img src=x onerror=alert(1)>" }), "2026-12-21T10:00:01.000Z", "inbound", "talk", id);
    expect(casePage(caseView(store!, id, harbour)!)).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  test("shows held mail in full with the agent's doubt and the cases it might belong to", () => {
    const id = leoCase();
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
    const page = heldMailPage(heldMailView(store!, "msg_held")!);
    expect(page).toContain("Could be the same leak or a new fault.");
    expect(page).toContain("The kitchen tap is dripping too.");
    expect(page).toContain(`#${id} <a href="/cases/${id}">Water through the bathroom ceiling</a>`);
    expect(page).toContain(`<input type="hidden" name="answer" value="${id}"><button type="submit">Belongs to #${id} Water through the bathroom ceiling</button>`);
    expect(page).toContain('<input type="hidden" name="answer" value="new"><button type="submit" class="ghost">New case</button>');
    expect(page).toContain('<input type="hidden" name="answer" value="none"><button type="submit" class="ghost">Not a case</button>');
  });
});
