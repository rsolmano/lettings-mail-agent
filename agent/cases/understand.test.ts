import { describe, expect, test } from "bun:test";
import { CASE_KIND_MEANINGS, CASE_KINDS } from "../rules/vocabulary.ts";
import { fakeLlm } from "../testing/fake-llm.ts";
import { inboundMessage } from "../testing/fake-server.ts";
import type { Understanding, UnderstoodItem } from "./prompts/understand.ts";
import { understand } from "./understand.ts";

const message = inboundMessage("msg_1", "maya.ellis@example.com", "Front door won't lock", {
  text: "The door does not lock.\n\nOn Mon, Harbour Lane Lettings wrote:\n> Earlier text",
});

function item(extra: Partial<UnderstoodItem>): UnderstoodItem {
  return {
    case_id: null,
    sure: true,
    event: "opening",
    kind: "repair",
    title: "Front door does not lock",
    trade: null,
    details: { description: null, specifics: null, access: null, amount: null, slot: null },
    asks: true,
    why: "A broken lock.",
    ...extra,
  };
}

function answering(answer: Understanding) {
  const llm = fakeLlm({ extract: () => answer });
  const run = () => understand(llm, { message, sender: null, candidates: [], trades: ["locks"] });
  return { llm, run };
}

describe("understand", () => {
  test("shows the model the new part of the email only, not the quoted original", async () => {
    const { llm, run } = answering({ items: [item({})], not_a_case: null });
    await run();
    expect(llm.extracts[0]?.user).toContain("The door does not lock.");
    expect(llm.extracts[0]?.user).not.toContain("Earlier text");
  });

  test("offers the model every kind of case with its meaning from the rules", async () => {
    const { llm, run } = answering({ items: [item({})], not_a_case: null });
    await run();
    for (const kind of CASE_KINDS) expect(llm.extracts[0]?.system).toContain(`${kind}: ${CASE_KIND_MEANINGS[kind]}`);
  });

  test("keeps a trade only if a contractor has it", async () => {
    const { run } = answering({ items: [item({ trade: "plumbing" })], not_a_case: null });
    expect((await run()).items[0]?.trade).toBeNull();
  });

  test("refuses a new case without a kind or a title", async () => {
    const { run } = answering({ items: [item({ title: " " })], not_a_case: null });
    await expect(run()).rejects.toThrow("needs a kind and a title");
  });

  test("treats a new item that needs nothing as not a case, giving its reason", async () => {
    const { run } = answering({ items: [item({ event: "no_reply_needed", kind: null, title: null, why: "An auto-reply." })], not_a_case: null });
    expect(await run()).toEqual({ items: [], not_a_case: "An auto-reply." });
  });

  test("fills in empty details when the model leaves them out", async () => {
    const { run } = answering({ items: [item({ details: null })], not_a_case: null });
    expect((await run()).items[0]?.details).toEqual({ description: null, specifics: null, access: null, amount: null, slot: null });
  });

  test("refuses an answer with no items and no reason", async () => {
    const { run } = answering({ items: [], not_a_case: null });
    await expect(run()).rejects.toThrow("no reason");
  });
});
