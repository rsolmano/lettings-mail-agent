# Lettings Mail Agent

An experiment in running a lettings agency’s shared inbox. The agent groups incoming emails into cases, asks for missing details, and coordinates repairs with tenants, contractors, and landlords. Models interpret and draft emails; TypeScript rules decide what can be sent and when a person needs to step in. The operator cabinet shows the case history and lets you take over or send a case back with a decision.

## Run locally

You’ll need [Bun](https://bun.sh) 1.4 or later.

```sh
bun install
cp .env.example .env
bun run sim
```

The simulator starts paused. Open its [control page](http://127.0.0.1:4010/_sim/) to see the mailbox, the clock, and the simulated correspondents. It works without an OpenRouter key. To run the agent through a full case, add your own `OPENROUTER_API_KEY` to `.env` **before starting the simulator**. Model calls are billed by OpenRouter.

In a second terminal, start the agent:

```sh
bun run agent
```

Open the [operator cabinet](http://127.0.0.1:4020/) and sign in with any username and the `CABINET_PASSWORD` in `.env`. The agent registers its webhook at startup. The sample credentials are for local use only.

## Try the simulator

The default `silent-landlord` scenario follows a tenant without hot water. The contractor’s quote is above the property’s spending limit, and the landlord only sends out-of-office replies. Watch for a reminder and then a handover in the cabinet; the agent should not book the repair without approval.

Press **Start** on the control page or use the CLI:

```sh
bun run sim:ctl start        # one real second = one simulated minute
bun run sim:ctl status       # clock, webhook, and correspondents
bun run sim:ctl checks       # outcomes the simulator can verify from email
```

For a key-free look at the simulator on its own, run `bun run sim:ctl advance 5` from a fresh, paused run to receive the tenant’s first email. Use the control page to send mail as any contact or to drop, duplicate, or reorder a webhook. To replay, stop the agent, run `bun run sim:ctl reset`, and restart it with a fresh database (`AGENT_DB=:memory: bun run agent` is handy for demos).

## Checks

```sh
bun test
bun run typecheck
```

Tests use local fixtures and don’t need an API key. See [Architecture](architecture.md) for how the agent, mailbox API, and simulator fit together.

## License

[MIT](LICENSE).
