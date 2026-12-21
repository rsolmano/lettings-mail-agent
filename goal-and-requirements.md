---
id: lettings-agent-goals
type: goal-and-requirements
status: active
title: Lettings Mail Agent — goals and requirements
---

# Lettings Mail Agent

An experiment in taking routine lettings work from the first email through to an outcome. The
agent works in a shared inbox; the operator steps in when the facts or authority to act are missing.
The simulator lets a developer exercise that workflow locally with fictional correspondence.

## What the agent should do

- Group mail by issue, not just by thread: several people can write about one repair, and one email
  can describe several issues. Show uncertain matches to the operator rather than guessing.
- Ask for the fault details and access, find a contractor, seek approval if required, and tell the
  tenant once a visit is confirmed. Keep the operator's decisions and the agent's actions traceable.
- Make the inbox resilient to duplicate, missed and out-of-order webhooks and process restarts.
- Let an operator review a handover, take over and write, or return a case with a decision.

## Agency policy

Emergencies go straight to a person. An urgent issue has a four-hour reply window; routine work
has 24 hours. An emergency returned to the agent uses a one-hour window. A repair above the
property's limit needs the landlord's written approval; the operator cannot substitute for it.
Legal questions, payment disputes, agency complaints and uncertain decisions go to a person.
The agent does not share tenants' or landlords' personal details with unverified correspondents.

## What stays out of scope

The mailbox is not a source of account statements, and the agent does not invent an answer to
an account query. Local scenarios demonstrate and test behavior; they are not production
connectors or a source of real contact data.
