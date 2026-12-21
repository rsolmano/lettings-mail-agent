---
id: lettings-architecture
type: architecture-design
status: draft
title: Lettings Mail Agent — architecture
parent: lettings-agent-goals
---

# Architecture

The agent and the simulator are separate Bun processes. Both depend on the shared mailbox
contract, not on each other's code. The agent can use a compatible server by changing
`BASE_URL`, `API_KEY`, and `AGENT_PUBLIC_URL`.

- **`contract/`** defines the shared message, contact and subscription shapes and signs webhook
  payloads. Local response schemas test the wire shapes without requiring an external document.
- **`agent/`** owns cases, rules, the outbox and the cabinet API. SQLite is the source of truth
  for case state and decisions. Webhooks notify it to read the mailbox; they are not the inbox itself.
- **`cabinet/`** is a separately built React app. It imports only agent types; the agent serves
  the built files, JSON snapshots and operator actions on the same authenticated origin. Neither
  process needs a frontend development server.
- **`simulator/`** provides a mailbox server, scripted correspondents, a controllable clock, and a
  model proxy. Its local controls are not part of the mailbox contract.

```mermaid
flowchart LR
  simulator[Mailbox simulator]
  agent[Mail agent]
  cabinet[Operator cabinet]
  database[(SQLite)]
  models[OpenRouter]
  agent -- Mailbox and model requests --> simulator
  simulator -- Signed webhook notifications --> agent
  simulator -- Optional model calls --> models
  agent -- Cases and outbox --> database
  cabinet -- Operator decisions --> agent
  agent -- Built app and JSON snapshots --> cabinet
```

The demo has no production deployment assumptions. Keep simulator controls local and keep
credentials and mailbox contents out of version control.
