---
id: cabinet
type: module-design
status: draft
title: Operator cabinet
parent: lettings-architecture
depends-on:
  - agent
---

# Operator cabinet

The cabinet helps an operator find urgent cases, understand what happened and decide how to proceed.
It owns presentation, not decisions. It imports only types from the agent; the [agent](../agent/SPEC.md)
serves the app, supplies snapshots and validates every action. The module boundary test checks imports
in both directions.

## Build and data

`bun run cabinet:build` bundles React, Tailwind and shadcn/ui into `cabinet/dist/` with hashed assets.
`bun run cabinet:watch` rebuilds on source changes. The bundle cannot read the agent's environment, so the
agent names the agency in a `<meta name="agency">` tag when it serves the page; without it the cabinet
uses the fictional default. The agent reads the files on request, so a reload
picks up a new build. Pages and API calls use the same origin and browser credentials.

The list polls five seconds after each response, keeping the last good snapshot on failure. The selected
tab lives in `?show=`. Case and held-mail pages load once so polling cannot erase a draft. During a post,
other submissions are disabled. A refusal leaves the fields intact and focuses the reason. Success
loads a fresh snapshot. React renders email and operator content as text, never as markup.

## Triage and deadlines

Show cases needing an operator first, followed by held mail. Working, closed, non-case and failed mail
have separate tabs with counts. A failed email also raises a visible alert. Case rows show mail across
threads, the stage or handover reason, quote and approval limit where known, the waiting party and the
next due action. On narrow screens the same information stacks within the linked row.

Times are UTC. Waits use observed server time, not the browser clock. Emergency waits are highlighted
immediately; other waits use the case's reply window. This priority cue is separate from an overdue
reply. Show a deadline in red only when observed time reaches it, in amber if only the optional estimate
has reached it. Show the estimate separately when it is at least one minute ahead. Name the date for
deadlines on a different day. The agent owns the deadlines and the distinction between a reminder,
a handover and a reply owed to someone.

## Operator actions

Cases show facts, deadlines, then emails and steps newest first, so the latest exchange is read without
scrolling. Hiding routine steps keeps handovers and failures visible. Link to the newest email since the
last handover or takeover. The stop banner gives only the hand-over reason; the assessment's urgency
reasoning stays on the urgency badge and in the timeline. A decision starts unselected,
explains unavailable choices and requires instructions for reply and close. On takeover an operator can
write to the case's people, return the case or close it.

Held mail shows the email and why it was held alongside each candidate's latest message. New case and
Not a case remain available without candidates. Resolved mail has no actions.
