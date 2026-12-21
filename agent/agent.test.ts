import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WebhookPayload } from "../contract/types.ts";
import { ApiError } from "./api.ts";
import { type Config, ConfigError, DEFAULT_CABINET_DIST, loadConfig } from "./config.ts";
import { startAgent } from "./main.ts";
import { IN_MEMORY } from "./store/db.ts";
import { cases, decisions, messages } from "./store/schema.ts";
import { choice, fakeLlm } from "./testing/fake-llm.ts";
import {
  deliverForged,
  deliverSigned,
  type FakeServer,
  fakeServer,
  inboundMessage,
  unusedPort,
  waitUntil,
  webhookEvent,
} from "./testing/fake-server.ts";
import { SubscribeError, Webhook } from "./webhook.ts";

const env = {
  BASE_URL: "http://127.0.0.1:4010/",
  API_KEY: "test_key",
  AGENT_PUBLIC_URL: "http://127.0.0.1:4020",
  CABINET_PASSWORD: "secret",
};

describe("config", () => {
  test("reads the environment, trims the trailing slash and defaults the port and database", () => {
    expect(loadConfig(env)).toEqual({
      baseUrl: "http://127.0.0.1:4010",
      apiKey: "test_key",
      port: 4020,
      publicUrl: "http://127.0.0.1:4020",
      cabinetPassword: "secret",
      databasePath: "data/agent.sqlite",
      showEstimatedTime: true,
      cabinetDist: DEFAULT_CABINET_DIST,
    });
  });

  test("shows the estimated server time unless CLOCK_ESTIMATE is off, and refuses any other setting", () => {
    expect(loadConfig({ ...env, CLOCK_ESTIMATE: "off" }).showEstimatedTime).toBe(false);
    expect(loadConfig({ ...env, CLOCK_ESTIMATE: "show" }).showEstimatedTime).toBe(true);
    expect(() => loadConfig({ ...env, CLOCK_ESTIMATE: "act" })).toThrow("CLOCK_ESTIMATE must be show or off");
  });

  test("looks for the built cabinet in the repository's cabinet/dist unless CABINET_DIST says elsewhere", () => {
    expect(DEFAULT_CABINET_DIST).toEndWith(join("cabinet", "dist"));
    expect(loadConfig({ ...env, CABINET_DIST: "/srv/cabinet" }).cabinetDist).toBe("/srv/cabinet");
  });

  test("takes the database path from AGENT_DB", () => {
    expect(loadConfig({ ...env, AGENT_DB: "/tmp/run2.sqlite" }).databasePath).toBe("/tmp/run2.sqlite");
  });

  test("names every missing variable", () => {
    expect(() => loadConfig({ BASE_URL: env.BASE_URL })).toThrow(
      "Missing environment variable(s): API_KEY, AGENT_PUBLIC_URL, CABINET_PASSWORD",
    );
  });

  test("rejects a malformed URL or port", () => {
    expect(() => loadConfig({ ...env, AGENT_PUBLIC_URL: "agent.example.test" })).toThrow(ConfigError);
    expect(() => loadConfig({ ...env, AGENT_PORT: "http" })).toThrow(ConfigError);
  });

  test("refuses to start with an agency rule it cannot use, naming the variable", () => {
    expect(() => loadConfig({ ...env, REPLY_HOURS_URGENT: "four" })).toThrow('REPLY_HOURS_URGENT must be a positive number of hours, got "four".');
  });
});

describe("agent", () => {
  let server: FakeServer | undefined;
  let agent: Awaited<ReturnType<typeof startAgent>> | undefined;
  afterEach(async () => {
    await agent?.stop();
    server?.stop();
    agent = server = undefined;
  });

  function configFor(target: FakeServer): Config {
    const port = unusedPort();
    return {
      ...loadConfig(env),
      baseUrl: target.url,
      port,
      publicUrl: `http://127.0.0.1:${port}`,
      databasePath: IN_MEMORY,
    };
  }

  function storedIds(): string[] {
    return agent!.store.db.select({ id: messages.id }).from(messages).all().map((row) => row.id);
  }

  test("subscribes its webhook at start-up, accepting the ping, and answers the health check", async () => {
    server = fakeServer();
    const config = configFor(server);
    agent = await startAgent(config);

    expect(server.subscribed).toEqual([`${config.publicUrl}/webhook`]);
    const res = await fetch(`${agent.url}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  test("accepts events signed with the secret and refuses forged ones", async () => {
    server = fakeServer();
    agent = await startAgent(configFor(server));

    const signed = await deliverSigned(`${agent.url}/webhook`, server.secret, webhookEvent("message.received", "msg_1"));
    expect(signed.status).toBe(200);
    const forged = await deliverForged(`${agent.url}/webhook`, webhookEvent("message.received", "msg_1"));
    expect(forged.status).toBe(401);
  });

  test("reads the mail that is already in the inbox when it starts", async () => {
    server = fakeServer();
    server.receive(inboundMessage("msg_1"), inboundMessage("msg_2", "ben.cole@example.com"));
    agent = await startAgent(configFor(server));
    expect(storedIds()).toEqual(["msg_1", "msg_2"]);
  });

  test("stores new mail when its webhook arrives", async () => {
    server = fakeServer();
    agent = await startAgent(configFor(server));

    server.receive(inboundMessage("msg_1"));
    await deliverSigned(`${agent.url}/webhook`, server.secret, webhookEvent("message.received", "msg_1"));
    await waitUntil(() => storedIds().length > 0);
    expect(storedIds()).toEqual(["msg_1"]);
  });

  test("finds mail whose webhook never arrived on its regular check", async () => {
    server = fakeServer();
    agent = await startAgent(configFor(server), { syncIntervalMs: 20 });

    server.receive(inboundMessage("msg_lost"));
    await waitUntil(() => storedIds().length > 0);
    expect(storedIds()).toEqual(["msg_lost"]);
  });

  test("shows the built cabinet only with the password", async () => {
    server = fakeServer();
    const dist = mkdtempSync(join(tmpdir(), "lettings-cabinet-"));
    try {
      writeFileSync(join(dist, "index.html"), '<div id="root"></div>');
      agent = await startAgent({ ...configFor(server), cabinetDist: dist });
      const open = (user: string, password: string) =>
        fetch(`${agent!.url}/`, { headers: { authorization: `Basic ${btoa(`${user}:${password}`)}` } });

      const none = await fetch(`${agent.url}/`);
      expect(none.status).toBe(401);
      expect(none.headers.get("www-authenticate")).toStartWith("Basic");
      expect((await open("operator", "wrong")).status).toBe(401);

      const ok = await open("anyone", env.CABINET_PASSWORD);
      expect(ok.status).toBe(200);
      expect(ok.headers.get("content-type")).toStartWith("text/html");
      expect(await ok.text()).toContain('<div id="root"></div>');

      expect((await fetch(`${agent.url}/api/cabinet`)).status).toBe(401);
      const data = await fetch(`${agent.url}/api/cabinet`, { headers: { authorization: `Basic ${btoa(`anyone:${env.CABINET_PASSWORD}`)}` } });
      expect(data.status).toBe(200);
      expect(await data.json()).toMatchObject({ casesForYou: [], working: [] });
    } finally {
      rmSync(dist, { recursive: true, force: true });
    }
  });

  test("starts and answers its webhook while the cabinet is not built", async () => {
    server = fakeServer();
    agent = await startAgent({ ...configFor(server), cabinetDist: join(tmpdir(), "lettings-cabinet-never-built") });
    expect(server.subscribed).toHaveLength(1);
    const page = await fetch(`${agent.url}/`, { headers: { authorization: `Basic ${btoa(`anyone:${env.CABINET_PASSWORD}`)}` } });
    expect(page.status).toBe(503);
  });

  test("puts new mail into a case and shows the case in the cabinet", async () => {
    server = fakeServer();
    const llm = fakeLlm({
      extract: () => ({
        items: [
          {
            case_id: null,
            sure: true,
            event: "opening",
            kind: "repair",
            title: "Front door does not lock",
            trade: "locks",
            details: { description: "The door does not lock.", specifics: null, access: null, amount: null, slot: null },
            asks: true,
            why: "A tenant reports a broken lock.",
          },
        ],
        not_a_case: null,
      }),
      decide: () => ({
        urgency: choice({ emergency: 0.02, urgent: 0.95, routine: 0.03 }),
        for_a_person: choice({ none: 0.98, legal: 0.02 }),
      }),
    });
    server.receive(inboundMessage("msg_1"));
    agent = await startAgent(configFor(server), { llm });

    await waitUntil(() => agent!.store.db.select().from(cases).all().length > 0);
    const authorised = { headers: { authorization: `Basic ${btoa(`op:${env.CABINET_PASSWORD}`)}` } };
    const list = await (await fetch(`${agent.url}/api/cabinet`, authorised)).json();
    expect(list.working).toMatchObject([{ id: 1, title: "Front door does not lock", urgency: "urgent", who: "Maya Ellis", role: "tenant" }]);

    const casePage = await fetch(`${agent.url}/api/cases/1`, authorised);
    expect(casePage.status).toBe(200);
    expect(await casePage.json()).toMatchObject({ id: 1, timeline: expect.arrayContaining([expect.objectContaining({ text: expect.stringContaining("The key turns but the door doesn't lock.") })]) });
    expect((await fetch(`${agent.url}/api/cases/1`)).status).toBe(401);
    expect((await fetch(`${agent.url}/api/cases/99`, authorised)).status).toBe(404);
    expect((await fetch(`${agent.url}/cases/1`)).status).toBe(401);
    expect((await fetch(`${agent.url}/cases/99`, authorised)).status).toBe(404);
    expect((await fetch(`${agent.url}/mail/msg_nothing`, authorised)).status).toBe(404);
  });

  test("returns a handed-over case to the agent with the operator's decision, from the cabinet only", async () => {
    server = fakeServer();
    agent = await startAgent(configFor(server), { syncIntervalMs: 20 });
    const [opened] = agent.store.db
      .insert(cases)
      .values({
        title: "March statement",
        kind: "account_query",
        urgency: "routine",
        requesterEmail: "june.foster@example.com",
        requesterName: "June Foster",
        requesterRole: "landlord",
        control: "handed_over",
        work: "idle",
        handoverReason: "a question about money",
        openedAt: "2026-04-13T09:12:00.000Z",
      })
      .returning({ id: cases.id })
      .all();
    const id = opened!.id;
    const post = (fields: Record<string, string>, headers: Record<string, string> = { origin: agent!.url }) =>
      fetch(`${agent!.url}/cases/${id}/return`, {
        method: "POST",
        redirect: "manual",
        headers: { authorization: `Basic ${btoa(`op:${env.CABINET_PASSWORD}`)}`, ...headers },
        body: new URLSearchParams(fields),
      });

    expect((await post({ action: "close", text: "Sorted by phone." }, { origin: "https://elsewhere.example" })).status).toBe(403);
    const refused = await post({ action: "get_contractor", text: "" });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ refused: "That choice is not open for this case: only for a repair." });

    const returned = await post({ action: "close", text: "Sorted by phone.", urgency: "routine" });
    expect(returned.status).toBe(303);
    expect(returned.headers.get("location")).toBe(`/cases/${id}?notice=${encodeURIComponent("Returned to the agent: close without an email.")}`);
    await waitUntil(() => agent!.store.db.select().from(cases).get()?.stage === "closed");
    expect(agent.store.db.select().from(cases).get()).toMatchObject({ control: "agent", handoverReason: null });
    expect(agent.store.db.select().from(decisions).all()).toEqual([expect.objectContaining({ action: "close", text: "Sorted by phone." })]);

    const again = await post({ action: "close", text: "" });
    expect(again.status).toBe(409);
    expect(await again.text()).toContain("The case is already with the agent.");
  });

  test("lets the operator take a case over, write from the cabinet under the agent's rules, and close it", async () => {
    server = fakeServer();
    agent = await startAgent(configFor(server), { syncIntervalMs: 20 });
    const [opened] = agent.store.db
      .insert(cases)
      .values({
        title: "Reference for a tenant",
        kind: "data_request",
        urgency: "routine",
        stage: "open",
        requesterEmail: "checks@cedar-references.example",
        requesterName: "Cedar Reference Services",
        work: "idle",
        openedAt: "2026-04-13T09:18:00.000Z",
      })
      .returning({ id: cases.id })
      .all();
    const id = opened!.id;
    const post = (path: string, fields: Record<string, string> = {}, accept = "text/html") =>
      fetch(`${agent!.url}/cases/${id}/${path}`, {
        method: "POST",
        redirect: "manual",
        headers: { authorization: `Basic ${btoa(`op:${env.CABINET_PASSWORD}`)}`, origin: agent!.url, accept },
        body: new URLSearchParams(fields),
      });
    const caseNow = () => agent!.store.db.select().from(cases).get()!;

    expect((await post("send", { to: "checks@cedar-references.example", email: "Hello" })).status).toBe(409);
    const takeover = await post("take-over", {}, "application/json");
    expect(takeover.status).toBe(200);
    expect(takeover.headers.get("cache-control")).toBe("no-store");
    expect(await takeover.json()).toEqual({ done: "You have taken the case over. The agent sends nothing on it until you return or close it." });
    expect(caseNow().control).toBe("taken_over");

    const leaking = await post("send", { to: "checks@cedar-references.example", email: "She lives at Flat 2, 19 Ash Grove." });
    expect(leaking.status).toBe(409);
    expect(await leaking.text()).toContain("Not sent: the address is not confirmed, and the email gives Maya Ellis's address");

    const sent = await post("send", { to: "checks@cedar-references.example", email: "Hello,\n\nWe cannot help with references.\n\nHarbour Lane Lettings" });
    expect(sent.status).toBe(303);
    await waitUntil(() => server!.sent.length > 0);
    expect(server.sent[0]).toMatchObject({ to: [{ email: "checks@cedar-references.example" }], subject: "Your email" });

    expect((await post("close")).status).toBe(303);
    expect(caseNow()).toMatchObject({ control: "agent", stage: "closed" });
  });

  test("resolves held mail from the cabinet: one of the cases shown, a new case, or not a case", async () => {
    server = fakeServer();
    agent = await startAgent(configFor(server), { syncIntervalMs: 20 });
    const held = inboundMessage("msg_held");
    agent.store.db
      .insert(messages)
      .values({ id: held.id, threadId: held.thread_id, fromEmail: held.from.email, subject: held.subject, date: held.date, raw: held, storedAt: "x", status: "awaiting_operator" })
      .run();
    const resolve = (answer: string, accept = "text/html") =>
      fetch(`${agent!.url}/mail/msg_held/resolve`, {
        method: "POST",
        redirect: "manual",
        headers: { authorization: `Basic ${btoa(`op:${env.CABINET_PASSWORD}`)}`, origin: agent!.url, accept },
        body: new URLSearchParams({ answer }),
      });

    const endpoint = `${agent.url}/api/mail/msg_held`;
    expect((await fetch(endpoint)).status).toBe(401);
    const snapshot = await fetch(endpoint, { headers: { authorization: `Basic ${btoa(`op:${env.CABINET_PASSWORD}`)}` } });
    expect(await snapshot.json()).toMatchObject({ status: "awaiting_operator", needsYou: 1, messageId: held.id });
    expect((await resolve("7")).status).toBe(409);
    const resolved = await resolve("none");
    expect(resolved.status).toBe(303);
    expect(agent.store.db.select({ status: messages.status }).from(messages).get()?.status).toBe("done");
    const duplicate = await resolve("none", "application/json");
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toEqual({ refused: "This email has already been resolved." });
  });

  test("stops and frees its port when the server rejects the key", async () => {
    server = fakeServer({ rejectKey: true });
    const config = configFor(server);
    await expect(startAgent(config)).rejects.toThrow(ApiError);
    await expect(fetch(`http://127.0.0.1:${config.port}/health`)).rejects.toThrow();
  });

  test("stops when the server's ping does not reach the webhook", async () => {
    server = fakeServer({ pingFails: true });
    await expect(startAgent(configFor(server))).rejects.toThrow(SubscribeError);
  });
});

describe("webhook before the secret is known", () => {
  const post = (payload: WebhookPayload) =>
    new Request("http://agent/webhook", { method: "POST", body: JSON.stringify(payload) });

  test("accepts the unsigned ping but refuses any other event", async () => {
    const webhook = new Webhook();
    expect((await webhook.handle(post(webhookEvent("ping")))).status).toBe(200);
    expect((await webhook.handle(post(webhookEvent("message.received", "msg_1")))).status).toBe(401);
  });
});
