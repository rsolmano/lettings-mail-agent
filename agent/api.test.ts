import { afterEach, describe, expect, test } from "bun:test";
import type { MessageList } from "../contract/types.ts";
import { ApiError, createApi, INBOX_PAGE_SIZE } from "./api.ts";
import { TEST_CONTACTS } from "./testing/contacts.ts";

const page: MessageList = { messages: [], next_cursor: null, cursor: "cur_after" };

function fakeMailbox(answer: () => Response) {
  const seen: { url: URL; authorization: string | null }[] = [];
  const server = Bun.serve({
    port: 0,
    routes: {
      "/messages": {
        GET: (req) => {
          seen.push({ url: new URL(req.url), authorization: req.headers.get("authorization") });
          return answer();
        },
      },
    },
  });
  return { baseUrl: server.url.origin, seen, stop: () => server.stop(true) };
}

describe("api.listInbound", () => {
  let mailbox: ReturnType<typeof fakeMailbox> | undefined;
  afterEach(() => {
    mailbox?.stop();
    mailbox = undefined;
  });

  test("asks for one full page of inbound mail with the key and without a cursor at first", async () => {
    mailbox = fakeMailbox(() => Response.json(page));
    const api = createApi({ baseUrl: mailbox.baseUrl, apiKey: "test_key" });

    expect(await api.listInbound(null)).toEqual(page);
    const [request] = mailbox.seen;
    expect(request?.authorization).toBe("Bearer test_key");
    expect(Object.fromEntries(request!.url.searchParams)).toEqual({
      direction: "inbound",
      limit: String(INBOX_PAGE_SIZE),
    });
  });

  test("passes the cursor on to continue where the last read stopped", async () => {
    mailbox = fakeMailbox(() => Response.json(page));
    await createApi({ baseUrl: mailbox.baseUrl, apiKey: "k" }).listInbound("cur_before");
    expect(mailbox.seen[0]?.url.searchParams.get("cursor")).toBe("cur_before");
  });

  test("reports an error answer with its status and the contract's error code", async () => {
    mailbox = fakeMailbox(() =>
      Response.json({ error: { code: "validation_error", message: "Validation failed" } }, { status: 422 }),
    );
    const read = createApi({ baseUrl: mailbox.baseUrl, apiKey: "k" }).listInbound("cur_x");
    await expect(read).rejects.toBeInstanceOf(ApiError);
    await expect(read).rejects.toMatchObject({ status: 422, code: "validation_error" });
  });

  test("reports an unreachable server as unreachable", async () => {
    const read = createApi({ baseUrl: "http://127.0.0.1:9", apiKey: "k" }).listInbound(null);
    await expect(read).rejects.toMatchObject({ status: 0, code: "unreachable" });
  });
});

function fakeContacts() {
  const seen: URL[] = [];
  const server = Bun.serve({
    port: 0,
    routes: {
      "/contacts": {
        GET: (req) => {
          const url = new URL(req.url);
          seen.push(url);
          const email = url.searchParams.get("email");
          const role = url.searchParams.get("role");
          const contacts = TEST_CONTACTS.filter((contact) => email ? contact.email === email : contact.role === role);
          return Response.json({ contacts });
        },
      },
    },
  });
  return { baseUrl: server.url.origin, seen, stop: () => server.stop(true) };
}

describe("api.findContacts", () => {
  let contacts: ReturnType<typeof fakeContacts> | undefined;
  afterEach(() => {
    contacts?.stop();
    contacts = undefined;
  });

  test("finds a sender's role and property, with its approval limit, by email", async () => {
    contacts = fakeContacts();
    const found = await createApi({ baseUrl: contacts.baseUrl, apiKey: "k" }).findContacts({
      email: "maya.ellis@example.com",
    });

    expect(Object.fromEntries(contacts.seen[0]!.searchParams)).toEqual({ email: "maya.ellis@example.com" });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      role: "tenant",
      properties: [{ id: "prop_19_ash_2", approval_limit: { amount: 200, currency: "GBP" } }],
    });
  });

  test("answers an address the agency does not know with no contacts", async () => {
    contacts = fakeContacts();
    const api = createApi({ baseUrl: contacts.baseUrl, apiKey: "k" });
    expect(await api.findContacts({ email: "checks@cedar-references.example" })).toEqual([]);
  });

  test("lists everyone with a role, such as landlords with the properties they own", async () => {
    contacts = fakeContacts();
    const landlords = await createApi({ baseUrl: contacts.baseUrl, apiKey: "k" }).findContacts({ role: "landlord" });

    expect(Object.fromEntries(contacts.seen[0]!.searchParams)).toEqual({ role: "landlord" });
    expect(landlords.map((landlord) => landlord.email)).toEqual([
      "owen.shaw@example.com",
      "june.foster@example.com",
    ]);
  });
});
