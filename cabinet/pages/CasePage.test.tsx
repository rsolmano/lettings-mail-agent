import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { CaseDetail } from "../../agent/cabinet/routes.ts";
import { CasePage } from "./CasePage.tsx";

const fresh = {
  type: "letter",
  direction: "inbound",
  messageId: "new",
  date: "2026-04-13T09:27Z",
  from: "Ben Cole",
  to: "Agency",
  thread: 1,
  label: "talk",
  text: "<img src=x> Still dripping",
  arrivedSinceStop: true,
} as const;

function render(overrides: Partial<CaseDetail> = {}) {
  const view: CaseDetail = {
    id: 2,
    title: "Leak",
    requester: { name: "Ben Cole", email: "ben@example.com", role: "tenant" },
    propertyAddress: "Flat 4",
    needsYou: 1,
    stage: "new",
    control: "handed_over",
    failed: false,
    kind: "repair",
    urgency: "emergency",
    urgencyWhy: "Risk to property",
    handoverReason: "water through a light",
    waitingOn: "operator",
    stoppedAt: "2026-04-13T09:07Z",
    serverTime: new Date(fresh.date),
    estimatedTime: null,
    due: { wait: null, owed: [], next: null, windowHours: 1 },
    mailSinceStop: [fresh],
    known: [{ label: "Landlord", value: "Hannah · £250" }],
    contextMissing: false,
    timeline: [fresh, { ...fresh, direction: "pending", to: "Brightwater", label: "quote request · not sent: refused", arrivedSinceStop: false }],
    choices: {
      offered: [{ action: "get_contractor", label: "Get a contractor", detail: "Ask Brightwater now." }],
      unavailable: [{ action: "resume", label: "Resume", whyNot: "no request yet" }],
    },
    recipients: [{ email: "jobs@example.com", name: "Brightwater", note: "plumber", role: "contractor", confirmed: true }],
    ...overrides,
  };
  return renderToStaticMarkup(<CasePage view={view} />);
}

test("links the stop reason and wait to new mail and shows facts, threads and delivery failures", () => {
  const page = render();
  for (const text of [
    "Water through a light",
    "09:07",
    "20 min",
    "1 new email since",
    'href="#new-mail"',
    'id="new-mail"',
    "Thread 1",
    "Hannah · £250",
    "not sent: refused",
    "&lt;img src=x&gt;",
  ])
    expect(page).toContain(text);
  expect(render({ contextMissing: true })).toContain("Contacts could not be reached");
});

test("lists mail and steps newest first, anchoring the newest email since the stop", () => {
  const older = { ...fresh, messageId: "older", date: "2026-04-13T09:10Z", text: "Older email" };
  const step = { type: "history", important: false, date: "2026-04-13T09:20Z", text: "Step between" } as const;
  const page = render({ timeline: [older, step, fresh] });
  expect(page).toContain("Newest first");
  expect(page.indexOf("Still dripping")).toBeLessThan(page.indexOf("Step between"));
  expect(page.indexOf("Step between")).toBeLessThan(page.indexOf("Older email"));
  expect(page.indexOf('id="new-mail"')).toBeLessThan(page.indexOf("Still dripping"));
  expect(page.match(/id="new-mail"/g)).toHaveLength(1);
});

test("keeps the urgency reasoning out of the stop banner, which gives only the hand-over reason", () => {
  expect(render()).not.toContain("Risk to property");
});

test("shows outstanding replies and the agent's reminder and handover times", () => {
  const wait = {
    name: "Brightwater",
    party: "contractor" as const,
    since: "2026-04-13T09:30Z",
    remindAt: "2026-04-13T11:30Z",
    handOverAt: "2026-04-13T13:30Z",
    remindedAt: null,
  };
  const owed = [{ messageId: "new", name: "Ben Cole", from: "ben@example.com", date: fresh.date, dueAt: "2026-04-13T13:27Z" }];
  const page = render({
    control: "agent",
    stage: "need_quote",
    estimatedTime: new Date("2026-04-13T11:40Z"),
    due: { wait, owed, next: null, windowHours: 4 },
  });
  for (const text of [
    "Reply within 4 h",
    "Asked Brightwater at 09:30",
    "Reminder",
    "≈ 11:30",
    "To you at",
    "13:30",
    "Reply to Ben Cole (09:27)",
    "13:27",
  ])
    expect(page).toContain(text);
});

test("requires a deliberate decision, explains unavailable choices and defaults only the urgency", () => {
  const page = render();
  expect(page).toContain('action="/cases/2/return"');
  expect(page).toContain('value="get_contractor"');
  expect(page).toContain("Ask Brightwater now.");
  expect(page).toContain("no request yet");
  expect(page.match(/checked=""/g)).toHaveLength(2);
  expect(page).toMatch(/<input[^>]+checked=""[^>]+value="emergency"/);
  expect(page).toContain("/take-over");
  expect(page).not.toContain("/send");
});

test("takeover enables agency compose, return and close, but not another takeover", () => {
  const page = render({ control: "taken_over" });
  for (const action of ["send", "close", "return"]) expect(page).toContain(`action="/cases/2/${action}"`);
  expect(page).toContain("jobs@example.com");
  expect(page).toContain("Hello,\n\n\n\nHarbour Lane Lettings");
  expect(page).not.toContain("/take-over");
});

test("agent cases only offer takeover while open", () => {
  const open = render({ control: "agent" });
  expect(open).toContain("The agent is working");
  expect(open).not.toContain("Why the agent stopped");
  expect(open).toContain("/take-over");
  expect(render({ control: "agent", stage: "closed" })).not.toContain("<form");
});
