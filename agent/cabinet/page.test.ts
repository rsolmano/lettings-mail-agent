import { describe, expect, test } from "bun:test";
import { cabinetPage } from "./page.ts";
import type { CabinetView, CaseRow } from "./view.ts";

const mayaCase: CaseRow = {
  id: 1,
  title: "Front door does not lock",
  urgency: "urgent",
  urgencyWhy: "urgency urgent 1.00",
  stage: "new",
  control: "agent",
  handoverReason: null,
  failed: false,
  who: "Maya Ellis",
  role: "tenant",
  waitingOn: "agent",
  stoppedAt: null,
  mailSinceStop: 0,
  mail: [
    { date: "2026-04-13T09:02:00.000Z", from: "Maya Ellis", subject: "Front door won’t lock", threadId: "thr_1" },
    { date: "2026-04-13T10:05:00.000Z", from: "Maya Ellis", subject: "Front door — is anyone coming?", threadId: "thr_2" },
  ],
  due: { wait: null, owed: [], next: null, windowHours: 4 },
};

const empty: CabinetView = {
  serverTime: null,
  estimatedTime: null,
  casesForYou: [],
  unsureMail: [],
  failedMail: [],
  working: [],
  closed: [],
  notACase: [],
};

describe("cabinet page", () => {
  test("shows each case with its urgency, who wrote, its state and its mail across threads", () => {
    const page = cabinetPage({ ...empty, serverTime: new Date("2026-04-13T10:06:00.000Z"), working: [mayaCase] });
    expect(page).toContain("server time 10:06 (last seen)");
    expect(page).toContain('<span class="tag urgent" title="urgency urgent 1.00">Urgent</span>');
    expect(page).toContain('<a href="/cases/1">#1 Front door does not lock</a>');
    expect(page).toContain("Maya Ellis · tenant");
    expect(page).toContain("Opened, not yet acted on");
    expect(page).toContain("09:02 Maya Ellis: Front door won’t lock · 10:05 Maya Ellis: Front door — is anyone coming? (2 emails, 2 threads)");
  });

  test("lists mail that is not a case with the reason, and mail held for the operator under Needs you", () => {
    const outOfOffice = {
      messageId: "msg_5",
      date: "2026-04-13T09:25:00.000Z",
      from: "Owen Shaw",
      subject: "Automatic reply: Out of office",
      why: "An automatic reply.",
    };
    const page = cabinetPage({ ...empty, notACase: [outOfOffice], unsureMail: [{ ...outOfOffice, why: "Maybe case #1." }] });
    expect(page).toContain("<h2>Not a case (1)</h2>");
    expect(page).toContain("An automatic reply.");
    expect(page).toContain("<h2>Needs you (1)</h2>");
    expect(page).toContain("Same case or not?");
  });

  test("escapes what people wrote", () => {
    const page = cabinetPage({ ...empty, working: [{ ...mayaCase, title: "<script>alert(1)</script>" }] });
    expect(page).not.toContain("<script>alert(1)</script>");
    expect(page).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  test("shows why a case was handed to a person, and when the agent could not move a case on", () => {
    const ben = { ...mayaCase, control: "handed_over" as const, handoverReason: "an emergency goes straight to a person" };
    const page = cabinetPage({ ...empty, casesForYou: [ben], working: [{ ...mayaCase, id: 2, failed: true }] });
    expect(page).toContain("Handed to a person: an emergency goes straight to a person");
    expect(page).toContain("the agent could not move it on");
  });

  test("shows how long a case has waited for a person and how much mail arrived since", () => {
    const ben = { ...mayaCase, control: "handed_over" as const, waitingOn: "operator" as const, stoppedAt: "2026-04-13T09:07:00.000Z", mailSinceStop: 1 };
    const page = cabinetPage({ ...empty, serverTime: new Date("2026-04-13T09:27:00.000Z"), casesForYou: [ben] });
    expect(page).toContain('operator, 20 min <span class="new">1 new email</span>');
  });

  test("links mail held for the operator to its own page", () => {
    const held = { messageId: "msg_9", date: "2026-04-13T10:05:00.000Z", from: "Maya Ellis", subject: "Door", why: "Maybe #1." };
    expect(cabinetPage({ ...empty, unsureMail: [held] })).toContain('<a href="/mail/msg_9">Door</a>');
  });

  test("says so when there are no cases yet", () => {
    expect(cabinetPage(empty)).toContain("No cases yet.");
  });

  test("refreshes itself so the operator sees new cases without reloading", () => {
    expect(cabinetPage(empty)).toContain('<meta http-equiv="refresh" content="5">');
  });

  describe("next due", () => {
    const at = (time: string) => new Date(`2026-04-13T${time}:00.000Z`);
    const wait = { party: "landlord" as const, name: "Owen Shaw", since: at("09:46"), remindAt: at("11:46"), handOverAt: at("13:46"), remindedAt: null };
    const awaiting = { ...mayaCase, stage: "need_approval" as const, waitingOn: "landlord" as const };

    test("shows the reminder due to the person the case waits for", () => {
      const row = { ...awaiting, due: { wait, owed: [], next: { kind: "reminder" as const, at: at("11:46"), who: "Owen Shaw" }, windowHours: 4 } };
      const page = cabinetPage({ ...empty, serverTime: at("10:00"), working: [row] });
      expect(page).toContain("<th>Next due</th>");
      expect(page).toContain('<span class="">Reminder to Owen Shaw, 11:46</span>');
    });

    test("shows the hand-over to the operator once reminded, with when the reminder went", () => {
      const reminded = { ...wait, remindedAt: at("11:50") };
      const row = { ...awaiting, due: { wait: reminded, owed: [], next: { kind: "handover" as const, at: at("13:46"), who: "Owen Shaw" }, windowHours: 4 } };
      const page = cabinetPage({ ...empty, serverTime: at("12:00"), working: [row] });
      expect(page).toContain("To you, 13:46");
      expect(page).toContain("reminded 11:50");
    });

    test("marks a reply overdue by the seen server time in red, and one due only by the estimate in amber", () => {
      const owed = (time: string) => ({ ...mayaCase, control: "handed_over" as const, due: { wait: null, owed: [], next: { kind: "reply" as const, at: at(time), who: "Ben Cole" }, windowHours: 1 } });
      const page = cabinetPage({ ...empty, serverTime: at("11:40"), estimatedTime: at("12:10"), casesForYou: [owed("11:31"), { ...owed("12:00"), id: 2 }] });
      expect(page).toContain('<span class="over">Reply to Ben Cole, overdue since 11:31</span>');
      expect(page).toContain('<span class="soon">Reply to Ben Cole, 12:00</span>');
      expect(page).toContain("≈ 12:10 estimated");
    });

    test("names the day when a deadline falls on another day than the server's", () => {
      const row = { ...awaiting, due: { wait, owed: [], next: { kind: "handover" as const, at: new Date("2026-04-14T09:34:00.000Z"), who: "June" }, windowHours: 24 } };
      expect(cabinetPage({ ...empty, serverTime: at("10:00"), working: [row] })).toContain("To you, 14 Apr 09:34");
    });

    test("does not show an estimate less than a minute ahead of the seen time", () => {
      expect(cabinetPage({ ...empty, serverTime: at("10:00"), estimatedTime: new Date("2026-04-13T10:00:40.000Z") })).not.toContain("estimated");
    });
  });
});
