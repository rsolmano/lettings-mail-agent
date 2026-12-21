import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { HeldMailPage } from "./HeldMailPage.tsx";

const view = {
  needsYou: 1,
  messageId: "mail?1",
  status: "awaiting_operator",
  serverTime: null,
  date: "2026-04-13T09:07Z",
  from: "Ben Cole",
  fromEmail: "ben@example.com",
  to: "Agency",
  subject: "Another leak?",
  text: "The kitchen tap is dripping too.",
  why: "Could be a new fault.",
  candidates: [
    {
      id: 2,
      title: "Bathroom leak",
      who: "Ben Cole",
      stage: "new" as const,
      urgency: "emergency" as const,
      quote: null,
      latest: { date: "2026-04-13T09:06Z", route: "To Ben Cole", text: "<script> check" },
    },
  ],
};

test("compares candidate mail without leaving the held message and offers all three destinations", () => {
  const page = renderToStaticMarkup(<HeldMailPage view={view} />);
  for (const text of [
    "Could be a new fault.",
    view.text,
    'href="/cases/2"',
    "To Ben Cole",
    "&lt;script&gt; check",
    'action="/mail/mail%3F1/resolve"',
    'value="2"',
    'value="new"',
    'value="none"',
  ])
    expect(page).toContain(text);
});

test("no candidates still permits a new case or no case; resolved mail cannot be placed again", () => {
  const page = renderToStaticMarkup(<HeldMailPage view={{ ...view, candidates: [] }} />);
  expect(page).toContain("New case");
  expect(page).toContain("Not a case");
  expect(renderToStaticMarkup(<HeldMailPage view={{ ...view, status: "done" }} />)).not.toContain("<form");
});
