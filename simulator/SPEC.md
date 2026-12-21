---
id: simulator
type: module-design
status: draft
title: Local mailbox simulator
parent: lettings-architecture
---

# Local mailbox simulator

The simulator gives the agent a repeatable mailbox to work against. It owns the clock, contacts,
scripted correspondents, webhook deliveries, and model proxy. The operator cabinet and all case
state belong to the agent.

## Interfaces

Mailbox routes (`/messages`, `/messages/{id}`, `/contacts`, `/subscriptions`, and `/v1/*`) require
`SIM_API_KEY`. Controls under `/_sim/` are intentionally unauthenticated for local use;
`bun run sim:ctl` and the control page are clients of those routes. The process binds to loopback
by default. Do not expose its control or model endpoints to the internet.

## Replay and failures

- The run starts paused so the agent can subscribe first. `SIM_SPEED=60` maps one second to one
  simulated minute; an incoming or outgoing message is dated by the simulated clock.
- Manual advance settles one minute at a time, waiting for deliveries and correspondent readings
  before moving on. A slow receiver or a retry can therefore slow the advance; it does not skip
  scheduled work. Reset ends an advance, clears the mailbox, and keeps the subscription and fault
  rates. A new cursor epoch makes stale database state visible instead of silently losing mail.
- One-shot or seeded webhook faults simulate drops, duplicate delivery of the same event, and
  out-of-order delivery. Pings are exempt. Failed deliveries retry after 2, 5 and 15 seconds; reordering
  gives up holding an event after five seconds. Each attempt is logged.
- API mail is listed oldest first. An agent bootstraps by answering `ping` while its subscription
  request is still in flight, then verifies subsequent events using the returned secret.

## Correspondents and checks

Each person is a small state machine with fixed replies and simulated delays. Its reading step
answers typed questions about agency mail rather than generating new messages. With no upstream key,
`SIM_READER=keywords`, or a failed or incomplete model answer, it uses keyword rules. Model readings
are cached so a replay does not have to pay for the same interpretation twice. They settle in arrival
order per person. Checks use the same readings and only what the mailbox can see; operator handovers
are visible in the cabinet, not to the simulator.

The default `silent-landlord` scenario begins Wednesday at 09:00 UTC. The tenant reports no hot water
and the contractor quotes £380 against a £150 limit. The landlord only auto-replies. Two tenant chasers
arrive 140 and 260 simulated minutes after the first approval request so the agent sees time pass both
the reminder and handover thresholds. The checks cover the reminder, tenant updates, avoiding duplicate
or automatic replies, and not booking without approval.

## Model proxy

The proxy forwards allowed Chat Completions and Decisions requests to OpenRouter. Without a key it
returns `503 upstream_not_configured`. Streamed chat requests ask for a usage chunk so completed
streams can still report cost. Failures while connecting or reading the response are logged.
The log records status, model, usage, reported USD cost and clipped payloads. Keep the simulator’s
own readings separate from the agent’s totals so the two costs can be measured independently.
