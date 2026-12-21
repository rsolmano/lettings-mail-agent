# Working in this repo

Lettings Mail Agent is a TypeScript/Bun mailbox agent, an operator cabinet, and a local mailbox simulator.

## Boundaries

- Read [Architecture](architecture.md) and the owning module spec ([agent](agent/SPEC.md), [cabinet](cabinet/SPEC.md) or [simulator](simulator/SPEC.md)) before changing behavior. Update the spec when a decision or boundary changes.
- The agent imports only from `contract/` and its own folder. It reaches a mailbox server through `BASE_URL`, `API_KEY`, and `AGENT_PUBLIC_URL`; it does not depend on simulator controls or fixtures.
- The cabinet imports only types from the agent and communicates over same-origin HTTP. The agent never imports the cabinet.
- Never commit keys, local configuration, real mailbox data, or local reference material. Test fixtures must be synthetic.

## Code says what, specs say why

Use small functions, expressive names and types, and descriptive test names. Keep rationale and trade-offs in the owning spec instead of code comments. Keep changes small and focused.

## Checks

```sh
bun test
bun run typecheck
```

See [README.md](README.md) for the local demo.
