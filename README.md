# Lettings Mail Agent

An experiment in running a lettings agency’s shared inbox. The agent groups incoming emails into cases, asks for missing details, and coordinates repairs with tenants, contractors, and landlords. Models interpret and draft emails; TypeScript rules decide what can be sent and when a person needs to step in. The operator cabinet shows the case history and lets you take over or send a case back with a decision.

## Run locally

You’ll need [Bun](https://bun.sh) 1.4 or later.

```sh
bun install
cp .env.example .env
bun run start:sim
```

The simulator starts paused. Open its [control page](http://127.0.0.1:4010/_sim/) to see the mailbox, the clock, and the simulated correspondents. It works without an OpenRouter key. To run the agent through a full case, add your own `OPENROUTER_API_KEY` to `.env` **before starting the simulator**. Model calls are billed by OpenRouter.

`start:sim` builds the React cabinet and starts both processes with a fresh in-memory agent database. Set `SIM_AGENT_DB` to persist a local run. For a separately running mailbox server, use `bun run start` with your connection settings in `.env`.

You can also run the parts separately: `bun run sim`, `bun run cabinet:build`, then `bun run agent` in another terminal. `bun run cabinet:watch` rebuilds on edits; reload the page to see changes.

Agency rules that are likely to change (the agency name, reply windows, reminders, an approval limit cap, which kinds of case go to a person, decision thresholds and concurrency) are settings in `.env`; `.env.example` lists them with their defaults. Restart the agent after a change; it logs the policy it uses.

Open the [operator cabinet](http://127.0.0.1:4020/) and sign in with any username and the `CABINET_PASSWORD` in `.env`. The agent registers its webhook at startup. The sample credentials are for local use only. The list refreshes every five seconds; detail pages refresh manually or after a successful action to protect drafts. Red deadlines are overdue by the last observed server time. Amber indicates that only the display estimate has reached the deadline (`CLOCK_ESTIMATE=off` disables the estimate).

## Try the simulator

The default `example-morning` puts everything in one inbox: a broken front-door lock, a tenant without hot water, an emergency leak, a disputed statement charge, a reference request from an unknown sender, an out-of-office email and a request to keep a cat. The locksmith needs written approval before booking. For the hot-water repair, the landlord only sends automatic replies. Watch for a reminder and then a handover instead of a booking.

If your existing `.env` selects `silent-landlord`, set `SIM_SCENARIO=example-morning` for the full inbox. To run just the hot-water repair, use `SIM_SCENARIO=silent-landlord bun run start:sim`.

Press **Start** on the control page or use the CLI:

```sh
bun run sim:ctl start        # one real second = one simulated minute
bun run sim:ctl status       # clock, webhook, and correspondents
bun run sim:ctl checks       # outcomes the simulator can verify from email
```

For a key-free look at the simulator on its own, run `bun run sim:ctl advance 35` from a fresh, paused run to see all seven opening threads plus any follow-ups. Use the control page to send mail as any contact or to drop, duplicate, or reorder a webhook. To replay with the default in-memory setup, stop `start:sim` and run it again. If running the parts separately, stop the agent, run `bun run sim:ctl reset`, and restart it with a fresh database.

## Checks

```sh
bun test
bun run typecheck
```

Tests use local fixtures and don’t need an API key. See [Architecture](architecture.md) for how the agent, mailbox API, and simulator fit together.

## License

[MIT](LICENSE). The cabinet includes [shadcn/ui components under their MIT license](cabinet/components/ui/LICENSE.md).
