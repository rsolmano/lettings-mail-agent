import { describe, expect, test } from "bun:test";
import { REPLY_WINDOW_HOURS } from "../rules/urgency.ts";
import { type CaseLetter, currentWait, dueTimer, nextDue, repliesOwed, waitAfterStep, type WaitingCase } from "./timers.ts";

const at = (time: string) => new Date(`2026-04-13T${time}:00.000Z`);
const iso = (time: string) => at(time).toISOString();

function waiting(overrides: Partial<WaitingCase> = {}): WaitingCase {
  return {
    stage: "need_approval",
    control: "agent",
    facts: {},
    urgency: "urgent",
    waitingSince: iso("09:46"),
    remindedAt: null,
    ...overrides,
  };
}

describe("the windows", () => {
  test("are an hour for an emergency, four hours for urgent and a day for routine", () => {
    expect(REPLY_WINDOW_HOURS).toEqual({ emergency: 1, urgent: 4, routine: 24 });
  });
});

describe("currentWait", () => {
  test("reminds at half the urgent window and hands over at the full window", () => {
    const wait = currentWait(waiting());
    expect(wait).toMatchObject({ party: "landlord", since: at("09:46"), remindAt: at("11:46"), handOverAt: at("13:46"), remindedAt: null });
  });

  test("uses a day for a routine case and an hour for an emergency", () => {
    expect(currentWait(waiting({ urgency: "routine" }))?.handOverAt).toEqual(new Date("2026-04-14T09:46:00.000Z"));
    expect(currentWait(waiting({ urgency: "emergency" }))).toMatchObject({ remindAt: at("10:16"), handOverAt: at("10:46") });
  });

  test("with no reminder share, sends no reminder and hands over at the full window", () => {
    const wait = currentWait(waiting(), 0);
    expect(wait).toMatchObject({ remindAt: null, handOverAt: at("13:46") });
    expect(dueTimer(wait, at("13:00"))).toBeNull();
    expect(dueTimer(wait, at("13:46"))).toBe("expire");
    expect(nextDue([], wait)).toMatchObject({ kind: "handover" });
  });

  test("waits for the requester when a contractor's question was put to them", () => {
    const facts = { clarification: { question: "Is it the latch?", messageId: "m", askedOf: "requester" as const } };
    expect(currentWait(waiting({ stage: "need_clarification", facts }))?.party).toBe("requester");
  });

  test("has no wait while a person holds the case, once it waits for nobody, or before it started", () => {
    expect(currentWait(waiting({ control: "handed_over" }))).toBeNull();
    expect(currentWait(waiting({ control: "taken_over" }))).toBeNull();
    expect(currentWait(waiting({ stage: "closed" }))).toBeNull();
    expect(currentWait(waiting({ stage: "open" }))).toBeNull();
    expect(currentWait(waiting({ waitingSince: null }))).toBeNull();
  });

  test("ignores a reminder from an earlier wait", () => {
    expect(currentWait(waiting({ remindedAt: iso("09:30") }))?.remindedAt).toBeNull();
    expect(currentWait(waiting({ remindedAt: iso("11:50") }))?.remindedAt).toEqual(at("11:50"));
  });
});

describe("dueTimer", () => {
  test("is nothing before half the window", () => {
    expect(dueTimer(currentWait(waiting()), at("11:45"))).toBeNull();
  });

  test("reminds once half the window has passed", () => {
    expect(dueTimer(currentWait(waiting()), at("11:46"))).toBe("remind");
    expect(dueTimer(currentWait(waiting({ remindedAt: iso("11:47") })), at("12:30"))).toBeNull();
  });

  test("expires at the full window, reminded or not, so a quiet mailbox goes straight to a person", () => {
    expect(dueTimer(currentWait(waiting({ remindedAt: iso("11:47") })), at("13:46"))).toBe("expire");
    expect(dueTimer(currentWait(waiting()), at("14:10"))).toBe("expire");
  });

  test("is nothing without a wait or before the server time is known", () => {
    expect(dueTimer(null, at("14:00"))).toBeNull();
    expect(dueTimer(currentWait(waiting()), null)).toBeNull();
  });
});

describe("repliesOwed", () => {
  const maya = "maya.ellis@example.com";
  const letter = (overrides: Partial<CaseLetter>): CaseLetter => ({
    id: "m",
    direction: "inbound",
    from: maya,
    to: ["office@harbourlane.example"],
    date: iso("10:05"),
    asks: true,
    ...overrides,
  });

  test("owes a reply to an email that asks something, due within the case's window from its date", () => {
    expect(repliesOwed([letter({ id: "chase" })], "urgent")).toEqual([{ messageId: "chase", from: maya, date: at("10:05"), dueAt: at("14:05") }]);
  });

  test("owes nothing once the agency wrote to that person at or after it", () => {
    const reply = letter({ id: "reply", direction: "outbound", from: "office@harbourlane.example", to: ["Maya.Ellis@example.com"], asks: false });
    expect(repliesOwed([letter({}), { ...reply, date: iso("10:05") }], "urgent")).toEqual([]);
    expect(repliesOwed([letter({}), { ...reply, date: iso("10:30") }], "urgent")).toEqual([]);
  });

  test("still owes it when the agency wrote only before it, or only to someone else", () => {
    const earlier = letter({ id: "ask", direction: "outbound", to: [maya], date: iso("09:04"), asks: false });
    const elsewhere = letter({ id: "marlowe", direction: "outbound", to: ["jobs@marlowelocks.example"], date: iso("10:10"), asks: false });
    expect(repliesOwed([earlier, letter({ id: "chase" }), elsewhere], "urgent").map((owed) => owed.messageId)).toEqual(["chase"]);
  });

  test("owes nothing to an email that asks nothing", () => {
    expect(repliesOwed([letter({ asks: false })], "urgent")).toEqual([]);
  });
});

describe("nextDue", () => {
  const owed = (due: string) => ({ messageId: "m", from: "maya.ellis@example.com", date: at("10:05"), dueAt: at(due) });

  test("is the reminder while it has not gone, then the hand-over", () => {
    expect(nextDue([], currentWait(waiting()))).toEqual({ kind: "reminder", at: at("11:46"), who: "landlord" });
    expect(nextDue([], currentWait(waiting({ remindedAt: iso("11:47") })))).toEqual({ kind: "handover", at: at("13:46"), who: "landlord" });
  });

  test("is an owed reply when it falls before the wait's deadlines", () => {
    expect(nextDue([owed("11:30")], currentWait(waiting()))).toMatchObject({ kind: "reply", at: at("11:30") });
    expect(nextDue([owed("14:05")], currentWait(waiting()))).toMatchObject({ kind: "reminder" });
  });

  test("is only the owed reply while a person holds the case, and nothing when nothing is due", () => {
    expect(nextDue([owed("14:05")], null)).toMatchObject({ kind: "reply", who: "maya.ellis@example.com" });
    expect(nextDue([], null)).toBeNull();
  });
});

describe("waitAfterStep", () => {
  const before = { stage: "need_quote" as const, waitingSince: iso("09:19"), remindedAt: null };
  const now = iso("09:46");

  test("a wait begins when the case moves to a stage that waits for someone", () => {
    const after = { stage: "need_approval" as const, control: "agent" as const, facts: {} };
    expect(waitAfterStep(before, after, [{ toRole: "landlord" }], now)).toEqual({ waitingSince: now, remindedAt: null });
  });

  test("asking the awaited person again begins the wait again, and clears the reminder", () => {
    const after = { stage: "need_approval" as const, control: "agent" as const, facts: {} };
    const reminded = { stage: "need_approval" as const, waitingSince: iso("09:46"), remindedAt: iso("11:47") };
    expect(waitAfterStep(reminded, after, [{ toRole: "landlord" }], iso("12:10"))).toEqual({ waitingSince: iso("12:10"), remindedAt: null });
  });

  test("a reminder keeps when the wait began and records when it went", () => {
    const after = { stage: "need_approval" as const, control: "agent" as const, facts: {} };
    const waiting = { stage: "need_approval" as const, waitingSince: iso("09:46"), remindedAt: null };
    expect(waitAfterStep(waiting, after, [{ toRole: "landlord", reminder: true }], iso("11:50"))).toEqual({ waitingSince: iso("09:46"), remindedAt: iso("11:50") });
  });

  test("mail to someone else, or no mail, leaves the wait as it was", () => {
    const after = { stage: "need_approval" as const, control: "agent" as const, facts: {} };
    const waiting = { stage: "need_approval" as const, waitingSince: iso("09:46"), remindedAt: iso("11:50") };
    expect(waitAfterStep(waiting, after, [{ toRole: "requester" }], iso("12:00"))).toEqual({ waitingSince: iso("09:46"), remindedAt: iso("11:50") });
    expect(waitAfterStep(waiting, after, [], iso("12:00"))).toEqual({ waitingSince: iso("09:46"), remindedAt: iso("11:50") });
  });

  test("a case returned to the agent begins a fresh wait even at the same stage", () => {
    const after = { stage: "need_approval" as const, control: "agent" as const, facts: {} };
    expect(waitAfterStep({ stage: "need_approval", waitingSince: null, remindedAt: null }, after, [], now)).toEqual({ waitingSince: now, remindedAt: null });
  });

  test("there is no wait once a person holds the case or it waits for nobody", () => {
    expect(waitAfterStep(before, { stage: "need_quote", control: "handed_over", facts: {} }, [], now)).toEqual({ waitingSince: null, remindedAt: null });
    expect(waitAfterStep(before, { stage: "closed", control: "agent", facts: {} }, [], now)).toEqual({ waitingSince: null, remindedAt: null });
  });
});
