---
id: agent-models
type: submodule-design
status: draft
title: Model choice per role, with evidence
parent: agent
tags:
  - models
  - cost
---

# Model choice per role

The agent calls models for three narrow roles. Only the brief's models are allowed (13 chat, 2 decision);
the proxy refuses any other id. `MODEL_UNDERSTAND`, `MODEL_WRITE` and `MODEL_ASSESS` override a default
without a code change.

| Role | Default | Why |
|---|---|---|
| `understand` — which case, what event, which facts | `anthropic/claude-opus-5.5` | No cheaper model matched Opus on the decisions that move a case (evidence below). |
| `write` — the email body for a planned purpose | `anthropic/claude-sonnet-5.5` | As good as Opus on every judged draft and end to end; about half the price. |
| `assess` — urgency and "is this for a person" | `typesafe/jev-1.16` | A decision model returns probabilities for exactly these choices; cheapest and the agreed baseline. |

A morning (`example-morning`, clean run) costs about **$0.81 with Opus for both chat roles and about $0.64
with Sonnet writing**, a 20% saving; `understand` is 62% of the spend. Sonnet for both roles would cost
$0.36 (−55%), but it misreads a landlord's question the agent should answer itself and the repair stalls,
so the bar below rules it out.

## The bar

A cheaper model replaces Opus only if it agrees with Opus about as often as Opus agrees with itself,
adds no unsupported claim or guard block, and passes the same scenario checks. Opus is the reference
because the agent's rules and prompts were tuned against it; the brief's own worked example decides where
the two disagree.

## Method

`scripts/model-eval/` holds the harness; its raw output stays in the git-ignored `data/model-eval/`.

1. **Golden set** — `run.ts` runs one unattended `example-morning` with a scripted operator (get a
   contractor › reply and close › fixed refusal › close) and exports every `model.called` input and
   output. 20 `understand`, 18 `write` and 16 `assess` calls succeeded.
2. **Replay** — `replay.ts` sends the same inputs, schema and token cap to every allowed model through
   the simulator proxy, Opus included (its self-agreement is the noise floor).
3. **Judge** — `judge.ts`: `understand` routing (items, case, event, kind, sure, asks; trade for new
   cases) is compared in code, extracted details by a decision model. `write` drafts are judged by both
   decision models against the instructions and the Opus draft; `agreed.ts` counts a flag only when both
   judges raise it, and every agreed flag on a finalist was read by hand. Either judge alone is too noisy:
   luna-decisions flagged 8 of 18 Opus drafts as unsupported, jev-1.16 flagged 1.
4. **End to end** — the finalist runs the same morning; checks, guard blocks and hand-overs are compared.

## Evidence (21 December 2026, one golden morning)

### `understand`, 20 calls, agreement with Opus (%)

| Model | $/call | Failed | Routing | Asks | Trade (new) | Details same (luna / jev judge) |
|---|---|---|---|---|---|---|
| claude-opus-5.5 (replay) | 0.0184 | 0 | 100 | 100 | 100 | 100 / 100 |
| claude-sonnet-5.5 | 0.0090 | 0 | 100 | 100 | 100 | 90 / 85 |
| kimi-k3.1-pro | 0.0084 | 0 | 90 | 95 | 100 | 90 / 85 |
| gpt-5.6-terra | 0.0063 | 0 | 85 | 100 | 100 | 70 / 50 |
| glm-5.4 | 0.0044 | 0 | 95 | 100 | 100 | 55 / 50 |
| gemini-3.8-flash | 0.0044 | 1 | 95 | 95 | 95 | 65 / 60 |
| gpt-5.6-luna | 0.0007 | 0 | 85 | 100 | 100 | 75 / 70 |
| claude-haiku-5.5 | 0.0005 | 0 | 80 | 90 | 95 | 50 / 50 |
| deepseek-v4.1-flash | 0.0005 | 1 | 90 | 90 | 95 | 75 / 65 |
| glm-5.3-flash | 0.0005 | 1 | 75 | 80 | 85 | 15 / 15 |
| gemma-4-31b-it | 0.0004 | 4 | 70 | 80 | 80 | 65 / 60 |
| qwen4-35b-a3b | 0.0002 | 0 | 80 | 95 | 95 | 65 / 65 |
| gemini-4-hydrogen | 0.0132 | 5 | 75 | 75 | 75 | 65 / 60 |

The misroutes change what the agent does: terra, luna, glm-5.4 and kimi call a tenant's requested
details `clarification_given`, which has no row at `need_details` and hands the case over; terra and luna
call a landlord's "One cat is fine provided…" a conditional approval and hand over instead of relaying it;
kimi answers an automatic reply. terra and gemini-3.8-flash read "£120 call-out … capped at £200" as £200.

### `write`, 18 drafts, flags both judges agree on

| Model | $/call | Failed | Not the job | Unsupported | Worse than Opus |
|---|---|---|---|---|---|
| claude-opus-5.5 (replay) | 0.0108 | 0 | 0 | 1 | 0 |
| claude-sonnet-5.5 | 0.0052 | 0 | 1 | 3 | 1 |
| kimi-k3.1-pro | 0.0069 | 2 | 0 | 0 | 0 |
| glm-5.4 | 0.0051 | 9 | 1 | 0 | 2 |
| gemini-3.8-flash | 0.0039 | 6 | 0 | 0 | 5 |
| gpt-5.6-terra | 0.0031 | 0 | 2 | 3 | 10 |
| gpt-5.6-luna | 0.0004 | 0 | 3 | 2 | 5 |
| claude-haiku-5.5 | 0.0003 | 0 | 3 | 4 | 7 |
| deepseek-v4.1-flash | 0.0004 | 6 | 1 | 1 | 1 |
| glm-5.3-flash | 0.0005 | 6 | 2 | 5 | 4 |
| qwen4-35b-a3b | 0.0002 | 0 | 3 | 6 | 6 |
| gemma-4-31b-it | 0.0002 | 0 | 6 | 3 | 12 |
| gemini-4-hydrogen | 0.0104 | 17 | 0 | 0 | 0 |

Read by hand: Sonnet's five flags are judge noise (its approval body is nearly word for word Opus's).
luna's privacy reply told the unknown sender "We are waiting for confirmation from Mr Cole that his
information may be shared", an unsupported promise on a privacy case that the send guard does not catch.
Failures for gemini, glm, deepseek and kimi are reasoning models cut off by the agent's token caps
(2,000 / 1,200); they were not retried with reasoning off.

### `assess`, 16 calls, agreement with jev-1.16

gpt-6-luna-decisions agrees on urgency 15/16 and on hand-over topic 13/16 at four times the price
($0.00004 vs $0.00001 a call), so jev-1.16 stays.

### End to end, `example-morning`, scripted operator

| Run | Clock | Agent calls | 429s | Checks pass / fail / pending | Agent cost |
|---|---|---|---|---|---|
| Opus both | 60× | 72 | 0 | 21 / 2 / 0 | $0.81 |
| Sonnet both | 15× | 69 | 0 | 16 / 2 / 5 | $0.36 |

The 2 failures in every run come from the scripted operator, which sends the stranger the fixed refusal
a second time. The 5 pending checks are one chain: the landlord asks "Would it cost less to replace just
the cylinder?". Replaying that call three times on each run's input, Opus answers `talk` 6/6 (explain
from the quote and ask again, as the brief's worked example does) and Sonnet answers
`clarification_needed` 6/6; the contractor then does not answer, and the reply naming £290 is blocked
by the spend guard. Sonnet's drafts caused no other guard block.

The combination now in force (Opus understands, Sonnet writes) was not run end to end; its two halves
were each run in a full morning above.

## Known limits

- **Rate limits decide reliability before quality.** On a new OpenRouter account each model is limited to
  20 requests a minute. At 60× a morning's opening burst exceeds that: earlier runs lost 14 of 52 Opus
  calls and 17 of 44 Sonnet calls to 429s, and an email that fails `understand` three times is lost to
  the operator. Splitting roles across two models halves the load on each limit. The interview key's
  limits are unknown.
- One golden morning: 20 and 18 calls per role. Differences of one call are within chance.
- Not tried: prompt caching of the shared `understand` instructions, and reasoning models with reasoning
  turned off.
