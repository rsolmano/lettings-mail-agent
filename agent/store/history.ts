import { serverNow } from "../clock.ts";
import type { Store } from "./db.ts";
import { events } from "./schema.ts";

export type HistoryEntry = Omit<typeof events.$inferInsert, "id" | "at" | "simAt">;

export function stamped(store: Store) {
  const at = new Date().toISOString();
  const simAt = serverNow(store)?.toISOString() ?? null;
  return (entry: HistoryEntry): typeof events.$inferInsert => ({ at, simAt, ...entry });
}
