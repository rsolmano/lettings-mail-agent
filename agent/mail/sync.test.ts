import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message } from "../../contract/types.ts";
import { createApi } from "../api.ts";
import { IN_MEMORY, openStore, type Store } from "../store/db.ts";
import { events, messages, syncState } from "../store/schema.ts";
import { type FakeServer, type FakeServerBehaviour, fakeServer, inboundMessage } from "../testing/fake-server.ts";
import { InboxSync } from "./sync.ts";

describe("inbox sync", () => {
  let server: FakeServer | undefined;
  const stores: Store[] = [];
  const syncs: InboxSync[] = [];
  const dirs: string[] = [];

  afterEach(async () => {
    for (const sync of syncs.splice(0)) await sync.stop();
    for (const store of stores.splice(0)) store.close();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    server?.stop();
    server = undefined;
  });

  function setUp(behaviour: FakeServerBehaviour = {}, databasePath = IN_MEMORY) {
    server ??= fakeServer(behaviour);
    const store = openStore(databasePath);
    stores.push(store);
    const handedOn: Message[] = [];
    const sync = new InboxSync(createApi({ baseUrl: server.url, apiKey: "k" }), store, (m) => handedOn.push(m));
    syncs.push(sync);
    return { server, store, sync, handedOn: () => handedOn.map((m) => m.id) };
  }

  function tempDatabasePath(): string {
    const dir = mkdtempSync(join(tmpdir(), "lettings-mail-"));
    dirs.push(dir);
    return join(dir, "agent.sqlite");
  }

  test("stores each new message as new, records mail.received and remembers the cursor", async () => {
    const { server, store, sync, handedOn } = setUp();
    server.receive(inboundMessage("msg_1"), inboundMessage("msg_2", "ben.cole@example.com"));

    await sync.trigger();

    expect(handedOn()).toEqual(["msg_1", "msg_2"]);
    expect(store.db.select({ id: messages.id, status: messages.status }).from(messages).all()).toEqual([
      { id: "msg_1", status: "new" },
      { id: "msg_2", status: "new" },
    ]);
    expect(store.db.select({ type: events.type, messageId: events.messageId }).from(events).all()).toEqual([
      { type: "mail.received", messageId: "msg_1" },
      { type: "mail.received", messageId: "msg_2" },
    ]);
    expect(store.db.select().from(syncState).all()).toEqual([{ id: 1, inboxCursor: "pos_2" }]);
  });

  test("asks only for what arrived since the last read", async () => {
    const { server, sync, handedOn } = setUp();
    server.receive(inboundMessage("msg_1"));
    await sync.trigger();
    server.receive(inboundMessage("msg_2"));
    await sync.trigger();

    expect(handedOn()).toEqual(["msg_1", "msg_2"]);
    expect(server.inboxReads).toEqual([null, "pos_1"]);
  });

  test("hands nothing on twice when the server returns mail it already gave", async () => {
    const { server, store, sync, handedOn } = setUp();
    server.receive(inboundMessage("msg_1"));
    await sync.trigger();
    store.db.delete(syncState).run();

    await sync.trigger();

    expect(handedOn()).toEqual(["msg_1"]);
    expect(store.db.select().from(events).all()).toHaveLength(1);
  });

  test("follows every page in the inbox's order", async () => {
    const { server, sync, handedOn } = setUp({ pageSize: 2 });
    server.receive(...["a", "b", "c", "d", "e"].map((id) => inboundMessage(`msg_${id}`)));

    await sync.trigger();

    expect(handedOn()).toEqual(["msg_a", "msg_b", "msg_c", "msg_d", "msg_e"]);
    expect(server.inboxReads).toEqual([null, "pos_2", "pos_4"]);
  });

  test("triggers that come during a sync collapse into one more sync", async () => {
    const { server, sync, handedOn } = setUp({ readDelayMs: 30 });
    server.receive(inboundMessage("msg_1"));

    await Promise.all([sync.trigger(), sync.trigger(), sync.trigger(), sync.trigger(), sync.trigger()]);

    expect(server.inboxReads).toHaveLength(2);
    expect(handedOn()).toEqual(["msg_1"]);
  });

  test("after a restart on the same database it continues from the stored cursor", async () => {
    const path = tempDatabasePath();
    const first = setUp({}, path);
    first.server.receive(inboundMessage("msg_1"));
    await first.sync.trigger();
    await first.sync.stop();
    first.store.close();
    stores.splice(stores.indexOf(first.store), 1);

    const second = setUp({}, path);
    second.server.receive(inboundMessage("msg_2"));
    await second.sync.trigger();

    expect(second.handedOn()).toEqual(["msg_2"]);
    expect(second.server.inboxReads.at(-1)).toBe("pos_1");
  });

  test("a failed sync is logged as such, changes nothing, and the next trigger catches up", async () => {
    const { server, store, sync, handedOn } = setUp();
    const errors = spyOn(console, "error").mockImplementation(() => {});
    server.receive(inboundMessage("msg_1"));
    server.failNextReads(1);

    await sync.trigger();
    expect(handedOn()).toEqual([]);
    expect(store.db.select().from(messages).all()).toEqual([]);
    expect(errors).toHaveBeenCalledTimes(1);
    expect(String(errors.mock.calls[0]?.[0])).toStartWith("mail: inbox sync failed, will retry: ");

    await sync.trigger();
    expect(handedOn()).toEqual(["msg_1"]);
    errors.mockRestore();
  });

  test("does nothing more once stopped", async () => {
    const { server, sync } = setUp();
    await sync.stop();
    server.receive(inboundMessage("msg_1"));

    await sync.trigger();

    expect(server.inboxReads).toEqual([]);
  });
});
