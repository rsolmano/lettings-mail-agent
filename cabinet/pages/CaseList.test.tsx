import { describe, expect, test } from "bun:test";
import { renderToString } from "react-dom/server";
import type { CabinetView, CaseRow, MailRow } from "../../agent/cabinet/view.ts";
import { TopBar } from "../components/TopBar.tsx";
import { fromJson } from "../use-cabinet.ts";
import { CaseList } from "./CaseList.tsx";
import { type ListTab, tabFrom } from "./case-list/OtherTabs.tsx";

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
  request: null,
  due: { wait: null, owed: [], next: null, windowHours: 4 },
  quote: null,
  limit: null,
  stoppedAt: null,
  mailSinceStop: 0,
  mail: [
    { date: "2026-04-13T09:02:00.000Z", from: "Maya Ellis", subject: "Front door won’t lock", threadId: "thr_1" },
    { date: "2026-04-13T10:05:00.000Z", from: "Maya Ellis", subject: "Front door — is anyone coming?", threadId: "thr_2" },
  ],
};

const outOfOffice: MailRow = {
  messageId: "msg_5",
  date: "2026-04-13T09:25:00.000Z",
  from: "Owen Shaw",
  subject: "Automatic reply: Out of office",
  why: "An automatic reply.",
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

function render(view: CabinetView, tab: ListTab = "working"): string {
  return renderToString(<CaseList view={view} tab={tab} onTab={() => {}} />);
}

function visible(html: string): string {
  return html
    .replaceAll("<!-- -->", "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
}

describe("case list", () => {
  test("shows each case with its urgency, who wrote, its state and a summary of its mail across threads", () => {
    const html = render({ ...empty, serverTime: new Date("2026-04-13T10:06:00.000Z"), working: [mayaCase] });
    const text = visible(html);
    expect(text).toContain("Urgent");
    expect(text).toContain("#1 Front door does not lock");
    expect(html).toContain('href="/cases/1"');
    expect(text).toContain("Maya Ellis Tenant");
    expect(text).toContain("Opened, not yet acted on");
    expect(text).toContain("2 emails · 2 threads last 10:05 Maya Ellis");
  });

  test("leads with the server's day, the open cases and what waits for the operator", () => {
    const text = visible(render({ ...empty, serverTime: new Date("2026-04-13T10:06:00.000Z"), working: [mayaCase] }));
    expect(text).toContain("Monday 13 April · 1 open case · nothing waits for you");
  });

  test("escapes what people wrote", () => {
    const html = render({ ...empty, working: [{ ...mayaCase, title: "<script>alert(1)</script>" }] });
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  test("shows why a case was handed to a person, and when the agent could not move a case on", () => {
    const ben = { ...mayaCase, control: "handed_over" as const, handoverReason: "an emergency goes straight to a person" };
    const text = visible(render({ ...empty, casesForYou: [ben], working: [{ ...mayaCase, id: 2, failed: true }] }));
    expect(text).toContain("Handed to you An emergency goes straight to a person");
    expect(text).toContain("Agent could not move it on");
  });

  test("shows a case taken over by the operator, and an unconfirmed address when the writer's role is unknown", () => {
    const taken = { ...mayaCase, control: "taken_over" as const, role: null };
    const text = visible(render({ ...empty, casesForYou: [taken] }));
    expect(text).toContain("Taken over by you");
    expect(text).toContain("Maya Ellis Unconfirmed address");
  });

  test("shows how long a case has waited for the operator and how much mail arrived since", () => {
    const ben = {
      ...mayaCase,
      control: "handed_over" as const,
      waitingOn: "operator" as const,
      stoppedAt: "2026-04-13T09:07:00.000Z",
      mailSinceStop: 1,
    };
    const text = visible(render({ ...empty, serverTime: new Date("2026-04-13T10:20:00.000Z"), casesForYou: [ben] }));
    expect(text).toContain("You 1 h 13 min 1 new");
    expect(text).not.toContain("Priority wait:");
  });

  test("shows the quote, property limit and time since the request to the named landlord", () => {
    const row: CaseRow = {
      ...mayaCase,
      stage: "need_approval",
      waitingOn: "landlord",
      quote: 290,
      limit: 200,
      request: { name: "Owen Shaw", sentAt: "2026-04-13T09:46Z" },
    };
    const text = visible(render({ ...empty, working: [row], serverTime: new Date("2026-04-13T10:20Z") }));
    expect(text).toContain("Approval of £290 Limit £200 Landlord · Owen Shaw 34 min");
  });

  test("flags emergency waits immediately, urgent at four hours, routine at a day and never invents a clock", () => {
    const row: CaseRow = { ...mayaCase, control: "handed_over", waitingOn: "operator", stoppedAt: "2026-04-13T09:00Z" };
    const flagged = (urgency: CaseRow["urgency"], serverTime: Date | null) =>
      render({
        ...empty,
        casesForYou: [{ ...row, urgency, due: { ...row.due, windowHours: { emergency: 1, urgent: 4, routine: 24 }[urgency] } }],
        serverTime,
      }).includes("Priority wait:");
    expect(flagged("emergency", null)).toBe(false);
    expect(flagged("emergency", new Date(row.stoppedAt!))).toBe(true);
    expect(flagged("urgent", new Date("2026-04-13T12:59:59Z"))).toBe(false);
    expect(flagged("urgent", new Date("2026-04-13T13:00Z"))).toBe(true);
    expect(flagged("routine", new Date("2026-04-14T09:00Z"))).toBe(true);
  });

  test("lists mail held for the operator under Needs you, linked to its own page", () => {
    const held = { messageId: "msg_9", date: "2026-04-13T10:05:00.000Z", from: "Maya Ellis", subject: "Door again", why: "Maybe #1." };
    const html = render({ ...empty, serverTime: new Date("2026-04-13T10:20:00.000Z"), unsureMail: [held] });
    const text = visible(html);
    expect(html).toContain('href="/mail/msg_9"');
    expect(text).toContain("Held email Door again Maybe #1.");
    expect(text).toContain("Not placed Same case or not?");
    expect(text).toContain("You 15 min");
    expect(text).toContain("Needs you 1");
  });

  test("says so when nothing waits for the operator and there are no cases yet", () => {
    const text = visible(render(empty));
    expect(text).toContain("Nothing waits for you.");
    expect(text).toContain("No cases yet.");
  });

  test("counts every tab and lists mail that is not a case with the reason on its tab", () => {
    const text = visible(render({ ...empty, notACase: [outOfOffice] }, "not-a-case"));
    expect(text).toContain("Agent working 0 Closed 0 Not a case 1 Could not process 0");
    expect(text).toContain("09:25 Owen Shaw Automatic reply: Out of office An automatic reply.");
  });

  test("warns above everything when mail could not be processed and links to that tab", () => {
    const failed = { ...outOfOffice, why: "the model did not answer" };
    const html = render({ ...empty, failedMail: [failed] }, "failed");
    expect(html).toContain('role="alert"');
    expect(html).toContain('href="?show=failed"');
    expect(visible(html)).toContain("1 email could not be processed");
    expect(visible(html)).toContain("Last error");
    expect(visible(html)).toContain("the model did not answer");
  });

  test("opens the agent's tab when the address names no known tab", () => {
    expect(tabFrom(null)).toBe("working");
    expect(tabFrom("bogus")).toBe("working");
    expect(tabFrom("closed")).toBe("closed");
  });
});

describe("next due", () => {
  const at = (time: string) => `2026-04-13T${time}:00.000Z`;
  const wait = {
    party: "landlord" as const,
    name: "Owen Shaw",
    since: at("09:46"),
    remindAt: at("11:46"),
    handOverAt: at("13:46"),
    remindedAt: null,
  };
  const view = { ...empty, serverTime: new Date(at("10:00")) };

  test("names the reminder recipient and, after reminding, the handover time", () => {
    const due = { ...mayaCase.due, wait, next: { kind: "reminder" as const, at: wait.remindAt, who: wait.name } };
    const list = visible(render({ ...view, working: [{ ...mayaCase, due }] }));
    expect(list).toContain("Next due");
    expect(list).toContain("Reminder to Owen Shaw 11:46");
    const reminded = { ...due, wait: { ...wait, remindedAt: at("11:50") }, next: { kind: "handover" as const, at: wait.handOverAt, who: wait.name } };
    expect(visible(render({ ...view, working: [{ ...mayaCase, due: reminded }] }))).toContain("To you 13:46 Reminded 11:50");
  });

  test("only observed time makes a reply overdue, and other days include the date", () => {
    const row = (time: string): CaseRow => ({ ...mayaCase, due: { ...mayaCase.due, next: { kind: "reply", who: "Ben Cole", at: time } } });
    const list = render({
      ...view,
      estimatedTime: new Date(at("10:30")),
      working: [row(at("09:55")), row(at("10:15")), row("2026-04-14T09:34:00.000Z")],
    });
    expect(visible(list)).toContain("Reply to Ben Cole overdue since 09:55");
    expect(list).toMatch(/text-destructive[^>]*>overdue since /);
    expect(list).toMatch(/text-amber-800[^>]*>≈ /);
    expect(visible(list)).toContain("14 Apr 09:34");
  });

  test("displays an estimate only when it is at least a minute ahead", () => {
    const bar = (time: string) =>
      visible(renderToString(<TopBar needsYou={0} serverTime={view.serverTime} estimatedTime={new Date(time)} reachable />));
    expect(bar("2026-04-13T10:00:40Z")).not.toContain("estimated");
    expect(bar(at("10:01"))).toContain("≈ 10:01 estimated");
  });
});

describe("top bar", () => {
  test("shows the server time last seen, that the list is live, and how much needs the operator", () => {
    const text = visible(renderToString(<TopBar needsYou={4} serverTime={new Date("2026-04-13T10:20:00.000Z")} reachable />));
    expect(text).toContain("Cases 4");
    expect(text).toContain("Live · updates every 5 s");
    expect(text).toContain("Server time 10:20");
  });

  test("says when the cabinet cannot be reached", () => {
    const text = visible(renderToString(<TopBar needsYou={null} serverTime={null} reachable={false} />));
    expect(text).toContain("Couldn’t reach the cabinet · retrying");
    expect(text).toContain("Server time unknown");
  });
});

describe("cabinet data over the wire", () => {
  test("survives a JSON round trip with its server time", () => {
    const view = { ...empty, serverTime: new Date("2026-04-13T10:20:00.000Z"), working: [mayaCase] };
    expect(fromJson(JSON.parse(JSON.stringify(view)))).toEqual(view);
  });
});
