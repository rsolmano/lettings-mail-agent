import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import type { Message } from "../../contract/types.ts";
import { IN_MEMORY, openStore, type Store } from "./db.ts";
import { caseMessages, cases, events, messages, outbox, syncState } from "./schema.ts";

const MIGRATIONS = join(import.meta.dir, "migrations");

const maya = {
  id: "msg_1",
  thread_id: "thr_1",
  from: { email: "maya.ellis@example.com" },
  subject: "Front door won't lock",
  date: "2026-04-13T09:02:00.000Z",
} as Message;

describe("store", () => {
  let store: Store | undefined;
  const dirs: string[] = [];
  afterEach(() => {
    store?.close();
    store = undefined;
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "lettings-store-"));
    dirs.push(dir);
    return dir;
  }

  function migrationsUpTo(tag: string): string {
    const folder = join(tempDir(), "migrations");
    cpSync(MIGRATIONS, folder, { recursive: true });
    const journalPath = join(folder, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: { tag: string }[] };
    const last = journal.entries.findIndex((entry) => entry.tag === tag);
    journal.entries = journal.entries.slice(0, last + 1);
    writeFileSync(journalPath, JSON.stringify(journal));
    return folder;
  }

  function storeMaya(target: Store) {
    target.db
      .insert(messages)
      .values({
        id: maya.id,
        threadId: maya.thread_id,
        fromEmail: maya.from.email,
        subject: maya.subject,
        date: maya.date,
        raw: maya,
        storedAt: "2026-12-20T10:00:00.000Z",
      })
      .run();
  }

  test("a new database gets every table from the migrations", () => {
    store = openStore(IN_MEMORY);
    expect(store.db.select().from(syncState).all()).toEqual([]);
    expect(store.db.select().from(messages).all()).toEqual([]);
    expect(store.db.select().from(events).all()).toEqual([]);
    expect(store.db.select().from(cases).all()).toEqual([]);
    expect(store.db.select().from(caseMessages).all()).toEqual([]);
  });

  test("creates the database file and its folder, and keeps data after reopening", () => {
    const path = join(tempDir(), "nested", "agent.sqlite");
    store = openStore(path);
    store.db.insert(events).values({ at: "2026-04-13T09:00:00.000Z", type: "test.written" }).run();
    store.close();

    store = openStore(path);
    expect(store.db.select().from(events).all()).toEqual([
      {
        id: 1,
        at: "2026-04-13T09:00:00.000Z",
        simAt: null,
        type: "test.written",
        messageId: null,
        caseId: null,
        data: null,
        why: null,
      },
    ]);
  });

  test("a stored message starts as new inbound mail with no attempts and keeps the whole message", () => {
    store = openStore(IN_MEMORY);
    storeMaya(store);
    const [row] = store.db.select().from(messages).all();
    expect(row?.status).toBe("new");
    expect(row?.direction).toBe("inbound");
    expect(row?.attempts).toBe(0);
    expect(row?.raw).toEqual(maya);
  });

  test("the database leaves enum values to the code, so a new value needs no migration", () => {
    store = openStore(IN_MEMORY);
    storeMaya(store);
    store.db.$client.exec("UPDATE messages SET status = 'archived'");
    expect(store.db.$client.query("SELECT status FROM messages").get()).toEqual({ status: "archived" });
  });

  test("a new case starts at stage new, run by the agent, waiting to be worked on", () => {
    store = openStore(IN_MEMORY);
    const [opened] = store.db
      .insert(cases)
      .values({
        title: "Front door does not lock",
        kind: "repair",
        urgency: "urgent",
        requesterEmail: maya.from.email,
        openedAt: maya.date,
      })
      .returning()
      .all();
    expect(opened).toMatchObject({ id: 1, stage: "new", control: "agent", work: "pending", attempts: 0, facts: {} });
  });

  test("upgrading a database that already holds mail keeps the mail and marks it new", () => {
    const path = join(tempDir(), "agent.sqlite");
    const before = new Database(path, { create: true, strict: true });
    migrate(drizzle(before), { migrationsFolder: migrationsUpTo("0000_init") });
    before
      .query(
        "INSERT INTO messages (id, thread_id, from_email, subject, date, raw, stored_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(maya.id, maya.thread_id, maya.from.email, maya.subject, maya.date, JSON.stringify(maya), "x");
    before.close();

    store = openStore(path);
    const [row] = store.db.select().from(messages).all();
    expect(row?.id).toBe(maya.id);
    expect(row?.status).toBe("new");
  });

  test("upgrading to the case tables keeps stored mail, its status and the history", () => {
    const path = join(tempDir(), "agent.sqlite");
    const before = new Database(path, { create: true, strict: true });
    migrate(drizzle(before), { migrationsFolder: migrationsUpTo("0001_message_status") });
    before
      .query(
        "INSERT INTO messages (id, thread_id, from_email, subject, date, raw, stored_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(maya.id, maya.thread_id, maya.from.email, maya.subject, maya.date, JSON.stringify(maya), "x", "done");
    before.query("INSERT INTO events (at, type, message_id) VALUES (?, ?, ?)").run("x", "mail.received", maya.id);
    before.close();

    store = openStore(path);
    expect(store.db.select().from(messages).all()).toEqual([
      expect.objectContaining({ id: maya.id, status: "done", direction: "inbound", attempts: 0, raw: maya }),
    ]);
    expect(store.db.select().from(events).all()).toEqual([
      { id: 1, at: "x", simAt: null, type: "mail.received", messageId: maya.id, caseId: null, data: null, why: null },
    ]);
  });

  test("upgrading to waits keeps cases and queued mail, with no wait begun and no reminder", () => {
    const path = join(tempDir(), "agent.sqlite");
    const before = new Database(path, { create: true, strict: true });
    migrate(drizzle(before), { migrationsFolder: migrationsUpTo("0006_operator_case") });
    before
      .query("INSERT INTO cases (title, kind, urgency, requester_email, opened_at, stage, reminded_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run("Front door does not lock", "repair", "urgent", maya.from.email, maya.date, "need_approval", null);
    before
      .query("INSERT INTO outbox (case_id, to_email, to_role, purpose, text, queued_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(1, "owen.shaw@example.com", "landlord", "ask_approval", "Do you approve?", "x");
    before.close();

    store = openStore(path);
    expect(store.db.select().from(cases).get()).toMatchObject({ id: 1, stage: "need_approval", waitingSince: null, remindedAt: null });
    expect(store.db.select().from(outbox).get()).toMatchObject({ caseId: 1, purpose: "ask_approval", reminder: false });
  });
});
