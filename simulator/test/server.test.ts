import { afterEach, expect, test } from "bun:test";
import type { Message, MessageList } from "../../contract/types.ts";
import { schemaErrors } from "../../contract/schema.ts";
import { startReceiver, startSim, tinyScenario, type RunningSim } from "./harness.ts";

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((f) => f()));

function setup(seed = 1) {
  const s = startSim({ scenarios: [tinyScenario], seed });
  cleanups.push(s.stop);
  return s;
}

async function subscribe(s: RunningSim, respond?: Parameters<typeof startReceiver>[0]) {
  const rx = startReceiver(respond);
  cleanups.push(rx.stop);
  const res = await s.api("/subscriptions", { method: "POST", body: JSON.stringify({ url: rx.url }) });
  const body = await res.json();
  rx.secret.value = body.subscription.secret;
  return { rx, res, body };
}

async function list(s: RunningSim, query = ""): Promise<MessageList> {
  return (await (await s.api(`/messages${query}`)).json()) as MessageList;
}

test("requests without the key get 401 in the contract's error shape", async () => {
  const s = setup();
  const res = await fetch(`${s.base}/messages`);
  expect(res.status).toBe(401);
  expect(schemaErrors("Error", await res.json())).toBeNull();
});

test("subscribing pings at once with a valid signature and replaces the secret", async () => {
  const s = setup();
  const { rx, res, body } = await subscribe(s);
  expect(res.status).toBe(201);
  expect(schemaErrors("Subscribed", body)).toBeNull();
  expect(body.ping).toEqual({ delivered: true, http_status: 200, error: null });
  expect(rx.received[0]?.payload.type).toBe("ping");
  expect(schemaErrors("WebhookPayload", rx.received[0]?.payload)).toBeNull();

  const current = await (await s.api("/subscriptions")).json();
  expect(schemaErrors("CurrentSubscription", current)).toBeNull();
  const again = await (await s.api("/subscriptions", { method: "POST", body: JSON.stringify({ url: rx.url }) })).json();
  expect(again.subscription.secret).not.toBe(body.subscription.secret);
});

test("an unreachable webhook URL reports the failed ping", async () => {
  const s = setup();
  const res = await s.api("/subscriptions", { method: "POST", body: JSON.stringify({ url: "http://127.0.0.1:9/none" }) });
  const body = await res.json();
  expect(res.status).toBe(201);
  expect(body.ping.delivered).toBe(false);
  expect(body.ping.error).toBeString();
});

test("incoming mail is signed, delivered and readable; own mail sends no webhook", async () => {
  const s = setup();
  const { rx } = await subscribe(s);
  await s.sim.step(2);
  const evt = rx.received.find((r) => r.payload.type === "message.received")!;
  expect(evt.signatureValid).toBe(true);
  expect(evt.payload.created_at).toBe("2026-04-13T09:02:00.000Z");

  const msg = (await (await s.api(`/messages/${evt.payload.data.message_id}`)).json()) as Message;
  expect(schemaErrors("Message", msg)).toBeNull();
  expect(msg.direction).toBe("inbound");
  expect(msg.from).toEqual({ email: "ann@example.com", name: "Ann Tenant" });

  const sent = await s.api("/messages", {
    method: "POST",
    body: JSON.stringify({ to: ["ann@example.com"], text: "Which tap?", in_reply_to: msg.id }),
  });
  expect(sent.status).toBe(201);
  const out = (await sent.json()) as Message;
  expect(schemaErrors("Message", out)).toBeNull();
  expect(out).toMatchObject({ direction: "outbound", thread_id: msg.thread_id, subject: "Re: Tap drips", in_reply_to: msg.id });
  expect(out.headers.references).toEqual([msg.headers.message_id]);
  await s.sim.webhooks.settle();
  expect(rx.received.filter((r) => r.payload.type === "message.received")).toHaveLength(1);

  await s.sim.step(10);
  const all = await list(s);
  expect(schemaErrors("MessageList", all)).toBeNull();
  expect(all.messages.map((m) => m.direction)).toEqual(["inbound", "outbound", "inbound"]);
  expect(all.messages[2]!.thread_id).toBe(msg.thread_id);
  expect((await list(s, "?direction=outbound")).messages).toHaveLength(1);
  expect((await list(s, "?since=2026-04-13T09:05:00Z")).messages).toHaveLength(1);
});

test("sending validates the body and the in_reply_to id", async () => {
  const s = setup();
  const bad = await s.api("/messages", { method: "POST", body: JSON.stringify({ to: ["not-an-email"], text: "x" }) });
  expect(bad.status).toBe(422);
  expect(schemaErrors("Error", await bad.json())).toBeNull();
  const empty = await s.api("/messages", { method: "POST", body: JSON.stringify({ to: ["a@example.com"], text: "" }) });
  expect(empty.status).toBe(422);
  const missing = await s.api("/messages", {
    method: "POST",
    body: JSON.stringify({ to: ["a@example.com"], text: "x", in_reply_to: "msg_nope" }),
  });
  expect(missing.status).toBe(404);
  const fresh = (await (await s.api("/messages", { method: "POST", body: JSON.stringify({ to: ["a@example.com"], text: "x" }) })).json()) as Message;
  expect(fresh.in_reply_to).toBeNull();
  expect(fresh.thread_id).toStartWith("thr_");
});

test("cursor paging reaches the end and the last cursor later returns new mail", async () => {
  const s = setup();
  for (let i = 0; i < 5; i++) s.sim.writeAs({ email: "x@example.com" }, `m${i}`, "hi");
  const p1 = await list(s, "?limit=2");
  expect(p1.messages.map((m) => m.subject)).toEqual(["m0", "m1"]);
  expect(p1.next_cursor).not.toBeNull();
  const p2 = await list(s, `?limit=2&cursor=${p1.next_cursor}`);
  const p3 = await list(s, `?limit=2&cursor=${p2.next_cursor}`);
  expect(p3.messages.map((m) => m.subject)).toEqual(["m4"]);
  expect(p3.next_cursor).toBeNull();
  expect((await list(s, `?cursor=${p3.cursor}`)).messages).toHaveLength(0);
  s.sim.writeAs({ email: "x@example.com" }, "m5", "hi");
  expect((await list(s, `?cursor=${p3.cursor}`)).messages.map((m) => m.subject)).toEqual(["m5"]);
  expect((await s.api("/messages?limit=101")).status).toBe(422);
});

test("reset starts a new run, refuses old cursors and keeps the subscription", async () => {
  const s = setup();
  await subscribe(s);
  s.sim.writeAs({ email: "x@example.com" }, "old", "hi");
  const before = await list(s);
  s.sim.reset();
  expect((await s.api(`/messages?cursor=${before.cursor}`)).status).toBe(422);
  expect((await list(s)).messages).toHaveLength(0);
  expect(s.sim.webhooks.subscription).not.toBeNull();
  expect(s.sim.clock.nowIso()).toBe("2026-04-13T09:00:00.000Z");
});

test("contacts filter by email or role and need at least one filter", async () => {
  const s = setup();
  const ann = await (await s.api("/contacts?email=ANN@example.com")).json();
  expect(schemaErrors("ContactList", ann)).toBeNull();
  expect(ann.contacts[0].role).toBe("tenant");
  expect((await (await s.api("/contacts?email=stranger@example.com")).json()).contacts).toEqual([]);
  expect((await (await s.api("/contacts?role=contractor")).json()).contacts[0].trades).toEqual(["plumbing"]);
  expect((await s.api("/contacts")).status).toBe(400);
});

test("faults: drop, duplicate (same event id) and reorder", async () => {
  const s = setup();
  const { rx } = await subscribe(s);
  const received = () => rx.received.filter((r) => r.payload.type === "message.received").map((r) => r.payload);

  s.sim.webhooks.queued.push("drop");
  const dropped = s.sim.writeAs({ email: "x@example.com" }, "dropped", "hi");
  await s.sim.webhooks.settle();
  expect(received()).toHaveLength(0);
  expect((await s.api(`/messages/${dropped.id}`)).status).toBe(200);

  s.sim.webhooks.queued.push("duplicate");
  s.sim.writeAs({ email: "x@example.com" }, "twice", "hi");
  await s.sim.webhooks.settle();
  expect(received()).toHaveLength(2);
  expect(received()[0]!.id).toBe(received()[1]!.id);

  s.sim.webhooks.queued.push("reorder");
  const first = s.sim.writeAs({ email: "x@example.com" }, "first", "hi");
  const second = s.sim.writeAs({ email: "x@example.com" }, "second", "hi");
  await s.sim.webhooks.settle();
  await s.sim.webhooks.settle();
  expect(received().slice(2).map((p) => p.data.message_id)).toEqual([second.id, first.id]);
});

test("a failed delivery is retried with an increasing attempt number", async () => {
  const s = setup();
  let failures = 2;
  const { rx } = await subscribe(s, (r) => (r.payload.type === "message.received" && failures-- > 0 ? 500 : 200));
  await s.sim.step(2);
  await s.sim.webhooks.settle();
  expect(rx.received.filter((r) => r.payload.type === "message.received").map((r) => r.attempt)).toEqual([1, 2, 3]);
});

test("standing fault rates are repeatable for a seed", async () => {
  const outcome = async () => {
    const s = setup(42);
    s.sim.webhooks.rates.drop = 0.5;
    for (let i = 0; i < 10; i++) s.sim.writeAs({ email: "x@example.com" }, `m${i}`, "hi");
    return s.sim.webhooks.log.map((d) => d.fault);
  };
  expect(await outcome()).toEqual(await outcome());
});

test("a running clock moves simulated time at the chosen speed and delivers due mail", async () => {
  const s = setup();
  const { rx } = await subscribe(s);
  s.sim.start(3600); // one real second is one simulated hour
  await Bun.sleep(250);
  s.sim.pause();
  const elapsedMin = (s.sim.clock.now() - Date.parse("2026-04-13T09:00:00Z")) / 60_000;
  expect(elapsedMin).toBeGreaterThan(5);
  expect(elapsedMin).toBeLessThan(40);
  await s.sim.webhooks.settle();
  expect(rx.received.some((r) => r.payload.type === "message.received")).toBe(true);
});

test("without a subscription, each event is recorded once and not retried", async () => {
  const s = setup();
  await s.sim.step(3);
  const records = s.sim.webhooks.log.filter((d) => d.type === "message.received");
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({ attempt: 1, ok: false, error: "no subscription" });
});

test("a cursor from another simulator process is refused", async () => {
  const a = setup();
  a.sim.writeAs({ email: "x@example.com" }, "a0", "hi");
  const cursor = (await list(a)).cursor;
  const b = setup();
  for (let i = 0; i < 3; i++) b.sim.writeAs({ email: "x@example.com" }, `b${i}`, "hi");
  expect((await b.api(`/messages?cursor=${cursor}`)).status).toBe(422);
});

test("a reset during a long advance leaves the new run paused at its start", async () => {
  const s = setup();
  await subscribe(s, async () => {
    await Bun.sleep(5);
    return 200;
  });
  const advancing = s.sim.step(30);
  await Bun.sleep(1);
  await s.sim.webhooks.settle();
  s.sim.reset();
  await advancing;
  expect(s.sim.clock.nowIso()).toBe("2026-04-13T09:00:00.000Z");
});
