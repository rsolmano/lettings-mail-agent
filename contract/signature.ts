import { createHmac, timingSafeEqual } from "node:crypto";

/** `sha256=<hex>` of HMAC-SHA256(secret, `${timestamp}.${rawBody}`), as the contract's webhook section defines. */
export function signWebhook(secret: string, timestamp: string | number, rawBody: string): string {
  const hex = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
  return `sha256=${hex}`;
}

export function verifyWebhook(
  secret: string,
  timestamp: string | null,
  rawBody: string,
  signature: string | null,
): boolean {
  if (!timestamp || !signature) return false;
  const expected = Buffer.from(signWebhook(secret, timestamp, rawBody));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}
