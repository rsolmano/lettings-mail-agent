import type { Contact, WebhookPayload } from "../../contract/types.ts";
import { verifyWebhook } from "../../contract/signature.ts";
import type { Scenario } from "../scenario.ts";
import { createHandler, type ServerOptions } from "../server.ts";
import { Simulator, type SimulatorOptions } from "../simulator.ts";

export const KEY = "test_key";

export interface RunningSim {
  sim: Simulator;
  base: string;
  api(path: string, init?: RequestInit): Promise<Response>;
  stop(): void;
}

export function startSim(opts: Partial<SimulatorOptions> & { scenarios: Scenario[] }, server: Partial<ServerOptions> = {}): RunningSim {
  const sim = new Simulator({ webhook: { retryDelaysMs: [20, 20, 20], timeoutMs: 2000, holdMs: 60_000 }, ...opts });
  const handler = createHandler(sim, { apiKey: KEY, ...server });
  const srv = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: handler });
  const base = `http://127.0.0.1:${srv.port}`;
  return {
    sim,
    base,
    api: (path, init = {}) =>
      fetch(base + path, {
        ...init,
        headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json", ...(init.headers ?? {}) },
      }),
    stop: () => {
      sim.close();
      srv.stop(true);
    },
  };
}

export interface Received {
  payload: WebhookPayload;
  attempt: number;
  signatureValid: boolean;
}

/** A webhook receiver; `respond` can fail deliveries or act on them before answering (like an agent). */
export function startReceiver(
  respond: (r: Received) => Promise<number> | number = () => 200,
): { url: string; received: Received[]; secret: { value: string }; stop(): void } {
  const received: Received[] = [];
  const secret = { value: "" };
  const srv = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (req) => {
      const raw = await req.text();
      const r: Received = {
        payload: JSON.parse(raw) as WebhookPayload,
        attempt: Number(req.headers.get("x-sim-delivery-attempt")),
        signatureValid: verifyWebhook(secret.value, req.headers.get("x-sim-timestamp"), raw, req.headers.get("x-sim-signature")),
      };
      received.push(r);
      return new Response(null, { status: await respond(r) });
    },
  });
  return { url: `http://127.0.0.1:${srv.port}/hook`, received, secret, stop: () => srv.stop(true) };
}

export const tinyContacts: Contact[] = [
  {
    email: "ann@example.com",
    name: "Ann Tenant",
    role: "tenant",
    phone: "+44 7700 900001",
    properties: [{ id: "prop_1", address: "1 Test Street, Bristol BS1 1AA", approval_limit: { amount: 200, currency: "GBP" } }],
    trades: [],
  },
  { email: "fix@example.com", name: "Fixit Ltd", role: "contractor", phone: null, properties: [], trades: ["plumbing"] },
];

/** Ann writes at 09:02 and answers any agency mail 10 minutes later. */
export const tinyScenario: Scenario = {
  name: "tiny",
  title: "Tiny test scenario",
  start: "2026-04-13T09:00:00.000Z",
  contacts: tinyContacts,
  createActors: (ctx) => {
    const address = { email: "ann@example.com", name: "Ann Tenant" };
    return [
      {
        address,
        role: "tenant",
        state: "idle",
        history: [],
        start() {
          ctx.write({ from: address, subject: "Tap drips", text: "The kitchen tap drips.", after: 2 });
        },
        onAgencyMail(msg) {
          ctx.write({ from: address, subject: `Re: ${msg.subject}`, text: "Thanks!", inReplyTo: msg, after: 10 });
        },
      },
    ];
  },
  checks: () => [],
};
