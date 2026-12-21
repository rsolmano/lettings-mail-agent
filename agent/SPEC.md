---
id: agent
type: module-design
status: draft
title: Mailbox agent and operator cabinet
parent: lettings-architecture
depends-on:
  - lettings-agent-goals
---

# Mailbox agent and operator cabinet

The agent runs a shared inbox case by case. Models read and draft; deterministic transitions,
contact checks and approval rules decide what happens. The operator can override who runs a case
without losing where it stopped. The agent imports only its own modules and `contract/` and
communicates with the mailbox server through `api.ts`.

## Start-up and mailbox sync

Apply the SQLite migrations and listen before subscribing. The server sends a `ping` before the
subscription response contains its secret, so only that event can be accepted unsigned at start-up.
Every later event is verified over the timestamp and raw body. A failed subscription or unsuccessful
ping stops startup: a wrong key or unreachable webhook URL should be visible immediately.

A webhook wakes the inbox reader; it does not dictate which message to process. The same paginated
read runs at startup and every five seconds to find missed mail. Save each page's cursor with its
new messages and receipt events, in one transaction. The cursor is opaque, and message IDs make
reads repeatable. Retries after failure go through the same path.

`BASE_URL`, `API_KEY`, `AGENT_PUBLIC_URL` and `CABINET_PASSWORD` are required. They cannot be
inferred safely from the listening port. `AGENT_PORT` defaults to 4020; `AGENT_DB` defaults to
`data/agent.sqlite`. An in-memory database is useful for a single demo run but cannot recover
state after process exit.

## Agency policy settings

The rules an operator or an assessor is likely to change are numbers and names in the environment,
read once by `rules/policy.ts`: the agency name, the reply window per urgency, the reminder share,
a cap on the approval limit, the case kinds that go to a person, the emergency and handover
thresholds, how many cases and senders run at once, and the model timeout. `.env.example` lists them
with their defaults, which are the agency rules in the [goals](../goal-and-requirements.md). A change
takes a restart, which keeps every case: a rule change is an edit, not a deploy. A value the agent
cannot use stops start-up with the variable named, and start-up logs the effective policy, because
a silently ignored rule is worse than a failed start. Tests clear these variables first and always
run on the defaults.

Wording stays in code: the urgency definitions and handover topics the decision model reads, and the
prompts. They change as text with their tests, not as settings. Every reader of a property's limit
goes through `approvalLimit`, the lower of the limit on record and the cap; a cap of 0 sends every
priced repair to the landlord. A kind taken off the "for a person" list, other than a repair, a
permission or a data request, is answered from the case and closed; legal questions, complaints and
payment disputes still reach a person through the decision model's handover topics.

## Understanding and moving cases

- A case represents a problem, not a thread. The candidate set comes from thread, person and known
  property links; the model cannot name a case outside that set. Known property links let it
  recognise a follow-up in a new thread. The original message is stored, while quoted history is
  trimmed in model input. One email can attach to multiple cases.
- The model extracts facts and classifies the event; assessment sets urgency and whether a person
  is needed. The assessment's reason is stored as plain words with its confidence and any
  alternative the model gave a real chance, so the operator can read it at a glance. An emergency
  is sticky unless the operator changes it. Uncertain attachment goes to a
  held-mail queue without touching a case. The operator's selection constrains the next interpretation.
- Triage handles one sender in order but can process several senders concurrently. This avoids
  opening two cases for the same issue merely because two emails from one person arrived together.
- The transition table chooses the next stage, which person to ask, what to say, and when to hand
  over. Case stage, operator control, and work status are separate: taking over does not erase what
  the case is waiting for. A case step records its reason alongside the resulting state.
- A requester writing to a closed case is answered from the case and the case stays closed: after
  a reply nothing is awaited, so an open stage would never move on. The agent's reading of the email
  decides whether to reopen: an email that changes what the agency must do, a first emergency or a
  matter for a person reopens the case and hands it to the operator.
- A repair needs the actual symptoms and access, not a restatement of the fault. Clarification can
  go from the contractor to the requester or from the landlord to the contractor; the case keeps
  the previous stage to resume from.
- An approval must be unconditional, from the property's landlord, and answer the current request
  for the quoted work. An intervening reminder does not invalidate the original request. A changed
  price or open clarification calls for fresh approval. No visit time goes to the requester as a
  confirmed appointment until the contractor confirms it.

## Model calls and outgoing mail

Model calls use the mailbox server's `/v1` routes. Chat completions use structured output and
validate the response before use. Decisions return probabilities for narrow classification tasks.
Which model serves each role, and the evidence for it, is in [model choice](llm/SPEC.md).
A call records its purpose, model, usage and result even if the later case step fails. The SDK
is not allowed to retry silently; the worker owns retries and records failures.

The transition supplies an email's purpose and recipient before drafting. The code checks the draft
again before queuing it: model-written text cannot go to an unconfirmed address, a quote above the
property limit cannot be accepted without approval, and a draft cannot claim unconfirmed actions
or bookings. Fixed acknowledgements and privacy refusals do not require a drafting call. Thread
selection skips automatic replies and avoids an address in the subject for an unconfirmed recipient.

Queue emails in the same transaction as the case step. The outbox marks a row as sending before
making the request. If the outcome is ambiguous (timeout, server failure or restart), it searches
outbound mail for the recipient, thread and exact body before retrying. This reduces duplicate sends
without pretending that HTTP and SQLite share a transaction. Final failures go to the operator.

## Time and operator control

The latest stored email timestamp is the agent's source of server time. It is never extrapolated
for decisions, so timers can be late in a quiet inbox. The cabinet's optional estimate is for display
only. A wait normally sends one reminder at half its window and goes to the operator at the full
window; with the reminder share at 0 it sends none. Apply new mail before timers, and expire rather than remind when observed time jumps past
both deadlines. A handover caused by silence does not send an unsolicited update.

The agent serves the built [cabinet](../cabinet/SPEC.md) from `CABINET_DIST` (default `cabinet/dist`).
Missing builds return 503 for pages without stopping the webhook. The password protects the app,
assets, snapshots (`/api/cabinet`, `/api/cases/:id`, `/api/mail/:id`) and actions. The agent rechecks
choices, recipients and possible cases at submission. A successful app post returns a JSON notice;
a refusal returns 409 with the reason. Plain posts redirect on success.

The cabinet displays the next reply, reminder or handover due and shows the case's mail and steps.
The queue orders equal urgencies by next deadline. Reminder emails do not restart a wait. The
original request identifies the recipient; a missing contact lookup hides the spending limit
without hiding the case. Deadlines come from the same timer rules the worker uses.
The case view does not auto-refresh, so it does not erase a partially written response. It accepts
same-origin form posts behind the cabinet password; webhooks use their own authentication.

An operator can take over an open case, close it or return it with a decision. Returning enqueues a
decision for the worker rather than calling models in the HTTP handler. The worker commits the
consumed decision, resulting state and queued emails together. A concurrent take-over or return
invalidates an in-flight step, and a take-over supersedes pending decisions. Mail that arrived while
the case was with a person is not answered again automatically on return or closure.

Operators can send through the same outbox, to case participants, with spending and privacy checks.
An operator decision is not the landlord's approval. Account queries, legal matters, complaints,
and unsafe or uncertain decisions need a human rather than an invented answer.

## Storage and tests

SQLite stores raw mail, cases, decisions, pending sends, and the append-only history used by the
cabinet. Keep database files out of synced folders because WAL files must stay beside the live
database. A new mailbox run needs a fresh database; the agent does not infer that a server reset.

Tests use a fake mailbox server and scripted model replies. Migration tests open databases holding
mail before applying the next schema revision, which catches generated table rebuilds that copy
columns from an older table that did not have them.
