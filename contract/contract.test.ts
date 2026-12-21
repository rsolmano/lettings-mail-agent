import { expect, test } from "bun:test";
import { signWebhook, verifyWebhook } from "./signature.ts";
import { schemaErrors } from "./schema.ts";

test("webhook signature signs the timestamp and exact body", () => {
  const body = '{"id":"evt_demo","type":"ping","created_at":"2026-01-02T03:04:05.000Z","data":{}}';
  const sig = signWebhook("local-demo-secret", 1767323045, body);
  expect(sig).toBe("sha256=f7206c0b3bd55eb2fc69e3df1d511200e1bc099de1702898e6aba2976bbf0259");
  expect(verifyWebhook("local-demo-secret", "1767323045", body, sig)).toBe(true);
  expect(verifyWebhook("local-demo-secret", "1767323046", body, sig)).toBe(false);
});

test("schema validator rejects a message missing required fields", () => {
  expect(schemaErrors("Message", { id: "msg_1" })).not.toBeNull();
});
